//! The daemon's socket protocol: each frame is a u32 little-endian length, then that many
//! bytes of JSON. Requests carry an `id` the reply echoes.

use std::io::{Read, Write};
use std::os::linux::net::SocketAddrExt;
use std::os::unix::net::{SocketAddr, UnixStream};
use std::path::Path;
use std::time::Duration;

use serde_json::{Value, json};

use crate::{Error, Result, bail};

/// The longest frame either side accepts.
pub const MAX_FRAME: usize = 16 << 20;

pub fn write_frame(stream: &mut impl Write, value: &Value) -> Result<()> {
    let body = serde_json::to_vec(value)?;
    stream.write_all(&(body.len() as u32).to_le_bytes())?;
    stream.write_all(&body)?;
    stream.flush()?;
    Ok(())
}

pub fn read_frame(stream: &mut impl Read) -> Result<Value> {
    let mut len = [0; 4];
    stream.read_exact(&mut len)?;
    let len = u32::from_le_bytes(len) as usize;
    if len > MAX_FRAME {
        bail!("a {len}-byte frame is over the {MAX_FRAME}-byte limit");
    }
    let mut body = vec![0; len];
    stream.read_exact(&mut body)?;
    Ok(serde_json::from_slice(&body)?)
}

/// Connects to the daemon's socket: a path, or `@name` for a Linux abstract socket.
pub fn connect(socket: &Path) -> std::io::Result<UnixStream> {
    match socket.to_str().and_then(|s| s.strip_prefix('@')) {
        Some(name) => UnixStream::connect_addr(&SocketAddr::from_abstract_name(name)?),
        None => UnixStream::connect(socket),
    }
}

/// Asks the daemon at `socket` to map `snapshot` in place of the one it serves, and
/// returns its reply once it says ok.
pub fn reload(socket: &Path, snapshot: &Path) -> Result<Value> {
    let mut stream = connect(socket).map_err(|e| {
        Error(format!(
            "can't reach the daemon at {}: {e}",
            socket.display()
        ))
    })?;
    stream.set_read_timeout(Some(Duration::from_secs(30)))?;
    stream.set_write_timeout(Some(Duration::from_secs(30)))?;
    let path = snapshot
        .to_str()
        .ok_or_else(|| Error("the snapshot path isn't UTF-8".into()))?;
    write_frame(
        &mut stream,
        &json!({ "id": 1, "op": "reload", "path": path }),
    )?;
    let reply = read_frame(&mut stream)?;
    if reply.get("ok") != Some(&Value::Bool(true)) {
        bail!("the daemon refused the reload: {reply}");
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use std::os::unix::net::UnixListener;
    use std::thread;

    use super::*;

    /// Serves one connection: checks the request and answers with `reply`.
    fn daemon(socket: &Path, reply: Value) -> thread::JoinHandle<Value> {
        let listener = UnixListener::bind(socket).unwrap();
        thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let request = read_frame(&mut stream).unwrap();
            write_frame(&mut stream, &reply).unwrap();
            request
        })
    }

    fn socket_path(name: &str) -> std::path::PathBuf {
        let path =
            std::env::temp_dir().join(format!("lcb-search-{name}-{}.sock", std::process::id()));
        let _ = std::fs::remove_file(&path);
        path
    }

    #[test]
    fn asks_the_daemon_to_reload() {
        let socket = socket_path("reload");
        let served = daemon(&socket, json!({ "id": 1, "ok": true, "generation": 9 }));
        let reply = reload(&socket, Path::new("/srv/snap.bin")).unwrap();
        assert_eq!(reply["generation"], 9);
        assert_eq!(
            served.join().unwrap(),
            json!({ "id": 1, "op": "reload", "path": "/srv/snap.bin" })
        );
        std::fs::remove_file(&socket).unwrap();
    }

    #[test]
    fn reports_a_refused_reload() {
        let socket = socket_path("refused");
        let served = daemon(
            &socket,
            json!({ "id": 1, "ok": false, "error": "bad snapshot" }),
        );
        let error = reload(&socket, Path::new("/srv/snap.bin")).unwrap_err();
        assert!(error.0.contains("bad snapshot"), "{error}");
        served.join().unwrap();
        std::fs::remove_file(&socket).unwrap();
        assert!(
            reload(&socket, Path::new("/srv/snap.bin")).is_err(),
            "reached a daemon that isn't there"
        );
    }

    #[test]
    fn refuses_oversized_frames() {
        let mut frame = ((MAX_FRAME + 1) as u32).to_le_bytes().to_vec();
        frame.extend_from_slice(b"{}");
        assert!(read_frame(&mut frame.as_slice()).is_err());
        let mut buffer = Vec::new();
        write_frame(&mut buffer, &json!({ "op": "ping" })).unwrap();
        assert_eq!(
            read_frame(&mut buffer.as_slice()).unwrap(),
            json!({ "op": "ping" })
        );
    }
}
