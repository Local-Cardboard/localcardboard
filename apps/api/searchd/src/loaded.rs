use std::collections::{BTreeMap, HashMap};
use std::fs::File;
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::sync::{Arc, LazyLock, OnceLock};

use memmap2::Mmap;
use serde_json::Value;

use crate::check::MetaSummary;
use crate::format::{self, Counts, Directory, Generation, Section, Snapshot};
use crate::layout::{
    CardView, META_JSON, STR_LOWERS_TO_ASCII, STR_NOT_ASCII, StockView, TRI_FALSE,
};
use crate::query::arts::Arts;
use crate::query::decimal::ExactNumber;
use crate::query::indexes::{
    CnIndex, FlavorIndex, KeywordIndex, RegexFallback, SetCodeIndex, card_col_in_run_order,
};
use crate::query::mem_index::{self, CostIndex, StatExtIndex, TextExtIndex};
use crate::query::ops::{FACE_COLUMNS, STR_COLUMNS};
use crate::query::runs::{Cards, Lines};
use crate::query::sort::{STATIC_ORDER_LIST, STATIC_ORDERS, SortedOrder};
use crate::query::{ones, set};
use crate::suggest::prefixes::Prefixes;
use crate::{Error, Result, bail, check};

/// The counts that a stock update leaves alone.
fn card_counts(counts: &Counts) -> Counts {
    Counts {
        shops: 0,
        lines: 0,
        ..counts.clone()
    }
}

/// Verified immutable card data and what is worked out from it alone, shared across
/// stock-only reloads. Nothing here may read stock, shops, listings, shop prices or
/// `meta_json`: a stock reload keeps this as it is, so such a field would go on answering
/// from the stock before the reload. Those belong in `LoadedSnapshot`.
pub struct CardPart {
    snapshot: Snapshot,
    version: u32,
    card_end: u64,
    card_counts: Counts,
    card_sections: BTreeMap<String, Section>,
    reusable: bool,
    min_sets: usize,
    pub normal: Option<i32>,
    pub sld: Option<i32>,
    /// The printings a search shows unless it asks for extras.
    pub shown_by_default: Vec<u64>,
    pub arts: Arts,
    pub stat_ext: StatExtIndex,
    pub cost_index: CostIndex,
    pub perm_cost_index: CostIndex,
    pub text_ext: TextExtIndex,
    pub str_marks: [OnceLock<Vec<u64>>; STR_COLUMNS],
    pub face_marks: [OnceLock<Marks>; FACE_COLUMNS],
    pub first_flavors: Vec<i32>,
    pub flavor_index: FlavorIndex,
    pub name_regex_fallback: RegexFallback,
    pub type_regex_fallback: RegexFallback,
    pub keyword_index: KeywordIndex,
    pub set_code_index: SetCodeIndex,
    pub cn_index: CnIndex,
    pub card_num_cols: [Box<[i32]>; 5],
    /// One for each order that reads the card part alone. `order:shopprice` has none.
    pub sort_orders: [SortedOrder; STATIC_ORDERS],
    card_ranges: Box<[(u32, u32)]>,
    str_has_newline: [OnceLock<bool>; STR_COLUMNS],
    oracle_id_index: OracleIdIndex,
    watermarks_index: IntCsrIndex,
    games_index: BitsetIndex,
    rarity_index: BitsetIndex,
    own_set_index: IntCsrIndex,
    artist_index: ArtistIndex,
    oracle_lowers_to_ascii: Option<Vec<u64>>,
    oracle_word_edge_special: Option<Vec<u64>>,
    name_exact_special: Option<Vec<u64>>,
    ntup_exact: Box<[ExactNumber]>,
    pub cards: Cards,
    pub suggest_prefixes: Prefixes,
    /// View of `snapshot`'s map. Only `card_view` may hand it out, for as long as this
    /// `CardPart` is borrowed.
    card: CardView<'static>,
}

struct BuiltCardIndexes {
    cards: Cards,
    arts: Arts,
    sort_orders: [SortedOrder; STATIC_ORDERS],
    card_num_cols: [Box<[i32]>; 5],
    card_ranges: Box<[(u32, u32)]>,
    name_regex_fallback: RegexFallback,
    type_regex_fallback: RegexFallback,
    keyword_index: KeywordIndex,
    set_code_index: SetCodeIndex,
    cn_index: CnIndex,
    oracle_id_index: OracleIdIndex,
    watermarks_index: IntCsrIndex,
    games_index: BitsetIndex,
    rarity_index: BitsetIndex,
    own_set_index: IntCsrIndex,
    artist_index: ArtistIndex,
    oracle_lowers_to_ascii: Option<Vec<u64>>,
    oracle_word_edge_special: Option<Vec<u64>>,
    name_exact_special: Option<Vec<u64>>,
    ntup_exact: Box<[ExactNumber]>,
}

fn build_card_ranges(c: &CardView<'_>) -> Box<[(u32, u32)]> {
    let mut ranges = vec![(0u32, 0u32); c.card_key.len()];
    let mut start = 0usize;
    for run in c.p_card.chunk_by(|a, b| a == b) {
        let end = start + run.len();
        if let Some(range) = ranges.get_mut(run[0] as usize) {
            *range = (start as u32, end as u32);
        }
        start = end;
    }
    ranges.into_boxed_slice()
}

fn build_name_exact_special(c: &CardView<'_>, printings: usize, words: usize) -> Option<Vec<u64>> {
    let mut bits = vec![0u64; words];
    let mut any = false;
    for i in 0..printings {
        if c.p_exact_names[i] < 0 || c.p_flavor_present[i] != TRI_FALSE {
            set(&mut bits, i);
            any = true;
        }
    }
    any.then_some(bits)
}

impl CardPart {
    fn build(snapshot: Snapshot) -> Result<CardPart> {
        let directory = snapshot.directory();
        let card = CardView::load(&snapshot)?;
        let card_end = directory.card_end;
        let mut card_sections = BTreeMap::new();
        let mut straddles = false;
        for (name, section) in &directory.sections {
            if section.offset < card_end {
                if section.offset + section.len > card_end {
                    straddles = true;
                    break;
                }
                card_sections.insert(name.clone(), section.clone());
            }
        }
        let reusable = !straddles
            && card_end.is_multiple_of(format::ALIGN)
            && CardView::NAMES
                .iter()
                .filter(|&&name| CardView::has_section(directory.version, name))
                .all(|&name| card_sections.contains_key(name));
        let min_sets = card
            .p_own_set
            .iter()
            .filter_map(|&s| usize::try_from(s).ok()?.checked_add(1))
            .max()
            .unwrap_or(0);
        let printings = directory.counts.printings as usize;
        let words = directory.counts.words as usize;

        let build_text_delta = || {
            let full_delta = mem_index::build_full_oracle_delta(&card);
            let tilde_oracle = mem_index::build_tilde_meta(&card, card.p_f_oracle, card.p_f_tilde);
            let tilde_full = mem_index::build_tilde_meta(&card, card.p_f_full, card.p_f_tilde_full);
            (full_delta, tilde_oracle, tilde_full)
        };
        let build_flavor_and_prefixes = || {
            let flavor = mem_index::build_flavor_index(&card);
            let suggest_prefixes = Prefixes::of(&card);
            (flavor, suggest_prefixes)
        };
        let build_regex_and_costs = || {
            let first_flavors: Vec<i32> = (0..printings)
                .map(|i| match card.p_f_flavor[i] {
                    t if t < 0 => -1,
                    t => {
                        let t = t as usize;
                        card.tup_items[card.tup_off[t] as usize..card.tup_off[t + 1] as usize]
                            .first()
                            .copied()
                            .unwrap_or(-1)
                    }
                })
                .collect();
            let flavor_index = FlavorIndex::of(&card, &first_flavors);
            let stat_ext = StatExtIndex::of(&card);
            let cost_index = CostIndex::of(&card, card.p_f_cost);
            let perm_cost_index = CostIndex::of(&card, card.p_f_perm_cost);
            (
                first_flavors,
                flavor_index,
                stat_ext,
                cost_index,
                perm_cost_index,
            )
        };
        let build_lookups = || {
            let cards = Cards::of(&card);
            let arts = Arts::of(&card, &cards);
            let sort_orders = STATIC_ORDER_LIST.map(|order| SortedOrder::build(&card, order));
            let card_num_cols = [
                card_col_in_run_order(&card, card.card_prints),
                card_col_in_run_order(&card, card.card_paper_prints),
                card_col_in_run_order(&card, card.card_sets),
                card_col_in_run_order(&card, card.card_paper_sets),
                card_col_in_run_order(&card, card.card_illustrations),
            ];
            BuiltCardIndexes {
                cards,
                arts,
                sort_orders,
                card_num_cols,
                card_ranges: build_card_ranges(&card),
                name_regex_fallback: RegexFallback::for_names(&card),
                type_regex_fallback: RegexFallback::for_types(&card),
                keyword_index: KeywordIndex::of(&card),
                set_code_index: SetCodeIndex::of(&card),
                cn_index: CnIndex::of(&card),
                oracle_id_index: OracleIdIndex::build(&card),
                watermarks_index: IntCsrIndex::from_tuples(&card, card.p_watermarks, words),
                games_index: BitsetIndex::from_tuples(&card, card.p_games, words),
                rarity_index: BitsetIndex::from_col(card.p_rarity, words),
                own_set_index: IntCsrIndex::from_col(card.p_own_set, words),
                artist_index: ArtistIndex::build(&card, words),
                oracle_lowers_to_ascii: build_oracle_special(&card, words, false),
                oracle_word_edge_special: build_oracle_special(&card, words, true),
                name_exact_special: build_name_exact_special(&card, printings, words),
                ntup_exact: card
                    .ntup_items
                    .iter()
                    .map(|&n| ExactNumber::of_f64(n))
                    .collect(),
            }
        };

        let jobs = std::thread::available_parallelism().map_or(1, |n| n.get().min(4));
        let (
            (full_delta, tilde_oracle, tilde_full),
            (flavor, suggest_prefixes),
            (first_flavors, flavor_index, stat_ext, cost_index, perm_cost_index),
            built,
        ) = if jobs <= 1 || printings < 4096 {
            (
                build_text_delta(),
                build_flavor_and_prefixes(),
                build_regex_and_costs(),
                build_lookups(),
            )
        } else if jobs == 2 {
            std::thread::scope(|scope| {
                let right = scope.spawn(|| (build_flavor_and_prefixes(), build_lookups()));
                let delta = build_text_delta();
                let regex_costs = build_regex_and_costs();
                let (flavor_pref, lookups) = right.join().unwrap();
                (delta, flavor_pref, regex_costs, lookups)
            })
        } else if jobs == 3 {
            std::thread::scope(|scope| {
                let flavor_pref = scope.spawn(build_flavor_and_prefixes);
                let rest = scope.spawn(|| (build_regex_and_costs(), build_lookups()));
                let delta = build_text_delta();
                let (regex_costs, lookups) = rest.join().unwrap();
                (delta, flavor_pref.join().unwrap(), regex_costs, lookups)
            })
        } else {
            std::thread::scope(|scope| {
                let flavor_pref = scope.spawn(build_flavor_and_prefixes);
                let regex_costs = scope.spawn(build_regex_and_costs);
                let lookups = scope.spawn(build_lookups);
                let delta = build_text_delta();
                (
                    delta,
                    flavor_pref.join().unwrap(),
                    regex_costs.join().unwrap(),
                    lookups.join().unwrap(),
                )
            })
        };

        let text_ext = TextExtIndex::from_parts(flavor, full_delta, tilde_oracle, tilde_full);
        Ok(CardPart {
            version: directory.version,
            card_end,
            card_counts: card_counts(&directory.counts),
            card_sections,
            reusable,
            min_sets,
            normal: str_id(&card, b"normal"),
            sld: str_id(&card, b"sld"),
            shown_by_default: (card.bits_shown.iter().zip(card.bits_extra))
                .map(|(shown, extra)| shown & !extra)
                .collect(),
            arts: built.arts,
            stat_ext,
            cost_index,
            perm_cost_index,
            text_ext,
            str_marks: Default::default(),
            face_marks: Default::default(),
            first_flavors,
            flavor_index,
            name_regex_fallback: built.name_regex_fallback,
            type_regex_fallback: built.type_regex_fallback,
            keyword_index: built.keyword_index,
            set_code_index: built.set_code_index,
            cn_index: built.cn_index,
            card_num_cols: built.card_num_cols,
            sort_orders: built.sort_orders,
            card_ranges: built.card_ranges,
            str_has_newline: Default::default(),
            oracle_id_index: built.oracle_id_index,
            watermarks_index: built.watermarks_index,
            games_index: built.games_index,
            rarity_index: built.rarity_index,
            own_set_index: built.own_set_index,
            artist_index: built.artist_index,
            oracle_lowers_to_ascii: built.oracle_lowers_to_ascii,
            oracle_word_edge_special: built.oracle_word_edge_special,
            name_exact_special: built.name_exact_special,
            ntup_exact: built.ntup_exact,
            cards: built.cards,
            suggest_prefixes,
            // SAFETY: borrows `snapshot`'s map, which keeps its address when `snapshot` moves
            // and lives as long as this `CardPart`.
            card: unsafe { std::mem::transmute::<CardView<'_>, CardView<'static>>(card) },
            snapshot,
        })
    }

    fn can_reuse(&self, directory: &Directory, file_len: u64) -> bool {
        if !self.reusable
            || directory.version != self.version
            || directory.card_end != self.card_end
            || directory.card_end >= file_len
            || card_counts(&directory.counts) != self.card_counts
        {
            return false;
        }
        let mut matched = 0usize;
        for (name, section) in &directory.sections {
            if section.offset < self.card_end {
                if section.offset + section.len > self.card_end
                    || self.card_sections.get(name) != Some(section)
                {
                    return false;
                }
                matched += 1;
            }
        }
        if matched != self.card_sections.len() {
            return false;
        }
        StockView::NAMES
            .iter()
            .copied()
            .chain(std::iter::once(META_JSON))
            .all(|name| {
                directory
                    .sections
                    .get(name)
                    .is_some_and(|s| s.offset >= self.card_end)
            })
    }

    pub fn card_view(&self) -> CardView<'_> {
        self.card
    }

    pub fn first_flavors(&self) -> &[i32] {
        &self.first_flavors
    }

    pub fn flavor_index(&self) -> &FlavorIndex {
        &self.flavor_index
    }

    pub fn name_regex_fallback(&self) -> &RegexFallback {
        &self.name_regex_fallback
    }

    pub fn type_regex_fallback(&self) -> &RegexFallback {
        &self.type_regex_fallback
    }

    pub fn keyword_index(&self) -> &KeywordIndex {
        &self.keyword_index
    }

    pub fn set_code_index(&self) -> &SetCodeIndex {
        &self.set_code_index
    }

    pub fn cn_index(&self) -> &CnIndex {
        &self.cn_index
    }

    pub fn card_num_col(&self, slot: usize) -> &[i32] {
        &self.card_num_cols[slot]
    }

    /// Where each card's printings start and end, by the card's number. A card with no
    /// printing has an empty range.
    pub fn card_ranges(&self) -> &[(u32, u32)] {
        &self.card_ranges
    }

    pub fn oracle_id_index(&self) -> &OracleIdIndex {
        &self.oracle_id_index
    }

    pub fn watermarks_index(&self) -> &IntCsrIndex {
        &self.watermarks_index
    }

    pub fn games_index(&self) -> &BitsetIndex {
        &self.games_index
    }

    pub fn rarity_index(&self) -> &BitsetIndex {
        &self.rarity_index
    }

    pub fn own_set_index(&self) -> &IntCsrIndex {
        &self.own_set_index
    }

    pub fn artist_index(&self) -> &ArtistIndex {
        &self.artist_index
    }

    /// Whether any text of string column `at` holds a line break. `marks` has a bit for
    /// each of the column's texts.
    pub fn str_has_newline(&self, at: usize, marks: &[u64]) -> bool {
        *self.str_has_newline[at]
            .get_or_init(|| ones(marks).any(|id| text(&self.card, id).contains(&b'\n')))
    }

    pub fn oracle_lowers_to_ascii(&self) -> Option<&[u64]> {
        self.oracle_lowers_to_ascii.as_deref()
    }

    pub fn oracle_word_edge_special(&self) -> Option<&[u64]> {
        self.oracle_word_edge_special.as_deref()
    }

    pub fn name_exact_special(&self) -> Option<&[u64]> {
        self.name_exact_special.as_deref()
    }

    /// Every number of the stat tuples (`ntup_items`), read once for comparing with cents.
    pub fn ntup_exact(&self) -> &[ExactNumber] {
        &self.ntup_exact
    }
}

enum StockBacking {
    /// Stock and metadata slices borrow `card_part.snapshot`'s map.
    InCardMap,
    /// Mapping of only the `[base..file_len]` stock tail from a stock-only reload. Never
    /// maps the replacement file's card part and adds zero anonymous memory.
    Tail { base: u64, map: Mmap },
}

impl StockBacking {
    fn tail_bytes(&self) -> Option<(u64, &[u8])> {
        match self {
            StockBacking::InCardMap => None,
            StockBacking::Tail { base, map } => Some((*base, map)),
        }
    }
}

/// What the daemon serves: a card part, which stock-only reloads share, and the stock and
/// `meta_json` of one file. Everything that reads stock, shops, listings, shop prices or
/// `meta_json` is a field here and is made again on every reload.
pub struct LoadedSnapshot {
    /// The device and inode of the file the stock and `meta_json` come from.
    file_id: (u64, u64),
    directory: Directory,
    file_len: u64,
    pub card_part: Arc<CardPart>,
    stock_backing: StockBacking,
    pub printings: usize,
    pub words: usize,
    pub lines: usize,
    pub line_words: usize,
    pub hidden: Vec<u32>,
    pub lines_by_printing: Lines,
    /// When the build's read of Postgres began, in ms. None for a snapshot without it.
    pub built_at_ms: Option<i64>,
    /// When the stock was last read from Postgres, in ms. None for a snapshot without it.
    pub stock_at_ms: Option<i64>,
    /// View of `stock_backing` (either `card_part`'s map or `stock_backing`'s boxed tail).
    /// Only `stock` may hand it out, for as long as this is borrowed.
    stock: StockView<'static>,
}

pub struct Marks {
    pub tuples: Vec<u64>,
    pub strings: Vec<u64>,
}

fn parse_hidden(hidden_tags: &[Value], card: &CardView<'_>) -> Result<Vec<u32>> {
    let mut hidden = Vec::new();
    for id in hidden_tags {
        let Some(id) = id.as_str().and_then(parse_uuid) else {
            bail!("meta_json's hidden tag {id} isn't a UUID");
        };
        if let Ok(at) = card.tag_id.binary_search(&id) {
            hidden.push(at as u32);
        }
    }
    Ok(hidden)
}

fn file_id_of(file: &File) -> Result<(u64, u64)> {
    let meta = file.metadata()?;
    Ok((meta.dev(), meta.ino()))
}

impl LoadedSnapshot {
    /// Maps and checks a snapshot once, then releases check-only pages from the mapping's
    /// page tables so steady-state RSS faults only pages searches touch.
    pub fn open(path: &Path) -> Result<LoadedSnapshot> {
        let file = File::open(path).map_err(|e| Error(format!("{}: {e}", path.display())))?;
        Self::open_file(&file)
    }

    fn open_file(file: &File) -> Result<LoadedSnapshot> {
        let snapshot = Snapshot::from_file(file)?;
        let meta = check::check_and_parse_meta(&snapshot)?;
        let loaded = Self::from_checked(file_id_of(file)?, snapshot, meta)?;
        // Release check-and-build file mapping PTEs after CardPart::build finishes while
        // keeping the compact pre-built indexes warm in anonymous memory and the file warm
        // in the OS page cache.
        loaded.card_part.snapshot.release_check_pages();
        Ok(loaded)
    }

    /// Opens a replacement snapshot, reusing `previous`'s verified `Arc<CardPart>` when the
    /// new file's card part matches (as after `update-stock`). Only the stock tail is mapped
    /// and checked in that case, leaving `previous`'s card mapping and warm caches intact.
    /// Everything else in the result is made again from the new file's stock.
    pub fn reload(path: &Path, previous: &LoadedSnapshot) -> Result<LoadedSnapshot> {
        let file = File::open(path).map_err(|e| Error(format!("{}: {e}", path.display())))?;
        let file_len = file.metadata()?.len();
        let directory = format::read_directory(&file)?;
        format::check_section_bounds(&directory, file_len)?;
        if previous.card_part.can_reuse(&directory, file_len) {
            return Self::from_reused_card_part(
                &file,
                file_len,
                directory,
                Arc::clone(&previous.card_part),
            );
        }
        Self::open_file(&file)
    }

    fn from_checked(
        file_id: (u64, u64),
        snapshot: Snapshot,
        meta: MetaSummary,
    ) -> Result<LoadedSnapshot> {
        let directory = snapshot.directory().clone();
        let file_len = snapshot.len();
        let counts = &directory.counts;
        let card_part = Arc::new(CardPart::build(snapshot)?);
        let card = card_part.card_view();
        let stock = StockView::load(&card_part.snapshot)?;
        let hidden = parse_hidden(&meta.hidden_tags, &card)?;
        let lines = counts.lines as usize;
        let lines_by_printing = Lines::of(&stock, &card);
        // SAFETY: `stock` borrows `card_part.snapshot`'s map, whose address is stable
        // inside `Arc<CardPart>` and lives as long as this `LoadedSnapshot`.
        let stock = unsafe { std::mem::transmute::<StockView<'_>, StockView<'static>>(stock) };
        Ok(LoadedSnapshot {
            file_id,
            printings: counts.printings as usize,
            words: counts.words as usize,
            lines,
            line_words: lines.div_ceil(64),
            hidden,
            lines_by_printing,
            built_at_ms: meta.built_at_ms,
            stock_at_ms: meta.stock_at_ms,
            directory,
            file_len,
            card_part,
            stock_backing: StockBacking::InCardMap,
            stock,
        })
    }

    fn from_reused_card_part(
        file: &File,
        file_len: u64,
        directory: Directory,
        card_part: Arc<CardPart>,
    ) -> Result<LoadedSnapshot> {
        let file_id = file_id_of(file)?;
        let base = directory.card_end;
        let map = format::map_tail(file, base, file_len)?;
        let stock_backing = StockBacking::Tail { base, map };
        let (_, tail) = stock_backing.tail_bytes().unwrap();
        format::verify_tail_checksums(&directory, base, tail)?;
        let stock = StockView::load_from_tail(&directory, base, tail)?;
        let meta_bytes = format::tail_raw(&directory, base, tail, META_JSON)?;
        let meta = check::check_stock_tail(&directory, &stock, meta_bytes, card_part.min_sets)?;
        let card = card_part.card_view();
        let hidden = parse_hidden(&meta.hidden_tags, &card)?;
        let counts = &directory.counts;
        let lines = counts.lines as usize;
        let lines_by_printing = Lines::of(&stock, &card);
        // SAFETY: `stock` borrows `stock_backing`'s `Mmap`, whose virtual address stays
        // fixed when `stock_backing` moves into `LoadedSnapshot` and lives until
        // `LoadedSnapshot` is dropped.
        let stock = unsafe { std::mem::transmute::<StockView<'_>, StockView<'static>>(stock) };
        Ok(LoadedSnapshot {
            file_id,
            printings: counts.printings as usize,
            words: counts.words as usize,
            lines,
            line_words: lines.div_ceil(64),
            hidden,
            lines_by_printing,
            built_at_ms: meta.built_at_ms,
            stock_at_ms: meta.stock_at_ms,
            directory,
            file_len,
            card_part,
            stock_backing,
            stock,
        })
    }

    pub fn file_id(&self) -> (u64, u64) {
        self.file_id
    }

    pub fn bytes(&self) -> u64 {
        self.file_len
    }

    pub fn generation(&self) -> &Generation {
        &self.directory.generation
    }

    pub fn card_view(&self) -> CardView<'_> {
        self.card_part.card_view()
    }

    pub fn stock(&self) -> StockView<'_> {
        self.stock
    }

    pub fn meta_json(&self) -> Result<&str> {
        let bytes = match self.stock_backing.tail_bytes() {
            Some((base, tail)) => format::tail_raw(&self.directory, base, tail, META_JSON)?,
            None => self.card_part.snapshot.raw(META_JSON)?,
        };
        std::str::from_utf8(bytes).map_err(|e| Error(format!("meta_json: {e}")))
    }

    #[cfg(test)]
    pub(crate) fn shares_card_part_with(&self, other: &LoadedSnapshot) -> bool {
        Arc::ptr_eq(&self.card_part, &other.card_part)
    }
}

/// Maps `card_key` to printing runs for cards with `p_oracle_null == 0`.
pub struct OracleIdIndex {
    by_key: HashMap<[u8; 16], (u32, u32)>,
    multi: Vec<Vec<(u32, u32)>>,
}

impl OracleIdIndex {
    fn build(c: &CardView<'_>) -> OracleIdIndex {
        let mut by_key: HashMap<[u8; 16], (u32, u32)> = HashMap::with_capacity(c.card_key.len());
        let mut multi: Vec<Vec<(u32, u32)>> = Vec::new();
        let mut start = 0usize;
        for run in c.p_card.chunk_by(|a, b| a == b) {
            let end = start + run.len();
            if c.p_oracle_null[start..end].contains(&0) {
                let key = c.card_key[run[0] as usize];
                let span = (start as u32, end as u32);
                match by_key.entry(key) {
                    std::collections::hash_map::Entry::Vacant(v) => {
                        v.insert(span);
                    }
                    std::collections::hash_map::Entry::Occupied(mut o) => {
                        let prev = *o.get();
                        if prev.1 == u32::MAX {
                            multi[prev.0 as usize].push(span);
                        } else {
                            let idx = multi.len() as u32;
                            multi.push(vec![prev, span]);
                            o.insert((idx, u32::MAX));
                        }
                    }
                }
            }
            start = end;
        }
        OracleIdIndex { by_key, multi }
    }

    pub fn ranges(&self, key: &[u8; 16]) -> &[(u32, u32)] {
        match self.by_key.get(key) {
            None => &[],
            Some(&(idx, u32::MAX)) => &self.multi[idx as usize],
            Some(span) => std::slice::from_ref(span),
        }
    }
}

/// Compact CSR inverted index mapping `i32` values to sorted printing indices.
pub struct IntCsrIndex {
    keys: Vec<i32>,
    off: Vec<u32>,
    items: Vec<u32>,
    pub non_null: Vec<u64>,
    pub all_non_null: bool,
}

impl IntCsrIndex {
    fn from_col(col: &[i32], words: usize) -> IntCsrIndex {
        let mut non_null = vec![0u64; words];
        let mut all_non_null = true;
        let mut map: HashMap<i32, Vec<u32>> = HashMap::new();
        for (i, &v) in col.iter().enumerate() {
            if v >= 0 {
                set(&mut non_null, i);
                map.entry(v).or_default().push(i as u32);
            } else {
                all_non_null = false;
            }
        }
        Self::finish(map, non_null, all_non_null)
    }

    fn from_tuples(c: &CardView<'_>, col: &[i32], words: usize) -> IntCsrIndex {
        let mut non_null = vec![0u64; words];
        let mut all_non_null = true;
        let mut map: HashMap<i32, Vec<u32>> = HashMap::new();
        for (i, &t) in col.iter().enumerate() {
            if t >= 0 {
                set(&mut non_null, i);
                let t = t as usize;
                for &id in &c.tup_items[c.tup_off[t] as usize..c.tup_off[t + 1] as usize] {
                    if id >= 0 {
                        let list = map.entry(id).or_default();
                        if list.last() != Some(&(i as u32)) {
                            list.push(i as u32);
                        }
                    }
                }
            } else {
                all_non_null = false;
            }
        }
        Self::finish(map, non_null, all_non_null)
    }

    fn finish(map: HashMap<i32, Vec<u32>>, non_null: Vec<u64>, all_non_null: bool) -> IntCsrIndex {
        let mut entries: Vec<(i32, Vec<u32>)> = map.into_iter().collect();
        entries.sort_unstable_by_key(|&(k, _)| k);
        let total: usize = entries.iter().map(|(_, v)| v.len()).sum();
        let mut keys = Vec::with_capacity(entries.len());
        let mut off = Vec::with_capacity(entries.len() + 1);
        let mut items = Vec::with_capacity(total);
        off.push(0);
        for (k, list) in entries {
            keys.push(k);
            items.extend_from_slice(&list);
            off.push(items.len() as u32);
        }
        IntCsrIndex {
            keys,
            off,
            items,
            non_null,
            all_non_null,
        }
    }

    pub fn get(&self, key: i32) -> &[u32] {
        match self.keys.binary_search(&key) {
            Ok(at) => &self.items[self.off[at] as usize..self.off[at + 1] as usize],
            Err(_) => &[],
        }
    }
}

/// Bitset inverted index for low-cardinality `i32` columns (`games`, `rarity`).
pub struct BitsetIndex {
    entries: Vec<(i32, Vec<u64>)>,
    pub non_null: Vec<u64>,
    pub all_non_null: bool,
}

impl BitsetIndex {
    fn from_col(col: &[i32], words: usize) -> BitsetIndex {
        let mut non_null = vec![0u64; words];
        let mut all_non_null = true;
        let mut map: HashMap<i32, Vec<u64>> = HashMap::new();
        for (i, &v) in col.iter().enumerate() {
            if v >= 0 {
                set(&mut non_null, i);
                let bits = map.entry(v).or_insert_with(|| vec![0u64; words]);
                set(bits, i);
            } else {
                all_non_null = false;
            }
        }
        let mut entries: Vec<(i32, Vec<u64>)> = map.into_iter().collect();
        entries.sort_unstable_by_key(|&(k, _)| k);
        BitsetIndex {
            entries,
            non_null,
            all_non_null,
        }
    }

    fn from_tuples(c: &CardView<'_>, col: &[i32], words: usize) -> BitsetIndex {
        let mut non_null = vec![0u64; words];
        let mut all_non_null = true;
        let mut map: HashMap<i32, Vec<u64>> = HashMap::new();
        for (i, &t) in col.iter().enumerate() {
            if t >= 0 {
                set(&mut non_null, i);
                let t = t as usize;
                for &id in &c.tup_items[c.tup_off[t] as usize..c.tup_off[t + 1] as usize] {
                    if id >= 0 {
                        let bits = map.entry(id).or_insert_with(|| vec![0u64; words]);
                        set(bits, i);
                    }
                }
            } else {
                all_non_null = false;
            }
        }
        let mut entries: Vec<(i32, Vec<u64>)> = map.into_iter().collect();
        entries.sort_unstable_by_key(|&(k, _)| k);
        BitsetIndex {
            entries,
            non_null,
            all_non_null,
        }
    }

    pub fn get(&self, key: i32) -> Option<&[u64]> {
        self.entries
            .binary_search_by_key(&key, |&(k, _)| k)
            .ok()
            .map(|at| self.entries[at].1.as_slice())
    }
}

/// Contiguous NUL-separated index of unique `foldedArtist` strings with printing CSR.
pub struct ArtistIndex {
    pub bytes: Vec<u8>,
    pub off: Vec<u32>,
    pub str_ids: Vec<u32>,
    pub p_off: Vec<u32>,
    pub p_items: Vec<u32>,
    pub non_null: Vec<u64>,
    pub all_non_null: bool,
}

impl ArtistIndex {
    fn build(c: &CardView<'_>, words: usize) -> ArtistIndex {
        let mut non_null = vec![0u64; words];
        let mut all_non_null = true;
        let mut map: HashMap<i32, Vec<u32>> = HashMap::new();
        for (i, &sid) in c.p_folded_artist.iter().enumerate() {
            if sid >= 0 {
                set(&mut non_null, i);
                map.entry(sid).or_default().push(i as u32);
            } else {
                all_non_null = false;
            }
        }
        let mut entries: Vec<(i32, Vec<u32>)> = map.into_iter().collect();
        entries.sort_unstable_by_key(|&(sid, _)| sid);
        let total_p: usize = entries.iter().map(|(_, v)| v.len()).sum();
        let mut str_ids = Vec::with_capacity(entries.len());
        let mut p_off = Vec::with_capacity(entries.len() + 1);
        let mut p_items = Vec::with_capacity(total_p);
        let mut off = Vec::with_capacity(entries.len() + 1);
        let mut bytes = Vec::new();
        p_off.push(0);
        off.push(0);
        for (sid, list) in entries {
            str_ids.push(sid as u32);
            bytes.extend_from_slice(text(c, sid as usize));
            bytes.push(0);
            off.push(bytes.len() as u32);
            p_items.extend_from_slice(&list);
            p_off.push(p_items.len() as u32);
        }
        ArtistIndex {
            bytes,
            off,
            str_ids,
            p_off,
            p_items,
            non_null,
            all_non_null,
        }
    }

    pub fn printings(&self, k: usize) -> &[u32] {
        &self.p_items[self.p_off[k] as usize..self.p_off[k + 1] as usize]
    }
}

/// Builds a bitset of printings whose `p_f_oracle` has any string with `STR_LOWERS_TO_ASCII`
/// (and when `word_edges` is true, also any `_` or non-ASCII `[\p{Alphabetic}\p{Nd}]`).
fn build_oracle_special(c: &CardView<'_>, words: usize, word_edges: bool) -> Option<Vec<u64>> {
    static NON_ASCII_WORD: LazyLock<regex::bytes::Regex> =
        LazyLock::new(|| regex::bytes::Regex::new(r"[\p{Alphabetic}\p{Nd}--[A-Za-z0-9]]").unwrap());
    let n_str = c.str_off.len().saturating_sub(1);
    let mut special_str = vec![0u64; n_str.div_ceil(64)];
    let mut any_str = false;
    let mut seen_tup = vec![0u64; c.tup_off.len().saturating_sub(1).div_ceil(64)];
    let mut special_tup = vec![0u64; seen_tup.len()];
    let mut bits = vec![0u64; words];
    let mut any_p = false;
    for (i, &t) in c.p_f_oracle.iter().enumerate() {
        if t < 0 {
            continue;
        }
        let t = t as usize;
        if (seen_tup[t >> 6] >> (t & 63)) & 1 == 0 {
            set(&mut seen_tup, t);
            let mut tup_hit = false;
            for &id in &c.tup_items[c.tup_off[t] as usize..c.tup_off[t + 1] as usize] {
                if id < 0 {
                    continue;
                }
                let sid = id as usize;
                let flags = c.str_flags[sid];
                let hit = if (special_str[sid >> 6] >> (sid & 63)) & 1 != 0 {
                    true
                } else {
                    let s_hit = (flags & STR_LOWERS_TO_ASCII != 0)
                        || (word_edges
                            && (memchr::memchr(b'_', text(c, sid)).is_some()
                                || (flags & STR_NOT_ASCII != 0
                                    && NON_ASCII_WORD.is_match(text(c, sid)))));
                    if s_hit {
                        set(&mut special_str, sid);
                        any_str = true;
                    }
                    s_hit
                };
                if hit {
                    tup_hit = true;
                    break;
                }
            }
            if tup_hit {
                set(&mut special_tup, t);
            }
        }
        if any_str && (special_tup[t >> 6] >> (t & 63)) & 1 != 0 {
            set(&mut bits, i);
            any_p = true;
        }
    }
    any_p.then_some(bits)
}

pub fn text<'a>(card: &CardView<'a>, id: usize) -> &'a [u8] {
    &card.str_bytes[card.str_off[id] as usize..card.str_off[id + 1] as usize]
}

pub fn str_id(card: &CardView<'_>, bytes: &[u8]) -> Option<i32> {
    pool_find(card.str_off, card.str_bytes, bytes)
}

/// Finds `want` in a sorted string pool, where string k is `bytes[off[k]..off[k + 1]]`.
pub fn pool_find(off: &[u32], bytes: &[u8], want: &[u8]) -> Option<i32> {
    let (mut lo, mut hi) = (0usize, off.len().saturating_sub(1));
    while lo < hi {
        let mid = (lo + hi) / 2;
        match bytes[off[mid] as usize..off[mid + 1] as usize].cmp(want) {
            std::cmp::Ordering::Equal => return i32::try_from(mid).ok(),
            std::cmp::Ordering::Less => lo = mid + 1,
            std::cmp::Ordering::Greater => hi = mid,
        }
    }
    None
}

pub fn parse_uuid(text: &str) -> Option<[u8; 16]> {
    let bytes = text.as_bytes();
    if bytes.len() != 36 {
        return None;
    }
    let mut out = [0u8; 16];
    let mut digits = 0;
    for (at, &c) in bytes.iter().enumerate() {
        if matches!(at, 8 | 13 | 18 | 23) {
            if c != b'-' {
                return None;
            }
            continue;
        }
        let d = (c as char).to_digit(16)? as u8;
        out[digits / 2] |= if digits % 2 == 0 { d << 4 } else { d };
        digits += 1;
    }
    Some(out)
}

#[cfg(kani)]
mod parse_uuid_proofs;

#[cfg(test)]
mod reload_tests;

#[cfg(test)]
impl CardPart {
    /// Each value this works out on first use, with where it lives once made. Every field
    /// is named here, so that a new one doesn't compile until it is put on one side.
    pub(crate) fn lazy_caches(&self) -> Vec<(String, Option<usize>)> {
        fn at<T>(cell: &OnceLock<T>) -> Option<usize> {
            cell.get().map(|made| std::ptr::from_ref(made) as usize)
        }
        let CardPart {
            // Made when the card part is opened.
            snapshot: _,
            version: _,
            card_end: _,
            card_counts: _,
            card_sections: _,
            reusable: _,
            min_sets: _,
            normal: _,
            sld: _,
            shown_by_default: _,
            arts: _,
            stat_ext: _,
            cost_index: _,
            perm_cost_index: _,
            text_ext: _,
            first_flavors: _,
            flavor_index: _,
            name_regex_fallback: _,
            type_regex_fallback: _,
            keyword_index: _,
            set_code_index: _,
            cn_index: _,
            card_num_cols: _,
            sort_orders: _,
            card_ranges: _,
            oracle_id_index: _,
            watermarks_index: _,
            games_index: _,
            rarity_index: _,
            own_set_index: _,
            artist_index: _,
            oracle_lowers_to_ascii: _,
            oracle_word_edge_special: _,
            name_exact_special: _,
            ntup_exact: _,
            cards: _,
            suggest_prefixes: _,
            card: _,
            // Made on first use.
            str_marks,
            face_marks,
            str_has_newline,
        } = self;
        let mut all: Vec<(String, Option<usize>)> = Vec::new();
        let mut many = |name: &str, cells: Vec<Option<usize>>| {
            for (k, cell) in cells.into_iter().enumerate() {
                all.push((format!("{name}[{k}]"), cell));
            }
        };
        many("str_marks", str_marks.iter().map(at).collect());
        many("face_marks", face_marks.iter().map(at).collect());
        many("str_has_newline", str_has_newline.iter().map(at).collect());
        all
    }
}

#[cfg(test)]
mod tests {
    use std::fs::OpenOptions;
    use std::os::unix::fs::FileExt;

    use serde_json::json;

    use super::*;
    use crate::format::Generation;
    use crate::layout::StockSections;
    use crate::stock::index_lines;
    use crate::stock_update;
    use crate::testing::{self, TempDir, blank_sections, empty_sections};

    /// One shop with a listing of the first printing.
    fn one_listing() -> StockSections {
        let mut stock = empty_sections().1;
        stock.shop_id = vec![1];
        stock.shop_listed = vec![1];
        stock.shop_lat = vec![36.0];
        stock.shop_lng = vec![-95.0];
        stock.shop_slug_rank = vec![0];
        stock.shop_slug_off = vec![0; 2];
        stock.shop_name_off = vec![0; 2];
        stock.stock_langs_off = vec![0, 2];
        stock.stock_langs_bytes = b"en".to_vec();
        stock.stock_printing = vec![0];
        stock.stock_shop = vec![0];
        stock.stock_finish = vec![1];
        stock.stock_lang = vec![0];
        stock.stock_price_cents = vec![750];
        index_lines(&mut stock, 1).unwrap();
        stock
    }

    #[test]
    fn rejects_corrupted_stock_tail_and_invalid_meta_on_stock_reload() {
        let dir = TempDir::new();
        let base = dir.join("base.bin");
        let corrupt = dir.join("corrupt.bin");
        let bad_sets = dir.join("bad_sets.bin");
        let bad_gen = dir.join("bad_gen.bin");
        let (mut card, _) = blank_sections(1);
        card.p_own_set = vec![0];
        testing::write(&base, &mut card, &mut one_listing(), &Generation::named(1));
        let directory = Snapshot::open(&base).unwrap().directory().clone();
        let restock = |out: &Path, sets: Value, meta_generation: Generation| {
            let meta = json!({
                "generation": meta_generation,
                "closedKeys": [],
                "sets": { "code": sets },
                "shops": { "slug": ["a"], "arrived": [true] },
            });
            stock_update::write(
                out,
                &mut File::open(&base).unwrap(),
                &directory,
                &one_listing(),
                &serde_json::to_vec(&meta).unwrap(),
                &Generation::named(2),
                &directory.counts,
            )
            .unwrap();
        };
        restock(&corrupt, json!(["lea"]), Generation::named(2));
        restock(&bad_sets, json!([]), Generation::named(2));
        restock(&bad_gen, json!(["lea"]), Generation::named(3));

        let before = LoadedSnapshot::open(&base).unwrap();

        let price_off =
            Snapshot::open(&corrupt).unwrap().directory().sections["stock.price_cents"].offset;
        OpenOptions::new()
            .write(true)
            .open(&corrupt)
            .unwrap()
            .write_all_at(&[0xff], price_off)
            .unwrap();
        let err = LoadedSnapshot::reload(&corrupt, &before).err().unwrap();
        assert!(err.0.contains("stock.price_cents"), "{err}");

        let err = LoadedSnapshot::reload(&bad_sets, &before).err().unwrap();
        assert!(err.0.contains("p.own_set"), "{err}");

        let err = LoadedSnapshot::reload(&bad_gen, &before).err().unwrap();
        assert!(err.0.contains("generation"), "{err}");
    }
}
