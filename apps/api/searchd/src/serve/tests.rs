use std::io::{Read, Write};
use std::os::unix::fs::{FileTypeExt, PermissionsExt};
use std::os::unix::net::UnixDatagram;
use std::sync::atomic::AtomicBool;
use std::thread;

use serde_json::{Value, json};

use super::*;
use crate::format::{self, Counts, Generation};
use crate::layout::META_JSON;
use crate::protocol::{read_frame, write_frame};
use crate::query::{Clock, Q, Stop, search};
use crate::testing::{TempDir, empty_sections, unique, with_full_queue};

fn empty_snapshot(path: &Path, n: u64) {
    padded_snapshot(path, Generation::named(n), 0);
}

fn padded_snapshot(path: &Path, generation: Generation, pad: usize) {
    snapshot_with(path, generation, json!({ "pad": "x".repeat(pad) }));
}

/// Writes an empty snapshot whose meta also holds each field of `more`.
fn snapshot_with(path: &Path, generation: Generation, more: Value) {
    format::write_atomically(path, |writer| {
        let (card, stock) = empty_sections();
        card.write(writer)?;
        writer.end_card_part()?;
        stock.write(writer)?;
        let mut meta = json!({
            "generation": generation,
            "hiddenTags": [],
            "closedKeys": [],
            "shops": { "id": [], "slug": [], "name": [], "lat": [], "lng": [], "listed": [], "arrived": [] },
        });
        for (key, value) in more.as_object().into_iter().flatten() {
            meta[key] = value.clone();
        }
        let meta = serde_json::to_vec(&meta)?;
        writer.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
        Ok((generation, Counts::default()))
    })
    .unwrap();
}

struct Server {
    socket: String,
    handle: thread::JoinHandle<Result<Value>>,
}

fn options(snapshot: &Path, socket: String) -> Options {
    Options {
        snapshot: snapshot.to_path_buf(),
        socket,
        threads: 1,
        max_queue: 4,
        idle_exit: Duration::ZERO,
        owner: None,
        allow_any_user: false,
    }
}

fn abstract_socket() -> String {
    format!("@{}", unique("sock"))
}

fn start(options: Options) -> Server {
    let socket = options.socket.clone();
    let handle = thread::spawn(move || serve(options));
    let started = Instant::now();
    while Address::parse(&socket).connect().is_err() {
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "the server didn't start"
        );
        thread::sleep(Duration::from_millis(5));
    }
    Server { socket, handle }
}

fn connect(server: &Server) -> UnixStream {
    let stream = Address::parse(&server.socket).connect().unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    stream
}

fn call(stream: &mut UnixStream, req: Value) -> Value {
    write_frame(stream, &req).unwrap();
    read_frame(stream).unwrap()
}

/// Starts a daemon on an abstract socket, serving an empty snapshot of generation `n`.
fn serving(n: u64, with: impl FnOnce(Options) -> Options) -> (TempDir, Server) {
    let dir = TempDir::new();
    let snapshot = dir.join("s.bin");
    empty_snapshot(&snapshot, n);
    let server = start(with(options(&snapshot, abstract_socket())));
    (dir, server)
}

fn stop(server: Server) {
    let mut stream = connect(&server);
    let reply = call(&mut stream, json!({ "id": 99, "op": "shutdown" }));
    assert_eq!(reply["ok"], true, "{reply}");
    assert!(server.handle.join().unwrap().is_ok());
}

#[test]
fn answers_meta_ping_stats_and_searches() {
    let (_dir, server) = serving(7, |o| Options { threads: 2, ..o });
    let mut stream = connect(&server);
    let meta = call(&mut stream, json!({ "id": 1, "op": "meta" }));
    assert_eq!(meta["ok"], true, "{meta}");
    assert_eq!(meta["id"], 1);
    let seven = Generation::named(7);
    assert_eq!(meta["generation"], seven.as_str());
    assert_eq!(meta["meta"]["generation"], seven.as_str());
    assert_eq!(meta["meta"]["closedKeys"], json!([]));
    let ping = call(&mut stream, json!({ "id": 2, "op": "ping" }));
    assert_eq!(ping["generation"], seven.as_str());
    let stats = call(&mut stream, json!({ "id": 3, "op": "stats" }));
    assert_eq!(stats["generation"], seven.as_str());
    assert_eq!(stats["threads"], 2);
    assert_eq!(stats["maxQueue"], 4);
    assert_eq!(stats["pid"], process::id());
    let search = call(
        &mut stream,
        json!({
            "id": 4, "op": "search", "gen": seven, "today": 20_000,
            "leaves": [{ "p": { "op": "const", "v": 1 } }], "tree": { "l": 0, "n": false },
            "unique": "cards", "order": "name", "page": 1, "pageSize": 10, "unstocked": true,
            "area": { "lat": 36.154, "lng": -95.9928, "miles": 25 },
        }),
    );
    assert_eq!(search["ok"], true, "{search}");
    assert_eq!(search["total"], 0);
    assert_eq!(search["rows"], json!([]));
    let checked = call(
        &mut stream,
        json!({ "id": 5, "op": "regex_check", "patterns": ["(?in)(", "(?in)draw"] }),
    );
    assert_eq!(
        checked["problems"],
        json!(["parentheses () not balanced", null])
    );
    let unknown = call(&mut stream, json!({ "id": 6, "op": "nope" }));
    assert_eq!(unknown["ok"], false);
    assert_eq!(unknown["error"], "unknown op");
    stop(server);
}

fn tags(stream: &mut UnixStream, generation: Option<Value>) -> Value {
    let mut req = json!({ "id": 1, "op": "tags", "keys": [] });
    if let Some(generation) = generation {
        req["gen"] = generation;
    }
    call(stream, req)
}

fn pings(stream: &mut UnixStream, id: u64) -> bool {
    call(stream, json!({ "id": id, "op": "ping" }))["ok"] == true
}

fn ping(stream: &mut UnixStream) -> Value {
    call(stream, json!({ "id": 1, "op": "ping" }))["generation"].clone()
}

#[test]
fn stats_carry_the_snapshot_times_and_follow_a_reload() {
    let dir = TempDir::new();
    let (built, restocked, old) = (dir.join("a.bin"), dir.join("b.bin"), dir.join("c.bin"));
    let times = |built: i64, stock: i64| json!({ "builtAtMs": built, "stockAtMs": stock });
    snapshot_with(&built, Generation::named(1), times(1_000, 1_000));
    snapshot_with(&restocked, Generation::named(2), times(1_000, 9_000));
    empty_snapshot(&old, 3);
    let server = start(options(&built, abstract_socket()));
    let mut stream = connect(&server);
    let stats = call(&mut stream, json!({ "id": 1, "op": "stats" }));
    assert_eq!(
        (&stats["builtAtMs"], &stats["stockAtMs"]),
        (&json!(1_000), &json!(1_000))
    );
    crate::protocol::reload(Path::new(&server.socket), &restocked).unwrap();
    let stats = call(&mut stream, json!({ "id": 2, "op": "stats" }));
    assert_eq!(
        (&stats["builtAtMs"], &stats["stockAtMs"]),
        (&json!(1_000), &json!(9_000))
    );
    crate::protocol::reload(Path::new(&server.socket), &old).unwrap();
    let stats = call(&mut stream, json!({ "id": 3, "op": "stats" }));
    assert_eq!(stats["ok"], true, "{stats}");
    assert_eq!(
        (&stats["builtAtMs"], &stats["stockAtMs"]),
        (&Value::Null, &Value::Null)
    );
    stop(server);
}

#[test]
fn reloads_and_stops_for_its_owner() {
    let dir = TempDir::new();
    let (first, second) = (dir.join("a.bin"), dir.join("b.bin"));
    let (one, two) = (Generation::named(1), Generation::named(2));
    empty_snapshot(&first, 1);
    empty_snapshot(&second, 2);
    let server = start(options(&first, abstract_socket()));
    let mut stream = connect(&server);
    let reply = call(
        &mut stream,
        json!({ "id": 1, "op": "reload", "path": second.to_str().unwrap() }),
    );
    assert_eq!(reply["ok"], true, "{reply}");
    assert_eq!(reply["generation"], two.as_str());
    assert_eq!(ping(&mut stream), two.as_str());
    assert_eq!(
        tags(&mut stream, Some(json!(one)))["error"],
        "stale generation"
    );
    let bad = call(
        &mut stream,
        json!({ "id": 4, "op": "reload", "path": dir.join("none.bin").to_str().unwrap() }),
    );
    assert_eq!(bad["ok"], false);
    assert_eq!(ping(&mut stream), two.as_str());
    let reloaded = crate::protocol::reload(Path::new(&server.socket), &first).unwrap();
    assert_eq!(reloaded["generation"], one.as_str());
    assert_eq!(tags(&mut stream, Some(json!(one)))["ok"], true);
    assert_eq!(
        tags(&mut stream, Some(json!(two)))["error"],
        "stale generation"
    );
    let again = crate::protocol::reload(Path::new(&server.socket), &first).unwrap();
    assert_eq!(again["generation"], one.as_str());
    stop(server);
}

#[test]
fn tells_apart_snapshots_at_two_paths() {
    let dir = TempDir::new();
    let (first, second) = (dir.join("a.bin"), dir.join("b.bin"));
    let (one, two) = (Generation::mint().unwrap(), Generation::mint().unwrap());
    padded_snapshot(&first, one.clone(), 0);
    padded_snapshot(&second, two.clone(), 0);
    let server = start(options(&first, abstract_socket()));
    let mut stream = connect(&server);
    assert_eq!(tags(&mut stream, Some(json!(one)))["ok"], true);
    let reloaded = crate::protocol::reload(Path::new(&server.socket), &second).unwrap();
    assert_eq!(reloaded["generation"], two.as_str());
    for sent in [json!(one), json!(5), json!("5"), json!(null), json!(true)] {
        let reply = tags(&mut stream, Some(sent.clone()));
        assert_eq!(reply["error"], "stale generation", "gen {sent}: {reply}");
    }
    assert_eq!(tags(&mut stream, Some(json!(two)))["ok"], true);
    assert_eq!(tags(&mut stream, None)["ok"], true, "a call with no gen");
    stop(server);
}

#[test]
fn refuses_the_old_generation_after_a_damaged_file_is_rebuilt() {
    let dir = TempDir::new();
    let snapshot = dir.join("s.bin");
    let old = Generation::mint().unwrap();
    padded_snapshot(&snapshot, old.clone(), 0);
    let server = start(options(&snapshot, abstract_socket()));
    let mut stream = connect(&server);
    let damaged = dir.join("damaged.bin");
    fs::write(&damaged, b"not a snapshot").unwrap();
    fs::rename(&damaged, &snapshot).unwrap();
    assert!(crate::protocol::reload(Path::new(&server.socket), &snapshot).is_err());
    assert_eq!(ping(&mut stream), old.as_str());
    assert_eq!(tags(&mut stream, Some(json!(old)))["ok"], true);
    let new = Generation::mint().unwrap();
    padded_snapshot(&snapshot, new.clone(), 0);
    let reloaded = crate::protocol::reload(Path::new(&server.socket), &snapshot).unwrap();
    assert_eq!(reloaded["generation"], new.as_str());
    assert_eq!(
        tags(&mut stream, Some(json!(old)))["error"],
        "stale generation"
    );
    assert_eq!(tags(&mut stream, Some(json!(new)))["ok"], true);
    stop(server);
}

fn assert_closed(stream: &mut UnixStream) {
    let _ = write_frame(stream, &json!({ "id": 1, "op": "ping" }));
    let reply = read_frame(stream);
    assert!(reply.is_err(), "{reply:?}");
}

#[test]
fn closes_connections_from_other_users() {
    let (_dir, server) = serving(3, |o| Options {
        owner: Some(peer::own_uid().wrapping_add(1)),
        idle_exit: Duration::from_millis(1000),
        ..o
    });
    assert_closed(&mut connect(&server));
    assert!(server.handle.join().unwrap().is_ok());
}

#[test]
fn lets_other_users_search_but_not_reload_or_stop_when_allowed() {
    let (_dir, server) = serving(3, |o| Options {
        owner: Some(peer::own_uid().wrapping_add(1)),
        allow_any_user: true,
        idle_exit: Duration::from_millis(300),
        ..o
    });
    let mut stream = connect(&server);
    for op in ["reload", "shutdown"] {
        let reply = call(&mut stream, json!({ "id": 1, "op": op }));
        assert_eq!(
            reply,
            json!({ "id": 1, "ok": false, "error": "forbidden", "messages": handle::MESSAGES, "us": reply["us"] })
        );
    }
    assert!(pings(&mut stream, 2));
    let tags = call(&mut stream, json!({ "id": 3, "op": "tags", "keys": ["x"] }));
    assert_eq!(tags["counts"], json!([[0, 0]]), "{tags}");
    drop(stream);
    assert!(server.handle.join().unwrap().is_ok());
}

#[test]
fn answers_a_request_that_panics_and_goes_on() {
    let (_dir, server) = serving(9, |o| o);
    let mut stream = connect(&server);
    let reply = call(&mut stream, json!({ "id": 1, "op": "panic" }));
    assert_eq!(reply["ok"], false, "{reply}");
    assert_eq!(reply["error"], "internal error");
    let slept = call(&mut stream, json!({ "id": 2, "op": "sleep", "ms": 1 }));
    assert_eq!(slept["ok"], true, "{slept}");
    stream.shutdown(std::net::Shutdown::Write).unwrap();
    assert!(read_frame(&mut stream).is_err());
    stop(server);
}

#[test]
fn says_a_reload_that_panicked_failed_and_reloads_after_it() {
    let (dir, server) = serving(17, |o| o);
    let mut stream = connect(&server);
    let panicked = call(
        &mut stream,
        json!({ "id": 1, "op": "reload", "panics": true }),
    );
    assert_eq!(panicked["id"], 1, "{panicked}");
    assert_eq!(panicked["ok"], false);
    assert_eq!(panicked["error"], "internal error");
    let path = dir.join("s.bin");
    let reloaded = call(
        &mut stream,
        json!({ "id": 2, "op": "reload", "path": path.to_str().unwrap() }),
    );
    assert_eq!(reloaded["ok"], true, "{reloaded}");
    // It is let go only once no reply is owed.
    stream.shutdown(std::net::Shutdown::Write).unwrap();
    assert_eq!(stream.read(&mut [0]).unwrap(), 0);
    stop(server);
}

#[test]
fn keeps_a_request_to_its_time_limit() {
    let (_dir, server) = serving(10, |o| o);
    let mut stream = connect(&server);
    let tags = |limit: Value| json!({ "id": 1, "op": "tags", "keys": [], "timeLimitMs": limit });
    let negative = call(&mut stream, tags(json!(-1)));
    assert_eq!(negative["ok"], false, "{negative}");
    assert_eq!(negative["timedOut"], false);
    assert_eq!(
        negative["error"],
        "timeLimitMs must be a non-negative finite number"
    );
    let huge = call(&mut stream, tags(json!(1e308)));
    assert_eq!(huge["ok"], true, "{huge}");
    let none = call(&mut stream, tags(json!(0)));
    assert_eq!(none["ok"], false, "{none}");
    assert_eq!(none["timedOut"], true);
    write_frame(&mut stream, &json!({ "id": 2, "op": "sleep", "ms": 300 })).unwrap();
    write_frame(&mut stream, &tags(json!(100))).unwrap();
    let mut replies = [
        read_frame(&mut stream).unwrap(),
        read_frame(&mut stream).unwrap(),
    ];
    replies.sort_by_key(|reply| reply["id"].as_i64());
    assert_eq!(replies[0]["timedOut"], true, "{}", replies[0]);
    assert_eq!(replies[1]["ok"], true, "{}", replies[1]);
    stop(server);
}

#[test]
fn says_busy_when_the_queue_is_full() {
    let (_dir, server) = serving(4, |o| Options { max_queue: 1, ..o });
    let mut stream = connect(&server);
    let sleep = |id, ms| json!({ "id": id, "op": "sleep", "ms": ms });
    // Long enough for a busy machine to fill the queue meanwhile.
    write_frame(&mut stream, &sleep(1, 2_000)).unwrap();
    // The queue has room for the second only once the worker has taken the first.
    while call(&mut stream, json!({ "id": 0, "op": "stats" }))["queueLen"] != 0 {}
    write_frame(&mut stream, &sleep(2, 1)).unwrap();
    write_frame(&mut stream, &sleep(3, 1)).unwrap();
    let first = read_frame(&mut stream).unwrap();
    assert_eq!(first["id"], 3, "{first}");
    assert_eq!(first["busy"], true);
    assert_eq!(first["error"], "busy");
    let mut rest: Vec<i64> = (0..2)
        .map(|_| read_frame(&mut stream).unwrap()["id"].as_i64().unwrap())
        .collect();
    rest.sort_unstable();
    assert_eq!(rest, [1, 2]);
    stop(server);
}

#[test]
fn patterns_long_searches_and_the_others_never_wait_for_each_other() {
    let (_dir, server) = serving(5, |o| Options { max_queue: 1, ..o });
    let mut stream = connect(&server);
    let sleep = |id, ms, long| json!({ "id": id, "op": "sleep", "ms": ms, "long": long });
    write_frame(&mut stream, &sleep(1, 2_000, false)).unwrap();
    write_frame(&mut stream, &sleep(2, 2_000, true)).unwrap();
    while call(&mut stream, json!({ "id": 0, "op": "stats" }))["queueLen"] != 0 {}
    write_frame(&mut stream, &sleep(3, 1, false)).unwrap();
    write_frame(&mut stream, &sleep(4, 1, true)).unwrap();
    // Both of their workers are taken and both queues are full.
    let check = json!({ "id": 5, "op": "regex_check", "patterns": ["draw"] });
    let reply = call(&mut stream, check);
    assert_eq!(
        (&reply["id"], &reply["problems"]),
        (&json!(5), &json!([null]))
    );
    for long in [false, true] {
        assert_eq!(call(&mut stream, sleep(6, 1, long))["busy"], true);
    }
    let mut rest: Vec<i64> = (0..4)
        .map(|_| read_frame(&mut stream).unwrap()["id"].as_i64().unwrap())
        .collect();
    rest.sort_unstable();
    assert_eq!(rest, [1, 2, 3, 4]);
    stop(server);
}

#[test]
fn answers_a_client_that_stopped_sending() {
    let (_dir, server) = serving(6, |o| o);
    let mut stream = connect(&server);
    write_frame(&mut stream, &json!({ "id": 1, "op": "sleep", "ms": 100 })).unwrap();
    write_frame(&mut stream, &json!({ "id": 2, "op": "ping" })).unwrap();
    stream.shutdown(std::net::Shutdown::Write).unwrap();
    let ids: Vec<i64> = (0..2)
        .map(|_| read_frame(&mut stream).unwrap()["id"].as_i64().unwrap())
        .collect();
    assert_eq!(ids, [2, 1]);
    stop(server);
}

fn many_pings(count: i64) -> Vec<u8> {
    let mut requests = Vec::new();
    for id in 0..count {
        write_frame(&mut requests, &json!({ "id": id, "op": "ping" })).unwrap();
    }
    requests
}

// Each client's turn is a few requests long, and mio tells of a client only when it sends more.
#[test]
fn answers_every_request_of_a_client_that_sent_many_and_stopped() {
    let (_dir, server) = serving(15, |o| o);
    let mut stream = connect(&server);
    let count = 1_000;
    stream.write_all(&many_pings(count)).unwrap();
    stream.shutdown(std::net::Shutdown::Write).unwrap();
    for id in 0..count {
        assert_eq!(read_frame(&mut stream).unwrap()["id"], id);
    }
    assert_closed(&mut stream);
    stop(server);
}

#[test]
fn answers_a_client_while_another_never_stops_asking() {
    let (_dir, server) = serving(16, |o| o);
    let mut busy = connect(&server);
    busy.set_write_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let mut replies = busy.try_clone().unwrap();
    let flooding = Arc::new(AtomicBool::new(true));
    let asking = thread::spawn({
        let flooding = flooding.clone();
        move || {
            let requests = many_pings(1_000);
            while flooding.load(Ordering::Relaxed) {
                busy.write_all(&requests).unwrap();
            }
            busy.shutdown(std::net::Shutdown::Write).unwrap();
        }
    });
    let taking = thread::spawn(move || std::io::copy(&mut replies, &mut std::io::sink()));
    thread::sleep(Duration::from_millis(100));
    let mut quiet = connect(&server);
    let started = Instant::now();
    for id in 0..10 {
        write_frame(&mut quiet, &json!({ "id": id, "op": "ping" })).unwrap();
        let answered = read_frame(&mut quiet);
        if answered.is_err() || id == 9 {
            flooding.store(false, Ordering::Relaxed);
        }
        assert_eq!(answered.unwrap()["id"], id);
    }
    assert!(started.elapsed() < Duration::from_secs(5));
    asking.join().unwrap();
    assert!(taking.join().unwrap().unwrap() > 0);
    drop(quiet);
    stop(server);
}

#[test]
fn keeps_up_with_a_client_that_reads_late() {
    let (_dir, server) = serving(8, |o| o);
    let mut stream = connect(&server);
    let n = 30_000;
    let mut writer = stream.try_clone().unwrap();
    let sending = thread::spawn(move || {
        for id in 0..n {
            write_frame(&mut writer, &json!({ "id": id, "op": "ping" })).unwrap();
        }
    });
    thread::sleep(Duration::from_millis(200));
    for id in 0..n {
        let reply = read_frame(&mut stream).unwrap();
        assert_eq!(reply["id"], id, "{reply}");
        assert_eq!(reply["generation"], Generation::named(8).as_str());
    }
    sending.join().unwrap();
    stop(server);
}

#[test]
fn answers_frames_it_held_back_once_the_client_reads() {
    let dir = TempDir::new();
    let snapshot = dir.join("s.bin");
    padded_snapshot(&snapshot, Generation::named(11), 64 << 10);
    let server = start(options(&snapshot, abstract_socket()));
    let mut stream = connect(&server);
    let mut requests = Vec::new();
    for id in 0..40 {
        write_frame(&mut requests, &json!({ "id": id, "op": "meta" })).unwrap();
    }
    stream.write_all(&requests).unwrap();
    thread::sleep(Duration::from_millis(200));
    for id in 0..40 {
        let reply = read_frame(&mut stream).unwrap();
        assert_eq!(reply["id"], id);
        assert_eq!(reply["meta"]["generation"], Generation::named(11).as_str());
    }
    stop(server);
}

#[test]
fn closes_a_connection_that_stops_mid_frame() {
    let (_dir, server) = serving(12, |o| o);
    let (mut stalled, mut idle) = (connect(&server), connect(&server));
    assert!(pings(&mut stalled, 1));
    assert!(pings(&mut idle, 1));
    stalled.write_all(&[9, 0]).unwrap();
    thread::sleep(clients::PARTIAL_FRAME_TIMEOUT * 3);
    let mut byte = [0];
    assert_eq!(stalled.read(&mut byte).unwrap(), 0, "the daemon hung up");
    assert!(pings(&mut idle, 2));
    stop(server);
}

#[test]
fn closes_connections_past_the_most_it_serves() {
    let (_dir, server) = serving(13, |o| o);
    let mut served: Vec<UnixStream> = (0..clients::MAX_CLIENTS)
        .map(|_| {
            let mut stream = connect(&server);
            assert!(pings(&mut stream, 1));
            stream
        })
        .collect();
    assert_closed(&mut connect(&server));
    drop(served.pop());
    let started = Instant::now();
    let mut stream = loop {
        let mut stream = connect(&server);
        if write_frame(&mut stream, &json!({ "id": 1, "op": "ping" })).is_ok()
            && read_frame(&mut stream).is_ok()
        {
            break stream;
        }
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "no room came back"
        );
        thread::sleep(Duration::from_millis(10));
    };
    let reply = call(&mut stream, json!({ "id": 99, "op": "shutdown" }));
    assert_eq!(reply["ok"], true, "{reply}");
    assert!(server.handle.join().unwrap().is_ok());
}

#[test]
fn makes_a_private_socket_file_and_clears_a_stale_one() {
    let dir = TempDir::new();
    let snapshot = dir.join("s.bin");
    empty_snapshot(&snapshot, 5);
    let socket = dir.join("lcb.sock");
    drop(UnixListener::bind(&socket).unwrap());
    assert!(fs::metadata(&socket).unwrap().file_type().is_socket());
    let server = start(options(&snapshot, socket.to_str().unwrap().to_string()));
    let mode = fs::metadata(&socket).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);
    let taken = Address::parse(socket.to_str().unwrap()).bind();
    assert!(taken.is_err());
    stop(server);
    assert!(!socket.exists());
}

#[test]
fn lets_one_of_several_daemons_starting_at_once_have_the_socket() {
    let dir = TempDir::new();
    let socket = dir.join("lcb.sock");
    let address = Address::parse(socket.to_str().unwrap());
    let bound: Vec<_> = thread::scope(|scope| {
        let starting: Vec<_> = (0..8).map(|_| scope.spawn(|| address.bind())).collect();
        starting.into_iter().map(|t| t.join().unwrap()).collect()
    });
    assert_eq!(bound.iter().filter(|b| b.is_ok()).count(), 1);
    let mode = fs::metadata(&socket).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);
    assert_eq!(names_in(dir.path()), ["lcb.sock", "lcb.sock.lock"]);
}

fn socket_path(dir: &TempDir, len: usize, name: &str) -> PathBuf {
    let pad = len
        .checked_sub(dir.path().as_os_str().len() + 2 + name.len())
        .filter(|&pad| pad > 0)
        .expect("the temp folder's path is too long for this test");
    let folder = dir.join("d".repeat(pad));
    fs::create_dir(&folder).unwrap();
    folder.join(name)
}

fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

#[test]
fn serves_on_a_socket_path_of_107_bytes() {
    let dir = TempDir::new();
    let snapshot = dir.join("s.bin");
    empty_snapshot(&snapshot, 5);
    for name in ["search.sock", "s"] {
        let socket = socket_path(&dir, 107, name);
        let server = start(options(&snapshot, socket.to_str().unwrap().to_string()));
        assert_eq!(
            fs::metadata(&socket).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert!(pings(&mut connect(&server), 1));
        stop(server);
        assert_eq!(names_in(socket.parent().unwrap()), [format!("{name}.lock")]);
    }
}

#[test]
fn refuses_a_socket_path_too_long_to_connect_to() {
    let dir = TempDir::new();
    let snapshot = dir.join("s.bin");
    empty_snapshot(&snapshot, 5);
    let socket = socket_path(&dir, 108, "search.sock");
    let started = serve(Options {
        idle_exit: Duration::from_millis(300),
        ..options(&snapshot, socket.to_str().unwrap().to_string())
    });
    let Err(Error(message)) = started else {
        panic!("it served on a socket no client can reach: {started:?}");
    };
    assert!(message.contains("at most 107 bytes"), "{message}");
    let left = names_in(socket.parent().unwrap());
    assert!(left.is_empty(), "{left:?}");
}

fn refuses_to_take(socket: &Path) {
    let dir = TempDir::new();
    let snapshot = dir.join("s.bin");
    empty_snapshot(&snapshot, 5);
    let placed = fs::metadata(socket).unwrap().ino();
    let started = serve(Options {
        idle_exit: Duration::from_millis(300),
        ..options(&snapshot, socket.to_str().unwrap().to_string())
    });
    assert!(
        started.is_err(),
        "a second daemon took the socket: {started:?}"
    );
    assert_eq!(fs::metadata(socket).unwrap().ino(), placed);
}

#[test]
fn keeps_a_listener_at_a_socket_path_too_long_to_connect_to() {
    let dir = TempDir::new();
    let socket = socket_path(&dir, 108, "search.sock");
    let short = dir.join("s");
    let listener = UnixListener::bind(&short).unwrap();
    fs::rename(&short, &socket).unwrap();
    refuses_to_take(&socket);
    assert_eq!(names_in(socket.parent().unwrap()), ["search.sock"]);
    fs::rename(&socket, &short).unwrap();
    let _client = UnixStream::connect(&short).unwrap();
    listener.accept().unwrap();
}

#[test]
fn keeps_a_listener_it_may_not_connect_to() {
    let dir = TempDir::new();
    let socket = dir.join("lcb.sock");
    let listener = UnixListener::bind(&socket).unwrap();
    fs::set_permissions(&socket, fs::Permissions::from_mode(0o000)).unwrap();
    refuses_to_take(&socket);
    fs::set_permissions(&socket, fs::Permissions::from_mode(0o600)).unwrap();
    let _client = UnixStream::connect(&socket).unwrap();
    listener.accept().unwrap();
}

#[test]
fn keeps_a_datagram_socket_at_its_path() {
    let dir = TempDir::new();
    let socket = dir.join("lcb.sock");
    let other = UnixDatagram::bind(&socket).unwrap();
    refuses_to_take(&socket);
    let sender = UnixDatagram::unbound().unwrap();
    sender.send_to(b"x", &socket).unwrap();
    assert_eq!(other.recv(&mut [0; 1]).unwrap(), 1);
}

#[test]
fn refuses_at_once_a_listener_whose_queue_is_full() {
    let dir = TempDir::new();
    let snapshot = dir.join("s.bin");
    empty_snapshot(&snapshot, 5);
    let socket = dir.join("lcb.sock");
    let (placed, started) = with_full_queue(SocketAddr::from_pathname(&socket).unwrap(), || {
        let placed = fs::metadata(&socket).unwrap().ino();
        let started = serve(Options {
            idle_exit: Duration::from_millis(300),
            ..options(&snapshot, socket.to_str().unwrap().to_string())
        });
        (placed, started)
    });
    let Err(Error(message)) = started else {
        panic!("a second daemon took the socket: {started:?}");
    };
    assert!(message.contains("queue is full"), "{message}");
    assert_eq!(fs::metadata(&socket).unwrap().ino(), placed);
    fs::File::open(dir.join("lcb.sock.lock"))
        .unwrap()
        .try_lock()
        .unwrap();
}

#[test]
fn refuses_a_column_of_the_wrong_kind() {
    let (_dir, server) = serving(14, |o| o);
    let mut stream = connect(&server);
    let reply = call(
        &mut stream,
        json!({
            "id": 1,
            "op": "search",
            "today": 20000,
            "hidden": [],
            "leaves": [{ "p": { "op": "faces", "col": "name", "m": { "k": "inc", "s": "a" } } }],
            "tree": { "l": 0, "n": false },
            "copy": false,
            "extrasAll": true,
            "unique": "cards",
            "order": "name",
            "desc": false,
            "unstocked": true,
            "page": 1,
            "pageSize": 10,
        }),
    );
    assert_eq!(reply["ok"], false, "{reply}");
    assert_eq!(reply["error"], "unknown tuple column", "{reply}");
    stop(server);
}

#[test]
fn keeps_an_empty_search_when_did_you_mean_runs_out_of_time() {
    let dir = TempDir::new();
    let snapshot = dir.join("s.bin");
    empty_snapshot(&snapshot, 15);
    let loaded = LoadedSnapshot::open(&snapshot).unwrap();
    let (card, stock) = (loaded.card_view(), loaded.stock());
    let run = |words: Value, clock: Clock| {
        let req = json!({
            "today": 20000,
            "leaves": [{ "p": { "op": "const", "v": 0 } }],
            "tree": { "l": 0, "n": false },
            "unique": "cards",
            "order": "name",
            "page": 1,
            "pageSize": 10,
            "unstocked": true,
            "dym": { "words": words, "folded": "lightnig" },
        });
        let mut q = Q::new(&loaded, &card, &stock, &req, clock)?;
        let mut out = b"{".to_vec();
        search::search(&mut q, &req, &mut out)?;
        out.push(b'}');
        Ok::<Value, Stop>(serde_json::from_slice(&out).unwrap())
    };
    let expired = Clock::new(Duration::ZERO);
    thread::sleep(Duration::from_millis(2));
    let reply = run(json!([0]), expired).unwrap();
    assert_eq!(reply["ok"], true, "{reply}");
    assert_eq!(reply["total"], 0, "{reply}");
    assert_eq!(reply["leftOut"], 0, "{reply}");
    assert_eq!(reply["dym"], Value::Null, "{reply}");
    let malformed = run(json!([5]), Clock::new(Duration::from_secs(60)));
    assert_eq!(
        malformed.err(),
        Some(Stop::Fail("dym word out of range".into()))
    );
}

#[test]
fn same_inode_reload_reuses_snapshot_and_updates_stored_path() {
    let dir = TempDir::new();
    let initial = dir.join("initial.bin");
    let candidate = dir.join("candidate.bin");
    let installed = dir.join("installed.bin");
    let copied = dir.join("copied.bin");
    let (g1, g2, g3) = (
        Generation::named(1),
        Generation::named(2),
        Generation::named(3),
    );
    padded_snapshot(&initial, g1.clone(), 0);
    padded_snapshot(&candidate, g2.clone(), 0);

    let state = State {
        current: ArcSwap::from_pointee(LoadedSnapshot::open(&initial).unwrap()),
        reloading: Mutex::new(initial.clone()),
        served: AtomicU64::new(0),
        started: Instant::now(),
        threads: 1,
        max_queue: 4,
        owner: peer::own_uid(),
        allow_any_user: false,
    };

    let parse = |frame: Vec<u8>| -> Value { serde_json::from_slice(&frame[4..]).unwrap() };

    // Loading a new inode replaces State.current.
    let before = state.current.load_full();
    let r1 = parse(reload(
        &state,
        &json!({ "id": 1, "op": "reload", "path": candidate.to_str().unwrap() }),
    ));
    assert_eq!(r1["ok"], true, "{r1}");
    assert_eq!(r1["generation"], g2.as_str());
    let loaded_candidate = state.current.load_full();
    assert!(!Arc::ptr_eq(&before, &loaded_candidate));

    // Rename candidate -> installed (same dev/ino), then reload installed: fast path reuses Arc.
    fs::rename(&candidate, &installed).unwrap();
    assert!(same_snapshot(&installed, &loaded_candidate));
    let r2 = parse(reload(
        &state,
        &json!({ "id": 2, "op": "reload", "path": installed.to_str().unwrap() }),
    ));
    assert_eq!(r2["ok"], true, "{r2}");
    assert_eq!(r2["generation"], g2.as_str());
    assert!(
        Arc::ptr_eq(&loaded_candidate, &state.current.load_full()),
        "same-inode reload should reuse the already-loaded snapshot"
    );

    // A path-less reload now resolves to `installed` (not the deleted `candidate`).
    let r3 = parse(reload(&state, &json!({ "id": 3, "op": "reload" })));
    assert_eq!(r3["ok"], true, "{r3}");
    assert_eq!(r3["generation"], g2.as_str());
    assert!(Arc::ptr_eq(&loaded_candidate, &state.current.load_full()));

    // A separate copy has a different inode, so same_snapshot is false and reload opens it.
    fs::copy(&installed, &copied).unwrap();
    assert!(!same_snapshot(&copied, &loaded_candidate));
    let r4 = parse(reload(
        &state,
        &json!({ "id": 4, "op": "reload", "path": copied.to_str().unwrap() }),
    ));
    assert_eq!(r4["ok"], true, "{r4}");
    assert_eq!(r4["generation"], g2.as_str());
    assert!(!Arc::ptr_eq(&loaded_candidate, &state.current.load_full()));

    // Replacing `installed` with a new generation takes the full open path.
    padded_snapshot(&installed, g3.clone(), 0);
    let r5 = parse(reload(
        &state,
        &json!({ "id": 5, "op": "reload", "path": installed.to_str().unwrap() }),
    ));
    assert_eq!(r5["ok"], true, "{r5}");
    assert_eq!(r5["generation"], g3.as_str());
}
