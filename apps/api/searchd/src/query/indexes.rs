//! Lazy in-memory indexes built on first query from an open snapshot (zero cold-start cost).

use std::collections::HashMap;

use memchr::memmem;

use super::texts::{Texts, Trigrams};
use super::{bits, set};
use crate::layout::{CardView, STR_LOWERS_TO_ASCII, STR_NOT_ASCII};
use crate::loaded;
use crate::postings::push_once;
use crate::regex_engine::is_space;
use crate::trigram;

/// Printings that must always be included when prefiltering a string column regex,
/// plus the mask of printings where the column is non-null (for `want == false`).
pub struct RegexFallback {
    pub fallback: Box<[u64]>,
    pub non_null: Box<[u64]>,
}

impl RegexFallback {
    /// Conservative fallback for `name:/regex/` prefiltered via `CardIndex::Names`:
    /// keeps every printing with a non-null `p_name` that either has `p_folded_name < 0`
    /// or has non-ASCII / lowers-to-ASCII characters in `p_name`.
    pub fn for_names(c: &CardView) -> RegexFallback {
        let n = c.p_name.len();
        let words = n.div_ceil(64);
        let mut fallback = vec![0u64; words];
        let mut non_null = vec![0u64; words];
        for i in 0..n {
            let id = c.p_name[i];
            if id < 0 {
                continue;
            }
            set(&mut non_null, i);
            if c.p_folded_name[i] < 0
                || c.str_flags[id as usize] & (STR_NOT_ASCII | STR_LOWERS_TO_ASCII) != 0
            {
                set(&mut fallback, i);
            }
        }
        RegexFallback {
            fallback: fallback.into_boxed_slice(),
            non_null: non_null.into_boxed_slice(),
        }
    }

    /// Conservative fallback for `t:/regex/` prefiltered via `CardIndex::Types`:
    /// keeps every printing whose `p_type_line` has a non-ASCII `is_space`-delimited token
    /// containing an ASCII alphanumeric byte (or a `STR_LOWERS_TO_ASCII` char), since
    /// `CardIndex::Types` indexes every pure-ASCII `is_space`-delimited word of `p_type_line`.
    pub fn for_types(c: &CardView) -> RegexFallback {
        let n = c.p_type_line.len();
        let words = n.div_ceil(64);
        let mut fallback = vec![0u64; words];
        let mut non_null = vec![0u64; words];
        let mut cache: HashMap<i32, bool> = HashMap::new();
        for i in 0..n {
            let id = c.p_type_line[i];
            if id < 0 {
                continue;
            }
            set(&mut non_null, i);
            let flags = c.str_flags[id as usize];
            if flags & STR_NOT_ASCII == 0 {
                continue;
            }
            let keep = *cache.entry(id).or_insert_with(|| {
                if flags & STR_LOWERS_TO_ASCII != 0 {
                    return true;
                }
                let Ok(s) = std::str::from_utf8(loaded::text(c, id as usize)) else {
                    return true;
                };
                s.split(is_space)
                    .any(|w| !w.is_ascii() && w.bytes().any(|b| b.is_ascii_alphanumeric()))
            });
            if keep {
                set(&mut fallback, i);
            }
        }
        RegexFallback {
            fallback: fallback.into_boxed_slice(),
            non_null: non_null.into_boxed_slice(),
        }
    }
}

/// Lazy lowercase ASCII word + trigram index over distinct `first_flavors` for `ft:/regex/`.
pub struct FlavorIndex {
    /// Distinct `first_flavor >= 0` string IDs.
    pub str_ids: Box<[u32]>,
    /// Printings per flavor index (`0..str_ids.len()`).
    pub printings_off: Box<[u32]>,
    pub printings_items: Box<[u32]>,
    /// NUL-terminated lowercase `[a-z0-9]+` words in lexicographic order.
    words_off: Box<[u32]>,
    words_bytes: Box<[u8]>,
    /// Flavor indices holding each word.
    word_off: Box<[u32]>,
    word_items: Box<[u32]>,
    /// 3-byte trigram index over words of length >= 3.
    trigram_keys: Box<[u32]>,
    trigram_off: Box<[u32]>,
    trigram_items: Box<[u32]>,
}

impl FlavorIndex {
    pub fn of(c: &CardView, first_flavors: &[i32]) -> FlavorIndex {
        let mut id_to_idx: HashMap<u32, u32> = HashMap::new();
        let mut str_ids: Vec<u32> = Vec::new();
        let mut per_flavor: Vec<Vec<u32>> = Vec::new();
        for (i, &fid) in first_flavors.iter().enumerate() {
            if fid < 0 {
                continue;
            }
            let fid = fid as u32;
            let idx = *id_to_idx.entry(fid).or_insert_with(|| {
                let next = str_ids.len() as u32;
                str_ids.push(fid);
                per_flavor.push(Vec::new());
                next
            });
            per_flavor[idx as usize].push(i as u32);
        }
        let mut printings_off = Vec::with_capacity(str_ids.len() + 1);
        let mut printings_items = Vec::new();
        printings_off.push(0);
        for ps in per_flavor {
            printings_items.extend_from_slice(&ps);
            printings_off.push(printings_items.len() as u32);
        }

        // Tokenize each distinct flavor string on `!b.is_ascii_alphanumeric()`.
        // Every contiguous `[a-zA-Z0-9]+` run in any UTF-8 byte sequence (even with
        // non-ASCII punctuation or accents) is preserved intact inside a token.
        let mut word_map: HashMap<Vec<u8>, usize> = HashMap::new();
        let mut word_flavors: Vec<Vec<u32>> = Vec::new();
        let mut word_buf: Vec<u8> = Vec::new();
        for (f_idx, &sid) in str_ids.iter().enumerate() {
            let bytes = loaded::text(c, sid as usize);
            let mut at = 0;
            while at < bytes.len() {
                while at < bytes.len() && !bytes[at].is_ascii_alphanumeric() {
                    at += 1;
                }
                let start = at;
                while at < bytes.len() && bytes[at].is_ascii_alphanumeric() {
                    at += 1;
                }
                if at > start {
                    word_buf.clear();
                    word_buf.extend(bytes[start..at].iter().map(u8::to_ascii_lowercase));
                    let w_id = if let Some(&id) = word_map.get(&word_buf) {
                        id
                    } else {
                        let id = word_flavors.len();
                        word_map.insert(word_buf.clone(), id);
                        word_flavors.push(Vec::new());
                        id
                    };
                    push_once(&mut word_flavors[w_id], f_idx);
                }
            }
        }

        let mut words: Vec<(Vec<u8>, usize)> = word_map.into_iter().collect();
        words.sort_unstable_by(|a, b| a.0.cmp(&b.0));

        let mut words_off = Vec::with_capacity(words.len() + 1);
        let mut words_bytes = Vec::new();
        let mut word_off = Vec::with_capacity(words.len() + 1);
        let mut word_items = Vec::new();
        let mut pairs: Vec<(u32, u32)> = Vec::new();
        words_off.push(0);
        word_off.push(0);
        for (k, (word, old_id)) in words.into_iter().enumerate() {
            for win in word.windows(3) {
                pairs.push((trigram::key(win), k as u32));
            }
            words_bytes.extend_from_slice(&word);
            words_bytes.push(0);
            words_off.push(words_bytes.len() as u32);
            word_items.extend_from_slice(&word_flavors[old_id]);
            word_off.push(word_items.len() as u32);
        }
        pairs.sort_unstable();
        pairs.dedup();
        let tris = trigram::group(&pairs);

        FlavorIndex {
            str_ids: str_ids.into_boxed_slice(),
            printings_off: printings_off.into_boxed_slice(),
            printings_items: printings_items.into_boxed_slice(),
            words_off: words_off.into_boxed_slice(),
            words_bytes: words_bytes.into_boxed_slice(),
            word_off: word_off.into_boxed_slice(),
            word_items: word_items.into_boxed_slice(),
            trigram_keys: tris.keys.into_boxed_slice(),
            trigram_off: tris.off.into_boxed_slice(),
            trigram_items: tris.items.into_boxed_slice(),
        }
    }

    #[inline]
    pub fn printings(&self, flavor_idx: usize) -> &[u32] {
        &self.printings_items
            [self.printings_off[flavor_idx] as usize..self.printings_off[flavor_idx + 1] as usize]
    }

    /// Returns a candidate bitset over `0..str_ids.len()` for the CNF `clauses`,
    /// or `None` if no clause has all literals of length >= 2.
    pub fn candidates(&self, clauses: &[Vec<Vec<u8>>]) -> Option<Vec<u64>> {
        let mut useful: Vec<&[Vec<u8>]> = clauses
            .iter()
            .filter(|c| !c.is_empty() && c.iter().all(|lit| lit.len() >= 2))
            .map(Vec::as_slice)
            .collect();
        if useful.is_empty() {
            return None;
        }
        useful.sort_by_key(|c| {
            let min_len = c.iter().map(Vec::len).min().unwrap_or(0);
            (c.len(), std::cmp::Reverse(min_len))
        });

        let m = self.str_ids.len();
        let words_len = m.div_ceil(64);
        if m == 0 {
            return Some(Vec::new());
        }
        let texts = Texts {
            off: &self.words_off,
            bytes: &self.words_bytes,
        };
        let trigrams = Trigrams {
            keys: &self.trigram_keys,
            off: &self.trigram_off,
            items: &self.trigram_items,
        };

        let mut cand: Option<Vec<u64>> = None;
        for clause in useful {
            let mut clause_bits = vec![0u64; words_len];
            for lit in clause {
                let finder = memmem::Finder::new(lit);
                if lit.len() >= 3 {
                    for w in trigrams.holding(lit) {
                        let w = w as usize;
                        if lit.len() == 3 || finder.find(texts.get(w)).is_some() {
                            for &f in &self.word_items
                                [self.word_off[w] as usize..self.word_off[w + 1] as usize]
                            {
                                set(&mut clause_bits, f as usize);
                            }
                        }
                    }
                } else {
                    for w in texts.holding(&finder) {
                        for &f in &self.word_items
                            [self.word_off[w] as usize..self.word_off[w + 1] as usize]
                        {
                            set(&mut clause_bits, f as usize);
                        }
                    }
                }
            }
            match &mut cand {
                None => cand = Some(clause_bits),
                Some(acc) => bits::and(acc, &clause_bits),
            }
            if cand.as_ref().is_some_and(|b| b.iter().all(|&w| w == 0)) {
                break;
            }
        }
        cand
    }
}

pub enum KwPosting {
    Bits(Box<[u64]>),
    List(Box<[u32]>),
}

/// Lazy inverted index over `p_folded_keywords` (`|kw1|kw2|...`) for `kw:`.
pub struct KeywordIndex {
    pub map: HashMap<Box<[u8]>, KwPosting>,
    pub non_null: Box<[u64]>,
}

impl KeywordIndex {
    pub fn of(c: &CardView) -> KeywordIndex {
        let n = c.p_folded_keywords.len();
        let words = n.div_ceil(64);
        let mut non_null = vec![0u64; words];
        let mut lists: HashMap<Vec<u8>, Vec<u32>> = HashMap::new();
        for (i, &id) in c.p_folded_keywords.iter().enumerate() {
            if id < 0 {
                continue;
            }
            set(&mut non_null, i);
            let bytes = loaded::text(c, id as usize);
            // Every `|kw|` substring (where `kw` holds no `|`) is a segment strictly between
            // two `|` delimiters: skip the first segment (before first `|`) and last (after last `|`).
            let mut parts = bytes.split(|&b| b == b'|');
            let _first = parts.next();
            let Some(mut prev) = parts.next() else {
                continue;
            };
            for next in parts {
                if !prev.is_empty() {
                    if let Some(list) = lists.get_mut(prev) {
                        push_once(list, i);
                    } else {
                        lists.insert(prev.to_vec(), vec![i as u32]);
                    }
                }
                prev = next;
            }
        }
        let mut map = HashMap::with_capacity(lists.len());
        for (kw, list) in lists {
            let posting = if list.len() > words {
                let mut bitset = vec![0u64; words];
                for i in list {
                    set(&mut bitset, i as usize);
                }
                KwPosting::Bits(bitset.into_boxed_slice())
            } else {
                KwPosting::List(list.into_boxed_slice())
            };
            map.insert(kw.into_boxed_slice(), posting);
        }
        KeywordIndex {
            map,
            non_null: non_null.into_boxed_slice(),
        }
    }
}

/// Lazy inverted index over `p_set_code` for single- and multi-code `Op::SetIn` (`s:`, `b:`, `g:`).
pub struct SetCodeIndex {
    pub map: HashMap<i32, Box<[u32]>>,
}

impl SetCodeIndex {
    pub fn of(c: &CardView) -> SetCodeIndex {
        let mut lists: HashMap<i32, Vec<u32>> = HashMap::new();
        for (i, &code) in c.p_set_code.iter().enumerate() {
            if code >= 0 {
                lists.entry(code).or_default().push(i as u32);
            }
        }
        SetCodeIndex {
            map: lists
                .into_iter()
                .map(|(k, v)| (k, v.into_boxed_slice()))
                .collect(),
        }
    }
}

/// Lazy sorted lookup over `cn_ids` / `cn_bytes` for `Matcher::Cn` (`cn:100`, `cn:100s`).
pub struct CnIndex {
    /// `(cn_slot, str_id)` sorted by `&c.cn_bytes[cn_off[slot]..cn_off[slot+1]]`.
    entries: Box<[(u32, i32)]>,
}

impl CnIndex {
    pub fn of(c: &CardView) -> CnIndex {
        let mut entries: Vec<(u32, i32)> = c
            .cn_ids
            .iter()
            .enumerate()
            .map(|(slot, &id)| (slot as u32, id as i32))
            .collect();
        entries.sort_unstable_by(|&(a, _), &(b, _)| {
            let sa = &c.cn_bytes[c.cn_off[a as usize] as usize..c.cn_off[a as usize + 1] as usize];
            let sb = &c.cn_bytes[c.cn_off[b as usize] as usize..c.cn_off[b as usize + 1] as usize];
            sa.cmp(sb)
        });
        CnIndex {
            entries: entries.into_boxed_slice(),
        }
    }

    pub fn matching_ids(&self, c: &CardView, needle: &[u8]) -> Vec<i32> {
        let text = |slot: u32| {
            &c.cn_bytes[c.cn_off[slot as usize] as usize..c.cn_off[slot as usize + 1] as usize]
        };
        let start = self
            .entries
            .partition_point(|&(slot, _)| text(slot) < needle);
        let mut ids = Vec::new();
        for &(slot, id) in &self.entries[start..] {
            if text(slot) != needle {
                break;
            }
            ids.push(id);
        }
        ids
    }
}

/// Reorders a card-indexed `i32` column into printing-run order for `Runs::fill`.
pub fn card_col_in_run_order(c: &CardView, col: &[i32]) -> Box<[i32]> {
    let mut out = Vec::with_capacity(col.len());
    for run in c.p_card.chunk_by(|a, b| a == b) {
        out.push(col[run[0] as usize]);
    }
    out.into_boxed_slice()
}
