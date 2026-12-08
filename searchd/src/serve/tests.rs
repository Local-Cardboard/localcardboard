use std::io::{Read, Write};
use std::os::unix::fs::{FileTypeExt, PermissionsExt};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

use serde_json::{Value, json};

use super::*;
use crate::format::{self, Counts, Generation};
use crate::layout::{CardSections, META_JSON, StockSections};
use crate::protocol::{read_frame, write_frame};
use crate::query::{Clock, Q, Stop, search};

static NEXT: AtomicUsize = AtomicUsize::new(0);

fn unique(what: &str) -> String {
    format!(
        "lcb-search-test-{}-{what}-{}",
        process::id(),
        NEXT.fetch_add(1, Ordering::SeqCst)
    )
}

struct Dir(PathBuf);

impl Dir {
    fn new() -> Dir {
        let dir = std::env::temp_dir().join(unique("dir"));
        fs::create_dir_all(&dir).unwrap();
        Dir(dir)
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn empty_snapshot(path: &Path, n: u64) {
    padded_snapshot(path, Generation::named(n), 0);
}

fn padded_snapshot(path: &Path, generation: Generation, pad: usize) {
    format::write_atomically(path, |writer| {
        let one = vec![0u32];
        let card = CardSections {
            str_off: one.clone(),
            tup_off: one.clone(),
            ntup_off: one.clone(),
            p_illus_off: one.clone(),
            illus_print_off: one.clone(),
            cn_off: one.clone(),
            tag_name_off: one.clone(),
            tag_child_off: one.clone(),
            tag_card_off: one.clone(),
            tag_illus_off: one.clone(),
            name_blob_off: one.clone(),
            idx_folded_names_off: one.clone(),
            idx_spaced_names_off: one.clone(),
            ..CardSections::default()
        };
        card.write(writer)?;
        writer.end_card_part()?;
        let stock = StockSections {
            shop_slug_off: one.clone(),
            shop_name_off: one.clone(),
            stock_langs_off: one.clone(),
            stock_line_start: one.clone(),
            ..StockSections::default()
        };
        stock.write(writer)?;
        let meta = serde_json::to_vec(&json!({
            "generation": generation,
            "hiddenTags": [],
            "closedKeys": [],
            "shops": { "id": [], "slug": [], "name": [], "lat": [], "lng": [], "listed": [] },
            "pad": "x".repeat(pad),
        }))?;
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

fn stop(server: Server) {
    let mut stream = connect(&server);
    let reply = call(&mut stream, json!({ "id": 99, "op": "shutdown" }));
    assert_eq!(reply["ok"], true, "{reply}");
    assert!(server.handle.join().unwrap().is_ok());
}

#[test]
fn answers_meta_ping_stats_and_searches() {
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    empty_snapshot(&snapshot, 7);
    let server = start(Options {
        threads: 2,
        ..options(&snapshot, abstract_socket())
    });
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

fn ping(stream: &mut UnixStream) -> Value {
    call(stream, json!({ "id": 1, "op": "ping" }))["generation"].clone()
}

#[test]
fn reloads_and_stops_for_its_owner() {
    let dir = Dir::new();
    let (first, second) = (dir.0.join("a.bin"), dir.0.join("b.bin"));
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
        json!({ "id": 4, "op": "reload", "path": dir.0.join("none.bin").to_str().unwrap() }),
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
    let dir = Dir::new();
    let (first, second) = (dir.0.join("a.bin"), dir.0.join("b.bin"));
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
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    let old = Generation::mint().unwrap();
    padded_snapshot(&snapshot, old.clone(), 0);
    let server = start(options(&snapshot, abstract_socket()));
    let mut stream = connect(&server);
    let damaged = dir.0.join("damaged.bin");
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
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    empty_snapshot(&snapshot, 3);
    let server = start(Options {
        owner: Some(peer::own_uid().wrapping_add(1)),
        idle_exit: Duration::from_millis(1000),
        ..options(&snapshot, abstract_socket())
    });
    assert_closed(&mut connect(&server));
    assert!(server.handle.join().unwrap().is_ok());
}

#[test]
fn lets_other_users_search_but_not_reload_or_stop_when_allowed() {
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    empty_snapshot(&snapshot, 3);
    let server = start(Options {
        owner: Some(peer::own_uid().wrapping_add(1)),
        allow_any_user: true,
        idle_exit: Duration::from_millis(300),
        ..options(&snapshot, abstract_socket())
    });
    let mut stream = connect(&server);
    for op in ["reload", "shutdown"] {
        let reply = call(&mut stream, json!({ "id": 1, "op": op }));
        assert_eq!(
            reply,
            json!({ "id": 1, "ok": false, "error": "forbidden", "us": reply["us"] })
        );
    }
    assert_eq!(
        call(&mut stream, json!({ "id": 2, "op": "ping" }))["ok"],
        true
    );
    let tags = call(&mut stream, json!({ "id": 3, "op": "tags", "keys": ["x"] }));
    assert_eq!(tags["counts"], json!([[0, 0]]), "{tags}");
    drop(stream);
    assert!(server.handle.join().unwrap().is_ok());
}

#[test]
fn answers_a_request_that_panics_and_goes_on() {
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    empty_snapshot(&snapshot, 9);
    let server = start(options(&snapshot, abstract_socket()));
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
fn keeps_a_request_to_its_time_limit() {
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    empty_snapshot(&snapshot, 10);
    let server = start(options(&snapshot, abstract_socket()));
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
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    empty_snapshot(&snapshot, 4);
    let server = start(Options {
        max_queue: 1,
        ..options(&snapshot, abstract_socket())
    });
    let mut stream = connect(&server);
    for id in 1..=3 {
        write_frame(&mut stream, &json!({ "id": id, "op": "sleep", "ms": 300 })).unwrap();
    }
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
fn answers_a_client_that_stopped_sending() {
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    empty_snapshot(&snapshot, 6);
    let server = start(options(&snapshot, abstract_socket()));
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

#[test]
fn keeps_up_with_a_client_that_reads_late() {
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    empty_snapshot(&snapshot, 8);
    let server = start(options(&snapshot, abstract_socket()));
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
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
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
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    empty_snapshot(&snapshot, 12);
    let server = start(options(&snapshot, abstract_socket()));
    let (mut stalled, mut idle) = (connect(&server), connect(&server));
    assert_eq!(
        call(&mut stalled, json!({ "id": 1, "op": "ping" }))["ok"],
        true
    );
    assert_eq!(
        call(&mut idle, json!({ "id": 1, "op": "ping" }))["ok"],
        true
    );
    stalled.write_all(&[9, 0]).unwrap();
    thread::sleep(clients::PARTIAL_FRAME_TIMEOUT * 3);
    let mut byte = [0];
    assert_eq!(stalled.read(&mut byte).unwrap(), 0, "the daemon hung up");
    assert_eq!(
        call(&mut idle, json!({ "id": 2, "op": "ping" }))["ok"],
        true
    );
    stop(server);
}

#[test]
fn closes_connections_past_the_most_it_serves() {
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    empty_snapshot(&snapshot, 13);
    let server = start(options(&snapshot, abstract_socket()));
    let mut served: Vec<UnixStream> = (0..clients::MAX_CLIENTS)
        .map(|_| {
            let mut stream = connect(&server);
            assert_eq!(
                call(&mut stream, json!({ "id": 1, "op": "ping" }))["ok"],
                true
            );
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
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    empty_snapshot(&snapshot, 5);
    let socket = dir.0.join("lcb.sock");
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
    let dir = Dir::new();
    let socket = dir.0.join("lcb.sock");
    let address = Address::parse(socket.to_str().unwrap());
    let bound: Vec<_> = thread::scope(|scope| {
        let starting: Vec<_> = (0..8).map(|_| scope.spawn(|| address.bind())).collect();
        starting.into_iter().map(|t| t.join().unwrap()).collect()
    });
    assert_eq!(bound.iter().filter(|b| b.is_ok()).count(), 1);
    let mode = fs::metadata(&socket).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);
    let mut left: Vec<String> = fs::read_dir(&dir.0)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    left.sort();
    assert_eq!(left, ["lcb.sock", "lcb.sock.lock"]);
}

#[test]
fn binds_a_long_socket_path_near_the_sun_path_limit() {
    let dir = Dir::new();
    let pad = 88usize.saturating_sub(dir.0.to_str().unwrap().len() + 1);
    let nested = dir.0.join("a".repeat(pad.max(1)));
    fs::create_dir_all(&nested).unwrap();
    let socket = nested.join("search.sock");
    let path = socket.to_str().unwrap();
    assert!(path.len() >= 99 && path.len() <= 105, "len={}", path.len());
    let address = Address::parse(path);
    let (_listener, made) = address.bind().unwrap();
    assert_eq!(
        fs::metadata(&socket).unwrap().permissions().mode() & 0o777,
        0o600
    );
    address.remove(made);
    assert!(!socket.exists());
}

#[test]
fn refuses_a_column_of_the_wrong_kind() {
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    empty_snapshot(&snapshot, 14);
    let server = start(options(&snapshot, abstract_socket()));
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
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    empty_snapshot(&snapshot, 15);
    let loaded = LoadedSnapshot::open(&snapshot).unwrap();
    let (card, stock) = (loaded.cards().unwrap(), loaded.stock().unwrap());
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
