use std::collections::HashMap;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, OnceLock};

use memchr::memmem;
use serde_json::Value;

use crate::format::{Generation, Snapshot};
use crate::intern::pool;
use crate::layout::{
    CardView, META_JSON, STR_LOWERS_TO_ASCII, STR_NOT_ASCII, StockView, TRI_FALSE,
};
use crate::query::ops::{FACE_COLUMNS, STR_COLUMNS, colour_bit};
use crate::query::runs::{Cards, Lines};
use crate::query::set;
use crate::query::texts::{Texts, Trigrams};
use crate::regex_engine::lower;
use crate::suggest::prefixes::Prefixes;
use crate::{Error, Result, bail, check, trigram};

pub struct LoadedSnapshot {
    pub path: PathBuf,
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
    pub str_marks: [OnceLock<Vec<u64>>; STR_COLUMNS],
    pub face_marks: [OnceLock<Marks>; FACE_COLUMNS],
    pub first_flavors: OnceLock<Vec<i32>>,
    oracle_id_index: OnceLock<OracleIdIndex>,
    watermarks_index: OnceLock<IntCsrIndex>,
    games_index: OnceLock<BitsetIndex>,
    rarity_index: OnceLock<BitsetIndex>,
    set_code_index: OnceLock<IntCsrIndex>,
    own_set_index: OnceLock<IntCsrIndex>,
    artist_index: OnceLock<ArtistIndex>,
    devotion_index: OnceLock<DevotionIndex>,
    flavor_index: OnceLock<FlavorIndex>,
    oracle_lowers_to_ascii: OnceLock<Option<Vec<u64>>>,
    oracle_word_edge_special: OnceLock<Option<Vec<u64>>>,
    name_non_null: OnceLock<Option<Vec<u64>>>,
    name_exact_special: OnceLock<Option<Vec<u64>>>,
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
        let lines = counts.lines as usize;
        Ok(LoadedSnapshot {
            path: path.to_path_buf(),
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
            str_marks: Default::default(),
            face_marks: Default::default(),
            first_flavors: OnceLock::new(),
            oracle_id_index: OnceLock::new(),
            watermarks_index: OnceLock::new(),
            games_index: OnceLock::new(),
            rarity_index: OnceLock::new(),
            set_code_index: OnceLock::new(),
            own_set_index: OnceLock::new(),
            artist_index: OnceLock::new(),
            devotion_index: OnceLock::new(),
            flavor_index: OnceLock::new(),
            oracle_lowers_to_ascii: OnceLock::new(),
            oracle_word_edge_special: OnceLock::new(),
            name_non_null: OnceLock::new(),
            name_exact_special: OnceLock::new(),
            cards: Cards::of(&card),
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

    pub fn meta_json(&self) -> Result<&str> {
        std::str::from_utf8(self.snapshot.raw(META_JSON)?)
            .map_err(|e| Error(format!("meta_json: {e}")))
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

    pub fn set_code_index(&self) -> &IntCsrIndex {
        self.set_code_index
            .get_or_init(|| IntCsrIndex::from_col(self.card.p_set_code, self.words))
    }

    pub fn own_set_index(&self) -> &IntCsrIndex {
        self.own_set_index
            .get_or_init(|| IntCsrIndex::from_col(self.card.p_own_set, self.words))
    }

    pub fn artist_index(&self) -> &ArtistIndex {
        self.artist_index
            .get_or_init(|| ArtistIndex::build(&self.card, self.words))
    }

    pub fn devotion_index(&self) -> &DevotionIndex {
        self.devotion_index
            .get_or_init(|| DevotionIndex::build(&self.card))
    }

    pub fn flavor_index_ready(&self) -> bool {
        self.flavor_index.get().is_some()
    }

    pub fn flavor_index(&self) -> &FlavorIndex {
        self.flavor_index.get_or_init(|| {
            let firsts = self.first_flavors.get_or_init(|| first_flavors(&self.card));
            FlavorIndex::build(&self.card, firsts)
        })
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

    pub fn name_non_null(&self) -> Option<&[u64]> {
        self.name_non_null
            .get_or_init(|| {
                let mut bits = vec![0u64; self.words];
                let mut all = true;
                for (i, &id) in self.card.p_name.iter().enumerate() {
                    if id >= 0 {
                        set(&mut bits, i);
                    } else {
                        all = false;
                    }
                }
                (!all).then_some(bits)
            })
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
}

pub fn first_flavors(c: &CardView<'_>) -> Vec<i32> {
    (0..c.p_f_flavor.len())
        .map(|i| match c.p_f_flavor[i] {
            t if t < 0 => -1,
            t => {
                let t = t as usize;
                let items = &c.tup_items[c.tup_off[t] as usize..c.tup_off[t + 1] as usize];
                items.first().copied().unwrap_or(-1)
            }
        })
        .collect()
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

/// Pre-parsed 5-bit colour symbol masks for each distinct `p_f_perm_cost` tuple + printing CSR.
pub struct DevotionIndex {
    pub face_off: Vec<u32>,
    pub sym_off: Vec<u32>,
    pub sym_masks: Vec<u8>,
    pub p_off: Vec<u32>,
    pub p_items: Vec<u32>,
}

impl DevotionIndex {
    fn build(c: &CardView<'_>) -> DevotionIndex {
        let mut map: HashMap<i32, Vec<u32>> = HashMap::new();
        for (i, &t) in c.p_f_perm_cost.iter().enumerate() {
            if t >= 0 {
                map.entry(t).or_default().push(i as u32);
            }
        }
        let mut entries: Vec<(i32, Vec<u32>)> = map.into_iter().collect();
        entries.sort_unstable_by_key(|&(t, _)| t);
        let total_p: usize = entries.iter().map(|(_, v)| v.len()).sum();
        let mut face_off = Vec::with_capacity(entries.len() + 1);
        let mut sym_off = Vec::with_capacity(entries.len() + 1);
        let mut sym_masks = Vec::new();
        let mut p_off = Vec::with_capacity(entries.len() + 1);
        let mut p_items = Vec::with_capacity(total_p);
        face_off.push(0);
        sym_off.push(0);
        p_off.push(0);
        for (t, list) in entries {
            let t = t as usize;
            for &id in &c.tup_items[c.tup_off[t] as usize..c.tup_off[t + 1] as usize] {
                if id >= 0 {
                    let cost = text(c, id as usize);
                    let mut at = 0;
                    while let Some(open) = memchr::memchr(b'{', &cost[at..]) {
                        let inside = at + open + 1;
                        let Some(close) = memchr::memchr(b'}', &cost[inside..]) else {
                            break;
                        };
                        let mut m = 0u8;
                        for &b in &cost[inside..inside + close] {
                            m |= colour_bit(b);
                        }
                        if m != 0 {
                            sym_masks.push(m);
                        }
                        at = inside + close + 1;
                    }
                    sym_off.push(sym_masks.len() as u32);
                }
            }
            face_off.push((sym_off.len() - 1) as u32);
            p_items.extend_from_slice(&list);
            p_off.push(p_items.len() as u32);
        }
        DevotionIndex {
            face_off,
            sym_off,
            sym_masks,
            p_off,
            p_items,
        }
    }

    pub fn printings(&self, k: usize) -> &[u32] {
        &self.p_items[self.p_off[k] as usize..self.p_off[k + 1] as usize]
    }
}

/// Lazy word + trigram inverted index over distinct `first_flavors` strings for `Op::FlavorRe`.
pub struct FlavorIndex {
    pub str_ids: Vec<u32>,
    pub p_off: Vec<u32>,
    pub p_items: Vec<u32>,
    words_off: Vec<u32>,
    words_bytes: Vec<u8>,
    trigram_keys: Vec<u32>,
    trigram_off: Vec<u32>,
    trigram_items: Vec<u32>,
    word_f_off: Vec<u32>,
    word_f_items: Vec<u32>,
}

impl FlavorIndex {
    fn build(c: &CardView<'_>, firsts: &[i32]) -> FlavorIndex {
        let mut by_str: HashMap<i32, Vec<u32>> = HashMap::new();
        for (i, &sid) in firsts.iter().enumerate() {
            if sid >= 0 {
                by_str.entry(sid).or_default().push(i as u32);
            }
        }
        let mut entries: Vec<(i32, Vec<u32>)> = by_str.into_iter().collect();
        entries.sort_unstable_by_key(|&(sid, _)| sid);
        let total_p: usize = entries.iter().map(|(_, v)| v.len()).sum();
        let mut str_ids = Vec::with_capacity(entries.len());
        let mut p_off = Vec::with_capacity(entries.len() + 1);
        let mut p_items = Vec::with_capacity(total_p);
        p_off.push(0);

        let mut words: HashMap<String, usize> = HashMap::new();
        let mut word_flavors: Vec<Vec<u32>> = Vec::new();
        for (f_idx, (sid, list)) in entries.into_iter().enumerate() {
            str_ids.push(sid as u32);
            p_items.extend_from_slice(&list);
            p_off.push(p_items.len() as u32);
            let raw = std::str::from_utf8(text(c, sid as usize)).unwrap_or_default();
            let lowered: String = raw.chars().map(lower).collect();
            for w in lowered
                .split(|ch: char| !ch.is_ascii_alphanumeric())
                .filter(|w| !w.is_empty())
            {
                let wid = match words.get(w) {
                    Some(&id) => id,
                    None => {
                        let id = word_flavors.len();
                        words.insert(w.to_owned(), id);
                        word_flavors.push(Vec::new());
                        id
                    }
                };
                let fl = &mut word_flavors[wid];
                if fl.last() != Some(&(f_idx as u32)) {
                    fl.push(f_idx as u32);
                }
            }
        }
        let mut sorted: Vec<(String, usize)> = words.into_iter().collect();
        sorted.sort_unstable();
        let total_wf: usize = word_flavors.iter().map(Vec::len).sum();
        let mut word_f_off = Vec::with_capacity(sorted.len() + 1);
        let mut word_f_items = Vec::with_capacity(total_wf);
        let mut pairs = Vec::new();
        word_f_off.push(0);
        for (k, (word, old_id)) in sorted.iter().enumerate() {
            word_f_items.extend_from_slice(&word_flavors[*old_id]);
            word_f_off.push(word_f_items.len() as u32);
            pairs.extend(
                word.as_bytes()
                    .windows(3)
                    .map(|run| (trigram::key(run), k as u32)),
            );
        }
        pairs.sort_unstable();
        pairs.dedup();
        let trigrams = trigram::group(&pairs);
        let (words_off, words_bytes) = pool(sorted.into_iter().map(|(mut w, _)| {
            w.push('\0');
            w
        }));
        FlavorIndex {
            str_ids,
            p_off,
            p_items,
            words_off,
            words_bytes,
            trigram_keys: trigrams.keys,
            trigram_off: trigrams.off,
            trigram_items: trigrams.items,
            word_f_off,
            word_f_items,
        }
    }

    pub fn printings(&self, f_idx: usize) -> &[u32] {
        &self.p_items[self.p_off[f_idx] as usize..self.p_off[f_idx + 1] as usize]
    }

    /// Sorted unique `f_idx` values whose text contains at least one lowercase ASCII alphanumeric
    /// substring in `parts`.
    pub fn candidates(&self, parts: &[&[u8]]) -> Vec<u32> {
        let words = Texts {
            off: &self.words_off,
            bytes: &self.words_bytes,
        };
        let trigrams = Trigrams {
            keys: &self.trigram_keys,
            off: &self.trigram_off,
            items: &self.trigram_items,
        };
        let mut out = Vec::new();
        for &part in parts {
            let finder = memmem::Finder::new(part);
            if part.len() < 3 {
                for wid in words.holding(&finder) {
                    out.extend_from_slice(
                        &self.word_f_items
                            [self.word_f_off[wid] as usize..self.word_f_off[wid + 1] as usize],
                    );
                }
            } else {
                for wid in trigrams.holding(part) {
                    let wid = wid as usize;
                    if part.len() == 3 || finder.find(words.get(wid)).is_some() {
                        out.extend_from_slice(
                            &self.word_f_items
                                [self.word_f_off[wid] as usize..self.word_f_off[wid + 1] as usize],
                        );
                    }
                }
            }
        }
        out.sort_unstable();
        out.dedup();
        out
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
