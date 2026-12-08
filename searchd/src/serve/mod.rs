//! `lcb-search serve`: answers searches and suggestions from a mapped snapshot over a Unix
//! socket. One thread waits on every connection at once: it reads their frames, answers
//! the cheap control ops (ping, stats, meta, shutdown) itself, and hands the rest to a
//! fixed pool of workers through a bounded queue. A full queue answers "busy" at once.
//! Workers send their replies back to that thread, which writes them.
//!
//! The snapshot sits behind an `ArcSwap`: each request takes the current one, a reload
//! maps and checks the new file and swaps it in, and the old mapping goes away when the
//! last request using it ends.
//!
//! Every connection's user comes from the kernel (SO_PEERCRED): by default only the
//! daemon's own user is served at all, and with `allow_any_user` others may search but
//! still never reload or stop it.

mod clients;
mod handle;
mod peer;
mod pool;

use std::os::linux::net::SocketAddrExt;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::net::{SocketAddr, UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use std::{fs, process};

use arc_swap::ArcSwap;
use serde_json::{Value, json};

use crate::format;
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
    /// The daemon's user, the one it serves and the only one who may reload and stop it:
    /// its own, but for tests.
    pub owner: Option<u32>,
    /// Serve any user who can reach the socket, not just the owner.
    pub allow_any_user: bool,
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
    allow_any_user: bool,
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

    /// Binds the socket. A path socket is made in a directory of its own with mode 0700,
    /// given mode 0600 there, and renamed into place, so no other user can ever connect.
    /// Binds the socket. A path socket is bound inside a private 0700 directory in the
    /// same folder, given mode 0600, and renamed into place, so no other user can ever
    /// connect whatever the process umask is. The directory's name is kept short so valid
    /// socket paths stay under Linux's 107-byte sun_path limit.
    /// A stale socket file (nothing answers on it) is removed first, a live one refused;
    /// `<socket>.lock` keeps two daemons starting at once from both doing so.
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
                let _one_at_a_time = format::lock(path)?;
                if let Ok(meta) = fs::symlink_metadata(path) {
                    if !meta.file_type().is_socket() {
                        bail!("{} exists and isn't a socket", path.display());
                    }
                    if UnixStream::connect(path).is_ok() {
                        bail!("a daemon already answers on {}", path.display());
                    }
                    fs::remove_file(path)?;
                }
                let dir = private_temp_dir(path)?;
                let tmp = dir.join("s");
                let bound = UnixListener::bind(&tmp)
                    .map_err(|e| Error(format!("can't listen on {}: {e}", path.display())))
                    .and_then(|listener| {
                        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
                        fs::rename(&tmp, path)?;
                        Ok(listener)
                    });
                let _ = fs::remove_dir_all(&dir);
                let listener = bound?;
                let meta = fs::metadata(path)?;
                Ok((listener, Some((meta.dev(), meta.ino()))))
            }
        }
    }

    /// Removes the socket file if it is still the one this daemon made.
    fn remove(&self, made: Option<(u64, u64)>) {
        if let (Address::Path(path), Some(made)) = (self, made)
            && let Ok(_one_at_a_time) = format::lock(path)
            && fs::metadata(path).is_ok_and(|m| (m.dev(), m.ino()) == made)
        {
            let _ = fs::remove_file(path);
        }
    }
}

/// Creates a short owner-only directory beside `path` so `dir/s` stays within Linux's
/// 107-byte sun_path limit for long worktree socket paths.
fn private_temp_dir(path: &Path) -> Result<PathBuf> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let start = process::id() & 0xfff;
    for offset in 0..4096u32 {
        let dir = parent.join(format!(".{:x}", (start + offset) & 0xfff));
        match fs::DirBuilder::new().mode(0o700).create(&dir) {
            Ok(()) => return Ok(dir),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(Error::from(e)),
        }
    }
    bail!(
        "couldn't create a temporary socket directory in {}",
        parent.display()
    );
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
        allow_any_user: options.allow_any_user,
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
