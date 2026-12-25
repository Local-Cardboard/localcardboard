//! Fixtures shared by the unit tests.

use std::os::fd::AsRawFd;
use std::os::unix::net::{SocketAddr, UnixListener};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use serde_json::json;

use crate::builder::assemble::string_flags;
use crate::builder::index;
use crate::format::{self, Counts, Generation};
use crate::intern::Strings;
use crate::layout::{CardSections, META_JSON, StockSections, is_printing_column};
use crate::loaded::LoadedSnapshot;
use crate::query::ones_below;
use crate::stock::index_lines;
use crate::suggest::index as suggest_index;

static NEXT: AtomicUsize = AtomicUsize::new(0);

/// Default cap for multi-threaded exhaustive proofs so local runs scale across cores without
/// starving other worktrees sharing the machine.
const MAX_PROOF_THREADS: usize = 8;

/// Thread count for multi-threaded exhaustive proofs. Respects `LCB_PROOF_THREADS` when set
/// to a positive integer; otherwise scales with `available_parallelism()` up to
/// `MAX_PROOF_THREADS`.
pub fn proof_threads() -> usize {
    if let Some(threads) = std::env::var("LCB_PROOF_THREADS")
        .ok()
        .and_then(|value| value.parse::<usize>().ok())
        .filter(|&n| n > 0)
    {
        return threads.min(256);
    }
    std::thread::available_parallelism()
        .map(usize::from)
        .unwrap_or(4)
        .clamp(1, MAX_PROOF_THREADS)
}

/// A name no other test in this process uses.
pub fn unique(what: &str) -> String {
    let next = NEXT.fetch_add(1, Ordering::SeqCst);
    format!("lcb-search-test-{}-{what}-{next}", std::process::id())
}

/// A fresh directory under the system temp directory, removed on drop.
pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new() -> TempDir {
        let dir = std::env::temp_dir().join(unique("dir"));
        std::fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }

    pub fn join(&self, name: impl AsRef<Path>) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub fn with_full_queue<T: Send>(address: SocketAddr, op: impl FnOnce() -> T + Send) -> T {
    let listener = UnixListener::bind_addr(&address).unwrap();
    // SAFETY: the listener owns the descriptor while listen(2) shortens its queue.
    assert_eq!(unsafe { libc::listen(listener.as_raw_fd(), 0) }, 0);
    let mut waiting = Vec::new();
    loop {
        match mio::net::UnixStream::connect_addr(&address) {
            Ok(client) => waiting.push(client),
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
            Err(e) => panic!("{e}"),
        }
        assert!(waiting.len() < 8, "the queue didn't fill");
    }

    // On timeout, dropping the listener before the thread joins releases a blocked connect.
    thread::scope(move |scope| {
        let (sent, done) = mpsc::channel();
        scope.spawn(move || sent.send(op()));
        let result = done
            .recv_timeout(Duration::from_secs(10))
            .expect("operation stalled on a full socket queue");

        listener.set_nonblocking(true).unwrap();
        for _ in waiting {
            listener.accept().unwrap();
        }
        let _client = mio::net::UnixStream::connect_addr(&address).unwrap();
        listener.accept().unwrap();
        result
    })
}

/// What a column holds for a row that has nothing there.
pub trait Nothing: Copy {
    const NOTHING: Self;
}

macro_rules! nothing {
    ($($ty:ty = $nothing:expr),*) => {
        $(impl Nothing for $ty {
            const NOTHING: Self = $nothing;
        })*
    };
}

nothing!(
    u8 = 0,
    u16 = 0,
    u32 = 0,
    u64 = 0,
    i32 = -1,
    i64 = -1,
    f64 = f64::NAN,
    [u8; 16] = [0; 16]
);

/// Card and stock sections with no rows: each offsets section holds a single 0.
pub fn empty_sections() -> (CardSections, StockSections) {
    let one = || vec![0u32];
    let mut card = CardSections {
        str_off: one(),
        tup_off: one(),
        ntup_off: one(),
        p_illus_off: one(),
        illus_print_off: one(),
        cn_off: one(),
        row_off: one(),
        image_off: one(),
        tag_name_off: one(),
        tag_child_off: one(),
        tag_card_off: one(),
        tag_illus_off: one(),
        idx_folded_names_off: one(),
        sug_word_off: one(),
        sug_word_key_off: vec![0; suggest_index::buckets(&suggest_index::WORD_KEY_BITS) + 1],
        sug_name_key_off: vec![0; suggest_index::buckets(&suggest_index::NAME_KEY_BITS) + 1],
        sug_run_off: one(),
        ..CardSections::default()
    };
    let mut stock = StockSections {
        shop_slug_off: one(),
        shop_name_off: one(),
        stock_langs_off: one(),
        stock_line_start: one(),
        ..StockSections::default()
    };
    index::fill(&mut card).unwrap();
    index_lines(&mut stock, 0).unwrap();
    (card, stock)
}

/// Sections for `printings` printings of one card that have nothing in any column, and no
/// stock.
pub fn blank_sections(printings: usize) -> (CardSections, StockSections) {
    let (mut card, stock) = empty_sections();
    card.p_sid = (0..printings as u128).map(u128::to_be_bytes).collect();
    card.rank_tail = (0..printings as u32).collect();
    card.fill_empty(is_printing_column, printings);
    for off in [
        &mut card.p_illus_off,
        &mut card.row_off,
        &mut card.image_off,
    ] {
        *off = vec![0; printings + 1];
    }
    card.bits_shown = ones_below(printings);
    card.fill_empty(|name| name.starts_with("bits."), printings.div_ceil(64));
    card.card_key = vec![[1; 16]];
    card.fill_empty(|name| name.starts_with("card."), 1);
    (card, stock)
}

/// Gives a card part its strings, and says which ID each goes by now.
pub fn put_strings(card: &mut CardSections, strings: Strings) -> Vec<u32> {
    let (bytes, off, new_id) = strings.sorted();
    card.str_flags = string_flags(&bytes, &off);
    (card.str_bytes, card.str_off) = (bytes, off);
    new_id
}

/// Works out the indexes of the sections, writes them and opens them.
pub fn open(mut card: CardSections, mut stock: StockSections) -> (TempDir, LoadedSnapshot) {
    index::fill(&mut card).unwrap();
    index_lines(&mut stock, card.p_sid.len()).unwrap();
    let counts = Counts {
        printings: card.p_sid.len() as u64,
        words: card.bits_shown.len() as u64,
        cards: card.card_key.len() as u64,
        strings: card.str_off.len() as u64 - 1,
        tuples: card.tup_off.len() as u64 - 1,
        number_tuples: card.ntup_off.len() as u64 - 1,
        shops: stock.shop_id.len() as u64,
        lines: stock.stock_printing.len() as u64,
        ..Counts::default()
    };
    let shops = vec![true; stock.shop_id.len()];
    let generation = Generation::named(1);
    let meta = json!({
        "generation": generation,
        "closedKeys": [],
        "shops": { "slug": shops, "arrived": shops },
    });
    let dir = TempDir::new();
    let path = dir.join("snapshot.bin");
    format::write_atomically(&path, |writer| {
        card.write(writer)?;
        writer.end_card_part()?;
        stock.write(writer)?;
        let meta = serde_json::to_vec(&meta)?;
        writer.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
        Ok((generation, counts))
    })
    .unwrap();
    let loaded = LoadedSnapshot::open(&path).unwrap();
    (dir, loaded)
}
