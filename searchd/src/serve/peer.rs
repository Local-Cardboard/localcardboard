//! Who is on the other end of a connection, from the kernel (SO_PEERCRED): only the
//! daemon's own user may reload or stop it. Rust's `UnixStream::peer_cred` isn't stable
//! yet, so this asks the kernel directly.

use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Peer {
    pub pid: i32,
    pub uid: u32,
    pub gid: u32,
}

pub fn peer_of(stream: &impl AsRawFd) -> io::Result<Peer> {
    let mut cred = libc::ucred {
        pid: 0,
        uid: 0,
        gid: 0,
    };
    let mut len = size_of::<libc::ucred>() as libc::socklen_t;
    // SAFETY: getsockopt writes at most `len` bytes into `cred`, a live, properly sized
    // and aligned ucred that outlives the call, and `len` says its size; the descriptor is
    // the stream's own, open for the length of the borrow.
    let rc = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            (&raw mut cred).cast::<libc::c_void>(),
            &mut len,
        )
    };
    if rc != 0 {
        return Err(io::Error::last_os_error());
    }
    if len as usize != size_of::<libc::ucred>() {
        return Err(io::Error::other("SO_PEERCRED returned a short answer"));
    }
    Ok(Peer {
        pid: cred.pid,
        uid: cred.uid,
        gid: cred.gid,
    })
}

/// The daemon's own user: the far end of a socket pair it makes is itself.
pub fn own_uid() -> io::Result<u32> {
    let (one, _other) = UnixStream::pair()?;
    Ok(peer_of(&one)?.uid)
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::MetadataExt;

    use super::*;

    #[test]
    fn reads_the_peer_of_a_socket() {
        let (a, b) = UnixStream::pair().unwrap();
        let peer = peer_of(&a).unwrap();
        // /proc/self belongs to the process's own user
        assert_eq!(peer.uid, std::fs::metadata("/proc/self").unwrap().uid());
        assert_eq!(own_uid().unwrap(), peer.uid);
        assert_eq!(peer.pid, std::process::id() as i32);
        assert_eq!(peer_of(&b).unwrap(), peer);
    }
}
