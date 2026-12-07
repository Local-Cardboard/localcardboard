//! The server end to end, in process, over a snapshot with no cards: the meta RPC,
//! reload, shutdown, who may do them, a full queue, and socket files.

use std::os::unix::fs::{FileTypeExt, PermissionsExt};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

use serde_json::{Value, json};

use super::*;
use crate::format::{self, Counts};
use crate::layout::{CardSections, META_JSON, StockSections};
use crate::protocol::{read_frame, write_frame};

static NEXT: AtomicUsize = AtomicUsize::new(0);

fn unique(what: &str) -> String {
    format!(
        "lcb-search-test-{}-{what}-{}",
        process::id(),
        NEXT.fetch_add(1, Ordering::SeqCst)
    )
}

/// A directory of its own, removed when dropped.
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

/// Writes a snapshot with no cards, shops or stock.
fn empty_snapshot(path: &Path, generation: u64) {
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

fn start(
    snapshot: &Path,
    socket: String,
    threads: usize,
    max_queue: usize,
    owner: Option<u32>,
    idle: u64,
) -> Server {
    let options = Options {
        snapshot: snapshot.to_path_buf(),
        socket: socket.clone(),
        threads,
        max_queue,
        idle_exit: Duration::from_millis(idle),
        owner,
    };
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
    let server = start(&snapshot, format!("@{}", unique("sock")), 2, 4, None, 0);
    let mut stream = connect(&server);
    let meta = call(&mut stream, json!({ "id": 1, "op": "meta" }));
    assert_eq!(meta["ok"], true, "{meta}");
    assert_eq!(meta["id"], 1);
    assert_eq!(meta["generation"], "7");
    assert_eq!(meta["meta"]["generation"], 7);
    assert_eq!(meta["meta"]["closedKeys"], json!([]));
    let ping = call(&mut stream, json!({ "id": 2, "op": "ping" }));
    assert_eq!(ping["generation"], "7");
    let stats = call(&mut stream, json!({ "id": 3, "op": "stats" }));
    assert_eq!(stats["threads"], 2);
    assert_eq!(stats["maxQueue"], 4);
    assert_eq!(stats["pid"], process::id());
    let search = call(
        &mut stream,
        json!({
            "id": 4, "op": "search", "gen": "7", "today": 20_000,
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

#[test]
fn reloads_and_stops_for_its_owner() {
    let dir = Dir::new();
    let (first, second) = (dir.0.join("a.bin"), dir.0.join("b.bin"));
    empty_snapshot(&first, 1);
    empty_snapshot(&second, 2);
    let server = start(&first, format!("@{}", unique("sock")), 1, 4, None, 0);
    let mut stream = connect(&server);
    let reply = call(
        &mut stream,
        json!({ "id": 1, "op": "reload", "path": second.to_str().unwrap() }),
    );
    assert_eq!(reply["ok"], true, "{reply}");
    assert_eq!(reply["generation"], "2");
    assert_eq!(
        call(&mut stream, json!({ "id": 2, "op": "ping" }))["generation"],
        "2"
    );
    let stale = call(
        &mut stream,
        json!({ "id": 3, "op": "tags", "gen": "1", "keys": [] }),
    );
    assert_eq!(stale["error"], "stale generation");
    let bad = call(
        &mut stream,
        json!({ "id": 4, "op": "reload", "path": dir.0.join("none.bin").to_str().unwrap() }),
    );
    assert_eq!(bad["ok"], false);
    assert_eq!(
        call(&mut stream, json!({ "id": 5, "op": "ping" }))["generation"],
        "2"
    );
    // update-stock's reload: through the protocol helper, path and all
    let reloaded = crate::protocol::reload(Path::new(&server.socket), &first).unwrap();
    assert_eq!(reloaded["generation"], "1");
    stop(server);
}

#[test]
fn refuses_reload_and_shutdown_to_other_users() {
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    empty_snapshot(&snapshot, 3);
    let stranger = Some(peer::own_uid().unwrap().wrapping_add(1));
    let server = start(
        &snapshot,
        format!("@{}", unique("sock")),
        1,
        4,
        stranger,
        300,
    );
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
    // it stops by itself once idle with no connection
    drop(stream);
    assert!(server.handle.join().unwrap().is_ok());
}

#[test]
fn says_busy_when_the_queue_is_full() {
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    empty_snapshot(&snapshot, 4);
    let server = start(&snapshot, format!("@{}", unique("sock")), 1, 1, None, 0);
    let mut stream = connect(&server);
    for id in 1..=3 {
        write_frame(&mut stream, &json!({ "id": id, "op": "sleep", "ms": 300 })).unwrap();
    }
    // one runs, one waits, the third finds the queue full and hears so at once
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
    let server = start(&snapshot, format!("@{}", unique("sock")), 1, 4, None, 0);
    let mut stream = connect(&server);
    write_frame(&mut stream, &json!({ "id": 1, "op": "sleep", "ms": 100 })).unwrap();
    write_frame(&mut stream, &json!({ "id": 2, "op": "ping" })).unwrap();
    stream.shutdown(std::net::Shutdown::Write).unwrap();
    // both are answered, the sleep once its worker is done, before the daemon hangs up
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
    let server = start(&snapshot, format!("@{}", unique("sock")), 1, 4, None, 0);
    let mut stream = connect(&server);
    // enough pings that their replies pass the backlog: the daemon stops reading this
    // client until it reads, then goes on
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
        assert_eq!(reply["generation"], "8");
    }
    sending.join().unwrap();
    stop(server);
}

#[test]
fn makes_a_private_socket_file_and_clears_a_stale_one() {
    let dir = Dir::new();
    let snapshot = dir.0.join("s.bin");
    empty_snapshot(&snapshot, 5);
    let socket = dir.0.join("lcb.sock");
    drop(UnixListener::bind(&socket).unwrap());
    assert!(fs::metadata(&socket).unwrap().file_type().is_socket());
    let server = start(
        &snapshot,
        socket.to_str().unwrap().to_string(),
        1,
        4,
        None,
        0,
    );
    let mode = fs::metadata(&socket).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);
    // a second daemon on the same socket is refused while the first answers
    let taken = Address::parse(socket.to_str().unwrap()).bind();
    assert!(taken.is_err());
    stop(server);
    assert!(!socket.exists());
}
