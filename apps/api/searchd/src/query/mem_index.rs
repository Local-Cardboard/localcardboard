//! Compact in-memory indexes built with zero snapshot format changes:
//! - `StatExtIndex`: `pow`/`tou` cross-stat bitsets and `pt` (`pow + tou`) step index
//! - `CostIndex`: unique `f_cost` / `f_perm_cost` tuple postings for `m:` and `devotion:`
//! - `TextExtIndex`: lazy (`OnceLock`) unique-tuple word postings for `fFlavor`, reminder-text
//!   delta over `CardIndex::Oracle` for `fFull`, and `~` presence bitsets for `fTilde` /
//!   `fTildeFull`.

use std::borrow::Cow;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use memchr::memmem;

use super::ops::{Against, By, Cmp, colour_bit};
use super::texts::{Texts, Trigrams};
use super::{Bits, bits, ones, set};
use crate::intern::pool;
use crate::layout::CardView;
use crate::loaded;
use crate::postings::{Builder, Postings, push_once};
use crate::regex_engine::lower;
use crate::trigram;

/// Owned backing storage for a `Postings` view.
pub struct OwnedPostings {
    words: usize,
    first: Vec<u32>,
    place: Vec<u32>,
    bits: Vec<u64>,
    off: Vec<u32>,
    items: Vec<u32>,
}

impl OwnedPostings {
    fn from_builder(builder: Builder, words: usize) -> OwnedPostings {
        let (first, place, bits, off, items) = builder
            .finish()
            .expect("in-memory postings fit in 32-bit offsets");
        OwnedPostings {
            words,
            first,
            place,
            bits,
            off,
            items,
        }
    }

    #[inline]
    pub fn as_postings(&self) -> Postings<'_> {
        Postings {
            words: self.words,
            first: &self.first,
            place: &self.place,
            bits: &self.bits,
            off: &self.off,
            items: &self.items,
        }
    }
}

/// Precomputed bitsets for `pow <cmp> tou`, `tou <cmp> pow`, and `pt <cmp> <number>`.
pub struct StatExtIndex {
    pub pow_gt_tou: Vec<u64>,
    pub pow_lt_tou: Vec<u64>,
    pub pow_eq_tou: Vec<u64>,
    pub has_pt: Vec<u64>,
    pub pt_values: Vec<f64>,
    pub pt_at_least: OwnedPostings,
}

impl StatExtIndex {
    pub fn of(c: &CardView) -> StatExtIndex {
        let n = c.p_f_pow.len();
        let words = n.div_ceil(64);
        let mut pow_gt_tou = vec![0u64; words];
        let mut pow_lt_tou = vec![0u64; words];
        let mut pow_eq_tou = vec![0u64; words];
        let mut has_pt = vec![0u64; words];

        let ntuple = |t: i32| -> &[f64] {
            if t < 0 {
                &[]
            } else {
                let t = t as usize;
                &c.ntup_items[c.ntup_off[t] as usize..c.ntup_off[t + 1] as usize]
            }
        };

        // Cache `(pow_tup, tou_tup) -> (rel_mask, pt_value)` since there are only a few
        // hundred distinct number tuples across all printings.
        let mut pair_cache: HashMap<(i32, i32), (u8, f64)> = HashMap::new();
        let mut pt_pairs: Vec<(f64, u32)> = Vec::new();

        for i in 0..n {
            let (pt_id, tt_id) = (c.p_f_pow[i], c.p_f_tou[i]);
            if pt_id < 0 || tt_id < 0 {
                continue;
            }
            let (mask, pt_val) = *pair_cache.entry((pt_id, tt_id)).or_insert_with(|| {
                let (pw, tu) = (ntuple(pt_id), ntuple(tt_id));
                let mut mask = 0u8;
                for &p in pw {
                    if p.is_nan() {
                        continue;
                    }
                    for &t in tu {
                        if t.is_nan() {
                            continue;
                        }
                        if p > t {
                            mask |= 1;
                        } else if p < t {
                            mask |= 2;
                        } else {
                            mask |= 4;
                        }
                    }
                }
                let at = |v: &[f64], k: usize| v.get(k).copied().unwrap_or(f64::NAN);
                let own = at(pw, 0) + at(tu, 0);
                let first = at(pw, 1) + at(tu, 1);
                let pt = if own.is_nan() { first } else { own };
                (mask, if pt.is_nan() { f64::NAN } else { pt + 0.0 })
            });
            if mask & 1 != 0 {
                set(&mut pow_gt_tou, i);
            }
            if mask & 2 != 0 {
                set(&mut pow_lt_tou, i);
            }
            if mask & 4 != 0 {
                set(&mut pow_eq_tou, i);
            }
            if !pt_val.is_nan() {
                set(&mut has_pt, i);
                pt_pairs.push((pt_val, i as u32));
            }
        }

        pt_pairs.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        let groups: Vec<&[(f64, u32)]> = pt_pairs.chunk_by(|a, b| a.0 == b.0).collect();

        let mut at_least = vec![vec![0u64; words]; groups.len() + 1];
        for (k, group) in groups.iter().enumerate().rev() {
            let mut rows = at_least[k + 1].clone();
            for &(_, i) in *group {
                set(&mut rows, i as usize);
            }
            at_least[k] = rows;
        }

        let mut builder = Builder::new(n);
        builder.start(0);
        let mut pt_values = Vec::with_capacity(groups.len());
        for (group, rows) in groups.iter().zip(&at_least) {
            builder.add_bitset(rows);
            pt_values.push(group[0].0);
        }

        StatExtIndex {
            pow_gt_tou,
            pow_lt_tou,
            pow_eq_tou,
            has_pt,
            pt_values,
            pt_at_least: OwnedPostings::from_builder(builder, words),
        }
    }

    /// Evaluates `pow <cmp> tou` (when `!swap`) or `tou <cmp> pow` (when `swap`).
    pub fn pow_vs_tou(&self, cmp: Cmp, swap: bool, dom: &[u64], want: bool) -> Cow<'_, [u64]> {
        let cmp = if swap {
            match cmp {
                Cmp::Lt => Cmp::Gt,
                Cmp::Le => Cmp::Ge,
                Cmp::Gt => Cmp::Lt,
                Cmp::Ge => Cmp::Le,
                other => other,
            }
        } else {
            cmp
        };
        let matched: Cow<'_, [u64]> = match cmp {
            Cmp::Gt => Cow::Borrowed(&self.pow_gt_tou),
            Cmp::Lt => Cow::Borrowed(&self.pow_lt_tou),
            Cmp::Eq => Cow::Borrowed(&self.pow_eq_tou),
            Cmp::Ge => Cow::Owned(or_bits(&self.pow_gt_tou, &self.pow_eq_tou)),
            Cmp::Le => Cow::Owned(or_bits(&self.pow_lt_tou, &self.pow_eq_tou)),
            Cmp::Ne => Cow::Owned(or_bits(&self.pow_lt_tou, &self.pow_gt_tou)),
        };
        if want {
            matched
        } else {
            Cow::Owned(without_bits(dom, &matched))
        }
    }

    /// Evaluates `pt <cmp> <number>`, or returns `None` if comparing against another stat.
    pub fn pt(&self, by: &By, dom: &[u64], want: bool) -> Option<Cow<'_, [u64]>> {
        let Against::Number(number) = by.against else {
            return None;
        };
        let is_number = number.cmp_f64(0.0).is_some();
        if !is_number {
            return Some(Cow::Owned(if want {
                vec![0u64; dom.len()]
            } else {
                dom.to_vec()
            }));
        }
        let values = &self.pt_values;
        let postings = self.pt_at_least.as_postings();
        let below = values.partition_point(|&v| number.cmp_f64(v) == Some(Ordering::Less));
        let up_to = values.partition_point(|&v| number.cmp_f64(v) != Some(Ordering::Greater));
        let at_least = |k: usize| -> Cow<'_, [u64]> {
            if k < values.len() {
                postings.any([k])
            } else {
                Cow::Owned(vec![0u64; dom.len()])
            }
        };

        // Every printing has at most one `pt` value, so all six comparisons reduce to
        // `has_pt` and at most two `at_least` lookups.
        let matched: Cow<'_, [u64]> = match by.cmp {
            Cmp::Ge => at_least(below),
            Cmp::Gt => at_least(up_to),
            Cmp::Lt => {
                if below < values.len() {
                    Cow::Owned(without_bits(&self.has_pt, &at_least(below)))
                } else {
                    Cow::Borrowed(&self.has_pt)
                }
            }
            Cmp::Le => {
                if up_to < values.len() {
                    Cow::Owned(without_bits(&self.has_pt, &at_least(up_to)))
                } else {
                    Cow::Borrowed(&self.has_pt)
                }
            }
            Cmp::Eq => {
                if below < up_to {
                    if up_to < values.len() {
                        Cow::Owned(without_bits(&at_least(below), &at_least(up_to)))
                    } else {
                        at_least(below)
                    }
                } else {
                    Cow::Owned(vec![0u64; dom.len()])
                }
            }
            Cmp::Ne => {
                if below < up_to {
                    let eq = if up_to < values.len() {
                        Cow::Owned(without_bits(&at_least(below), &at_least(up_to)))
                    } else {
                        at_least(below)
                    };
                    Cow::Owned(without_bits(&self.has_pt, &eq))
                } else {
                    Cow::Borrowed(&self.has_pt)
                }
            }
        };
        Some(if want {
            matched
        } else {
            Cow::Owned(without_bits(dom, &matched))
        })
    }
}

/// One unique cost tuple in `CostIndex`.
pub struct CostEntry {
    pub tuple_id: u32,
    pub count: u32,
    /// Bitset of ASCII bytes `< 128` appearing in any face string of this tuple.
    pub ascii_mask: u128,
    /// Bitmask of WUBRG colours appearing inside `{...}` in any face string of this tuple.
    pub colour_mask: u8,
    /// Whether this tuple contains at least one non-null face string (`id >= 0`).
    pub has_face: bool,
}

/// Inverted index from unique `f_cost` / `f_perm_cost` tuples to printings.
pub struct CostIndex {
    pub entries: Vec<CostEntry>,
    pub null_term: Option<usize>,
    pub postings: OwnedPostings,
}

impl CostIndex {
    pub fn of(c: &CardView, col: &[i32]) -> CostIndex {
        let n = col.len();
        let words = n.div_ceil(64);
        let mut by_tuple: HashMap<i32, usize> = HashMap::new();
        let mut rows: Vec<Vec<u32>> = Vec::new();
        let mut tuple_ids: Vec<u32> = Vec::new();
        let mut null_rows: Vec<u32> = Vec::new();

        for (i, &t) in col.iter().enumerate() {
            if t < 0 {
                null_rows.push(i as u32);
                continue;
            }
            let slot = *by_tuple.entry(t).or_insert_with(|| {
                let idx = rows.len();
                rows.push(Vec::new());
                tuple_ids.push(t as u32);
                idx
            });
            rows[slot].push(i as u32);
        }

        let mut builder = Builder::new(n);
        builder.start(0);
        let mut entries = Vec::with_capacity(tuple_ids.len());
        for (idx, &tuple_id) in tuple_ids.iter().enumerate() {
            builder.add(&rows[idx]);
            let mut ascii_mask = 0u128;
            let mut colour_mask = 0u8;
            let mut has_face = false;
            let t = tuple_id as usize;
            let items = &c.tup_items[c.tup_off[t] as usize..c.tup_off[t + 1] as usize];
            for &id in items {
                if id < 0 {
                    continue;
                }
                has_face = true;
                let text = loaded::text(c, id as usize);
                for &b in text {
                    if b < 128 {
                        ascii_mask |= 1u128 << b;
                    }
                }
                colour_mask |= braced_colours(text);
            }
            entries.push(CostEntry {
                tuple_id,
                count: rows[idx].len() as u32,
                ascii_mask,
                colour_mask,
                has_face,
            });
        }
        let null_term = if null_rows.is_empty() {
            None
        } else {
            let term = entries.len();
            builder.add(&null_rows);
            Some(term)
        };

        CostIndex {
            entries,
            null_term,
            postings: OwnedPostings::from_builder(builder, words),
        }
    }

    /// Combines the matching unique tuple indices into a bitset using whichever side of the
    /// partition (matched vs unmatched) touches fewer printings.
    pub fn answer(
        &self,
        total_printings: usize,
        matched: &[usize],
        hit_rows: usize,
        dom: &[u64],
        want: bool,
    ) -> Cow<'_, [u64]> {
        let postings = self.postings.as_postings();
        if hit_rows <= total_printings - hit_rows {
            if want {
                postings.any(matched.iter().copied())
            } else {
                Cow::Owned(postings.none(matched.iter().copied(), dom))
            }
        } else {
            let mut unmatched = Vec::with_capacity(
                self.entries.len() - matched.len() + usize::from(self.null_term.is_some()),
            );
            let mut cursor = 0usize;
            for &m in matched {
                while cursor < m {
                    unmatched.push(cursor);
                    cursor += 1;
                }
                cursor = m + 1;
            }
            while cursor < self.entries.len() {
                unmatched.push(cursor);
                cursor += 1;
            }
            if let Some(null_term) = self.null_term {
                unmatched.push(null_term);
            }
            if want {
                Cow::Owned(postings.none(unmatched, dom))
            } else {
                postings.any(unmatched)
            }
        }
    }
}

fn braced_colours(cost: &[u8]) -> u8 {
    let (mut mask, mut at) = (0u8, 0);
    while let Some(open) = memchr::memchr(b'{', &cost[at..]) {
        let inside = at + open + 1;
        let Some(close) = memchr::memchr(b'}', &cost[inside..]) else {
            break;
        };
        for &b in &cost[inside..inside + close] {
            mask |= colour_bit(b);
        }
        at = inside + close + 1;
    }
    mask
}

/// Compact in-memory word + trigram postings index over unique tuples, paired with a CSR
/// mapping each unique tuple to its printings. Indexing unique tuples keeps bitsets and
/// posting lists 4×–14× smaller than indexing all printings directly.
pub struct TupleWordIndex {
    off: Vec<u32>,
    bytes: Vec<u8>,
    tri_keys: Vec<u32>,
    tri_off: Vec<u32>,
    tri_items: Vec<u32>,
    postings: OwnedPostings,
    row_off: Vec<u32>,
    row_items: Vec<u32>,
}

impl TupleWordIndex {
    fn build(
        num_tuples: usize,
        words_map: HashMap<String, usize>,
        mut tuple_rows: Vec<Vec<u32>>,
        row_off: Vec<u32>,
        row_items: Vec<u32>,
    ) -> TupleWordIndex {
        let tuple_words = num_tuples.div_ceil(64);
        let mut sorted: Vec<(String, usize)> = words_map.into_iter().collect();
        sorted.sort_unstable_by(|a, b| a.0.cmp(&b.0));

        let mut builder = Builder::new(num_tuples);
        builder.start(0);
        let mut pairs: Vec<(u32, u32)> = Vec::new();
        for (k, (word, at)) in sorted.iter().enumerate() {
            builder.add(&tuple_rows[*at]);
            tuple_rows[*at] = Vec::new();
            let letters = word.trim_end_matches('\0').as_bytes();
            pairs.extend(letters.windows(3).map(|run| (trigram::key(run), k as u32)));
        }
        pairs.sort_unstable();
        pairs.dedup();
        let trigrams = trigram::group(&pairs);
        let (off, bytes) = pool(sorted.into_iter().map(|(word, _)| word));
        TupleWordIndex {
            off,
            bytes,
            tri_keys: trigrams.keys,
            tri_off: trigrams.off,
            tri_items: trigrams.items,
            postings: OwnedPostings::from_builder(builder, tuple_words),
            row_off,
            row_items,
        }
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.off.len() <= 1
    }

    /// The term indices whose word holds `part` (lowercase ASCII alphanumeric, non-empty).
    fn terms_holding(&self, part: &[u8]) -> Vec<usize> {
        if self.off.len() <= 1 {
            return Vec::new();
        }
        let words = Texts {
            off: &self.off,
            bytes: &self.bytes,
        };
        let finder = memmem::Finder::new(part);
        if part.len() < 3 {
            words.holding(&finder).collect()
        } else {
            let trigrams = Trigrams {
                keys: &self.tri_keys,
                off: &self.tri_off,
                items: &self.tri_items,
            };
            trigrams
                .holding(part)
                .into_iter()
                .map(|word| word as usize)
                .filter(|&word| part.len() == 3 || finder.find(words.get(word)).is_some())
                .collect()
        }
    }

    /// Sets every printing belonging to a unique tuple matching `part` in `out`.
    pub fn or_into(&self, part: &[u8], out: &mut [u64]) {
        let terms = self.terms_holding(part);
        if terms.is_empty() {
            return;
        }
        let tuples = self.postings.as_postings().any(terms);
        for u in ones(&tuples) {
            for &p in &self.row_items[self.row_off[u] as usize..self.row_off[u + 1] as usize] {
                set(out, p as usize);
            }
        }
    }

    /// Clears every printing belonging to a unique tuple matching `part` from `out`.
    pub fn and_not_into(&self, part: &[u8], out: &mut [u64]) {
        let terms = self.terms_holding(part);
        if terms.is_empty() {
            return;
        }
        let tuples = self.postings.as_postings().any(terms);
        for u in ones(&tuples) {
            for &p in &self.row_items[self.row_off[u] as usize..self.row_off[u + 1] as usize] {
                let p = p as usize;
                out[p >> 6] &= !(1u64 << (p & 63));
            }
        }
    }

    /// Printings holding `part` (or those in `dom` not holding it when `!want`).
    pub fn matches_word(&self, part: &[u8], dom: &[u64], want: bool) -> Bits {
        if want {
            let mut out = vec![0u64; dom.len()];
            self.or_into(part, &mut out);
            out
        } else {
            let mut out = dom.to_vec();
            self.and_not_into(part, &mut out);
            out
        }
    }
}

pub struct FullOracleDelta {
    pub delta: TupleWordIndex,
    /// Printings where `f_oracle` had a word not a substring of `f_full` (empty on real
    /// snapshots; checked individually if non-empty).
    pub removed_rows: Vec<u32>,
}

pub struct TildeMeta {
    pub has_tilde: Vec<u64>,
    /// Printings where `f_tilde*` had an ASCII word not a substring of its base column
    /// (empty on real snapshots; always kept in candidate domain if non-empty).
    pub extra_rows: Vec<u32>,
}

/// Lazily initialized in-memory text indexes so `LoadedSnapshot::open` faults zero
/// `str_bytes` pages on startup/reload and builds each compact index once on first use.
#[derive(Default)]
pub struct TextExtIndex {
    flavor: OnceLock<TupleWordIndex>,
    full_delta: OnceLock<FullOracleDelta>,
    tilde_oracle: OnceLock<TildeMeta>,
    tilde_full: OnceLock<TildeMeta>,
}

impl TextExtIndex {
    pub fn flavor(&self, c: &CardView) -> &TupleWordIndex {
        self.flavor.get_or_init(|| build_flavor_index(c))
    }

    pub fn full_delta(&self, c: &CardView) -> &FullOracleDelta {
        self.full_delta.get_or_init(|| build_full_oracle_delta(c))
    }

    pub fn tilde_oracle(&self, c: &CardView) -> &TildeMeta {
        self.tilde_oracle
            .get_or_init(|| build_tilde_meta(c, c.p_f_oracle, c.p_f_tilde))
    }

    pub fn tilde_full(&self, c: &CardView) -> &TildeMeta {
        self.tilde_full
            .get_or_init(|| build_tilde_meta(c, c.p_f_full, c.p_f_tilde_full))
    }

    /// Where each of the four lives once made.
    #[cfg(test)]
    pub(crate) fn lazy_caches(&self) -> [Option<usize>; 4] {
        fn at<T>(cell: &OnceLock<T>) -> Option<usize> {
            cell.get().map(|made| std::ptr::from_ref(made) as usize)
        }
        [
            at(&self.flavor),
            at(&self.full_delta),
            at(&self.tilde_oracle),
            at(&self.tilde_full),
        ]
    }
}

/// Extracts lowercase ASCII-alphanumeric words from `bytes`, matching `builder::index::oracle`.
fn extract_words(bytes: &[u8], buf: &mut Vec<u8>, mut emit: impl FnMut(&str)) {
    if bytes.is_ascii() {
        let mut start = None;
        for (idx, &b) in bytes.iter().enumerate() {
            if b.is_ascii_alphanumeric() {
                if start.is_none() {
                    start = Some(idx);
                }
            } else if let Some(s) = start.take() {
                buf.clear();
                buf.extend(bytes[s..idx].iter().map(u8::to_ascii_lowercase));
                // SAFETY: `buf` contains only ASCII bytes.
                let word = unsafe { std::str::from_utf8_unchecked(buf) };
                emit(word);
            }
        }
        if let Some(s) = start {
            buf.clear();
            buf.extend(bytes[s..].iter().map(u8::to_ascii_lowercase));
            // SAFETY: `buf` contains only ASCII bytes.
            let word = unsafe { std::str::from_utf8_unchecked(buf) };
            emit(word);
        }
    } else {
        let text = std::str::from_utf8(bytes).unwrap_or_default();
        let lowered: String = text.chars().map(lower).collect();
        for word in lowered.split(|ch: char| !ch.is_ascii_alphanumeric()) {
            if !word.is_empty() {
                emit(word);
            }
        }
    }
}

fn tuple_items<'a>(c: &'a CardView<'a>, t: i32) -> &'a [i32] {
    if t < 0 {
        &[]
    } else {
        let t = t as usize;
        &c.tup_items[c.tup_off[t] as usize..c.tup_off[t + 1] as usize]
    }
}

fn build_csr(groups: Vec<Vec<u32>>) -> (Vec<u32>, Vec<u32>) {
    let total: usize = groups.iter().map(Vec::len).sum();
    let mut off = Vec::with_capacity(groups.len() + 1);
    let mut items = Vec::with_capacity(total);
    off.push(0);
    for group in groups {
        items.extend_from_slice(&group);
        off.push(items.len() as u32);
    }
    (off, items)
}

fn intern_nul_word(words: &mut HashMap<String, usize>, word: &str, nul_buf: &mut String) -> usize {
    nul_buf.clear();
    nul_buf.push_str(word);
    nul_buf.push('\0');
    if let Some(&id) = words.get(nul_buf.as_str()) {
        id
    } else {
        let next = words.len();
        words.insert(nul_buf.clone(), next);
        next
    }
}

fn build_flavor_index(c: &CardView) -> TupleWordIndex {
    let mut by_tuple: HashMap<i32, usize> = HashMap::new();
    let mut unique_tids: Vec<i32> = Vec::new();
    let mut tuple_printings: Vec<Vec<u32>> = Vec::new();

    for (i, &t) in c.p_f_flavor.iter().enumerate() {
        if t < 0 || tuple_items(c, t).is_empty() {
            continue;
        }
        let u = *by_tuple.entry(t).or_insert_with(|| {
            let idx = unique_tids.len();
            unique_tids.push(t);
            tuple_printings.push(Vec::new());
            idx
        });
        tuple_printings[u].push(i as u32);
    }

    let mut words: HashMap<String, usize> = HashMap::new();
    let mut rows: Vec<Vec<u32>> = Vec::new();
    let mut buf = Vec::with_capacity(64);
    let mut nul_buf = String::with_capacity(64);

    for (u, &t) in unique_tids.iter().enumerate() {
        for &id in tuple_items(c, t) {
            if id < 0 {
                continue;
            }
            extract_words(loaded::text(c, id as usize), &mut buf, |w| {
                let word_id = intern_nul_word(&mut words, w, &mut nul_buf);
                if word_id == rows.len() {
                    rows.push(Vec::new());
                }
                push_once(&mut rows[word_id], u);
            });
        }
    }

    let (row_off, row_items) = build_csr(tuple_printings);
    TupleWordIndex::build(unique_tids.len(), words, rows, row_off, row_items)
}

fn build_full_oracle_delta(c: &CardView) -> FullOracleDelta {
    let n = c.p_f_full.len();
    let mut by_pair: HashMap<(i32, i32), usize> = HashMap::new();
    let mut unique_pairs: Vec<(i32, i32)> = Vec::new();
    let mut pair_printings: Vec<Vec<u32>> = Vec::new();

    for i in 0..n {
        let (ot, ft) = (c.p_f_oracle[i], c.p_f_full[i]);
        if ot == ft {
            continue;
        }
        let u = *by_pair.entry((ot, ft)).or_insert_with(|| {
            let idx = unique_pairs.len();
            unique_pairs.push((ot, ft));
            pair_printings.push(Vec::new());
            idx
        });
        pair_printings[u].push(i as u32);
    }

    let mut words: HashMap<String, usize> = HashMap::new();
    let mut rows: Vec<Vec<u32>> = Vec::new();
    let mut removed_rows: Vec<u32> = Vec::new();
    let mut buf = Vec::with_capacity(64);
    let mut nul_buf = String::with_capacity(64);
    let mut oracle_set: HashSet<String> = HashSet::new();
    let mut full_set: HashSet<String> = HashSet::new();

    for (u, &(ot, ft)) in unique_pairs.iter().enumerate() {
        oracle_set.clear();
        for &id in tuple_items(c, ot) {
            if id >= 0 {
                extract_words(loaded::text(c, id as usize), &mut buf, |w| {
                    if !oracle_set.contains(w) {
                        oracle_set.insert(w.to_owned());
                    }
                });
            }
        }
        full_set.clear();
        for &id in tuple_items(c, ft) {
            if id >= 0 {
                extract_words(loaded::text(c, id as usize), &mut buf, |w| {
                    if !full_set.contains(w) {
                        full_set.insert(w.to_owned());
                    }
                    if !oracle_set.contains(w) {
                        let word_id = intern_nul_word(&mut words, w, &mut nul_buf);
                        if word_id == rows.len() {
                            rows.push(Vec::new());
                        }
                        push_once(&mut rows[word_id], u);
                    }
                });
            }
        }
        let removed = oracle_set.iter().any(|ow| {
            !full_set.contains(ow.as_str()) && !full_set.iter().any(|fw| fw.contains(ow.as_str()))
        });
        if removed {
            removed_rows.extend_from_slice(&pair_printings[u]);
        }
    }

    let (row_off, row_items) = build_csr(pair_printings);
    let delta = TupleWordIndex::build(unique_pairs.len(), words, rows, row_off, row_items);
    FullOracleDelta {
        delta,
        removed_rows,
    }
}

fn tilde_pieces_in_base(b_text: &[u8], t_text: &[u8]) -> bool {
    let mut pos = 0usize;
    for piece in t_text.split(|&b| b == b'~') {
        if piece.is_empty() {
            continue;
        }
        let Some(found) = memmem::find(&b_text[pos..], piece) else {
            return false;
        };
        pos += found + piece.len();
    }
    true
}

fn build_tilde_meta(c: &CardView, base_col: &[i32], tilde_col: &[i32]) -> TildeMeta {
    let n = tilde_col.len();
    let words = n.div_ceil(64);
    let mut has_tilde = vec![0u64; words];
    let mut extra_rows = Vec::new();
    let mut pair_cache: HashMap<(i32, i32), (bool, bool)> = HashMap::new();
    let mut buf = Vec::with_capacity(64);

    for i in 0..n {
        let (bt, tt) = (base_col[i], tilde_col[i]);
        if tt < 0 {
            continue;
        }
        let (tilde_hit, has_extra) = *pair_cache.entry((bt, tt)).or_insert_with(|| {
            let t_items = tuple_items(c, tt);
            let tilde_hit = t_items
                .iter()
                .any(|&id| id >= 0 && memchr::memchr(b'~', loaded::text(c, id as usize)).is_some());
            if bt == tt {
                return (tilde_hit, false);
            }
            let b_items = tuple_items(c, bt);
            if b_items.len() == t_items.len()
                && b_items.iter().zip(t_items).all(|(&b_id, &t_id)| {
                    b_id == t_id
                        || (b_id >= 0
                            && t_id >= 0
                            && tilde_pieces_in_base(
                                loaded::text(c, b_id as usize),
                                loaded::text(c, t_id as usize),
                            ))
                })
            {
                return (tilde_hit, false);
            }
            let mut base_words: HashSet<String> = HashSet::new();
            for &id in b_items {
                if id >= 0 {
                    extract_words(loaded::text(c, id as usize), &mut buf, |w| {
                        if !base_words.contains(w) {
                            base_words.insert(w.to_owned());
                        }
                    });
                }
            }
            let mut extra = false;
            for &id in t_items {
                if id >= 0 && !extra {
                    extract_words(loaded::text(c, id as usize), &mut buf, |w| {
                        if !extra
                            && !base_words.contains(w)
                            && !base_words.iter().any(|bw| bw.contains(w))
                        {
                            extra = true;
                        }
                    });
                }
            }
            (tilde_hit, extra)
        });
        if tilde_hit {
            set(&mut has_tilde, i);
        }
        if has_extra {
            extra_rows.push(i as u32);
        }
    }

    TildeMeta {
        has_tilde,
        extra_rows,
    }
}

fn or_bits(a: &[u64], b: &[u64]) -> Bits {
    a.iter().zip(b).map(|(x, y)| x | y).collect()
}

fn without_bits(rows: &[u64], others: &[u64]) -> Bits {
    let mut out = rows.to_vec();
    bits::and_not(&mut out, others);
    out
}
