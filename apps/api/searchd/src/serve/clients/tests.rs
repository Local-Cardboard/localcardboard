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
            reloading: Mutex::new(dir.join("snapshot.bin")),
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

#[test]
fn parses_pipelined_frames_with_inbox_cursor_and_compacts_without_losing_bytes() {
    let mut served = Loop::new();
    let (_stream, token) = served.connect();
    let client = served.clients.clients.get_mut(&token).unwrap();

    // 256 x ~1 KiB pipelined frames (> 64 KiB shrink threshold) followed by a partial frame.
    let pad = "a".repeat(980);
    let count = 256usize;
    for id in 0..count {
        write_frame(
            &mut client.inbox,
            &json!({ "id": id, "op": "ping", "pad": pad }),
        )
        .unwrap();
    }
    let partial_tail = [20u8, 0, 0, 0, b'{', b'"'];
    client.inbox.extend_from_slice(&partial_tail);
    let initial_cap = client.inbox.capacity();
    assert!(initial_cap > 64 << 10);

    let mut saw_nonzero_cursor = false;
    let mut saw_compaction = false;
    let mut prev_pos = 0usize;
    for id in 0..count {
        let Some(Frame::Request(req)) = client.next_frame() else {
            panic!("missing frame {id}");
        };
        assert_eq!(req["id"], id);
        assert_eq!(req["pad"], pad);
        if client.inbox_pos > 0 {
            saw_nonzero_cursor = true;
        }
        if prev_pos > 0 && client.inbox_pos == 0 {
            saw_compaction = true;
        }
        prev_pos = client.inbox_pos;
    }
    assert!(saw_nonzero_cursor, "cursor never advanced without draining");
    assert!(saw_compaction, "cursor never compacted at half-buffer");
    assert!(client.next_frame().is_none());
    assert_eq!(client.unread(), &partial_tail);

    // A partial frame left past the cursor must still be detected as stalled.
    client.last_active = Instant::now() - PARTIAL_FRAME_TIMEOUT - Duration::from_secs(1);
    assert!(client.stalled());

    // Completing the trailing frame empties the inbox and drops oversized capacity.
    client.inbox.extend_from_slice(b"op\":\"ping\",\"id\":9}");
    let Some(Frame::Request(req)) = client.next_frame() else {
        panic!("missing completed partial frame");
    };
    assert_eq!(req["id"], 9);
    assert!(client.unread().is_empty());
    assert_eq!(client.inbox_pos, 0);
    assert_eq!(client.inbox.capacity(), 0);
}

#[test]
fn handles_oversized_frame_and_max_frame_after_cursor_advance() {
    let mut served = Loop::new();
    let (_stream, token) = served.connect();
    let client = served.clients.clients.get_mut(&token).unwrap();

    // Small frame followed by an oversized header: cursor advances, then Frame::Over resets both.
    write_frame(&mut client.inbox, &json!({ "id": 1, "op": "ping" })).unwrap();
    write_frame(
        &mut client.inbox,
        &json!({ "id": 2, "op": "ping", "pad": "x".repeat(200) }),
    )
    .unwrap();
    let over_len = (MAX_FRAME as u32) + 1;
    client.inbox.extend_from_slice(&over_len.to_le_bytes());

    let Some(Frame::Request(first)) = client.next_frame() else {
        panic!("missing first frame");
    };
    assert_eq!(first["id"], 1);
    assert!(client.inbox_pos > 0);
    let Some(Frame::Request(second)) = client.next_frame() else {
        panic!("missing second frame");
    };
    assert_eq!(second["id"], 2);
    assert!(matches!(client.next_frame(), Some(Frame::Over(_))));
    assert_eq!(client.inbox_pos, 0);
    assert!(client.inbox.is_empty());

    // Small frame followed immediately by a MAX_FRAME-sized frame over the socket must not stall.
    let (mut writer, token2) = served.connect();
    let payload_pad = "z".repeat(MAX_FRAME - 32);
    let mut max_frame_body = format!("{{\"id\":2,\"op\":\"ping\",\"p\":\"{payload_pad}\"}}");
    while max_frame_body.len() < MAX_FRAME {
        max_frame_body.push(' ');
    }
    assert_eq!(max_frame_body.len(), MAX_FRAME);
    let mut wire = Vec::with_capacity(64 + 4 + MAX_FRAME);
    write_frame(&mut wire, &json!({ "id": 1, "op": "ping" })).unwrap();
    wire.extend_from_slice(&(max_frame_body.len() as u32).to_le_bytes());
    wire.extend_from_slice(max_frame_body.as_bytes());
    let sender = thread::spawn(move || {
        writer.write_all(&wire).unwrap();
        writer.shutdown(std::net::Shutdown::Write).unwrap();
        writer
    });
    let mut events = Events::with_capacity(8);
    let started = Instant::now();
    while served.clients.clients.contains_key(&token2) {
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "timed out draining MAX_FRAME after cursor advance"
        );
        if served.clients.unfinished.is_empty() {
            let _ = served
                .poll
                .poll(&mut events, Some(Duration::from_millis(50)));
            served.clients.read(token2);
            served.clients.settle(token2, served.poll.registry());
        }
        while let Some(tok) = served.clients.unfinished.pop() {
            served.clients.carry_on(tok, served.poll.registry());
        }
    }
    let mut writer = sender.join().unwrap();
    assert_eq!(read_frame(&mut writer).unwrap()["id"], 1);
    assert_eq!(read_frame(&mut writer).unwrap()["id"], 2);
}
