//! `lcb-search serve`: answers searches and suggestions from a mapped snapshot over a Unix
//! socket. One thread waits on every connection at once: it reads their frames, answers
//! the cheap control ops (ping, stats, meta, shutdown) itself, and hands the rest to a
//! fixed pool of workers through a bounded queue. A full queue answers "busy" at once.
//! Workers send their replies back to that thread, which writes them.
//!
//! The snapshot sits behind an `ArcSwap`: each request takes the current one, a reload
//! maps and checks the new file and swaps it in, and the old mapping goes away when the
//! last request using it ends. Only the daemon's own user may reload or stop it.

mod clients;
mod handle;
mod peer;
mod pool;

use std::os::linux::net::SocketAddrExt;
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::net::{SocketAddr, UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use std::{fs, process};

use arc_swap::ArcSwap;
use serde_json::{Value, json};

use crate::loaded::LoadedSnapshot;
use crate::{Error, Result, bail};

pub struct Options {
    pub snapshot: PathBuf,
    /// A path, or `@name` for a Linux abstract socket.
    pub socket: String,
    pub threads: usize,
    pub max_queue: usize,
    /// Stop after this long with no connection; zero never stops.
    pub idle_exit: Duration,
    /// The user allowed to reload and stop the daemon: its own, but for tests.
    pub owner: Option<u32>,
}

/// The default worker count: the cores there are, at most 8.
pub fn default_threads() -> usize {
    thread::available_parallelism().map_or(4, |n| n.get().min(8))
}

/// What every thread shares.
pub struct State {
    pub current: ArcSwap<LoadedSnapshot>,
    reloading: Mutex<()>,
    served: AtomicU64,
    started: Instant,
    threads: usize,
    max_queue: usize,
    owner: u32,
}

#[derive(Clone)]
enum Address {
    Abstract(Vec<u8>),
    Path(PathBuf),
}

impl Address {
    fn parse(socket: &str) -> Address {
        match socket.strip_prefix('@') {
            Some(name) => Address::Abstract(name.as_bytes().to_vec()),
            None => Address::Path(PathBuf::from(socket)),
        }
    }

    #[cfg(test)]
    fn connect(&self) -> std::io::Result<UnixStream> {
        match self {
            Address::Abstract(name) => {
                UnixStream::connect_addr(&SocketAddr::from_abstract_name(name)?)
            }
            Address::Path(path) => UnixStream::connect(path),
        }
    }

    /// Binds the socket. A path socket is made under a temporary name, given mode 0600,
    /// and renamed into place, so no other user can ever connect; a stale socket file
    /// (nothing answers on it) is removed first, a live one refused.
    fn bind(&self) -> Result<(UnixListener, Option<(u64, u64)>)> {
        match self {
            Address::Abstract(name) => {
                let listener = UnixListener::bind_addr(&SocketAddr::from_abstract_name(name)?)
                    .map_err(|e| {
                        Error(format!(
                            "can't listen on @{}: {e}",
                            String::from_utf8_lossy(name)
                        ))
                    })?;
                Ok((listener, None))
            }
            Address::Path(path) => {
                if let Ok(meta) = fs::symlink_metadata(path) {
                    if !meta.file_type().is_socket() {
                        bail!("{} exists and isn't a socket", path.display());
                    }
                    if UnixStream::connect(path).is_ok() {
                        bail!("a daemon already answers on {}", path.display());
                    }
                    fs::remove_file(path)?;
                }
                let tmp = PathBuf::from(format!("{}.{}.tmp", path.display(), process::id()));
                let _ = fs::remove_file(&tmp);
                let listener = UnixListener::bind(&tmp)
                    .map_err(|e| Error(format!("can't listen on {}: {e}", path.display())))?;
                fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
                fs::rename(&tmp, path)?;
                let meta = fs::metadata(path)?;
                Ok((listener, Some((meta.dev(), meta.ino()))))
            }
        }
    }

    /// Removes the socket file if it is still the one this daemon made.
    fn remove(&self, made: Option<(u64, u64)>) {
        if let (Address::Path(path), Some(made)) = (self, made)
            && fs::metadata(path).is_ok_and(|m| (m.dev(), m.ino()) == made)
        {
            let _ = fs::remove_file(path);
        }
    }
}

/// Serves until a shutdown request (or the idle limit); returns a summary.
pub fn serve(options: Options) -> Result<Value> {
    let loaded = LoadedSnapshot::open(&options.snapshot)?;
    let address = Address::parse(&options.socket);
    let (listener, made) = address.bind()?;
    let state = Arc::new(State {
        current: ArcSwap::from_pointee(loaded),
        reloading: Mutex::new(()),
        served: AtomicU64::new(0),
        started: Instant::now(),
        threads: options.threads.max(1),
        max_queue: options.max_queue,
        owner: match options.owner {
            Some(uid) => uid,
            None => peer::own_uid()?,
        },
    });
    let served = clients::serve(&state, listener, options.idle_exit);
    address.remove(made);
    served?;
    Ok(json!({
        "served": state.served.load(Ordering::Relaxed),
        "uptimeMs": state.started.elapsed().as_millis() as u64,
    }))
}

/// Maps and checks a snapshot (the request's path, else the current one's again) and
/// swaps it in; requests already running finish on the old one.
fn reload(state: &State, req: &Value) -> Vec<u8> {
    let began = Instant::now();
    let id = req.get("id");
    let _one_at_a_time = state.reloading.lock().unwrap();
    let path = match req.get("path").and_then(Value::as_str) {
        Some(path) => PathBuf::from(path),
        None => state.current.load().path.clone(),
    };
    match LoadedSnapshot::open(Path::new(&path)) {
        Ok(fresh) => {
            let generation = fresh.generation.clone();
            state.current.store(Arc::new(fresh));
            let mut out = handle::begin(id);
            out.extend_from_slice(
                format!("\"ok\":true,\"generation\":\"{generation}\"").as_bytes(),
            );
            handle::finish(out, began)
        }
        Err(e) => handle::error_reply(id, &format!("reload failed: {}", e.0), ""),
    }
}

#[cfg(test)]
mod tests;
