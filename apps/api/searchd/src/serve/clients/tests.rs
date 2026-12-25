//! Failures of the system that no client can bring about over its connection.

use std::os::linux::net::SocketAddrExt;
use std::os::unix::net::{SocketAddr, UnixStream as StdStream};
use std::sync::Mutex;
use std::sync::atomic::AtomicU64;

use arc_swap::ArcSwap;
use serde_json::json;

use super::*;
use crate::protocol::{read_frame, write_frame};
use crate::testing::{self, TempDir, unique};

struct Loop {
    _dir: TempDir,
    poll: Poll,
    listener: UnixListener,
    address: SocketAddr,
    clients: Clients,
    _replies: Receiver<(Token, Vec<u8>)>,
}

impl Loop {
    fn new() -> Loop {
        let (card, stock) = testing::empty_sections();
        let (dir, loaded) = testing::open(card, stock);
        let state = Arc::new(State {
            current: ArcSwap::from_pointee(loaded),
            reloading: Mutex::new(()),
            served: AtomicU64::new(0),
            started: Instant::now(),
            threads: 1,
            max_queue: 1,
            owner: peer::own_uid(),
            allow_any_user: false,
        });
        let address = SocketAddr::from_abstract_name(unique("loop")).unwrap();
        let listener = StdListener::bind_addr(&address).unwrap();
        listener.set_nonblocking(true).unwrap();
        let poll = Poll::new().unwrap();
        let (tx, replies) = mpsc::channel();
        let waker = Arc::new(Waker::new(poll.registry(), WAKER).unwrap());
        let clients = Clients {
            state,
            pool: Pool::new(1, 1, |_, _: Job| {}).unwrap(),
            pattern_pool: Pool::new(1, 1, |_, _: Job| {}).unwrap(),
            long_pool: Pool::new(1, 1, |_, _: Job| {}).unwrap(),
            replies: Replies { tx, waker },
            clients: HashMap::new(),
            chunk: vec![0; 1 << 10].into(),
            unfinished: Vec::new(),
            accept_again: false,
            next: 2,
            quiet_since: Instant::now(),
            stopping: false,
        };
        Loop {
            _dir: dir,
            poll,
            listener: UnixListener::from_std(listener),
            address,
            clients,
            _replies: replies,
        }
    }

    fn connect(&mut self) -> (StdStream, Token) {
        let token = Token(self.clients.next);
        let stream = StdStream::connect_addr(&self.address).unwrap();
        let limit = Some(Duration::from_secs(10));
        stream.set_read_timeout(limit).unwrap();
        stream.set_write_timeout(limit).unwrap();
        self.clients.accept(&self.listener, self.poll.registry());
        assert!(self.clients.clients.contains_key(&token));
        (stream, token)
    }

    fn answers(&mut self, stream: &mut StdStream, token: Token) -> bool {
        write_frame(stream, &json!({ "id": 7, "op": "ping" })).unwrap();
        self.clients.read(token);
        self.clients.settle(token, self.poll.registry());
        read_frame(stream).is_ok_and(|reply| reply["id"] == 7)
    }
}

// It would never hear of the client again, so the client's side must see the connection end.
#[test]
fn lets_go_of_a_client_it_can_no_longer_watch() {
    let mut served = Loop::new();
    let (mut stream, token) = served.connect();
    let client = served.clients.clients.get_mut(&token).unwrap();
    served
        .poll
        .registry()
        .deregister(&mut client.stream)
        .unwrap();
    client.outbox = vec![0];
    served.clients.settle(token, served.poll.registry());
    assert!(served.clients.clients.is_empty());
    assert_eq!(stream.read(&mut [0]).unwrap(), 0);

    let (mut again, token) = served.connect();
    assert!(served.answers(&mut again, token));
}

#[test]
fn keeps_a_client_that_stopped_sending_until_it_has_every_answer() {
    let mut served = Loop::new();
    let (mut stream, token) = served.connect();
    let count = 3 * TURN;
    let mut requests = Vec::new();
    for id in 0..count {
        write_frame(&mut requests, &json!({ "id": id, "op": "ping" })).unwrap();
    }
    stream.write_all(&requests).unwrap();
    stream.shutdown(std::net::Shutdown::Write).unwrap();
    served.clients.read(token);
    served.clients.settle(token, served.poll.registry());
    assert_eq!(served.clients.unfinished, [token]);
    while let Some(token) = served.clients.unfinished.pop() {
        served.clients.carry_on(token, served.poll.registry());
    }
    for id in 0..count {
        assert_eq!(read_frame(&mut stream).unwrap()["id"], id);
    }
    assert_eq!(stream.read(&mut [0]).unwrap(), 0);
    assert!(served.clients.clients.is_empty());
}
