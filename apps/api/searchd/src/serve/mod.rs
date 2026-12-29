mod clients;
mod handle;
mod peer;
mod pool;

use std::os::fd::AsRawFd;
use std::os::linux::net::SocketAddrExt;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt};
#[cfg(test)]
use std::os::unix::net::UnixStream;
use std::os::unix::net::{SocketAddr, UnixListener};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};
use std::{fs, process};

use arc_swap::ArcSwap;
use serde_json::{Value, json};

use crate::loaded::LoadedSnapshot;
use crate::{Error, Result, bail, format, json_out};

pub struct Options {
    pub snapshot: PathBuf,
    pub socket: String,
    pub threads: usize,
    pub max_queue: usize,
    pub idle_exit: Duration,
    pub owner: Option<u32>,
    pub allow_any_user: bool,
}

pub fn default_threads() -> usize {
    thread::available_parallelism().map_or(4, |n| n.get().min(8))
}

pub struct State {
    pub current: ArcSwap<LoadedSnapshot>,
    reloading: Mutex<PathBuf>,
    served: AtomicU64,
    started: Instant,
    threads: usize,
    max_queue: usize,
    owner: u32,
    allow_any_user: bool,
}

#[cfg(test)]
impl State {
    /// A daemon that serves `loaded`, read from the file at `path`.
    fn for_test(loaded: LoadedSnapshot, path: PathBuf) -> State {
        State {
            current: ArcSwap::from_pointee(loaded),
            reloading: Mutex::new(path),
            served: AtomicU64::new(0),
            started: Instant::now(),
            threads: 1,
            max_queue: 1,
            owner: peer::own_uid(),
            allow_any_user: false,
        }
    }
}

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
                SocketAddr::from_pathname(path).map_err(|e| {
                    Error(format!(
                        "can't use {} as a socket path ({} bytes): {e}. Use a path of at most 107 bytes, or @name for a Linux abstract socket",
                        path.display(),
                        path.as_os_str().len()
                    ))
                })?;
                let _one_at_a_time = format::lock(path)?;
                if let Ok(meta) = fs::symlink_metadata(path) {
                    if !meta.file_type().is_socket() {
                        bail!("{} exists and isn't a socket", path.display());
                    }
                    match crate::protocol::connect(path) {
                        Ok(_) => bail!("a daemon already answers on {}", path.display()),
                        Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
                            fs::remove_file(path)?
                        }
                        Err(e) => bail!(
                            "can't tell whether something answers on {} ({e}), so it stays. Stop what owns it or use another path",
                            path.display()
                        ),
                    }
                }
                let dir = private_temp_dir(path)?;
                let bound = bind_private(&dir, path);
                let _ = fs::remove_dir_all(&dir);
                let listener = bound?;
                let meta = fs::metadata(path)?;
                Ok((listener, Some((meta.dev(), meta.ino()))))
            }
        }
    }

    fn remove(&self, made: Option<(u64, u64)>) {
        if let (Address::Path(path), Some(made)) = (self, made)
            && let Ok(_one_at_a_time) = format::lock(path)
            && fs::metadata(path).is_ok_and(|m| (m.dev(), m.ino()) == made)
        {
            let _ = fs::remove_file(path);
        }
    }
}

fn bind_private(dir: &Path, path: &Path) -> Result<UnixListener> {
    let tmp = dir.join("s");
    let listener = match SocketAddr::from_pathname(&tmp) {
        Ok(address) => UnixListener::bind_addr(&address),
        // The private path can exceed Linux's limit even when the final path fits.
        Err(_) => {
            let folder = fs::File::open(dir)?;
            UnixListener::bind(format!("/proc/self/fd/{}/s", folder.as_raw_fd()))
        }
    }
    .map_err(|e| Error(format!("can't listen on {}: {e}", path.display())))?;
    fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
    fs::rename(&tmp, path)?;
    Ok(listener)
}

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

pub fn serve(options: Options) -> Result<Value> {
    let loaded = LoadedSnapshot::open(&options.snapshot)?;
    let address = Address::parse(&options.socket);
    let (listener, made) = address.bind()?;
    let state = Arc::new(State {
        current: ArcSwap::from_pointee(loaded),
        reloading: Mutex::new(options.snapshot),
        served: AtomicU64::new(0),
        started: Instant::now(),
        threads: options.threads.max(1),
        max_queue: options.max_queue,
        owner: match options.owner {
            Some(uid) => uid,
            None => peer::own_uid(),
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

fn same_snapshot(path: &Path, current: &LoadedSnapshot) -> bool {
    let Ok(file) = fs::File::open(path) else {
        return false;
    };
    let Ok(meta) = file.metadata() else {
        return false;
    };
    if (meta.dev(), meta.ino()) != current.file_id() || meta.len() != current.bytes() {
        return false;
    }
    format::read_directory(&file).is_ok_and(|dir| dir.generation == *current.generation())
}

fn reload(state: &State, req: &Value) -> Vec<u8> {
    let began = Instant::now();
    let id = req.get("id");
    // One reload runs at a time; a panic leaves the previous path intact.
    let mut current_path = state
        .reloading
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    #[cfg(test)]
    assert!(req.get("panics").is_none(), "a reload that panics");
    let path = match req.get("path").and_then(Value::as_str) {
        Some(path) => PathBuf::from(path),
        None => current_path.clone(),
    };
    // One decision for every reload. Asked for the whole file: open and check all of it. The
    // file already served: nothing to load. The same card part with new stock:
    // `LoadedSnapshot::reload` keeps the card part and makes everything that reads stock again.
    // Anything else: it opens and checks the whole file. Only `whole` drops a card part whose
    // file was damaged after this daemon checked it, as the checksums it is known by still match.
    let whole = req.get("whole") == Some(&Value::Bool(true));
    let current = state.current.load();
    if !whole && same_snapshot(&path, &current) {
        *current_path = path;
        let mut out = handle::begin(id);
        out.extend_from_slice(b"\"ok\":true,\"generation\":");
        json_out::str(&mut out, current.generation().as_str().as_bytes());
        return handle::finish(out, began);
    }
    let loaded = if whole {
        LoadedSnapshot::open(&path)
    } else {
        LoadedSnapshot::reload(&path, &current)
    };
    match loaded {
        Ok(fresh) => {
            let mut out = handle::begin(id);
            out.extend_from_slice(b"\"ok\":true,\"generation\":");
            json_out::str(&mut out, fresh.generation().as_str().as_bytes());
            *current_path = path;
            state.current.store(Arc::new(fresh));
            handle::finish(out, began)
        }
        Err(e) => handle::error_reply(id, &format!("reload failed: {}", e.0), ""),
    }
}

#[cfg(test)]
mod properties;

#[cfg(test)]
mod tests;
