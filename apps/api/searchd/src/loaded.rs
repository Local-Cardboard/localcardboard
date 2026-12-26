use std::collections::HashMap;
use std::fs::File;
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::sync::{LazyLock, OnceLock};

use serde_json::Value;

use crate::format::{Generation, Snapshot};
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

pub struct LoadedSnapshot {
    file_id: (u64, u64),
    snapshot: Snapshot,
    pub printings: usize,
    pub words: usize,
    pub lines: usize,
    pub line_words: usize,
    pub normal: Option<i32>,
    pub sld: Option<i32>,
    pub hidden: Vec<u32>,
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
    pub sort_orders: [OnceLock<SortedOrder>; STATIC_ORDERS],
    // The next twelve are built from the card part alone, never from stock.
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
    pub lines_by_printing: Lines,
    pub suggest_prefixes: Prefixes,
    /// When the build's read of Postgres began, in ms. None for a snapshot without it.
    pub built_at_ms: Option<i64>,
    /// When the stock was last read from Postgres, in ms. None for a snapshot without it.
    pub stock_at_ms: Option<i64>,
    /// Views of `snapshot`'s map. Only `card_view` and `stock` may hand them out, for as
    /// long as this is borrowed.
    card: CardView<'static>,
    stock: StockView<'static>,
}

pub struct Marks {
    pub tuples: Vec<u64>,
    pub strings: Vec<u64>,
}

impl LoadedSnapshot {
    /// Maps and checks a snapshot. The check reads every byte on a temporary mapping so
    /// the long-lived mapping faults only pages searches touch. Both map the same open
    /// file descriptor, so a rename over the path cannot swap in an unchecked inode.
    pub fn open(path: &Path) -> Result<LoadedSnapshot> {
        let file = File::open(path).map_err(|e| Error(format!("{}: {e}", path.display())))?;
        check::check(&Snapshot::from_file(&file)?)?;
        let meta_fs = file.metadata()?;
        let file_id = (meta_fs.dev(), meta_fs.ino());
        let snapshot = Snapshot::from_file(&file)?;
        let directory = snapshot.directory();
        let counts = &directory.counts;
        let card = CardView::load(&snapshot)?;
        let stock = StockView::load(&snapshot)?;
        let meta: Value = serde_json::from_slice(snapshot.raw(META_JSON)?)?;
        let mut hidden = Vec::new();
        for id in meta["hiddenTags"].as_array().into_iter().flatten() {
            let Some(id) = id.as_str().and_then(parse_uuid) else {
                bail!("meta_json's hidden tag {id} isn't a UUID");
            };
            if let Ok(at) = card.tag_id.binary_search(&id) {
                hidden.push(at as u32);
            }
        }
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
        let lines = counts.lines as usize;
        Ok(LoadedSnapshot {
            file_id,
            printings: counts.printings as usize,
            words: counts.words as usize,
            lines,
            line_words: lines.div_ceil(64),
            normal: str_id(&card, b"normal"),
            sld: str_id(&card, b"sld"),
            hidden,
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
            lines_by_printing: Lines::of(&stock, &card),
            suggest_prefixes: Prefixes::of(&card),
            built_at_ms: meta["builtAtMs"].as_i64(),
            stock_at_ms: meta["stockAtMs"].as_i64(),
            // SAFETY: both borrow the map, which keeps its address when `snapshot` moves and
            // lives as long as the `LoadedSnapshot` that holds it with them.
            card: unsafe { std::mem::transmute::<CardView<'_>, CardView<'static>>(card) },
            stock: unsafe { std::mem::transmute::<StockView<'_>, StockView<'static>>(stock) },
            snapshot,
        })
    }

    pub fn file_id(&self) -> (u64, u64) {
        self.file_id
    }

    pub fn bytes(&self) -> u64 {
        self.snapshot.len()
    }

    pub fn generation(&self) -> &Generation {
        &self.snapshot.directory().generation
    }

    pub fn card_view(&self) -> CardView<'_> {
        self.card
    }

    pub fn stock(&self) -> StockView<'_> {
        self.stock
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

    pub fn meta_json(&self) -> Result<&str> {
        std::str::from_utf8(self.snapshot.raw(META_JSON)?)
            .map_err(|e| Error(format!("meta_json: {e}")))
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
