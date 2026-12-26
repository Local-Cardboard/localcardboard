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
use crate::query::mem_index::{CostIndex, StatExtIndex, TextExtIndex};
use crate::query::ops::{FACE_COLUMNS, STR_COLUMNS};
use crate::query::runs::{Cards, Lines};
use crate::query::sort::{STATIC_ORDERS, SortedOrder};
use crate::query::{ones, set};
use crate::suggest::prefixes::Prefixes;
use crate::{Error, Result, bail, check};

#[derive(Clone, Copy, PartialEq, Eq)]
struct CardCounts {
    printings: u64,
    words: u64,
    strings: u64,
    tuples: u64,
    number_tuples: u64,
    cards: u64,
    illustrations: u64,
    names: u64,
    tags: u64,
    closed_terms: u64,
    closed_with_nulls: u64,
}

impl CardCounts {
    fn of(counts: &Counts) -> CardCounts {
        CardCounts {
            printings: counts.printings,
            words: counts.words,
            strings: counts.strings,
            tuples: counts.tuples,
            number_tuples: counts.number_tuples,
            cards: counts.cards,
            illustrations: counts.illustrations,
            names: counts.names,
            tags: counts.tags,
            closed_terms: counts.closed_terms,
            closed_with_nulls: counts.closed_with_nulls,
        }
    }
}

/// Verified immutable card data and what is worked out from it alone, shared across
/// stock-only reloads. Nothing here may read stock, shops, listings, shop prices or
/// `meta_json`: a stock reload keeps this as it is, so such a field would go on answering
/// from the stock before the reload. Those belong in `LoadedSnapshot`.
pub struct CardPart {
    snapshot: Snapshot,
    card_end: u64,
    card_counts: CardCounts,
    card_sections: BTreeMap<String, Section>,
    reusable: bool,
    min_sets: usize,
    printings: usize,
    words: usize,
    pub normal: Option<i32>,
    pub sld: Option<i32>,
    /// The printings a search shows unless it asks for extras.
    pub shown_by_default: Vec<u64>,
    pub art_keys: usize,
    pub arts: Arts,
    pub stat_ext: StatExtIndex,
    pub cost_index: CostIndex,
    pub perm_cost_index: CostIndex,
    pub text_ext: TextExtIndex,
    pub str_marks: [OnceLock<Vec<u64>>; STR_COLUMNS],
    pub face_marks: [OnceLock<Marks>; FACE_COLUMNS],
    pub first_flavors: OnceLock<Vec<i32>>,
    pub flavor_index: OnceLock<FlavorIndex>,
    pub name_regex_fallback: OnceLock<RegexFallback>,
    pub type_regex_fallback: OnceLock<RegexFallback>,
    pub keyword_index: OnceLock<KeywordIndex>,
    pub set_code_index: OnceLock<SetCodeIndex>,
    pub cn_index: OnceLock<CnIndex>,
    pub card_num_cols: [OnceLock<Box<[i32]>>; 5],
    /// One for each order that reads the card part alone. `order:shopprice` has none.
    pub sort_orders: [OnceLock<SortedOrder>; STATIC_ORDERS],
    card_ranges: OnceLock<Box<[(u32, u32)]>>,
    str_has_newline: [OnceLock<bool>; STR_COLUMNS],
    oracle_id_index: OnceLock<OracleIdIndex>,
    watermarks_index: OnceLock<IntCsrIndex>,
    games_index: OnceLock<BitsetIndex>,
    rarity_index: OnceLock<BitsetIndex>,
    own_set_index: OnceLock<IntCsrIndex>,
    artist_index: OnceLock<ArtistIndex>,
    oracle_lowers_to_ascii: OnceLock<Option<Vec<u64>>>,
    oracle_word_edge_special: OnceLock<Option<Vec<u64>>>,
    name_exact_special: OnceLock<Option<Vec<u64>>>,
    ntup_exact: OnceLock<Box<[ExactNumber]>>,
    pub cards: Cards,
    pub suggest_prefixes: Prefixes,
    /// View of `snapshot`'s map. Only `card_view` may hand it out, for as long as this
    /// `CardPart` is borrowed.
    card: CardView<'static>,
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
                .all(|&name| card_sections.contains_key(name));
        let min_sets = card
            .p_own_set
            .iter()
            .filter_map(|&s| usize::try_from(s).ok()?.checked_add(1))
            .max()
            .unwrap_or(0);
        let art_keys = card
            .p_art_key
            .iter()
            .filter_map(|&k| usize::try_from(k).ok()?.checked_add(1))
            .max()
            .unwrap_or(0);
        let cards = Cards::of(&card);
        let arts = Arts::of(&card, &cards);
        let stat_ext = StatExtIndex::of(&card);
        let cost_index = CostIndex::of(&card, card.p_f_cost);
        let perm_cost_index = CostIndex::of(&card, card.p_f_perm_cost);
        Ok(CardPart {
            card_end,
            card_counts: CardCounts::of(&directory.counts),
            card_sections,
            reusable,
            min_sets,
            printings: directory.counts.printings as usize,
            words: directory.counts.words as usize,
            normal: str_id(&card, b"normal"),
            sld: str_id(&card, b"sld"),
            shown_by_default: (card.bits_shown.iter().zip(card.bits_extra))
                .map(|(shown, extra)| shown & !extra)
                .collect(),
            art_keys,
            arts,
            stat_ext,
            cost_index,
            perm_cost_index,
            text_ext: TextExtIndex::default(),
            str_marks: Default::default(),
            face_marks: Default::default(),
            first_flavors: OnceLock::new(),
            flavor_index: OnceLock::new(),
            name_regex_fallback: OnceLock::new(),
            type_regex_fallback: OnceLock::new(),
            keyword_index: OnceLock::new(),
            set_code_index: OnceLock::new(),
            cn_index: OnceLock::new(),
            card_num_cols: Default::default(),
            sort_orders: Default::default(),
            card_ranges: OnceLock::new(),
            str_has_newline: Default::default(),
            oracle_id_index: OnceLock::new(),
            watermarks_index: OnceLock::new(),
            games_index: OnceLock::new(),
            rarity_index: OnceLock::new(),
            own_set_index: OnceLock::new(),
            artist_index: OnceLock::new(),
            oracle_lowers_to_ascii: OnceLock::new(),
            oracle_word_edge_special: OnceLock::new(),
            name_exact_special: OnceLock::new(),
            ntup_exact: OnceLock::new(),
            cards,
            suggest_prefixes: Prefixes::of(&card),
            // SAFETY: borrows `snapshot`'s map, which keeps its address when `snapshot` moves
            // and lives as long as this `CardPart`.
            card: unsafe { std::mem::transmute::<CardView<'_>, CardView<'static>>(card) },
            snapshot,
        })
    }

    fn can_reuse(&self, directory: &Directory, file_len: u64) -> bool {
        if !self.reusable
            || directory.card_end != self.card_end
            || directory.card_end >= file_len
            || CardCounts::of(&directory.counts) != self.card_counts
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
        self.first_flavors.get_or_init(|| {
            let c = &self.card;
            (0..self.printings)
                .map(|i| match c.p_f_flavor[i] {
                    t if t < 0 => -1,
                    t => {
                        let t = t as usize;
                        c.tup_items[c.tup_off[t] as usize..c.tup_off[t + 1] as usize]
                            .first()
                            .copied()
                            .unwrap_or(-1)
                    }
                })
                .collect()
        })
    }

    pub fn flavor_index(&self) -> &FlavorIndex {
        self.flavor_index
            .get_or_init(|| FlavorIndex::of(&self.card, self.first_flavors()))
    }

    pub fn name_regex_fallback(&self) -> &RegexFallback {
        self.name_regex_fallback
            .get_or_init(|| RegexFallback::for_names(&self.card))
    }

    pub fn type_regex_fallback(&self) -> &RegexFallback {
        self.type_regex_fallback
            .get_or_init(|| RegexFallback::for_types(&self.card))
    }

    pub fn keyword_index(&self) -> &KeywordIndex {
        self.keyword_index
            .get_or_init(|| KeywordIndex::of(&self.card))
    }

    pub fn set_code_index(&self) -> &SetCodeIndex {
        self.set_code_index
            .get_or_init(|| SetCodeIndex::of(&self.card))
    }

    pub fn cn_index(&self) -> &CnIndex {
        self.cn_index.get_or_init(|| CnIndex::of(&self.card))
    }

    pub fn card_num_col(&self, slot: usize, col: &[i32]) -> &[i32] {
        self.card_num_cols[slot].get_or_init(|| card_col_in_run_order(&self.card, col))
    }

    /// Where each card's printings start and end, by the card's number. A card with no
    /// printing has an empty range.
    pub fn card_ranges(&self) -> &[(u32, u32)] {
        self.card_ranges.get_or_init(|| {
            let c = &self.card;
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
        })
    }

    pub fn oracle_id_index(&self) -> &OracleIdIndex {
        self.oracle_id_index
            .get_or_init(|| OracleIdIndex::build(&self.card))
    }

    pub fn watermarks_index(&self) -> &IntCsrIndex {
        self.watermarks_index.get_or_init(|| {
            IntCsrIndex::from_tuples(&self.card, self.card.p_watermarks, self.words)
        })
    }

    pub fn games_index(&self) -> &BitsetIndex {
        self.games_index
            .get_or_init(|| BitsetIndex::from_tuples(&self.card, self.card.p_games, self.words))
    }

    pub fn rarity_index(&self) -> &BitsetIndex {
        self.rarity_index
            .get_or_init(|| BitsetIndex::from_col(self.card.p_rarity, self.words))
    }

    pub fn own_set_index(&self) -> &IntCsrIndex {
        self.own_set_index
            .get_or_init(|| IntCsrIndex::from_col(self.card.p_own_set, self.words))
    }

    pub fn artist_index(&self) -> &ArtistIndex {
        self.artist_index
            .get_or_init(|| ArtistIndex::build(&self.card, self.words))
    }

    /// Whether any text of string column `at` holds a line break. `marks` has a bit for
    /// each of the column's texts.
    pub fn str_has_newline(&self, at: usize, marks: &[u64]) -> bool {
        *self.str_has_newline[at]
            .get_or_init(|| ones(marks).any(|id| text(&self.card, id).contains(&b'\n')))
    }

    pub fn oracle_lowers_to_ascii(&self) -> Option<&[u64]> {
        self.oracle_lowers_to_ascii
            .get_or_init(|| build_oracle_special(&self.card, self.words, false))
            .as_deref()
    }

    pub fn oracle_word_edge_special(&self) -> Option<&[u64]> {
        self.oracle_word_edge_special
            .get_or_init(|| build_oracle_special(&self.card, self.words, true))
            .as_deref()
    }

    pub fn name_exact_special(&self) -> Option<&[u64]> {
        self.name_exact_special
            .get_or_init(|| {
                let mut bits = vec![0u64; self.words];
                let mut any = false;
                for i in 0..self.printings {
                    if self.card.p_exact_names[i] < 0 || self.card.p_flavor_present[i] != TRI_FALSE
                    {
                        set(&mut bits, i);
                        any = true;
                    }
                }
                any.then_some(bits)
            })
            .as_deref()
    }

    /// Every number of the stat tuples (`ntup_items`), read once for comparing with cents.
    pub fn ntup_exact(&self) -> &[ExactNumber] {
        self.ntup_exact.get_or_init(|| {
            (self.card.ntup_items.iter())
                .map(|&n| ExactNumber::of_f64(n))
                .collect()
        })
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
        snapshot.release_check_pages();
        Self::from_checked(file_id_of(file)?, snapshot, meta)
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
            card_end: _,
            card_counts: _,
            card_sections: _,
            reusable: _,
            min_sets: _,
            printings: _,
            words: _,
            normal: _,
            sld: _,
            shown_by_default: _,
            art_keys: _,
            arts: _,
            stat_ext: _,
            cost_index: _,
            perm_cost_index: _,
            cards: _,
            suggest_prefixes: _,
            card: _,
            // Made on first use.
            text_ext,
            str_marks,
            face_marks,
            first_flavors,
            flavor_index,
            name_regex_fallback,
            type_regex_fallback,
            keyword_index,
            set_code_index,
            cn_index,
            card_num_cols,
            sort_orders,
            card_ranges,
            str_has_newline,
            oracle_id_index,
            watermarks_index,
            games_index,
            rarity_index,
            own_set_index,
            artist_index,
            oracle_lowers_to_ascii,
            oracle_word_edge_special,
            name_exact_special,
            ntup_exact,
        } = self;
        let mut all: Vec<(String, Option<usize>)> = vec![
            ("first_flavors".into(), at(first_flavors)),
            ("flavor_index".into(), at(flavor_index)),
            ("name_regex_fallback".into(), at(name_regex_fallback)),
            ("type_regex_fallback".into(), at(type_regex_fallback)),
            ("keyword_index".into(), at(keyword_index)),
            ("set_code_index".into(), at(set_code_index)),
            ("cn_index".into(), at(cn_index)),
            ("card_ranges".into(), at(card_ranges)),
            ("oracle_id_index".into(), at(oracle_id_index)),
            ("watermarks_index".into(), at(watermarks_index)),
            ("games_index".into(), at(games_index)),
            ("rarity_index".into(), at(rarity_index)),
            ("own_set_index".into(), at(own_set_index)),
            ("artist_index".into(), at(artist_index)),
            ("oracle_lowers_to_ascii".into(), at(oracle_lowers_to_ascii)),
            (
                "oracle_word_edge_special".into(),
                at(oracle_word_edge_special),
            ),
            ("name_exact_special".into(), at(name_exact_special)),
            ("ntup_exact".into(), at(ntup_exact)),
        ];
        let mut many = |name: &str, cells: Vec<Option<usize>>| {
            for (k, cell) in cells.into_iter().enumerate() {
                all.push((format!("{name}[{k}]"), cell));
            }
        };
        many("text_ext", text_ext.lazy_caches().to_vec());
        many("str_marks", str_marks.iter().map(at).collect());
        many("face_marks", face_marks.iter().map(at).collect());
        many("card_num_cols", card_num_cols.iter().map(at).collect());
        many("sort_orders", sort_orders.iter().map(at).collect());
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
    use crate::format::{self, Counts, Generation};
    use crate::stock::index_lines;
    use crate::testing::{TempDir, empty_sections};

    fn write_base(path: &Path, generation: &Generation, price: i64, edhrec: i32, stock_at: i64) {
        let (mut card, mut stock) = empty_sections();
        card.p_sid = vec![[1; 16]];
        card.p_card = vec![0];
        card.p_name_rank = vec![0];
        card.p_own_set = vec![0];
        card.p_edhrec = vec![edhrec];
        card.p_illus_off = vec![0, 0];
        card.row_off = vec![0, 2];
        card.row_json = b"{}".to_vec();
        card.image_off = vec![0, 4];
        card.image_json = b"null".to_vec();
        card.bits_shown = vec![1];
        card.bits_extra = vec![0];
        card.bits_also_a = vec![0];
        card.card_key = vec![[2; 16]];
        card.card_rank = vec![0];
        card.card_prints = vec![1];
        card.card_paper_prints = vec![1];
        card.card_sets = vec![1];
        card.card_paper_sets = vec![1];
        card.card_illustrations = vec![0];
        card.fill_empty(crate::layout::is_printing_column, 1);
        let mut postings = crate::postings::Builder::new(1);
        for index in 0..11 {
            postings.start(index);
            let terms = match index {
                0 => 1,
                1 | 2 => 1 + 32 + crate::layout::COLOUR_MASKS.len(),
                3 => 1 + 64,
                4 => 0,
                5 => 4,
                6 => 36,
                7 => 2,
                _ => 0,
            };
            for _ in 0..terms {
                postings.add(&[]);
            }
        }
        let (first, place, bits, off, items) = postings.finish().unwrap();
        card.terms_first = first;
        card.terms_place = place;
        card.terms_bits = bits;
        card.terms_off = off;
        card.terms_items = items;
        card.stats_off = vec![0; 5];
        card.sug_word_key_off =
            vec![0; crate::suggest::index::buckets(&crate::suggest::index::WORD_KEY_BITS) + 1];
        card.sug_name_key_off =
            vec![0; crate::suggest::index::buckets(&crate::suggest::index::NAME_KEY_BITS) + 1];

        stock.shop_id = vec![1];
        stock.shop_listed = vec![1];
        stock.shop_lat = vec![36.0];
        stock.shop_lng = vec![-95.0];
        stock.shop_slug_rank = vec![0];
        stock.shop_slug_off = vec![0, 1];
        stock.shop_slug_bytes = b"a".to_vec();
        stock.shop_name_off = vec![0, 1];
        stock.shop_name_bytes = b"A".to_vec();
        stock.stock_printing = vec![0];
        stock.stock_shop = vec![0];
        stock.stock_finish = vec![1];
        stock.stock_lang = vec![0];
        stock.stock_price_cents = vec![price];
        stock.stock_langs_off = vec![0, 2];
        stock.stock_langs_bytes = b"en".to_vec();
        index_lines(&mut stock, 1).unwrap();

        let counts = Counts {
            printings: 1,
            words: 1,
            cards: 1,
            shops: 1,
            lines: 1,
            ..Counts::default()
        };
        let meta = serde_json::to_vec(&json!({
            "generation": generation,
            "builtAtMs": 1_000,
            "stockAtMs": stock_at,
            "hiddenTags": [],
            "closedKeys": [],
            "sets": { "code": ["lea"] },
            "shops": { "slug": ["a"], "arrived": [true] },
        }))
        .unwrap();
        format::write_atomically(path, |writer| {
            card.write(writer)?;
            writer.end_card_part()?;
            stock.write(writer)?;
            writer.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
            Ok((generation.clone(), counts))
        })
        .unwrap();
    }

    fn write_stock_copy(
        base: &Path,
        out: &Path,
        generation: &Generation,
        price: i64,
        stock_at: i64,
        sets: Value,
        meta_gen: &Generation,
    ) {
        let mut source = File::open(base).unwrap();
        let dir = format::read_directory(&source).unwrap();
        let mut stock = empty_sections().1;
        stock.shop_id = vec![1];
        stock.shop_listed = vec![1];
        stock.shop_lat = vec![36.0];
        stock.shop_lng = vec![-95.0];
        stock.shop_slug_rank = vec![0];
        stock.shop_slug_off = vec![0, 1];
        stock.shop_slug_bytes = b"a".to_vec();
        stock.shop_name_off = vec![0, 1];
        stock.shop_name_bytes = b"A".to_vec();
        stock.stock_printing = vec![0];
        stock.stock_shop = vec![0];
        stock.stock_finish = vec![1];
        stock.stock_lang = vec![0];
        stock.stock_price_cents = vec![price];
        stock.stock_langs_off = vec![0, 2];
        stock.stock_langs_bytes = b"en".to_vec();
        index_lines(&mut stock, 1).unwrap();
        let mut counts = dir.counts.clone();
        counts.shops = 1;
        counts.lines = 1;
        let meta = serde_json::to_vec(&json!({
            "generation": meta_gen,
            "builtAtMs": 1_000,
            "stockAtMs": stock_at,
            "hiddenTags": [],
            "closedKeys": [],
            "sets": { "code": sets },
            "shops": { "slug": ["a"], "arrived": [true] },
        }))
        .unwrap();
        format::write_atomically(out, |writer| {
            writer.copy_card_part(&mut source, &dir)?;
            stock.write(writer)?;
            writer.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
            Ok((generation.clone(), counts))
        })
        .unwrap();
    }

    #[test]
    fn reuses_card_part_and_caches_on_stock_reload_and_falls_back_on_full_rebuild() {
        let dir = TempDir::new();
        let (base, restocked, rebuilt) = (
            dir.join("base.bin"),
            dir.join("restocked.bin"),
            dir.join("rebuilt.bin"),
        );
        let (gen1, gen2, gen3) = (
            Generation::named(1),
            Generation::named(2),
            Generation::named(3),
        );
        write_base(&base, &gen1, 500, 10, 2_000);
        write_stock_copy(&base, &restocked, &gen2, 750, 9_000, json!(["lea"]), &gen2);
        write_base(&rebuilt, &gen3, 900, 99, 12_000);

        let before = LoadedSnapshot::open(&base).unwrap();
        let _ = before.card_part.first_flavors.get_or_init(|| vec![42]);

        let after = LoadedSnapshot::reload(&restocked, &before).unwrap();
        assert!(after.shares_card_part_with(&before));
        assert_eq!(after.card_part.first_flavors.get(), Some(&vec![42]));
        assert_eq!(after.generation(), &gen2);
        assert_eq!(after.stock_at_ms, Some(9_000));
        assert_eq!(after.stock().stock_price_cents, &[750]);
        assert_eq!(after.bytes(), std::fs::metadata(&restocked).unwrap().len());
        assert!(after.meta_json().unwrap().contains(gen2.as_str()));

        let full = LoadedSnapshot::reload(&rebuilt, &after).unwrap();
        assert!(!full.shares_card_part_with(&after));
        assert!(full.card_part.first_flavors.get().is_none());
        assert_eq!(full.generation(), &gen3);
        assert_eq!(full.card_view().p_edhrec, &[99]);
        assert_eq!(full.stock().stock_price_cents, &[900]);
    }

    #[test]
    fn rejects_corrupted_stock_tail_and_invalid_meta_on_stock_reload() {
        let dir = TempDir::new();
        let base = dir.join("base.bin");
        let corrupt = dir.join("corrupt.bin");
        let bad_sets = dir.join("bad_sets.bin");
        let bad_gen = dir.join("bad_gen.bin");
        let (gen1, gen2, gen3) = (
            Generation::named(1),
            Generation::named(2),
            Generation::named(3),
        );
        write_base(&base, &gen1, 500, 10, 2_000);
        write_stock_copy(&base, &corrupt, &gen2, 750, 9_000, json!(["lea"]), &gen2);
        write_stock_copy(&base, &bad_sets, &gen2, 750, 9_000, json!([]), &gen2);
        write_stock_copy(&base, &bad_gen, &gen2, 750, 9_000, json!(["lea"]), &gen3);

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
