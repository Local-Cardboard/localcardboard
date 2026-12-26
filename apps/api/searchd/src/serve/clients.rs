use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::mem;
use std::os::unix::net::UnixListener as StdListener;
use std::panic::{self, AssertUnwindSafe};
use std::process;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread;
use std::time::{Duration, Instant};

use mio::event::Event;
use mio::net::{UnixListener, UnixStream};
use mio::{Events, Interest, Poll, Registry, Token, Waker};
use serde_json::Value;

use super::handle::{self, begin, error_reply, finish, finish_around};
use super::pool::{Busy, Pool};
use super::{State, peer};
use crate::json_out;
use crate::protocol::MAX_FRAME;

const LISTENER: Token = Token(0);
const WAKER: Token = Token(1);
const BACKLOG: usize = 1 << 20;
// A service may open 1,024 files by default. The rest are for snapshots and the daemon itself.
pub(super) const MAX_CLIENTS: usize = if cfg!(test) { 4 } else { 960 };
/// How many reads and requests one client gets before the others have their turn.
const TURN: usize = 64;
pub(super) const PARTIAL_FRAME_TIMEOUT: Duration =
    Duration::from_millis(if cfg!(test) { 200 } else { 30_000 });
const SWEEP_EVERY: Duration = Duration::from_millis(if cfg!(test) { 50 } else { 5_000 });
const ACCEPT_AGAIN_AFTER: Duration = Duration::from_millis(100);

struct Job {
    to: Token,
    req: Value,
    queued: Instant,
}

#[derive(Clone)]
struct Replies {
    tx: Sender<(Token, Vec<u8>)>,
    waker: Arc<Waker>,
}

impl Replies {
    fn send(&self, to: Token, reply: Vec<u8>) {
        if self.tx.send((to, reply)).is_ok() {
            let _ = self.waker.wake();
        }
    }
}

struct Client {
    stream: UnixStream,
    owner: bool,
    inbox: Vec<u8>,
    inbox_pos: usize,
    outbox: Vec<u8>,
    sent: usize,
    waiting: usize,
    ended: bool,
    broken: bool,
    /// Its turn ended with requests left to read or answer, and `Clients::unfinished` lists it.
    unfinished: bool,
    interest: Option<Interest>,
    last_active: Instant,
}

enum Frame {
    Request(Value),
    Bad(String),
    Over(String),
}

impl Client {
    fn unsent(&self) -> usize {
        self.outbox.len() - self.sent
    }

    fn send(&mut self, parts: &[&[u8]]) {
        for &part in parts {
            if self.broken {
                return;
            }
            let taken = if self.unsent() == 0 {
                self.wrote(write_some(&self.stream, part))
            } else {
                0
            };
            self.outbox.extend_from_slice(&part[taken..]);
        }
    }

    fn flush(&mut self) {
        if self.unsent() > 0 && !self.broken {
            self.sent += self.wrote(write_some(&self.stream, &self.outbox[self.sent..]));
        }
        if self.unsent() == 0 {
            self.outbox = Vec::new();
            self.sent = 0;
        } else if self.sent > self.outbox.len() / 2 {
            self.outbox.drain(..self.sent);
            self.sent = 0;
        }
    }

    fn wrote(&mut self, written: io::Result<usize>) -> usize {
        match written {
            Ok(n) => {
                if n > 0 {
                    self.last_active = Instant::now();
                }
                n
            }
            Err(_) => {
                self.broken = true;
                0
            }
        }
    }

    fn unread(&self) -> &[u8] {
        &self.inbox[self.inbox_pos..]
    }

    fn compact_inbox(&mut self) {
        let remaining = self.inbox.len() - self.inbox_pos;
        if remaining == 0 {
            if self.inbox.capacity() > 64 << 10 {
                self.inbox = Vec::new();
            } else {
                self.inbox.clear();
            }
        } else {
            self.inbox.copy_within(self.inbox_pos.., 0);
            self.inbox.truncate(remaining);
        }
        self.inbox_pos = 0;
    }

    fn read(&mut self, chunk: &mut [u8], turn: &mut usize) {
        if self.inbox_pos > 0 && self.inbox.len() >= 4 + MAX_FRAME {
            self.compact_inbox();
        }
        while self.unread().len() < 4 + MAX_FRAME && *turn > 0 {
            *turn -= 1;
            match (&self.stream).read(chunk) {
                Ok(0) => {
                    self.ended = true;
                    return;
                }
                Ok(n) => {
                    self.inbox.extend_from_slice(&chunk[..n]);
                    self.last_active = Instant::now();
                }
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => return,
                Err(_) => {
                    self.broken = true;
                    return;
                }
            }
        }
    }

    fn stalled(&self) -> bool {
        let unread = self.unread();
        !unread.is_empty()
            && !self.ended
            && self.unsent() < BACKLOG
            && self.last_active.elapsed() > PARTIAL_FRAME_TIMEOUT
            && unread
                .first_chunk::<4>()
                .is_none_or(|len| unread.len() < 4 + u32::from_le_bytes(*len) as usize)
    }

    fn next_frame(&mut self) -> Option<Frame> {
        let unread = self.unread();
        let len = u32::from_le_bytes(*unread.first_chunk::<4>()?) as usize;
        if len > MAX_FRAME {
            self.inbox = Vec::new();
            self.inbox_pos = 0;
            return Some(Frame::Over(format!("a {len}-byte frame is over the limit")));
        }
        if unread.len() < 4 + len {
            return None;
        }
        let frame = match serde_json::from_slice(&unread[4..4 + len]) {
            Ok(req @ Value::Object(_)) => Frame::Request(req),
            Ok(_) => Frame::Bad("a request is a JSON object".into()),
            Err(e) => Frame::Bad(format!("bad JSON: {e}")),
        };
        self.inbox_pos += 4 + len;
        if self.inbox_pos == self.inbox.len() {
            if self.inbox.capacity() > 64 << 10 {
                self.inbox = Vec::new();
            } else {
                self.inbox.clear();
            }
            self.inbox_pos = 0;
        } else if self.inbox_pos >= self.inbox.len() / 2 {
            self.compact_inbox();
        }
        Some(frame)
    }
}

fn write_some(mut stream: &UnixStream, bytes: &[u8]) -> io::Result<usize> {
    let mut taken = 0;
    while taken < bytes.len() {
        match stream.write(&bytes[taken..]) {
            Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
            Ok(n) => taken += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
            Err(e) => return Err(e),
        }
    }
    Ok(taken)
}

struct Clients {
    state: Arc<State>,
    pool: Pool<Job>,
    /// As many workers again for the jobs `handle::has_pattern` finds, and for the other ones that
    /// `handle::is_long` finds. No kind keeps another waiting, and each has as many workers as if
    /// it were alone.
    pattern_pool: Pool<Job>,
    long_pool: Pool<Job>,
    replies: Replies,
    clients: HashMap<Token, Client>,
    /// What a read lands in on its way to a client's inbox.
    chunk: Box<[u8]>,
    /// Clients to carry on with after the others. mio tells of bytes only when more arrive.
    unfinished: Vec<Token>,
    /// Accepting failed with clients still in the listener's queue, which mio won't tell again.
    accept_again: bool,
    next: usize,
    quiet_since: Instant,
    stopping: bool,
}

pub fn serve(state: &Arc<State>, listener: StdListener, idle_exit: Duration) -> io::Result<()> {
    listener.set_nonblocking(true)?;
    let mut listener = UnixListener::from_std(listener);
    let mut poll = Poll::new()?;
    poll.registry()
        .register(&mut listener, LISTENER, Interest::READABLE)?;
    let (tx, replies_rx) = mpsc::channel();
    let replies = Replies {
        tx,
        waker: Arc::new(Waker::new(poll.registry(), WAKER)?),
    };
    let pool = || {
        let (state, replies) = (state.clone(), replies.clone());
        Pool::new(state.threads, state.max_queue, move |_, job: Job| {
            let reply = panic::catch_unwind(AssertUnwindSafe(|| {
                handle::work(&state, &job.req, job.queued)
            }))
            .unwrap_or_else(|_| error_reply(job.req.get("id"), "internal error", ""));
            state.served.fetch_add(1, Ordering::Relaxed);
            replies.send(job.to, reply);
        })
    };
    let (pool, pattern_pool, long_pool) = (pool()?, pool()?, pool()?);
    let mut clients = Clients {
        state: state.clone(),
        pool,
        pattern_pool,
        long_pool,
        replies,
        clients: HashMap::new(),
        chunk: vec![0; 16 << 10].into(),
        unfinished: Vec::new(),
        accept_again: false,
        next: 2,
        quiet_since: Instant::now(),
        stopping: false,
    };
    let mut events = Events::with_capacity(256);
    let mut swept = Instant::now();
    while !clients.stopping {
        let wait = if !clients.unfinished.is_empty() {
            Some(Duration::ZERO)
        } else if clients.accept_again {
            Some(ACCEPT_AGAIN_AFTER)
        } else if clients.clients.is_empty() {
            let idle = (!idle_exit.is_zero())
                .then(|| idle_exit.saturating_sub(clients.quiet_since.elapsed()));
            if idle.is_some_and(|left| left.is_zero()) {
                break;
            }
            idle
        } else {
            Some(SWEEP_EVERY)
        };
        match poll.poll(&mut events, wait) {
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            polled => polled?,
        }
        for event in &events {
            match event.token() {
                LISTENER => clients.accept(&listener, poll.registry()),
                WAKER => clients.deliver(&replies_rx, poll.registry()),
                token => clients.on_event(token, event, poll.registry()),
            }
        }
        for token in mem::take(&mut clients.unfinished) {
            clients.carry_on(token, poll.registry());
        }
        if clients.accept_again {
            clients.accept(&listener, poll.registry());
        }
        if swept.elapsed() >= SWEEP_EVERY {
            clients.sweep(poll.registry());
            swept = Instant::now();
        }
    }
    clients.clients.clear();
    clients.pool.stop();
    clients.pattern_pool.stop();
    clients.long_pool.stop();
    Ok(())
}

impl Clients {
    fn accept(&mut self, listener: &UnixListener, registry: &Registry) {
        self.accept_again = false;
        loop {
            let mut stream = match listener.accept() {
                Ok((stream, _)) => stream,
                Err(e) => match e.kind() {
                    io::ErrorKind::Interrupted | io::ErrorKind::ConnectionAborted => continue,
                    io::ErrorKind::WouldBlock => return,
                    // The daemon has too many files open or no memory for one more.
                    _ => {
                        self.accept_again = true;
                        return;
                    }
                },
            };
            let owner = peer::peer_of(&stream).is_ok_and(|p| p.uid == self.state.owner);
            if (!owner && !self.state.allow_any_user) || self.clients.len() >= MAX_CLIENTS {
                continue;
            }
            let token = Token(self.next);
            self.next += 1;
            if registry
                .register(&mut stream, token, Interest::READABLE)
                .is_err()
            {
                continue;
            }
            let client = Client {
                stream,
                owner,
                inbox: Vec::new(),
                inbox_pos: 0,
                outbox: Vec::new(),
                sent: 0,
                waiting: 0,
                ended: false,
                broken: false,
                unfinished: false,
                interest: Some(Interest::READABLE),
                last_active: Instant::now(),
            };
            self.clients.insert(token, client);
        }
    }

    fn on_event(&mut self, token: Token, event: &Event, registry: &Registry) {
        let Some(client) = self.clients.get_mut(&token) else {
            return;
        };
        if event.is_writable() {
            client.flush();
        }
        self.read(token);
        self.settle(token, registry);
    }

    fn carry_on(&mut self, token: Token, registry: &Registry) {
        if let Some(client) = self.clients.get_mut(&token) {
            client.unfinished = false;
            self.read(token);
            self.settle(token, registry);
        }
    }

    fn sweep(&mut self, registry: &Registry) {
        let stalled: Vec<Token> = self
            .clients
            .iter()
            .filter(|(_, client)| client.stalled())
            .map(|(&token, _)| token)
            .collect();
        for token in stalled {
            if let Some(client) = self.clients.get_mut(&token) {
                client.broken = true;
            }
            self.settle(token, registry);
        }
    }

    fn read(&mut self, token: Token) {
        let mut turn = TURN;
        loop {
            self.drain_inbox(token, &mut turn);
            let Some(client) = self.clients.get_mut(&token) else {
                return;
            };
            if client.broken || client.unsent() >= BACKLOG {
                return;
            }
            if turn == 0 {
                if !client.unfinished {
                    client.unfinished = true;
                    self.unfinished.push(token);
                }
                return;
            }
            if client.ended {
                return;
            }
            let had = client.unread().len();
            client.read(&mut self.chunk, &mut turn);
            if client.unread().len() == had {
                return;
            }
        }
    }

    fn drain_inbox(&mut self, token: Token, turn: &mut usize) {
        while *turn > 0 {
            let Some(client) = self.clients.get_mut(&token) else {
                return;
            };
            if client.broken || client.unsent() >= BACKLOG {
                return;
            }
            let Some(frame) = client.next_frame() else {
                return;
            };
            *turn -= 1;
            match frame {
                Frame::Request(req) => self.on_request(token, req),
                Frame::Bad(problem) => client.send(&[&error_reply(None, &problem, "")]),
                Frame::Over(problem) => {
                    client.send(&[&error_reply(None, &problem, "")]);
                    client.ended = true;
                    return;
                }
            }
        }
    }

    fn on_request(&mut self, token: Token, req: Value) {
        let owner = self.clients.get(&token).is_some_and(|c| c.owner);
        let op = req.get("op").and_then(Value::as_str).unwrap_or("");
        match op {
            "reload" | "shutdown" if !owner => {
                self.answer(token, &error_reply(req.get("id"), "forbidden", ""))
            }
            "ping" | "stats" | "meta" | "shutdown" => self.control(token, op, &req),
            "reload" => {
                let (state, replies) = (self.state.clone(), self.replies.clone());
                let id = req.get("id").cloned();
                let work = move || {
                    let reply =
                        panic::catch_unwind(AssertUnwindSafe(|| super::reload(&state, &req)))
                            .unwrap_or_else(|_| error_reply(req.get("id"), "internal error", ""));
                    replies.send(token, reply);
                };
                let reloading = thread::Builder::new()
                    .name("lcb-search reload".into())
                    .spawn(work);
                match reloading {
                    Ok(_) => self.wait_on(token),
                    Err(e) => self.answer(
                        token,
                        &error_reply(id.as_ref(), &format!("reload failed: {e}"), ""),
                    ),
                }
            }
            _ => {
                let queued = Instant::now();
                let pool = if handle::has_pattern(&req) {
                    &self.pattern_pool
                } else if handle::is_long(&req) {
                    &self.long_pool
                } else {
                    &self.pool
                };
                let job = Job {
                    to: token,
                    req,
                    queued,
                };
                match pool.submit(job) {
                    Ok(()) => self.wait_on(token),
                    Err(Busy(job)) => self.answer(
                        token,
                        &error_reply(job.req.get("id"), "busy", ",\"busy\":true"),
                    ),
                }
            }
        }
    }

    fn wait_on(&mut self, token: Token) {
        if let Some(client) = self.clients.get_mut(&token) {
            client.waiting += 1;
        }
    }

    fn control(&mut self, token: Token, op: &str, req: &Value) {
        let began = Instant::now();
        let mut out = begin(req.get("id"));
        let loaded = self.state.current.load_full();
        match op {
            "ping" => {
                out.extend_from_slice(b"\"ok\":true,\"generation\":");
                json_out::str(&mut out, loaded.generation().as_str().as_bytes());
            }
            "stats" => {
                write!(
                    out,
                    "\"ok\":true,\"pid\":{},\"threads\":{},\"served\":{},\"uptimeMs\":{},\"snapshotBytes\":{},\"generation\":",
                    process::id(),
                    self.state.threads,
                    self.state.served.load(Ordering::Relaxed),
                    self.state.started.elapsed().as_millis(),
                    loaded.bytes(),
                )
                .unwrap();
                json_out::str(&mut out, loaded.generation().as_str().as_bytes());
                write!(
                    out,
                    ",\"queueLen\":{},\"maxQueue\":{},\"builtAtMs\":{},\"stockAtMs\":{}",
                    self.pool.queued() + self.pattern_pool.queued() + self.long_pool.queued(),
                    self.state.max_queue,
                    json_ms(loaded.built_at_ms),
                    json_ms(loaded.stock_at_ms),
                )
                .unwrap();
            }
            "meta" => {
                let meta = match loaded.meta_json() {
                    Ok(meta) => meta,
                    Err(e) => return self.answer(token, &error_reply(req.get("id"), &e.0, "")),
                };
                out.extend_from_slice(b"\"ok\":true,\"generation\":");
                json_out::str(&mut out, loaded.generation().as_str().as_bytes());
                out.extend_from_slice(b",\"meta\":");
                let (head, tail) = finish_around(out, meta.as_bytes(), began);
                self.state.served.fetch_add(1, Ordering::Relaxed);
                if let Some(client) = self.clients.get_mut(&token) {
                    client.send(&[&head, meta.as_bytes(), &tail]);
                }
                return;
            }
            _ => {
                out.extend_from_slice(b"\"ok\":true");
                self.stopping = true;
            }
        }
        self.answer(token, &finish(out, began));
    }

    fn answer(&mut self, token: Token, reply: &[u8]) {
        self.state.served.fetch_add(1, Ordering::Relaxed);
        self.reply(token, reply);
    }

    fn reply(&mut self, token: Token, reply: &[u8]) {
        if let Some(client) = self.clients.get_mut(&token) {
            client.send(&[reply]);
        }
    }

    fn deliver(&mut self, replies: &Receiver<(Token, Vec<u8>)>, registry: &Registry) {
        while let Ok((token, reply)) = replies.try_recv() {
            let Some(client) = self.clients.get_mut(&token) else {
                continue;
            };
            client.waiting -= 1;
            client.send(&[&reply]);
            self.settle(token, registry);
        }
    }

    fn settle(&mut self, token: Token, registry: &Registry) {
        let Some(client) = self.clients.get_mut(&token) else {
            return;
        };
        let answered = !client.unfinished && client.waiting == 0 && client.unsent() == 0;
        if client.broken || (client.ended && answered) {
            return self.let_go(token, registry);
        }
        let reading = (!client.ended && client.unsent() < BACKLOG).then_some(Interest::READABLE);
        let writing = (client.unsent() > 0).then_some(Interest::WRITABLE);
        let want = match (reading, writing) {
            (Some(r), Some(w)) => Some(r | w),
            (r, w) => r.or(w),
        };
        if want == client.interest {
            return;
        }
        let changed = match (client.interest, want) {
            (_, None) => registry.deregister(&mut client.stream),
            (None, Some(want)) => registry.register(&mut client.stream, token, want),
            (Some(_), Some(want)) => registry.reregister(&mut client.stream, token, want),
        };
        match changed {
            Ok(()) => client.interest = want,
            // No event would come for it again.
            Err(_) => self.let_go(token, registry),
        }
    }

    fn let_go(&mut self, token: Token, registry: &Registry) {
        if let Some(mut gone) = self.clients.remove(&token) {
            let _ = registry.deregister(&mut gone.stream);
        }
        if self.clients.is_empty() {
            self.quiet_since = Instant::now();
        }
    }
}

/// A time in ms as JSON, or null when the snapshot doesn't have it.
fn json_ms(ms: Option<i64>) -> String {
    ms.map_or_else(|| "null".to_owned(), |ms| ms.to_string())
}

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod tests;
