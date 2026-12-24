//! A reload never waits for room in a daemon's connection queue (#993). It hears from the
//! daemon or fails at once, whether the daemon listens on a path or an abstract name.

use std::time::Instant;

use proptest::collection::vec;
use proptest::prelude::*;
use proptest::test_runner::Config;

use super::*;
use crate::property_helpers::{Queue, runs, unless_stuck};
use crate::testing::{TempDir, unique};

/// What the daemon does with the reload once it has taken every client before it.
#[derive(Clone, Copy, Debug)]
enum Daemon {
    Reloads,
    Refuses,
    HangsUp,
}

/// The next client's stream, or None if none comes in four seconds.
fn next_client(queue: &Queue) -> Option<UnixStream> {
    queue.listener.set_nonblocking(true).unwrap();
    let started = Instant::now();
    while started.elapsed() < Duration::from_secs(4) {
        if let Ok((stream, _)) = queue.listener.accept() {
            stream.set_nonblocking(false).unwrap();
            return Some(stream);
        }
        std::thread::sleep(Duration::from_micros(50));
    }
    None
}

impl Daemon {
    fn answer(self, queue: &Queue) {
        for _ in 0..queue.waiting {
            next_client(queue);
        }
        let Some(mut stream) = next_client(queue) else {
            return;
        };
        let reply = match self {
            Daemon::Reloads => json!({ "id": 1, "ok": true, "generation": "ab" }),
            Daemon::Refuses => json!({ "id": 1, "ok": false, "error": "bad snapshot" }),
            Daemon::HangsUp => return,
        };
        read_frame(&mut stream).unwrap();
        write_frame(&mut stream, &reply).unwrap();
    }
}

proptest! {
    // A stuck reload takes five seconds to notice, so shrink one only a little.
    #![proptest_config(Config { max_shrink_iters: 4, ..runs(200) })]

    #[test]
    fn a_reload_hears_from_the_daemon_or_fails_at_once_when_its_queue_is_full(
        backlog in 0..4usize,
        joins in vec(prop::bool::weighted(0.8), 0..10),
        daemon in prop::sample::select(vec![Daemon::Reloads, Daemon::Refuses, Daemon::HangsUp]),
        by_path in any::<bool>(),
    ) {
        let dir = TempDir::new();
        let name = unique("reload");
        let (socket, address) = match by_path {
            true => {
                let path = dir.join("s");
                let address = SocketAddr::from_pathname(&path).unwrap();
                (path, address)
            }
            false => {
                let address = SocketAddr::from_abstract_name(&name).unwrap();
                (format!("@{name}").into(), address)
            }
        };
        let mut queue = Queue::at(address, backlog);
        for join in joins {
            queue.step(join);
        }
        let (full, waiting) = (queue.is_full(), queue.waiting);
        let answer = |queue: &Queue| {
            if !full {
                daemon.answer(queue);
            }
        };
        let reloaded = unless_stuck(queue, answer, || reload(&socket, Path::new("/srv/snap.bin")));
        let Some((reply, _queue)) = reloaded else {
            return Err(TestCaseError::fail(format!(
                "the reload is stuck behind {waiting} clients, with a backlog of {backlog}"
            )));
        };
        match (reply, full, daemon) {
            (Err(Error(message)), true, _) => {
                prop_assert!(message.contains("queue is full"), "{}", message)
            }
            (Ok(reply), false, Daemon::Reloads) => prop_assert_eq!(&reply["ok"], true),
            (Err(Error(message)), false, Daemon::Refuses) => {
                prop_assert!(message.contains("bad snapshot"), "{}", message)
            }
            (Err(Error(message)), false, Daemon::HangsUp) => {
                prop_assert!(!message.contains("queue is full"), "{}", message)
            }
            (reply, ..) => prop_assert!(false, "full: {full}, {daemon:?} gave {reply:?}"),
        }
    }
}
