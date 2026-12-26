//! What a starting daemon does at its socket path (#993), and which generations a running
//! one answers for (#901).

use std::collections::BTreeMap;
use std::os::unix::net::UnixDatagram;

use proptest::collection::vec;
use proptest::option;
use proptest::prelude::*;
use proptest::sample::{Index, select};
use proptest::test_runner::Config;

use super::*;
use crate::format::{Counts, Generation};
use crate::layout::META_JSON;
use crate::property_helpers::{Queue, runs, unless_stuck};
use crate::testing::{TempDir, empty_sections};

/// The longest path a Unix socket address holds with the zero that ends it.
const LONGEST: usize = 107;

fn bind(socket: &Path) -> Result<(UnixListener, Option<(u64, u64)>)> {
    Address::parse(socket.to_str().unwrap()).bind()
}

fn names_in(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(folder)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

/// A path `len` bytes long that ends in `name`, in a folder of its own under `dir`. It is
/// longer if it must be to hold them.
fn path_of(dir: &TempDir, len: usize, name: &str) -> PathBuf {
    let taken = dir.path().as_os_str().len() + 2 + name.len();
    let folder = dir.join("d".repeat(len.saturating_sub(taken).max(1)));
    fs::create_dir(&folder).unwrap();
    folder.join(name)
}

proptest! {
    #![proptest_config(runs(300))]

    #[test]
    fn a_client_can_connect_wherever_the_daemon_listens_and_a_refused_path_stays_untouched(
        // The daemon first binds a private path, longer than its own when the name is short.
        len in prop_oneof![3 => 104..=110usize, 1 => 60..=200usize],
        name in prop_oneof![3 => "[a-z]{1,3}", 1 => "[a-zé✓]{1,20}"],
    ) {
        let dir = TempDir::new();
        let socket = path_of(&dir, len, &name);
        let folder = socket.parent().unwrap();
        let len = socket.as_os_str().len();
        let lock = format!("{name}.lock");
        match bind(&socket) {
            Ok((listener, made)) => {
                prop_assert!(len <= LONGEST, "it listens on a path of {} bytes", len);
                let client = UnixStream::connect(&socket);
                prop_assert!(client.is_ok(), "{} bytes: {:?}", len, client);
                listener.accept().unwrap();
                let mode = fs::metadata(&socket).unwrap().permissions().mode() & 0o777;
                prop_assert_eq!(mode, 0o600);
                prop_assert_eq!(names_in(folder), [name, lock.clone()]);
                Address::Path(socket.clone()).remove(made);
                prop_assert_eq!(names_in(folder), [lock]);
            }
            Err(Error(message)) => {
                prop_assert!(len > LONGEST, "a path of {} bytes: {}", len, message);
                prop_assert!(message.contains("at most 107 bytes"), "{}", message);
                prop_assert_eq!(names_in(folder), Vec::<String>::new());
            }
        }
    }
}

/// What stands at the path before the daemon starts.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Found {
    Listener,
    /// The file a daemon leaves when it is killed.
    DeadListener,
    Datagrams,
    DeadDatagrams,
    File,
    Folder,
    LinkToListener,
    LinkToDeadListener,
    LinkToNothing,
}

impl Found {
    const ALL: [Found; 9] = [
        Found::Listener,
        Found::DeadListener,
        Found::Datagrams,
        Found::DeadDatagrams,
        Found::File,
        Found::Folder,
        Found::LinkToListener,
        Found::LinkToDeadListener,
        Found::LinkToNothing,
    ];

    /// Makes it at `path`, and gives the sockets that must stay open.
    fn make(self, path: &Path) -> (Option<UnixListener>, Option<UnixDatagram>) {
        let target = path.with_file_name("target");
        match self {
            Found::Listener => return (Some(UnixListener::bind(path).unwrap()), None),
            Found::DeadListener => drop(UnixListener::bind(path).unwrap()),
            Found::Datagrams => return (None, Some(UnixDatagram::bind(path).unwrap())),
            Found::DeadDatagrams => drop(UnixDatagram::bind(path).unwrap()),
            Found::File => fs::write(path, "kept").unwrap(),
            Found::Folder => fs::create_dir(path).unwrap(),
            Found::LinkToListener | Found::LinkToDeadListener | Found::LinkToNothing => {
                std::os::unix::fs::symlink(&target, path).unwrap();
                let linked = match self {
                    Found::LinkToListener => Found::Listener,
                    Found::LinkToDeadListener => Found::DeadListener,
                    _ => return (None, None),
                };
                return linked.make(&target);
            }
        }
        (None, None)
    }

    fn is_link(self) -> bool {
        use Found::{LinkToDeadListener, LinkToListener, LinkToNothing};
        matches!(self, LinkToListener | LinkToDeadListener | LinkToNothing)
    }
}

// Every kind of file, whether this user may write to it, at a path a client can reach and
// at one that is too long. Only a socket that refuses a connection proves nobody listens.
#[test]
fn a_starting_daemon_replaces_only_a_socket_that_refuses_its_connection() {
    for found in Found::ALL {
        for mode in [0o600, 0o400, 0o200, 0o000] {
            for len in [LONGEST, LONGEST + 1] {
                let case = format!("{found:?} with mode {mode:03o} at {len} bytes");
                let dir = TempDir::new();
                let socket = path_of(&dir, len, "s");
                // A socket can't be made at a path that is too long, only moved there.
                let made_at = match found {
                    Found::Folder => socket.clone(),
                    _ => dir.join("s"),
                };
                let (listener, datagrams) = found.make(&made_at);
                let allow = |path: &Path, mode| match found.is_link() {
                    true => Ok(()),
                    false => fs::set_permissions(path, fs::Permissions::from_mode(mode)),
                };
                allow(&made_at, mode).unwrap();
                fs::rename(&made_at, &socket).unwrap();
                let id = || {
                    let meta = fs::symlink_metadata(&socket).unwrap();
                    (meta.dev(), meta.ino(), meta.permissions().mode())
                };
                let before = id();

                let bound = bind(&socket);

                let dead = matches!(found, Found::DeadListener | Found::DeadDatagrams);
                let writable = mode & 0o200 != 0;
                if dead && writable && len <= LONGEST {
                    let (listener, _) = bound.unwrap_or_else(|e| panic!("{case}: {e}"));
                    UnixStream::connect(&socket).unwrap();
                    listener.accept().unwrap();
                    continue;
                }
                assert!(bound.is_err(), "{case} was replaced");
                assert_eq!(id(), before, "{case} changed");
                allow(&socket, 0o700).unwrap();
                if found == Found::Folder {
                    continue;
                }
                // Whoever was there still hears from its clients.
                let reached = dir.join("reached");
                fs::rename(&socket, &reached).unwrap();
                if let Some(listener) = listener {
                    UnixStream::connect(&reached).unwrap();
                    listener.accept().unwrap();
                }
                if let Some(datagrams) = datagrams {
                    let sender = UnixDatagram::unbound().unwrap();
                    sender.send_to(b"x", &reached).unwrap();
                    assert_eq!(datagrams.recv(&mut [0; 1]).unwrap(), 1);
                }
            }
        }
    }
}

proptest! {
    // A stuck start takes five seconds to notice, so shrink one only a little.
    #![proptest_config(Config { max_shrink_iters: 4, ..runs(200) })]

    #[test]
    fn a_start_beside_a_listener_fails_at_once_and_frees_the_lock_however_full_its_queue(
        backlog in 0..6usize,
        joins in vec(prop::bool::weighted(0.8), 0..12),
    ) {
        let dir = TempDir::new();
        let socket = dir.join("s");
        let mut queue = Queue::at(SocketAddr::from_pathname(&socket).unwrap(), backlog);
        for join in joins {
            queue.step(join);
        }
        let (full, waiting) = (queue.is_full(), queue.waiting);
        let placed = fs::metadata(&socket).unwrap().ino();
        let Some((bound, _queue)) = unless_stuck(queue, |_| {}, || bind(&socket)) else {
            return Err(TestCaseError::fail(format!(
                "the start is stuck behind {waiting} clients, with a backlog of {backlog}"
            )));
        };
        let Err(Error(message)) = bound else {
            return Err(TestCaseError::fail("a second daemon took the socket"));
        };
        let reason = if full { "queue is full" } else { "already answers" };
        prop_assert!(message.contains(reason), "full: {}, {}", full, message);
        prop_assert_eq!(fs::metadata(&socket).unwrap().ino(), placed);
        let lock = fs::File::open(dir.join("s.lock")).unwrap();
        prop_assert!(lock.try_lock().is_ok(), "the lock is still held");
    }
}

/// A daemon's state with an empty snapshot of `generation` loaded.
fn serving(generation: &Generation) -> (TempDir, State) {
    let dir = TempDir::new();
    let path = dir.join("snapshot.bin");
    format::write_atomically(&path, |writer| {
        let (card, stock) = empty_sections();
        card.write(writer)?;
        writer.end_card_part()?;
        stock.write(writer)?;
        let meta = json!({ "generation": generation, "closedKeys": [], "shops": { "slug": [], "arrived": [] } }).to_string();
        writer.put_raw(META_JSON, "json", meta.len() as u64, meta.as_bytes())?;
        Ok((generation.clone(), Counts::default()))
    })
    .unwrap();
    let state = State {
        current: ArcSwap::from_pointee(LoadedSnapshot::open(&path).unwrap()),
        reloading: Mutex::new(path),
        served: AtomicU64::new(0),
        started: Instant::now(),
        threads: 1,
        max_queue: 1,
        owner: 0,
        allow_any_user: false,
    };
    (dir, state)
}

/// The daemon's reply to a request, without the time it took.
fn reply(state: &State, request: &Value) -> Value {
    let frame = handle::work(state, request, Instant::now());
    let mut reply: Value = serde_json::from_slice(&frame[4..]).unwrap();
    reply.as_object_mut().unwrap().remove("us");
    reply
}

fn requests() -> Vec<Value> {
    vec![
        json!({ "op": "tags", "keys": ["removal"] }),
        json!({ "op": "regex_check", "patterns": ["(", "draw"] }),
        json!({ "op": "distances", "lat": 36.154, "lng": -95.9928 }),
        json!({
            "op": "search", "today": 20_000, "leaves": [{ "p": { "op": "const", "v": 1 } }],
            "tree": { "l": 0, "n": false }, "unique": "cards", "order": "name", "page": 1,
            "pageSize": 10, "unstocked": true,
        }),
        json!({
            "op": "suggest", "typedFolded": "sol ring", "typedSpaced": "sol ring",
            "readWords": ["sol", "ring"], "markedWords": [],
        }),
        json!({ "op": "nope" }),
    ]
}

/// One of the names a client could mix up with the loaded one, `right`.
fn near_miss(right: &str, earlier: &Generation, kind: usize, at: Index) -> Value {
    let at = at.index(right.len());
    match kind {
        0 => json!(right.to_uppercase()),
        1 => json!(earlier),
        2 => json!(format!("{right} ")),
        3 => json!(format!(" {right}")),
        4 => json!(right[..at]),
        5 => json!(format!("{}{}", &right[..at], &right[at + 1..])),
        6 => json!(format!("{}g{}", &right[..at], &right[at + 1..])),
        7 => json!(format!("\"{right}\"")),
        8 => json!([right]),
        9 => json!({ "gen": right }),
        _ => json!(BTreeMap::from([(right, true)])),
    }
}

/// A value for `gen` in a request to the snapshot named `right`.
#[derive(Clone, Debug)]
enum Sent {
    Right,
    NearMiss(usize, Index),
    Json(Value),
}

fn sent() -> impl Strategy<Value = Sent> {
    let json = prop_oneof![
        3 => Just(Value::Null),
        1 => any::<bool>().prop_map(Value::from),
        1 => prop_oneof![Just(0), Just(1), any::<i64>()].prop_map(Value::from),
        1 => any::<f64>().prop_map(Value::from),
        1 => "[0-9a-f]{0,64}".prop_map(Value::from),
        1 => select(vec![json!(""), json!([]), json!({})]),
    ];
    prop_oneof![
        2 => Just(Sent::Right),
        4 => (0..11usize, any::<Index>()).prop_map(|(kind, at)| Sent::NearMiss(kind, at)),
        4 => json.prop_map(Sent::Json),
    ]
}

proptest! {
    #![proptest_config(runs(60))]

    // The control requests, such as meta and ping, tell a client which generation is loaded,
    // so they never check it.
    #[test]
    fn answers_only_for_the_loaded_generation_by_its_exact_name_or_for_none(
        sent in vec(option::weighted(0.95, sent()), 20),
    ) {
        // Capitals must change the name, so it needs a letter.
        let right = Generation::try_from(format!("{:0>64}", "7f3a")).unwrap();
        let earlier = Generation::mint().unwrap();
        let (_dir, state) = serving(&right);
        for request in requests() {
            let unnamed = reply(&state, &request);
            prop_assert_eq!(&unnamed["ok"], request["op"] != "nope", "{}", unnamed);
            for sent in &sent {
                let generation = match sent {
                    None => continue,
                    Some(Sent::Right) => json!(right),
                    Some(Sent::NearMiss(kind, at)) => {
                        near_miss(right.as_str(), &earlier, *kind, *at)
                    }
                    Some(Sent::Json(value)) => value.clone(),
                };
                let mut named = request.clone();
                named["gen"] = generation.clone();
                let got = reply(&state, &named);
                if generation.as_str() == Some(right.as_str()) {
                    prop_assert_eq!(&got, &unnamed, "{}", named);
                } else {
                    prop_assert_eq!(&got["ok"], false, "{} gave {}", named, got);
                    prop_assert_eq!(&got["error"], "stale generation", "{}", named);
                }
            }
        }
    }
}
