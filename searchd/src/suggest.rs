//! The suggest op: card_name rows ranked for a typed name as suggest.ts ranks them (its
//! rankingQueries and ranked()): exact and prefix fits first, then words, then typos.

use std::cmp::Ordering;

use memchr::memmem;
use serde_json::Value;

use crate::json_out;
use crate::layout::CardView;
use crate::loaded;
use crate::query::similarity::{Sim, fdlibm_log, least_of, rows_with, trigram_set};
use crate::query::{Clock, Res, flag, need_arr, need_str};

const FUZZY: i32 = 5;
const MOST_NAMES: usize = 10;
const TYPO_CANDIDATES: usize = 50;
const UNRANKED: f64 = 40000.0;

#[derive(Clone, Copy)]
struct Row {
    r: usize,
    card: usize,
    tier: i32,
    score: Option<f32>,
    /// NaN for null.
    listed_key: f64,
    whole: f32,
    start_whole: f32,
    shared: bool,
}

impl Row {
    fn new(c: &CardView, r: usize, tier: i32) -> Row {
        Row {
            r,
            card: c.name_card[r] as usize,
            tier,
            score: None,
            listed_key: f64::NAN,
            whole: 0.0,
            start_whole: 0.0,
            shared: false,
        }
    }
}

struct Suggest<'a> {
    c: &'a CardView<'a>,
    typed: Vec<i32>,
    typed_length: usize,
    sim: Sim,
}

/// Nulls last; `None` for null.
fn nulls_last(a: Option<i32>, b: Option<i32>) -> Ordering {
    match (a, b) {
        (None, None) => Ordering::Equal,
        (None, _) => Ordering::Greater,
        (_, None) => Ordering::Less,
        (Some(a), Some(b)) => a.cmp(&b),
    }
}

fn sign(d: f64) -> Ordering {
    if d < 0.0 {
        Ordering::Less
    } else if d > 0.0 {
        Ordering::Greater
    } else {
        Ordering::Equal
    }
}

impl<'a> Suggest<'a> {
    fn text(&self, id: i32) -> &'a [u8] {
        loaded::text(self.c, id as usize)
    }

    fn spaced(&self, r: usize) -> &'a [u8] {
        self.text(self.c.name_spaced[r])
    }

    fn prior(&self, r: usize) -> Option<i32> {
        Some(self.c.name_prior[r]).filter(|&p| p >= 0)
    }

    fn place(&self, r: usize) -> Option<i32> {
        Some(self.c.name_face_place[r]).filter(|&p| p >= 0)
    }

    fn card_rank(&self, row: &Row) -> u32 {
        self.c.card_rank[row.card]
    }

    fn whole_of(&mut self, r: usize) -> f32 {
        let spaced = self.spaced(r);
        self.sim.similarity(&self.typed, spaced)
    }

    fn start_of(&mut self, r: usize) -> f32 {
        let spaced = self.spaced(r);
        let n = spaced.len().min(self.typed_length);
        self.sim.similarity(&self.typed, &spaced[..n])
    }

    fn typo_key(&self, score: f32, whole: f32, start: f32, r: usize) -> f64 {
        let prior = self.prior(r).map_or(UNRANKED, f64::from);
        (2.0 * f64::from(score) + f64::from(whole) + f64::from(start)) / 4.0
            - f64::from(0.02f32) * fdlibm_log(prior + 1.0)
    }

    fn tie_break(&self, a: &Row, b: &Row) -> Ordering {
        nulls_last(self.prior(a.r), self.prior(b.r))
            .then(self.card_rank(a).cmp(&self.card_rank(b)))
            .then(nulls_last(self.place(a.r), self.place(b.r)))
    }

    fn by_score(&self, a: &Row, b: &Row) -> Ordering {
        sign(f64::from(b.score.unwrap_or(0.0)) - f64::from(a.score.unwrap_or(0.0)))
            .then_with(|| self.tie_break(a, b))
    }

    fn by_key(&self, a: &Row, b: &Row) -> Ordering {
        sign(b.listed_key - a.listed_key).then_with(|| self.tie_break(a, b))
    }

    fn card_order(&self, a: &Row, b: &Row) -> Ordering {
        let c = self.c;
        if a.tier != b.tier {
            return a.tier.cmp(&b.tier);
        }
        if a.score.is_some() != b.score.is_some() || (a.score.is_some() && a.score != b.score) {
            match (a.score, b.score) {
                (None, _) => return Ordering::Greater,
                (_, None) => return Ordering::Less,
                (Some(x), Some(y)) => {
                    let by = sign(f64::from(y) - f64::from(x));
                    if by != Ordering::Equal {
                        return by;
                    }
                }
            }
        }
        c.name_face_length[a.r]
            .cmp(&c.name_face_length[b.r])
            .then(nulls_last(self.place(a.r), self.place(b.r)))
    }

    fn face_order(&self, a: &Row, b: &Row) -> Ordering {
        let c = self.c;
        let whole = |r: usize| c.name_name[r] == c.name_face[r];
        whole(b.r)
            .cmp(&whole(a.r))
            .then(c.name_front[b.r].cmp(&c.name_front[a.r]))
            .then(nulls_last(self.prior(a.r), self.prior(b.r)))
            .then(c.name_name_rank[a.r].cmp(&c.name_name_rank[b.r]))
            .then(self.card_rank(a).cmp(&self.card_rank(b)))
    }

    fn named_order(&self, a: &Row, b: &Row) -> Ordering {
        let c = self.c;
        nulls_last(self.prior(a.r), self.prior(b.r))
            .then(c.name_name_length[a.r].cmp(&c.name_name_length[b.r]))
            .then(c.name_name_rank[a.r].cmp(&c.name_name_rank[b.r]))
            .then(self.card_rank(a).cmp(&self.card_rank(b)))
            .then(nulls_last(self.place(a.r), self.place(b.r)))
    }

    fn typo_order(&self, a: &Row, b: &Row) -> Ordering {
        sign(f64::from(b.score.unwrap_or(0.0)) - f64::from(a.score.unwrap_or(0.0)))
            .then_with(|| self.named_order(a, b))
    }

    fn listed_order(&self, a: &Row, b: &Row) -> Ordering {
        if a.tier != b.tier {
            return a.tier.cmp(&b.tier);
        }
        let (an, bn) = (a.listed_key.is_nan(), b.listed_key.is_nan());
        if an || bn {
            if an != bn {
                return if an {
                    Ordering::Greater
                } else {
                    Ordering::Less
                };
            }
        } else {
            let by = sign(b.listed_key - a.listed_key);
            if by != Ordering::Equal {
                return by;
            }
        }
        self.named_order(a, b)
    }

    /// suggest.ts ranked(): by_card, by_face, typo_order, typo_lead, then the placed rows.
    /// Writes the rows as JSON; returns how many, and the cards cardsAnswerReads counts.
    fn placed_rows(&mut self, matched: &[Row], out: &mut Vec<u8>) -> (usize, ReadKeys) {
        let c = self.c;
        // by_card, in first-seen order
        let mut card_slot: std::collections::HashMap<usize, usize> =
            std::collections::HashMap::new();
        let mut by_card: Vec<Row> = Vec::new();
        for row in matched {
            match card_slot.get(&row.card) {
                None => {
                    card_slot.insert(row.card, by_card.len());
                    by_card.push(*row);
                }
                Some(&at) => {
                    if self.card_order(row, &by_card[at]) == Ordering::Less {
                        by_card[at] = *row;
                    }
                }
            }
        }
        // by_face: groups in first-seen order of their face
        let mut group_of: std::collections::HashMap<i32, usize> = std::collections::HashMap::new();
        let mut groups: Vec<(i32, Vec<Row>)> = Vec::new();
        for row in &by_card {
            let face = c.name_face[row.r];
            let g = *group_of.entry(face).or_insert_with(|| {
                groups.push((face, Vec::new()));
                groups.len() - 1
            });
            groups[g].1.push(*row);
        }
        let mut placed: Vec<Row> = Vec::with_capacity(groups.len());
        for (face, mut members) in groups {
            let whole_count = members.iter().filter(|m| c.name_name[m.r] == face).count();
            stable_sort(&mut members, |a, b| self.face_order(a, b));
            let mut best = members[0];
            best.shared = members.len() != 1 && whole_count != 1;
            best.whole = self.whole_of(best.r);
            best.start_whole = if best.tier == FUZZY {
                self.start_of(best.r)
            } else {
                0.0
            };
            placed.push(best);
        }
        // typo_order and typo_lead
        let mut typos: Vec<Row> = placed.iter().filter(|p| p.tier == FUZZY).copied().collect();
        stable_sort(&mut typos, |a, b| self.typo_order(a, b));
        let similar_first = typos.first().map(|t| t.card);
        let similar_next_score = typos.get(1).and_then(|t| t.score).unwrap_or(0.0);
        let similar_next_whole = typos
            .iter()
            .take(MOST_NAMES)
            .skip(1)
            .map(|t| t.whole)
            .reduce(|best, w| if w > best { w } else { best });
        for row in placed.iter_mut() {
            row.listed_key = match row.score {
                None => f64::NAN,
                Some(score) => {
                    let prior = self.prior(row.r).map_or(UNRANKED, f64::from);
                    (2.0 * f64::from(score) + f64::from(row.whole) + f64::from(row.start_whole))
                        / 4.0
                        - f64::from(0.02f32) * fdlibm_log(prior + 1.0)
                }
            };
        }
        // typo_keys, and best_whole_key: the greatest whole, then the least card key
        let keys = ReadKeys {
            typos: typos.iter().take(MOST_NAMES).map(|t| t.card).collect(),
            best_whole: placed
                .iter()
                .reduce(|best, p| {
                    let wins = match p.whole.partial_cmp(&best.whole) {
                        Some(Ordering::Greater) => true,
                        Some(Ordering::Equal) => self.card_rank(p) < self.card_rank(best),
                        _ => false,
                    };
                    if wins { p } else { best }
                })
                .map(|p| p.card),
        };
        stable_sort(&mut placed, |a, b| self.listed_order(a, b));
        if placed.is_empty() {
            return (0, keys);
        }
        let fits = placed.iter().filter(|p| p.tier < FUZZY).count();
        let best_whole = placed
            .iter()
            .map(|p| p.whole)
            .fold(placed[0].whole, |b, w| if w > b { w } else { b });
        let mut written = 0;
        for (y, row) in placed.iter().enumerate() {
            let is_first = similar_first.is_some_and(|f| c.card_key[row.card] == c.card_key[f]);
            if !(y < MOST_NAMES || is_first) {
                continue;
            }
            if written > 0 {
                out.push(b',');
            }
            written += 1;
            out.extend_from_slice(b"{\"cardKey\":");
            json_out::uuid(out, &c.card_key[row.card]);
            out.extend_from_slice(b",\"name\":");
            json_out::str(out, self.text(c.name_name[row.r]));
            out.extend_from_slice(b",\"face\":");
            json_out::str(out, self.text(c.name_face[row.r]));
            put(out, format_args!(",\"tier\":{},\"score\":", row.tier));
            match row.score {
                Some(score) => json_out::float4(out, score),
                None => out.extend_from_slice(b"null"),
            }
            match self.prior(row.r) {
                Some(p) => put(out, format_args!(",\"prior\":{p}")),
                None => out.extend_from_slice(b",\"prior\":null"),
            }
            put(out, format_args!(",\"shared\":{},\"whole\":", row.shared));
            json_out::float4(out, row.whole);
            out.extend_from_slice(b",\"spaced\":");
            json_out::str(out, self.spaced(row.r));
            put(out, format_args!(",\"fits\":{fits},\"bestWhole\":"));
            json_out::float4(out, best_whole);
            out.extend_from_slice(b",\"similarFirstKey\":");
            match similar_first {
                Some(f) => json_out::uuid(out, &c.card_key[f]),
                None => out.extend_from_slice(b"null"),
            }
            out.extend_from_slice(b",\"similarNextScore\":");
            json_out::float4(out, similar_next_score);
            out.extend_from_slice(b",\"similarNextWhole\":");
            match similar_next_whole {
                Some(w) => json_out::float4(out, w),
                None => out.push(b'0'),
            }
            out.push(b'}');
        }
        (written, keys)
    }

    /// Closes the rows and writes the cards cardsAnswerReads counts.
    fn end_rows(&self, keys: &ReadKeys, out: &mut Vec<u8>) {
        out.extend_from_slice(b"],\"typoKeys\":[");
        for (k, &card) in keys.typos.iter().enumerate() {
            if k > 0 {
                out.push(b',');
            }
            json_out::uuid(out, &self.c.card_key[card]);
        }
        out.extend_from_slice(b"],\"bestWholeKey\":");
        match keys.best_whole {
            Some(card) => json_out::uuid(out, &self.c.card_key[card]),
            None => out.extend_from_slice(b"null"),
        }
    }
}

/// suggest.ts's typo_keys (the first typos, in typo order) and best_whole_key.
#[derive(Default)]
struct ReadKeys {
    typos: Vec<usize>,
    best_whole: Option<usize>,
}

fn put(out: &mut Vec<u8>, args: std::fmt::Arguments) {
    std::io::Write::write_fmt(out, args).unwrap();
}

/// A stable merge sort, as the reference ranking sorts.
fn stable_sort(rows: &mut [Row], mut cmp: impl FnMut(&Row, &Row) -> Ordering) {
    let n = rows.len();
    if n < 2 {
        return;
    }
    let mut tmp = rows.to_vec();
    let mut width = 1;
    while width < n {
        let mut lo = 0;
        while lo < n {
            let mid = (lo + width).min(n);
            let hi = (lo + 2 * width).min(n);
            let (mut a, mut b, mut o) = (lo, mid, lo);
            while a < mid && b < hi {
                if cmp(&rows[b], &rows[a]) == Ordering::Less {
                    tmp[o] = rows[b];
                    b += 1;
                } else {
                    tmp[o] = rows[a];
                    a += 1;
                }
                o += 1;
            }
            tmp[o..o + mid - a].copy_from_slice(&rows[a..mid]);
            o += mid - a;
            tmp[o..o + hi - b].copy_from_slice(&rows[b..hi]);
            lo += 2 * width;
        }
        rows.copy_from_slice(&tmp);
        width *= 2;
    }
}

/// Rows whose folded name holds `needle` (suggest-engine.ts rowsHolding), ascending.
fn rows_holding(c: &CardView, needle: &[u8]) -> Vec<usize> {
    let (blob, off) = (c.name_blob, c.name_blob_off);
    let rows = off.len() - 1;
    let mut out = Vec::new();
    let finder = memmem::Finder::new(needle);
    let mut from = 0;
    while from < blob.len() {
        let Some(at) = (if needle.is_empty() {
            Some(from)
        } else {
            finder.find(&blob[from..]).map(|p| from + p)
        }) else {
            break;
        };
        // the row whose name holds `at`
        let r = off[1..rows + 1].partition_point(|&end| end as usize <= at);
        if r >= rows {
            break;
        }
        if at + needle.len() < off[r + 1] as usize {
            out.push(r);
            from = off[r + 1] as usize;
        } else {
            from = at + 1;
        }
    }
    out
}

/// ` ${spaced}` holds ` ${typed}`.
fn or_belongs(spaced: &[u8], typed: &[u8]) -> bool {
    spaced.starts_with(typed)
        || (0..spaced.len()).any(|z| spaced[z] == b' ' && spaced[z + 1..].starts_with(typed))
}

/// The word test `(^| )w1.* w2.* …` over a spaced name: the typed words in order, each
/// starting a word. Taking each word at its earliest place leaves the most room for the
/// rest, so the earliest places answer.
fn words_in_order(spaced: &[u8], words: &[&[u8]]) -> bool {
    let Some((first, rest)) = words.split_first() else {
        return true;
    };
    let finder = memmem::Finder::new(first);
    let mut at = None;
    let mut from = 0;
    while let Some(p) = finder.find(&spaced[from..]).map(|p| from + p) {
        if p == 0 || spaced[p - 1] == b' ' {
            at = Some(p + first.len());
            break;
        }
        from = p + 1;
    }
    let Some(mut at) = at else {
        return false;
    };
    for word in rest {
        let mut needle = Vec::with_capacity(word.len() + 1);
        needle.push(b' ');
        needle.extend_from_slice(word);
        match memmem::find(&spaced[at..], &needle) {
            Some(p) => at += p + needle.len(),
            None => return false,
        }
    }
    true
}

pub fn suggest(c: &CardView, clock: &mut Clock, req: &Value, out: &mut Vec<u8>) -> Res<()> {
    let typed_folded = need_str(req, "typedFolded")?.as_bytes();
    let typed_spaced_text = need_str(req, "typedSpaced")?;
    let ts = typed_spaced_text.as_bytes();
    let words = |key: &str| -> Res<Vec<&[u8]>> {
        Ok(need_arr(req, key)?
            .iter()
            .filter_map(Value::as_str)
            .map(str::as_bytes)
            .collect())
    };
    let read_words = words("readWords")?;
    let marked_words = words("markedWords")?;
    let joined_by_or = flag(req, "joinedByOr");
    // suggest.ts's "every" statement (cardsAnswerReads) skips the starts shortcut.
    let every = flag(req, "every");
    let mut g = Suggest {
        c,
        typed: trigram_set(typed_spaced_text),
        typed_length: typed_spaced_text.encode_utf16().count(),
        sim: Sim::default(),
    };
    let spaced_words: Vec<&[u8]> = ts.split(|&b| b == b' ').collect();
    let word_hit = |spaced: &[u8]| words_in_order(spaced, &spaced_words);
    let rows_total = c.name_card.len();
    out.extend_from_slice(b"\"ok\":true,\"rows\":[");
    if typed_folded.len() < 2 {
        g.end_rows(&ReadKeys::default(), out);
        return Ok(());
    }
    let folded = |r: usize| loaded::text(c, c.name_folded[r] as usize);
    if marked_words.is_empty() && !every {
        // a run of the rows in folded-name order
        let lo = c
            .name_by_folded
            .partition_point(|&r| folded(r as usize) < typed_folded);
        let starts: Vec<Row> = c.name_by_folded[lo..]
            .iter()
            .map(|&r| r as usize)
            .take_while(|&r| folded(r).starts_with(typed_folded))
            .filter(|&r| !joined_by_or || or_belongs(g.spaced(r), ts))
            .map(|r| {
                Row::new(
                    c,
                    r,
                    if folded(r).len() == typed_folded.len() {
                        1
                    } else {
                        2
                    },
                )
            })
            .collect();
        clock.tick()?;
        let mark = out.len();
        let (written, keys) = g.placed_rows(&starts, out);
        if written == MOST_NAMES {
            g.end_rows(&keys, out);
            return Ok(());
        }
        out.truncate(mark);
    }
    // fits: a UNION, so a row found both ways with the same tier counts once
    let in_folded_rows = rows_holding(c, typed_folded);
    let mut in_folded = vec![false; rows_total];
    for &r in &in_folded_rows {
        in_folded[r] = true;
    }
    let longest = read_words
        .iter()
        .copied()
        .fold(&b""[..], |l, w| if w.len() > l.len() { w } else { l });
    let mut both = in_folded.clone();
    if longest.is_empty() {
        both.fill(true);
    } else {
        for r in rows_holding(c, longest) {
            both[r] = true;
        }
    }
    let mut rows: Vec<Row> = Vec::new();
    for r in (0..rows_total).filter(|&r| both[r]) {
        clock.tick()?;
        let name_matched = loaded::text(c, c.name_name_matched[r] as usize);
        if !marked_words
            .iter()
            .all(|w| w.is_empty() || memmem::find(name_matched, w).is_some())
        {
            continue;
        }
        let sp = g.spaced(r);
        if joined_by_or && !or_belongs(sp, ts) {
            continue;
        }
        let hit = word_hit(sp);
        let mut tier_in = 0;
        if in_folded[r] {
            let f = folded(r);
            tier_in = if f == typed_folded {
                1
            } else if f.starts_with(typed_folded) {
                2
            } else if hit {
                3
            } else {
                4
            };
            rows.push(Row::new(c, r, tier_in));
        }
        if hit {
            let f = folded(r);
            let pieces = read_words
                .iter()
                .all(|w| w.is_empty() || memmem::find(f, w).is_some());
            if pieces && tier_in != 3 {
                rows.push(Row::new(c, r, 3));
            }
        }
    }
    if !joined_by_or {
        let candidates = rows_with(
            c.idx_spaced_names_keys,
            c.idx_spaced_names_off,
            c.idx_spaced_names_items,
            &g.typed,
            least_of(0.5, g.typed.len()),
            rows_total,
        );
        let mut typo_matches = Vec::new();
        for r in candidates.into_iter().map(|r| r as usize) {
            clock.tick()?;
            let typed = std::mem::take(&mut g.typed);
            let score = g.sim.word_similarity(&typed, g.spaced(r));
            g.typed = typed;
            if f64::from(score) < 0.5 {
                continue;
            }
            let mut row = Row::new(c, r, FUZZY);
            row.score = Some(score);
            let (whole, start) = (g.whole_of(r), g.start_of(r));
            row.listed_key = g.typo_key(score, whole, start, r);
            typo_matches.push(row);
        }
        let (mut by_s, mut by_k) = (typo_matches.clone(), typo_matches);
        stable_sort(&mut by_s, |a, b| g.by_score(a, b));
        stable_sort(&mut by_k, |a, b| g.by_key(a, b));
        let a = by_s.len().min(TYPO_CANDIDATES);
        let mut taken = vec![false; rows_total];
        for row in &by_s[..a] {
            taken[row.r] = true;
            rows.push(*row);
        }
        for row in &by_k[..a] {
            if !taken[row.r] {
                taken[row.r] = true;
                rows.push(*row);
            }
        }
    }
    let (_, keys) = g.placed_rows(&rows, out);
    g.end_rows(&keys, out);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tests_words_in_order_as_the_pattern_does() {
        fn w(t: &str) -> Vec<&[u8]> {
            t.split(' ').map(str::as_bytes).collect()
        }
        assert!(words_in_order(b"lightning bolt", &w("light")));
        assert!(words_in_order(b"lightning bolt", &w("light bo")));
        assert!(words_in_order(b"the lightning bolt", &w("light bo")));
        assert!(!words_in_order(b"enlightning bolt", &w("light")));
        assert!(!words_in_order(b"bolt lightning", &w("light bo")));
        assert!(words_in_order(b"a b a c", &w("a c")));
        assert!(words_in_order(b"ab ab c", &w("ab c")));
    }

    #[test]
    fn sorts_stably() {
        let mut rows: Vec<Row> = (0..37)
            .map(|k| Row {
                r: k,
                card: k % 5,
                tier: (k % 3) as i32,
                score: None,
                listed_key: f64::NAN,
                whole: 0.0,
                start_whole: 0.0,
                shared: false,
            })
            .collect();
        stable_sort(&mut rows, |a, b| a.tier.cmp(&b.tier));
        let order: Vec<(i32, usize)> = rows.iter().map(|r| (r.tier, r.r)).collect();
        let mut want = order.clone();
        want.sort();
        assert_eq!(order, want);
    }
}
