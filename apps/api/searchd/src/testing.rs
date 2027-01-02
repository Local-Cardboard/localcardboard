//! Fixtures shared by the unit tests.

use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use serde_json::{Value, json};

use crate::builder::assemble::string_flags;
use crate::builder::index;
use crate::format::{self, Counts, Generation, Snapshot};
use crate::intern::Strings;
use crate::laws::full;
use crate::layout::{
    CardSections, CardView, META_JSON, StockSections, StockView, is_printing_column,
};
use crate::loaded::LoadedSnapshot;
use crate::query::{Clock, Q, ones_below};
use crate::stock::index_lines;
use crate::stock_update;
use crate::suggest::index as suggest_index;

static NEXT: AtomicUsize = AtomicUsize::new(0);

/// Most threads an exhaustive proof uses, to leave room for other worktrees on the machine.
const MAX_PROOF_THREADS: usize = 8;

/// The dollars a `numeric(10,2)` holds, from 0.
pub const WHOLE_DOLLARS: u64 = 100_000_000;

/// Runs `check` over the 100 prices of each dollar, or of about 1,000 dollars spread out
/// unless the run asks for all, on several threads. `check` takes the first dollar, the one
/// to stop before and the step between two, and gives how many prices it checked.
pub fn every_price(check: impl Fn(u64, u64, usize) -> u64 + Sync) {
    let threads = std::thread::available_parallelism()
        .map_or(4, usize::from)
        .min(MAX_PROOF_THREADS) as u64;
    let step = if full() { 1 } else { 99_991 };
    let check = &check;
    let checked: u64 = std::thread::scope(|scope| {
        let parts: Vec<_> = (0..threads)
            .map(|part| {
                let start = WHOLE_DOLLARS * part / threads;
                let end = WHOLE_DOLLARS * (part + 1) / threads;
                scope.spawn(move || check(start, end, step))
            })
            .collect();
        parts.into_iter().map(|part| part.join().unwrap()).sum()
    });
    if full() {
        assert_eq!(checked, WHOLE_DOLLARS * 100);
    } else {
        assert!(checked >= 100_000);
    }
}

/// The names in `folder`, sorted.
pub fn names_in(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(folder)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

/// The request for the printings of a card type, as the site asks for t: with a type
/// Scryfall knows. `words` is the type, or several with a `|` between them.
pub fn type_op(words: &str) -> Value {
    let line = format!(r"(^|\s)({words})(\s|$)");
    let given = format!(r"(^|\n)~ is also an? ([^.\n]*[ ,])?({words})([ ,.\n]|$)");
    json!({
        "op": "typeKnown",
        "line": { "k": "re", "src": line, "icase": true, "minus": false },
        "given": { "k": "re", "src": given, "icase": true, "minus": false },
    })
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
    card.image_code = vec![0; printings];
    for off in [&mut card.p_illus_off, &mut card.row_off] {
        *off = vec![0; printings + 1];
    }
    card.bits_shown = ones_below(printings);
    card.fill_empty(|name| name.starts_with("bits."), printings.div_ceil(64));
    card.card_key = vec![[1; 16]];
    card.fill_empty(|name| name.starts_with("card."), 1);
    (card, stock)
}

/// Gives a card part `cards` cards, with rising keys and ranks and 1 in each count.
pub fn put_cards(card: &mut CardSections, cards: usize) {
    card.card_key = (0..cards as u128).map(u128::to_be_bytes).collect();
    card.card_rank = (0..cards as u32).collect();
    for counts in [
        &mut card.card_prints,
        &mut card.card_paper_prints,
        &mut card.card_sets,
        &mut card.card_paper_sets,
        &mut card.card_illustrations,
    ] {
        *counts = vec![1; cards];
    }
}

/// Gives a stock part shops 1 to `shops` with nothing else in their columns, and one
/// language with no name.
pub fn blank_shops(stock: &mut StockSections, shops: usize) {
    stock.shop_id = (1..=shops as i32).collect();
    stock.fill_empty(
        |name| name.starts_with("shop.") && !name.contains(".bytes"),
        shops,
    );
    stock.shop_slug_off = vec![0; shops + 1];
    stock.shop_name_off = vec![0; shops + 1];
    stock.stock_langs_off = vec![0, 0];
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
    let dir = TempDir::new();
    let path = dir.join("snapshot.bin");
    write(&path, &mut card, &mut stock, &Generation::named(1));
    let loaded = LoadedSnapshot::open(&path).unwrap();
    (dir, loaded)
}

/// A search of `loaded` on day 0 with a minute to answer.
pub fn query<'a>(
    loaded: &'a LoadedSnapshot,
    card: &'a CardView<'a>,
    stock: &'a StockView<'a>,
) -> Q<'a> {
    let clock = Clock::new(Duration::from_secs(60));
    Q::new(loaded, card, stock, &json!({ "today": 0 }), clock).unwrap()
}

/// Works out the indexes of the sections and writes them to `path` as a whole snapshot.
pub fn write(
    path: &Path,
    card: &mut CardSections,
    stock: &mut StockSections,
    generation: &Generation,
) {
    write_version(path, card, stock, generation, false);
}

/// Writes a genuine legacy `LCBNAT07` snapshot (omitting `image.code`).
pub fn write_legacy(
    path: &Path,
    card: &mut CardSections,
    stock: &mut StockSections,
    generation: &Generation,
) {
    write_version(path, card, stock, generation, true);
}

fn write_version(
    path: &Path,
    card: &mut CardSections,
    stock: &mut StockSections,
    generation: &Generation,
    legacy: bool,
) {
    index::fill(card).unwrap();
    index_lines(stock, card.p_sid.len()).unwrap();
    let counts = Counts {
        printings: card.p_sid.len() as u64,
        words: card.bits_shown.len() as u64,
        cards: card.card_key.len() as u64,
        strings: card.str_off.len() as u64 - 1,
        tuples: card.tup_off.len() as u64 - 1,
        number_tuples: card.ntup_off.len() as u64 - 1,
        shops: stock.shop_id.len() as u64,
        lines: stock.stock_printing.len() as u64,
        tags: card.tag_id.len() as u64,
        illustrations: card.illus_print_off.len().saturating_sub(1) as u64,
        ..Counts::default()
    };
    let shops = vec![true; stock.shop_id.len()];
    let sets = card
        .p_own_set
        .iter()
        .copied()
        .max()
        .map_or(0, |m| (m + 1).max(0) as usize);
    let meta = json!({
        "generation": generation,
        "closedKeys": [],
        "shops": { "slug": shops, "arrived": shops },
        "sets": { "code": vec!["s"; sets] },
    });
    format::write_atomically(path, |writer| {
        if legacy {
            card.write_legacy(writer)?;
        } else {
            card.write(writer)?;
        }
        writer.end_card_part()?;
        stock.write(writer)?;
        let meta = serde_json::to_vec(&meta)?;
        writer.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
        Ok((generation.clone(), counts))
    })
    .unwrap();
}

/// Writes `out` as `update-stock` does: the card part of the snapshot at `base`, then `stock`
/// and the metadata with the new shops and generation. The bytes of the card part come from
/// the file at `source`, which the directory of `base` describes rightly or not.
pub fn restock_from(
    base: &Path,
    source: &Path,
    out: &Path,
    stock: &mut StockSections,
    generation: &Generation,
) -> crate::Result<u64> {
    let snapshot = Snapshot::open(base).unwrap();
    let directory = snapshot.directory().clone();
    index_lines(stock, directory.counts.printings as usize).unwrap();
    let mut meta: Value = serde_json::from_slice(snapshot.raw(META_JSON).unwrap()).unwrap();
    let shops = vec![true; stock.shop_id.len()];
    meta["shops"] = json!({ "slug": shops, "arrived": shops });
    meta["generation"] = json!(generation);
    let meta = serde_json::to_vec(&meta).unwrap();
    let mut counts = directory.counts.clone();
    counts.shops = stock.shop_id.len() as u64;
    counts.lines = stock.stock_printing.len() as u64;
    let mut source = File::open(source).unwrap();
    stock_update::write(
        out,
        &mut source,
        &directory,
        stock,
        &meta,
        generation,
        &counts,
    )
}
