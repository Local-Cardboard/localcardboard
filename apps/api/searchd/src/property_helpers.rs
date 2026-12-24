//! What the property tests share.

use std::os::fd::AsRawFd;
use std::os::unix::net::{SocketAddr, UnixListener};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use proptest::test_runner::Config;

/// How many inputs a property tries. A normal run stays quick. Set LCB_PROPERTY_SCALE=50
/// to try that many times more, for example after changing the code a property covers.
pub fn runs(cases: u32) -> Config {
    let scale = std::env::var("LCB_PROPERTY_SCALE")
        .ok()
        .and_then(|scale| scale.parse::<f64>().ok())
        .unwrap_or(1.0);
    Config {
        cases: (f64::from(cases) * scale).ceil() as u32,
        failure_persistence: None,
        ..Config::default()
    }
}

/// A listener that takes a connection only when told to. Linux lets one more wait than
/// the backlog it listens with, and then the queue is full.
pub struct Queue {
    pub listener: UnixListener,
    address: SocketAddr,
    backlog: usize,
    clients: Vec<mio::net::UnixStream>,
    pub waiting: usize,
}

impl Queue {
    pub fn at(address: SocketAddr, backlog: usize) -> Queue {
        let listener = UnixListener::bind_addr(&address).unwrap();
        // SAFETY: the listener owns the descriptor while listen(2) shortens its queue.
        let listened = unsafe { libc::listen(listener.as_raw_fd(), backlog as i32) };
        assert_eq!(listened, 0);
        Queue {
            listener,
            address,
            backlog,
            clients: Vec::new(),
            waiting: 0,
        }
    }

    pub fn is_full(&self) -> bool {
        self.waiting > self.backlog
    }

    /// Adds a client if there is room, or takes the first one off the queue if there is one.
    pub fn step(&mut self, join: bool) {
        if join && !self.is_full() {
            let client = mio::net::UnixStream::connect_addr(&self.address).unwrap();
            self.clients.push(client);
            self.waiting += 1;
        } else if !join && self.waiting > 0 {
            self.listener.accept().unwrap();
            self.waiting -= 1;
        }
    }
}

/// What `op` gives while `daemon` runs beside it, or None if `op` is stuck: still going
/// after five seconds. Dropping the queue then releases a connect that waits for room.
pub fn unless_stuck<T: Send>(
    queue: Queue,
    daemon: impl FnOnce(&Queue),
    op: impl FnOnce() -> T + Send,
) -> Option<(T, Queue)> {
    thread::scope(move |scope| {
        let (sent, done) = mpsc::channel();
        scope.spawn(move || sent.send(op()));
        daemon(&queue);
        let result = done.recv_timeout(Duration::from_secs(5)).ok()?;
        Some((result, queue))
    })
}
