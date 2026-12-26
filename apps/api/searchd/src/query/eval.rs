use std::borrow::Cow;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use memchr::memmem;

use super::bits;
use super::decimal::ExactNumber;
use super::indexes::KwPosting;
use super::matcher::{Matcher, ReFastPath, matches, matches_raw};
use super::ops::{
    Against, By, Cmp, FLAVOR_TEXT, FULL_ORACLE_TEXT, GAMES, LangFilter, MANA_CAP, NumCol,
    ORACLE_TEXT, Op, STR_COLLECTOR_NUMBER, STR_FOLDED_ARTIST, STR_FOLDED_KEYWORDS, STR_NAME,
    STR_TYPE_LINE, Side, TILDE_FULL_ORACLE_TEXT, TILDE_ORACLE_TEXT, WATERMARKS, colour_bit,
};
use super::results::shop_rows_disjoint;
use super::texts::{Texts, Trigrams};
use super::{
    Bits, Clock, F, Memo, NUL, Q, Res, Stop, T, and3, fail, get, ones, ones_below, or3, set, tri,
};
use crate::layout::{
    COLOUR_MASKS, CardIndex, CardView, FINISH_ETCHED, FINISH_FOIL, FINISH_NONFOIL, LineIndex,
    PRICE_STEPS, StockView,
};
use crate::loaded::{self, Marks};
use crate::regex_engine::StartPrefix;

const WORDS_A_LOOK: usize = 64;
/// A domain of fewer printings than this is scanned one printing at a time, which saves
/// marking its texts in a set as long as all the snapshot's texts.
const SMALL_DOM: usize = 512;

fn is_small_dom(dom: &[u64]) -> bool {
    bits::words_with(dom, SMALL_DOM).is_none()
}

pub(super) fn each(
    words: usize,
    deadline: Instant,
    dom: &[u64],
    want: bool,
    mut f: impl FnMut(usize) -> Res<u8>,
) -> Res<Bits> {
    let target = if want { T } else { F };
    let mut out = vec![0u64; words];
    for (w, &word) in dom.iter().enumerate() {
        if w % WORDS_A_LOOK == WORDS_A_LOOK - 1 && Instant::now() > deadline {
            return Err(Stop::TimedOut);
        }
        let (mut m, mut acc) = (word, 0u64);
        while m != 0 {
            let low = m.isolate_lowest_one();
            let i = w << 6 | m.trailing_zeros() as usize;
            m ^= low;
            if f(i)? == target {
                acc |= low;
            }
        }
        out[w] = acc;
    }
    Ok(out)
}

fn of_id(id: i32, f: impl FnOnce(usize) -> bool) -> u8 {
    if id < 0 { NUL } else { tri(f(id as usize)) }
}

fn mark_into(need: &mut [u64], col: &[i32], dom: &[u64]) {
    for i in ones(dom) {
        if col[i] >= 0 {
            set(need, col[i] as usize);
        }
    }
}

fn broad(q: &Q, dom: &[u64]) -> bool {
    2 * bits::count(dom) > q.n
}

pub(crate) fn marked(col: &[i32], dom: &[u64], n: usize) -> Bits {
    let mut need = vec![0; n.div_ceil(64)];
    mark_into(&mut need, col, dom);
    need
}

fn matching(q: &mut Q, need: &[u64], m: &Matcher) -> Res<Bits> {
    let mut val = vec![0u64; need.len()];
    for id in ones(need) {
        if matches(q.c, &mut q.clock, &mut q.scratch, m, id)? {
            set(&mut val, id);
        }
    }
    Ok(val)
}

fn holding(q: &mut Q, need: &[u64], needle: &[u8]) -> Res<Bits> {
    let finder = memmem::Finder::new(needle);
    let mut val = vec![0u64; need.len()];
    for id in ones(need) {
        q.clock.tick()?;
        if needle.is_empty() || finder.find(q.text(id)).is_some() {
            set(&mut val, id);
        }
    }
    Ok(val)
}

fn tuples_holding(q: &Q, need_t: &[u64], val: &[u64]) -> Bits {
    let mut out = vec![0u64; need_t.len()];
    for t in ones(need_t) {
        if q.tuple(t)
            .iter()
            .any(|&id| id >= 0 && get(val, id as usize))
        {
            set(&mut out, t);
        }
    }
    out
}

fn tuple_strings(q: &Q, need_t: &[u64]) -> Bits {
    let mut need = vec![0u64; q.strings().div_ceil(64)];
    for t in ones(need_t) {
        for &id in q.tuple(t) {
            if id >= 0 {
                set(&mut need, id as usize);
            }
        }
    }
    need
}

fn tuple_joined(q: &Q, t: usize, out: &mut Vec<u8>) {
    out.clear();
    for (k, &id) in q.tuple(t).iter().filter(|&&id| id >= 0).enumerate() {
        if k > 0 {
            out.push(b'\n');
        }
        out.extend_from_slice(q.text(id as usize));
    }
}

enum Values<'a> {
    Many(&'a [f64]),
    One(f64),
}

impl Values<'_> {
    fn as_slice(&self) -> &[f64] {
        match self {
            Values::Many(v) => v,
            Values::One(v) => std::slice::from_ref(v),
        }
    }
}

fn pt_value(q: &Q<'_>, i: usize) -> f64 {
    let c = q.c;
    let (pw, tu) = (q.ntuple(c.p_f_pow[i]), q.ntuple(c.p_f_tou[i]));
    let at = |v: &[f64], k: usize| v.get(k).copied().unwrap_or(f64::NAN);
    let own = at(pw, 0) + at(tu, 0);
    let first = at(pw, 1) + at(tu, 1);
    if own.is_nan() { first } else { own }
}

fn side_values<'a>(q: &Q<'a>, side: Side, i: usize) -> Values<'a> {
    let c = q.c;
    match side {
        Side::Pt => Values::One(pt_value(q, i)),
        Side::Pow => Values::Many(q.ntuple(c.p_f_pow[i])),
        Side::Tou => Values::Many(q.ntuple(c.p_f_tou[i])),
        Side::Loy => Values::Many(q.ntuple(c.p_f_loy[i])),
        Side::Mv => Values::Many(q.ntuple(c.p_f_mv[i])),
    }
}

fn ntup_exact<'a>(q: &Q<'a>) -> &'a [ExactNumber] {
    q.loaded.card_part.ntup_exact()
}

#[inline]
fn stat_column<'a>(c: &crate::layout::CardView<'a>, stat: Side) -> Option<&'a [i32]> {
    Some(match stat {
        Side::Pow => c.p_f_pow,
        Side::Tou => c.p_f_tou,
        Side::Loy => c.p_f_loy,
        Side::Mv => c.p_f_mv,
        Side::Pt => return None,
    })
}

fn some_vs_stat(q: &Q, cmp: Cmp, stat: Side, i: usize, v: f64) -> bool {
    !v.is_nan()
        && side_values(q, stat, i)
            .as_slice()
            .iter()
            .any(|&o| !o.is_nan() && cmp.test(v, o))
}

fn compare(q: &Q, by: &By, i: usize, v: Option<f64>) -> u8 {
    match (by.against, v) {
        (Against::Number(_), None) => NUL,
        (Against::Number(n), Some(v)) => tri(n.cmp_f64(v).is_some_and(|o| by.cmp.test_ord(o))),
        (Against::Stat(_), None) => F,
        (Against::Stat(stat), Some(v)) => tri(some_vs_stat(q, by.cmp, stat, i, v)),
    }
}

/// The plain reading of a price against a number or a stat, which the tests hold the
/// faster ones to.
#[cfg(test)]
fn compare_cents(q: &Q, by: &By, i: usize, cents: i64) -> u8 {
    if cents < 0 {
        return F;
    }
    let holds = |n: ExactNumber| n.cmp_cents(cents).is_some_and(|o| by.cmp.test_ord(o));
    tri(match by.against {
        Against::Number(n) => holds(n),
        Against::Stat(stat) => side_values(q, stat, i)
            .as_slice()
            .iter()
            .any(|&o| holds(ExactNumber::of_f64(o))),
    })
}

const CENTS_MAX_U: u64 = (i64::MAX as u64) + 1;

/// Precomputed per-`ntup` predicate for comparing a non-negative `i64` price in cents
/// against a stat tuple (`Mv`, `Pow`, `Tou`, `Loy`).
#[derive(Clone, Copy)]
enum TupleCentsPred {
    /// `0 <= c < limit` (since negative `i64 as u64 >= CENTS_MAX_U >= limit`).
    Below(u64),
    /// `lo <= c <= i64::MAX`, checked as `(c as u64).wrapping_sub(lo) < CENTS_MAX_U - lo`.
    AtLeast(u64),
    /// Exact match on one value (`0..CENTS_MAX_U`), or `u64::MAX` for never.
    Only(u64),
    /// Any `c >= 0` except `skip` (`u64::MAX` means no skip, i.e., every `c >= 0`).
    AllExcept(u64),
    /// Multi-face `=` fallback to slice scan.
    Slice,
}

impl TupleCentsPred {
    fn of(cmp: Cmp, stats: &[ExactNumber]) -> TupleCentsPred {
        match cmp {
            Cmp::Lt => {
                let hi = stats
                    .iter()
                    .filter_map(ExactNumber::cents_cuts)
                    .map(|(eq, _)| eq)
                    .max()
                    .unwrap_or(0);
                TupleCentsPred::Below(hi)
            }
            Cmp::Le => {
                let hi = stats
                    .iter()
                    .filter_map(ExactNumber::cents_cuts)
                    .map(|(_, gt)| gt)
                    .max()
                    .unwrap_or(0);
                TupleCentsPred::Below(hi)
            }
            Cmp::Ge => {
                let lo = stats
                    .iter()
                    .filter_map(ExactNumber::cents_cuts)
                    .map(|(eq, _)| eq)
                    .min()
                    .unwrap_or(CENTS_MAX_U);
                TupleCentsPred::AtLeast(lo)
            }
            Cmp::Gt => {
                let lo = stats
                    .iter()
                    .filter_map(ExactNumber::cents_cuts)
                    .map(|(_, gt)| gt)
                    .min()
                    .unwrap_or(CENTS_MAX_U);
                TupleCentsPred::AtLeast(lo)
            }
            Cmp::Eq => {
                let mut found: Option<u64> = None;
                for (eq, gt) in stats.iter().filter_map(ExactNumber::cents_cuts) {
                    if eq < gt {
                        match found {
                            None => found = Some(eq),
                            Some(prev) if prev == eq => {}
                            Some(_) => return TupleCentsPred::Slice,
                        }
                    }
                }
                TupleCentsPred::Only(found.unwrap_or(u64::MAX))
            }
            Cmp::Ne => {
                let mut saw_any = false;
                let mut common_eq: Option<Option<u64>> = None;
                for (eq, gt) in stats.iter().filter_map(ExactNumber::cents_cuts) {
                    saw_any = true;
                    let this_eq = (eq < gt).then_some(eq);
                    common_eq = Some(match common_eq {
                        None => this_eq,
                        Some(prev) if prev == this_eq => prev,
                        Some(_) => None,
                    });
                }
                if !saw_any {
                    return TupleCentsPred::Below(0);
                }
                match common_eq.flatten() {
                    Some(v) => TupleCentsPred::AllExcept(v),
                    None => TupleCentsPred::AllExcept(u64::MAX),
                }
            }
        }
    }

    #[inline(always)]
    fn test(self, cents: i64, cmp: Cmp, stats: &[ExactNumber]) -> bool {
        let u = cents as u64;
        match self {
            TupleCentsPred::Below(limit) => u < limit,
            TupleCentsPred::AtLeast(lo) => u.wrapping_sub(lo) < CENTS_MAX_U - lo,
            TupleCentsPred::Only(v) => u < CENTS_MAX_U && u == v,
            TupleCentsPred::AllExcept(skip) => u < CENTS_MAX_U && u != skip,
            TupleCentsPred::Slice => cents_match_slice(cmp, stats, cents),
        }
    }
}

fn build_tuple_preds(q: &Q, cmp: Cmp) -> Vec<TupleCentsPred> {
    let exact = ntup_exact(q);
    let off = q.c.ntup_off;
    let count = off.len().saturating_sub(1);
    (0..count)
        .map(|t| TupleCentsPred::of(cmp, &exact[off[t] as usize..off[t + 1] as usize]))
        .collect()
}

/// Evaluates `cents` against a stat column using precomputed per-tuple cutoffs, across every
/// printing `0..n` in word order (for fast dense scans).
fn eval_price_vs_stat_col(
    q: &Q,
    col: &[i32],
    prices: &[i64],
    cmp: Cmp,
    preds: &[TupleCentsPred],
) -> Bits {
    let exact = ntup_exact(q);
    let off = q.c.ntup_off;
    let mut out = vec![0u64; q.w];
    match cmp {
        Cmp::Lt | Cmp::Le => {
            let limits: Vec<u64> = preds
                .iter()
                .map(|p| match *p {
                    TupleCentsPred::Below(limit) => limit,
                    _ => unreachable!(),
                })
                .collect();
            for (w, (p_chunk, t_chunk)) in prices.chunks(64).zip(col.chunks(64)).enumerate() {
                let mut word = 0u64;
                for (bit, (&cents, &t)) in p_chunk.iter().zip(t_chunk).enumerate() {
                    if t >= 0 && (cents as u64) < limits[t as usize] {
                        word |= 1u64 << bit;
                    }
                }
                out[w] = word;
            }
        }
        Cmp::Ge | Cmp::Gt => {
            let los: Vec<u64> = preds
                .iter()
                .map(|p| match *p {
                    TupleCentsPred::AtLeast(lo) => lo,
                    _ => unreachable!(),
                })
                .collect();
            for (w, (p_chunk, t_chunk)) in prices.chunks(64).zip(col.chunks(64)).enumerate() {
                let mut word = 0u64;
                for (bit, (&cents, &t)) in p_chunk.iter().zip(t_chunk).enumerate() {
                    if t >= 0 {
                        let lo = los[t as usize];
                        if (cents as u64).wrapping_sub(lo) < CENTS_MAX_U - lo {
                            word |= 1u64 << bit;
                        }
                    }
                }
                out[w] = word;
            }
        }
        _ => {
            for (w, (p_chunk, t_chunk)) in prices.chunks(64).zip(col.chunks(64)).enumerate() {
                let mut word = 0u64;
                for (bit, (&cents, &t)) in p_chunk.iter().zip(t_chunk).enumerate() {
                    if t >= 0 {
                        let tu = t as usize;
                        if preds[tu].test(
                            cents,
                            cmp,
                            &exact[off[tu] as usize..off[tu + 1] as usize],
                        ) {
                            word |= 1u64 << bit;
                        }
                    }
                }
                out[w] = word;
            }
        }
    }
    out
}

#[inline]
fn cents_match_slice(cmp: Cmp, stats: &[ExactNumber], cents: i64) -> bool {
    cents >= 0
        && stats
            .iter()
            .any(|n| n.cmp_cents(cents).is_some_and(|o| cmp.test_ord(o)))
}

/// Counts the braced symbols holding one of the colours in `mask`, as Postgres's
/// `regexp_count(cost, '\{[^}]*[colours][^}]*\}')` does.
pub(crate) fn devotion_count(cost: &[u8], mask: u8) -> i64 {
    let (mut count, mut at) = (0, 0);
    while let Some(open) = memchr::memchr(b'{', &cost[at..]) {
        let inside = at + open + 1;
        let Some(close) = memchr::memchr(b'}', &cost[inside..]) else {
            break;
        };
        if cost[inside..inside + close]
            .iter()
            .any(|&b| colour_bit(b) & mask != 0)
        {
            count += 1;
        }
        at = inside + close + 1;
    }
    count
}

fn count_of(p: &[u8], sym: &[u8]) -> usize {
    let (mut count, mut i) = (0, 0);
    while i + sym.len() <= p.len() {
        if p[i..].starts_with(sym) {
            count += 1;
            i += sym.len();
        } else {
            i += 1;
        }
    }
    count
}

fn generic_at(p: &[u8], i: usize) -> Option<(usize, u128)> {
    let mut k = i + 1;
    let mut v: u128 = 0;
    while k < p.len() && p[k].is_ascii_digit() {
        v = (v * 10 + u128::from(p[k] - b'0')).min(MANA_CAP);
        k += 1;
    }
    (p[i] == b'{' && k > i + 1 && k < p.len() && p[k] == b'}').then_some((k, v))
}

fn mana_test(
    scratch: &mut Vec<u8>,
    cmp: Cmp,
    generic: u128,
    symbols: &[(Vec<u8>, i64)],
    p: &[u8],
) -> bool {
    let mut g: u128 = 0;
    let mut i = 0;
    while i < p.len() {
        if let Some((end, v)) = generic_at(p, i) {
            g = (g + v).min(MANA_CAP);
            i = end;
        }
        i += 1;
    }
    let (mut all_syms, mut no_more) = (true, true);
    for (sym, want) in symbols {
        let count = count_of(p, sym) as i64;
        all_syms &= count >= *want;
        no_more &= count <= *want;
    }
    let has_all = !p.is_empty() && g >= generic && all_syms;
    match cmp {
        Cmp::Ge => return has_all,
        Cmp::Eq | Cmp::Gt if !has_all => return false,
        Cmp::Ne if !has_all => return true,
        Cmp::Le | Cmp::Lt if g > generic || !no_more => return false,
        _ => {}
    }
    scratch.clear();
    let mut i = 0;
    while i < p.len() {
        if let Some((end, _)) = generic_at(p, i) {
            i = end + 1;
            continue;
        }
        scratch.push(p[i]);
        i += 1;
    }
    for (sym, _) in symbols {
        if scratch.is_empty() {
            break;
        }
        let (mut w, mut i) = (0, 0);
        while i < scratch.len() {
            if scratch[i..].starts_with(sym) {
                i += sym.len();
            } else {
                scratch[w] = scratch[i];
                w += 1;
                i += 1;
            }
        }
        scratch.truncate(w);
    }
    let has_no_others = scratch.is_empty() && g <= generic && no_more;
    let same = has_all && has_no_others;
    match cmp {
        Cmp::Eq => same,
        Cmp::Ne => !same,
        Cmp::Ge => has_all,
        Cmp::Gt => has_all && !same,
        Cmp::Le => has_no_others,
        Cmp::Lt => has_no_others && !same,
    }
}

fn num_col(q: &Q, col: NumCol, i: usize) -> Option<f64> {
    let c = q.c;
    let card = c.p_card[i] as usize;
    Some(match col {
        NumCol::Artists => {
            if c.p_artist_count[i] < 0 {
                return None;
            }
            f64::from(c.p_artist_count[i])
        }
        NumCol::Year => f64::from(c.p_year[i]),
        NumCol::CollectorValue => c.p_collector_value[i],
        NumCol::Prints => f64::from(c.card_prints[card]),
        NumCol::PaperPrints => f64::from(c.card_paper_prints[card]),
        NumCol::Sets => f64::from(c.card_sets[card]),
        NumCol::PaperSets => f64::from(c.card_paper_sets[card]),
        NumCol::Illustrations => f64::from(c.card_illustrations[card]),
        NumCol::Edhrec => {
            if c.p_edhrec[i] < 0 {
                return None;
            }
            f64::from(c.p_edhrec[i])
        }
    })
}

/// The tags of a name that aren't hidden, with those under them, each once.
fn named_tags(q: &Q, key: &[u8]) -> Vec<usize> {
    let c = q.c;
    let hidden = q.hidden_flags();
    let Some(at) = q
        .str_id(key)
        .and_then(|id| c.tag_name_keys.binary_search(&(id as u32)).ok())
    else {
        return Vec::new();
    };
    let mut visited = HashSet::new();
    let mut stack = Vec::new();
    let mut out = Vec::new();
    for &t in &c.tag_name_items[c.tag_name_off[at] as usize..c.tag_name_off[at + 1] as usize] {
        let t = t as usize;
        if !hidden[t] && visited.insert(t) {
            stack.push(t);
            out.push(t);
        }
    }
    while let Some(t) = stack.pop() {
        for &child in
            &c.tag_child_items[c.tag_child_off[t] as usize..c.tag_child_off[t + 1] as usize]
        {
            let child = child as usize;
            if visited.insert(child) {
                stack.push(child);
                if !hidden[child] {
                    out.push(child);
                }
            }
        }
    }
    out
}

/// Whether `hay` holds `needle`. Quicker for one short text than building a Finder.
#[inline]
fn holds_bytes(hay: &[u8], needle: &[u8]) -> bool {
    let Some((&first, rest)) = needle.split_first() else {
        return true;
    };
    let Some(limit) = hay.len().checked_sub(needle.len()) else {
        return false;
    };
    let end = limit + 1;
    let mut at = 0;
    while let Some(pos) = memchr::memchr(first, &hay[at..end]) {
        let start = at + pos + 1;
        if hay[start..start + rest.len()] == *rest {
            return true;
        }
        at = start;
    }
    false
}

/// What `name_plain_word` looks for, and the last names it looked at with their answers. A
/// card's printings share a name and lie together.
struct PlainScan<'a> {
    folded: &'a [u8],
    matched: &'a [u8],
    trigram: bool,
    more: bool,
    target: u8,
    last_folded: (i32, bool),
    last_matched: (i32, bool),
}

/// The printings of one word of the domain that answer `scan.target`. Kept out of line so
/// that skipping empty words stays quick.
#[inline(never)]
fn name_plain_word(q: &mut Q, w: usize, mut m: u64, scan: &mut PlainScan<'_>) -> Res<u64> {
    let c = q.c;
    let cached = |id: i32, needle: &[u8], last: &mut (i32, bool)| {
        if id < 0 {
            return NUL;
        }
        if id == last.0 {
            return tri(last.1);
        }
        let hit = holds_bytes(loaded::text(c, id as usize), needle);
        *last = (id, hit);
        tri(hit)
    };
    let mut acc = 0u64;
    while m != 0 {
        q.clock.tick()?;
        let low = m.isolate_lowest_one();
        let i = w << 6 | m.trailing_zeros() as usize;
        m ^= low;
        let in_name = cached(c.p_folded_name[i], scan.folded, &mut scan.last_folded);
        let name_more = if scan.more && in_name != F {
            cached(c.p_name_matched[i], scan.matched, &mut scan.last_matched)
        } else {
            T
        };
        let shown = c.p_flavor_present[i];
        let (in_flavor, flavor_more) = if shown == F {
            (F, T)
        } else {
            let fl = of_id(c.p_flavor_folded[i], |id| {
                holds_bytes(loaded::text(c, id), scan.folded)
            });
            let fm = if scan.more && fl != F {
                of_id(c.p_flavor_whole_matched[i], |id| {
                    holds_bytes(loaded::text(c, id), scan.matched)
                })
            } else {
                T
            };
            (fl, fm)
        };
        if super::name_index::plain_tri(
            shown,
            scan.trigram,
            in_name,
            in_flavor,
            name_more,
            flavor_more,
        ) == scan.target
        {
            acc |= low;
        }
    }
    Ok(acc)
}

pub(crate) fn name_plain_scan(
    q: &mut Q,
    folded: &[u8],
    matched: &[u8],
    trigram: bool,
    more: bool,
    dom: &[u64],
    want: bool,
) -> Res<Bits> {
    q.clock.check()?;
    let mut out = vec![0u64; q.w];
    let mut scan = PlainScan {
        folded,
        matched,
        trigram,
        more,
        target: if want { T } else { F },
        last_folded: (-1, false),
        last_matched: (-1, false),
    };
    for (chunk, words) in dom.chunks(4).enumerate() {
        if words.iter().fold(0, |any, word| any | word) == 0 {
            continue;
        }
        for (at, &word) in words.iter().enumerate().filter(|&(_, &word)| word != 0) {
            let w = chunk * 4 + at;
            out[w] = name_plain_word(q, w, word, &mut scan)?;
        }
    }
    Ok(out)
}

/// The type words both patterns look for, or None if either looks for anything else. A
/// word with other punctuation than a type can have needs the patterns themselves.
fn parse_type_known_words(line: &Matcher, given: &Matcher) -> Option<Vec<String>> {
    let (line, true, false) = line.re_parts()? else {
        return None;
    };
    let (given, true, false) = given.re_parts()? else {
        return None;
    };
    let words = line.strip_prefix(r"(^|\s)(")?.strip_suffix(r")(\s|$)")?;
    let same = given
        .strip_prefix(r"(^|\n)~ is also an? ([^.\n]*[ ,])?(")?
        .strip_suffix(r")([ ,.\n]|$)")?;
    let in_type = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'\'');
    let is_type = |word: &str| !word.is_empty() && word.bytes().all(in_type);
    (words == same && words.split('|').all(is_type))
        .then(|| words.split('|').map(str::to_ascii_lowercase).collect())
}

/// Answers a leaf from `terms` of the printings' postings. `unknown` is the term of those
/// it can't tell about.
fn printings<'a>(
    q: &Q<'a>,
    terms: impl IntoIterator<Item = usize>,
    unknown: Option<usize>,
    dom: &[u64],
    want: bool,
) -> Cow<'a, [u64]> {
    let postings = q.c.postings();
    if want {
        postings.any(terms)
    } else {
        postings.none(terms.into_iter().chain(unknown), dom).into()
    }
}

fn type_words<'a>(q: &Q<'a>, words: &[String], dom: &[u64], want: bool) -> Cow<'a, [u64]> {
    let c = q.c;
    let unknown = c.postings().terms(CardIndex::Types as usize).start;
    let found = words
        .iter()
        .filter_map(|word| loaded::pool_find(c.types_off, c.types_bytes, word.as_bytes()))
        .map(|word| unknown + 1 + word as usize);
    printings(q, found, Some(unknown), dom, want)
}

pub(crate) fn eval_type_known_scan(
    q: &mut Q,
    line: &Matcher,
    given: &Matcher,
    dom: &[u64],
    want: bool,
) -> Res<Bits> {
    let c = q.c;
    let w = q.w;
    let end = q.clock.deadline();
    let lines = matching(q, &marked(c.p_type_line, dom, q.strings()), line)?;
    let mut memo = Memo::new(q.tuples());
    let mut joined = Vec::new();
    let also_a = memmem::Finder::new(b"~ is also a");
    let mut clock = std::mem::replace(&mut q.clock, Clock::new(Duration::ZERO));
    let qr = &*q;
    let r = each(w, end, dom, want, |i| {
        let a = of_id(c.p_type_line[i], |id| get(&lines, id));
        let tt = c.p_f_tilde[i];
        let b = if tt < 0 {
            NUL
        } else if !get(c.bits_also_a, i) {
            F
        } else {
            let t = tt as usize;
            let v = match memo.get(t) {
                Some(v) => v,
                None => {
                    tuple_joined(qr, t, &mut joined);
                    let v =
                        also_a.find(&joined).is_some() && matches_raw(&mut clock, given, &joined)?;
                    memo.put(t, v);
                    v
                }
            };
            tri(v)
        };
        Ok(or3(a, b))
    });
    q.clock = clock;
    r
}

/// The printings with a colour value `table` allows.
fn colours<'a>(
    q: &Q<'a>,
    index: CardIndex,
    table: &[bool; 256],
    dom: &[u64],
    want: bool,
) -> Cow<'a, [u64]> {
    let unknown = q.c.postings().terms(index as usize).start;
    let values = if index == CardIndex::Mana { 64 } else { 32 };
    let allowed = (0..values)
        .filter(|&v| table[v])
        .fold(0u64, |allowed, v| allowed | 1 << v);
    let common = |mask: &u32| index != CardIndex::Mana && u64::from(*mask) == allowed;
    if let Some(at) = COLOUR_MASKS.iter().position(common) {
        let term = unknown + 1 + values + at;
        return printings(q, [term], Some(unknown), dom, want);
    }
    // A printing has one identity and makes one group of colours, so the fewer values
    // answer.
    let one_each = index != CardIndex::FaceColours;
    let (some, want) = if one_each && allowed.count_ones() as usize > values / 2 {
        (!allowed & (!0 >> (64 - values)), !want)
    } else {
        (allowed, want)
    };
    let terms = ones(std::slice::from_ref(&some)).map(|v| unknown + 1 + v);
    printings(q, terms, Some(unknown), dom, want)
}

/// The printings with a stat that compares so with a number, or None against another stat.
fn stat<'a>(q: &Q<'a>, side: Side, by: &By, dom: &[u64], want: bool) -> Option<Cow<'a, [u64]>> {
    let Against::Number(number) = by.against else {
        return None;
    };
    let column = match side {
        Side::Mv => 0,
        Side::Pow => 1,
        Side::Tou => 2,
        Side::Loy => 3,
        Side::Pt => return None,
    };
    let c = q.c;
    let from = c.stats_off[column] as usize;
    let values = &c.stats_values[from..c.stats_off[column + 1] as usize];
    let first = c.postings().terms(CardIndex::Stats as usize).start + 3 * from;
    let below = values.partition_point(|&v| number.cmp_f64(v) == Some(Ordering::Less));
    let up_to = values.partition_point(|&v| number.cmp_f64(v) != Some(Ordering::Greater));
    let at_least = |k: usize| (k < values.len()).then_some(first + 3 * k);
    let before = |k: usize| k.checked_sub(1).map(|k| first + 3 * k + 1);
    let is_number = number.cmp_f64(0.0).is_some();
    let terms = match by.cmp {
        _ if !is_number => [None, None],
        Cmp::Ge => [at_least(below), None],
        Cmp::Gt => [at_least(up_to), None],
        Cmp::Le => [before(up_to), None],
        Cmp::Lt => [before(below), None],
        Cmp::Eq => [(below < up_to).then_some(first + 3 * below + 2), None],
        Cmp::Ne => [before(below), at_least(up_to)],
    };
    Some(printings(q, terms.into_iter().flatten(), None, dom, want))
}

/// The printings whose oracle text holds `part` (lowercase ASCII alphanumeric).
fn oracle_word_part<'a>(q: &Q<'a>, part: &[u8], dom: &[u64], want: bool) -> Cow<'a, [u64]> {
    printings(q, oracle_terms_for(q.c, part), None, dom, want)
}

/// The oracle-word posting terms whose word holds `part`.
fn oracle_terms_for(c: &CardView, part: &[u8]) -> Vec<usize> {
    let words = Texts {
        off: c.oracle_off,
        bytes: c.oracle_bytes,
    };
    let finder = memmem::Finder::new(part);
    let first = c.postings().terms(CardIndex::Oracle as usize).start;
    let found: Vec<usize> = if part.len() < 3 {
        words.holding(&finder).collect()
    } else {
        let trigrams = Trigrams {
            keys: c.oracle_trigram_keys,
            off: c.oracle_trigram_off,
            items: c.oracle_trigram_items,
        };
        let held = trigrams.holding(part).into_iter().map(|word| word as usize);
        held.filter(|&word| part.len() == 3 || finder.find(words.get(word)).is_some())
            .collect()
    };
    found.into_iter().map(|word| first + word).collect()
}

/// The oracle-word posting terms of the words that are exactly one of `words`.
fn oracle_exact_word_terms(c: &CardView<'_>, words: &[&str]) -> Vec<usize> {
    let first = c.postings().terms(CardIndex::Oracle as usize).start;
    let mut buf = Vec::new();
    let mut terms = Vec::with_capacity(words.len());
    for &word in words {
        buf.clear();
        buf.extend_from_slice(word.as_bytes());
        buf.push(0);
        if let Some(id) = loaded::pool_find(c.oracle_off, c.oracle_bytes, &buf) {
            terms.push(first + id as usize);
        }
    }
    terms.sort_unstable();
    terms.dedup();
    terms
}

/// The oracle-word posting terms whose word holds any of `parts`.
fn oracle_substr_terms(c: &CardView<'_>, parts: &[&str]) -> Vec<usize> {
    let mut terms: Vec<usize> = parts
        .iter()
        .flat_map(|part| oracle_terms_for(c, part.as_bytes()))
        .collect();
    terms.sort_unstable();
    terms.dedup();
    terms
}

/// The printings a pattern of whole words or of plain parts of words finds in oracle text,
/// read from the postings. None for any other pattern.
fn eval_oracle_re<'a>(
    q: &mut Q<'a>,
    col: &[i32],
    at: usize,
    m: &Matcher,
    dom: &[u64],
    want: bool,
) -> Res<Option<Cow<'a, [u64]>>> {
    let Some(fp) = m.alnum_fast_path()? else {
        return Ok(None);
    };
    q.clock.check()?;
    let c = q.c;
    match fp {
        ReFastPath::ExactWords(words) => {
            let terms = oracle_exact_word_terms(c, &words);
            match q.loaded.card_part.oracle_word_edge_special() {
                None => Ok(Some(printings(q, terms, None, dom, want))),
                Some(special) => {
                    let special_dom = bits::both(dom, special);
                    let normal_dom = without(dom, special);
                    let mut out = printings(q, terms, None, &normal_dom, want).into_owned();
                    bits::and(&mut out, &normal_dom);
                    if special_dom.iter().any(|&w| w != 0) {
                        let sub_terms = oracle_substr_terms(c, &words);
                        let sub_cand = c.postings().any(sub_terms);
                        let scan_dom = bits::both(&special_dom, &sub_cand);
                        let extra = eval_faces_scan(q, col, at, m, &scan_dom, want)?;
                        bits::or(&mut out, &extra);
                        if !want {
                            let rest = without(&special_dom, &sub_cand);
                            bits::or(&mut out, &rest);
                        }
                    }
                    Ok(Some(Cow::Owned(out)))
                }
            }
        }
        ReFastPath::ExactAlnumSubstrs(parts) => {
            let terms = oracle_substr_terms(c, &parts);
            match q.loaded.card_part.oracle_lowers_to_ascii() {
                None => Ok(Some(printings(q, terms, None, dom, want))),
                Some(special) => {
                    let special_dom = bits::both(dom, special);
                    let normal_dom = without(dom, special);
                    let mut out = printings(q, terms, None, &normal_dom, want).into_owned();
                    bits::and(&mut out, &normal_dom);
                    if special_dom.iter().any(|&w| w != 0) {
                        let extra = eval_faces_scan(q, col, at, m, &special_dom, want)?;
                        bits::or(&mut out, &extra);
                    }
                    Ok(Some(Cow::Owned(out)))
                }
            }
        }
    }
}

fn eval_artist_col<'a>(
    q: &mut Q<'a>,
    m: &Matcher,
    dom: &[u64],
    want: bool,
) -> Res<Option<Cow<'a, [u64]>>> {
    let idx = q.loaded.card_part.artist_index();
    if let Some((needle, finder)) = m.inc_needle() {
        if needle.is_empty() {
            return Ok(Some(if want {
                Cow::Borrowed(&idx.non_null)
            } else {
                Cow::Owned(q.zeros())
            }));
        }
        let mut out = if want {
            q.zeros()
        } else if idx.all_non_null {
            dom.to_vec()
        } else {
            bits::both(dom, &idx.non_null)
        };
        let apply = |out: &mut [u64], k: usize| {
            if want {
                for &p in idx.printings(k) {
                    set(out, p as usize);
                }
            } else {
                for &p in idx.printings(k) {
                    out[p as usize >> 6] &= !(1u64 << (p & 63));
                }
            }
        };
        if !needle.contains(&0) {
            let texts = Texts {
                off: &idx.off,
                bytes: &idx.bytes,
            };
            for k in texts.holding(finder) {
                apply(&mut out, k);
            }
        } else {
            for (k, &sid) in idx.str_ids.iter().enumerate() {
                if finder.find(q.text(sid as usize)).is_some() {
                    apply(&mut out, k);
                }
            }
        }
        return Ok(Some(Cow::Owned(out)));
    }
    if !broad(q, dom) {
        return Ok(None);
    }
    let mut out = if want {
        q.zeros()
    } else if idx.all_non_null {
        dom.to_vec()
    } else {
        bits::both(dom, &idx.non_null)
    };
    for (k, &sid) in idx.str_ids.iter().enumerate() {
        if matches(q.c, &mut q.clock, &mut q.scratch, m, sid as usize)? {
            if want {
                for &p in idx.printings(k) {
                    set(&mut out, p as usize);
                }
            } else {
                for &p in idx.printings(k) {
                    out[p as usize >> 6] &= !(1u64 << (p & 63));
                }
            }
        }
    }
    Ok(Some(Cow::Owned(out)))
}

fn broad_for_prefilter(dom: &[u64]) -> bool {
    let mut seen = 0usize;
    dom.chunks(256).any(|words| {
        seen += bits::count(words);
        seen >= super::name_index::FEWEST_FOR_INDEX
    })
}

/// Evaluates CNF required literal clauses over a printing postings index, intersecting with `dom`
/// and unioning any conservative `fallback` printings. Returns `None` if no clause has all
/// literals of length >= 2 or if the candidate set isn't significantly narrower than `dom`.
fn cnf_printing_candidates(
    q: &Q,
    clauses: &[Vec<Vec<u8>>],
    dom: &[u64],
    fallback: Option<&[u64]>,
    mut terms_for_lit: impl FnMut(&[u8]) -> Vec<usize>,
) -> Option<Bits> {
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
    let postings = q.c.postings();
    let mut cand: Option<Bits> = None;
    for clause in useful {
        let mut terms = Vec::new();
        for lit in clause {
            terms.extend(terms_for_lit(lit));
        }
        let held = postings.any(terms);
        match &mut cand {
            None => cand = Some(bits::both(&held, dom)),
            Some(acc) => bits::and(acc, &held),
        }
        if cand.as_ref().is_some_and(|b| b.iter().all(|&w| w == 0)) {
            break;
        }
    }
    let mut cand = cand?;
    if let Some(fb) = fallback {
        for ((c_w, &f_w), &d_w) in cand.iter_mut().zip(fb).zip(dom) {
            *c_w |= f_w & d_w;
        }
    }
    if bits::count(&cand) * 5 >= bits::count(dom) * 4 {
        return None;
    }
    Some(cand)
}

fn prefilter_strcol_regex(
    q: &mut Q,
    col: &[i32],
    at: usize,
    m: &Matcher,
    dom: &[u64],
    want: bool,
) -> Res<Option<Bits>> {
    if !broad_for_prefilter(dom) {
        return Ok(None);
    }
    let Some(clauses) = m.re_required()? else {
        return Ok(None);
    };
    let clauses = clauses.to_vec();
    q.clock.check()?;
    let c = q.c;
    let (cand, non_null) = match at {
        STR_NAME => {
            let fb = q.loaded.card_part.name_regex_fallback();
            let first = c.postings().terms(CardIndex::Names as usize).start;
            let cand = cnf_printing_candidates(q, &clauses, dom, Some(&fb.fallback), |lit| {
                let finder = memmem::Finder::new(lit);
                super::name_index::names_holding(c, lit, &finder)
                    .into_iter()
                    .map(|name| first + name)
                    .collect()
            });
            (cand, &fb.non_null[..])
        }
        STR_TYPE_LINE => {
            let fb = q.loaded.card_part.type_regex_fallback();
            let unknown = c.postings().terms(CardIndex::Types as usize).start;
            let cand = cnf_printing_candidates(q, &clauses, dom, Some(&fb.fallback), |lit| {
                let finder = memmem::Finder::new(lit);
                let words = c.types_off.len().saturating_sub(1);
                (0..words)
                    .filter(|&k| {
                        let w =
                            &c.types_bytes[c.types_off[k] as usize..c.types_off[k + 1] as usize];
                        finder.find(w).is_some()
                    })
                    .map(|k| unknown + 1 + k)
                    .collect()
            });
            (cand, &fb.non_null[..])
        }
        _ => return Ok(None),
    };
    let Some(cand) = cand else {
        return Ok(None);
    };
    let mut res = if bits::count(&cand) <= 8192 {
        let mut memo: HashMap<i32, bool> = HashMap::new();
        let target = if want { T } else { F };
        let mut out = q.zeros();
        for i in ones(&cand) {
            let id = col[i];
            let v = if id < 0 {
                NUL
            } else {
                let hit = match memo.get(&id) {
                    Some(&h) => h,
                    None => {
                        let h = matches(c, &mut q.clock, &mut q.scratch, m, id as usize)?;
                        memo.insert(id, h);
                        h
                    }
                };
                tri(hit)
            };
            if v == target {
                set(&mut out, i);
            }
        }
        out
    } else {
        let val = matching(q, &marked(col, &cand, q.strings()), m)?;
        each(q.w, q.clock.deadline(), &cand, want, |i| {
            Ok(of_id(col[i], |id| get(&val, id)))
        })?
    };
    if !want {
        for (((r, &d), &ca), &nn) in res.iter_mut().zip(dom).zip(&cand).zip(non_null) {
            *r |= d & !ca & nn;
        }
    }
    Ok(Some(res))
}

/// The texts that start with `prefix`, which are neighbours as the texts are in order.
fn str_prefix_range(c: &CardView, prefix: &[u8]) -> std::ops::Range<usize> {
    let n = c.str_off.len().saturating_sub(1);
    let (mut lo, mut hi) = (0usize, n);
    while lo < hi {
        let mid = (lo + hi) / 2;
        if loaded::text(c, mid) < prefix {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    let start = lo;
    let (mut lo, mut hi) = (start, n);
    while lo < hi {
        let mid = (lo + hi) / 2;
        if loaded::text(c, mid).starts_with(prefix) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    start..lo
}

/// The texts whose first byte is from `from` to `to_incl`.
fn str_first_byte_range(c: &CardView, from: u8, to_incl: u8) -> std::ops::Range<usize> {
    let n = c.str_off.len().saturating_sub(1);
    let (mut lo, mut hi) = (0usize, n);
    while lo < hi {
        let mid = (lo + hi) / 2;
        if loaded::text(c, mid).first().is_none_or(|&b| b < from) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    let start = lo;
    let (mut lo, mut hi) = (start, n);
    while lo < hi {
        let mid = (lo + hi) / 2;
        if loaded::text(c, mid).first().is_some_and(|&b| b <= to_incl) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    start..lo
}

/// The texts that start as `sp` says, as ranges of them.
fn start_prefix_ranges(c: &CardView, sp: &StartPrefix) -> Vec<std::ops::Range<usize>> {
    let mut ranges = Vec::new();
    if let Some((pfx, icase)) = &sp.prefix {
        if !icase {
            let r = str_prefix_range(c, pfx);
            if !r.is_empty() {
                ranges.push(r);
            }
        } else {
            // `pfx.len() <= 2` when `icase == true`, so at most 4 combinations.
            let mut combos: Vec<Vec<u8>> = vec![Vec::with_capacity(pfx.len())];
            for &b in pfx {
                if b.is_ascii_alphabetic() {
                    let lo = b.to_ascii_lowercase();
                    let hi = b.to_ascii_uppercase();
                    let mut next = Vec::with_capacity(combos.len() * 2);
                    for mut base in combos {
                        let mut alt = base.clone();
                        base.push(hi);
                        alt.push(lo);
                        next.push(base);
                        next.push(alt);
                    }
                    combos = next;
                } else {
                    for base in &mut combos {
                        base.push(b);
                    }
                }
            }
            for combo in &combos {
                let r = str_prefix_range(c, combo);
                if !r.is_empty() {
                    ranges.push(r);
                }
            }
        }
    } else {
        let mut b = 0u8;
        while b < 128 {
            if (sp.first_bytes[(b >> 6) as usize] >> (b & 63)) & 1 == 0 {
                b += 1;
                continue;
            }
            let from = b;
            while b < 128 && (sp.first_bytes[(b >> 6) as usize] >> (b & 63)) & 1 != 0 {
                b += 1;
            }
            let r = str_first_byte_range(c, from, b - 1);
            if !r.is_empty() {
                ranges.push(r);
            }
        }
    }
    ranges
}

/// The texts among `need` and within `ranges` that `m` matches.
fn matching_in_ranges(
    q: &mut Q,
    need: &[u64],
    ranges: &[std::ops::Range<usize>],
    m: &Matcher,
) -> Res<Bits> {
    let mut val = vec![0u64; need.len()];
    for range in ranges {
        if range.is_empty() {
            continue;
        }
        let first_w = range.start / 64;
        let last_w = (range.end - 1) / 64;
        for (w, &raw_word) in need[first_w..=last_w].iter().enumerate() {
            let w = first_w + w;
            let mut word = raw_word;
            if w == first_w {
                word &= !0u64 << (range.start % 64);
            }
            if w == last_w && !range.end.is_multiple_of(64) {
                word &= (1u64 << (range.end % 64)) - 1;
            }
            while word != 0 {
                let id = w * 64 + word.trailing_zeros() as usize;
                word &= word - 1;
                if matches(q.c, &mut q.clock, &mut q.scratch, m, id)? {
                    set(&mut val, id);
                }
            }
        }
    }
    Ok(val)
}

/// The printings whose full oracle text (`fFull`) holds `part`, answered by combining
/// `CardIndex::Oracle` with the compact reminder-text delta index.
fn full_oracle_word_part<'a>(
    q: &mut Q<'a>,
    part: &[u8],
    m: &Matcher,
    dom: &[u64],
    want: bool,
) -> Res<Cow<'a, [u64]>> {
    let full = q.loaded.card_part.text_ext.full_delta(q.c);
    let mut res = if want {
        let mut base = oracle_word_part(q, part, dom, true);
        if !full.delta.is_empty() {
            full.delta.or_into(part, base.to_mut());
        }
        base
    } else {
        let mut base = oracle_word_part(q, part, dom, false);
        if !full.delta.is_empty() {
            full.delta.and_not_into(part, base.to_mut());
        }
        base
    };
    if !full.removed_rows.is_empty() {
        let out = res.to_mut();
        for &i in &full.removed_rows {
            let i = i as usize;
            if !get(dom, i) {
                continue;
            }
            let t = q.c.p_f_full[i];
            let mut hit = false;
            if t >= 0 {
                for &id in q.tuple(t as usize) {
                    if id >= 0 && matches(q.c, &mut q.clock, &mut q.scratch, m, id as usize)? {
                        hit = true;
                        break;
                    }
                }
            }
            let word = &mut out[i >> 6];
            let bit = 1u64 << (i & 63);
            if hit == want {
                *word |= bit;
            } else {
                *word &= !bit;
            }
        }
    }
    Ok(res)
}

/// Checks whether `dom` has at least `least` set bits without counting the whole bitset.
fn has_at_least(dom: &[u64], least: usize) -> bool {
    let mut seen = 0usize;
    for &word in dom {
        seen += word.count_ones() as usize;
        if seen >= least {
            return true;
        }
    }
    false
}

/// Picks up to three longest ASCII-alphanumeric tokens from a lowercased `Ilike` needle
/// for candidate prefiltering.
fn phrase_tokens(needle: &str) -> Vec<&[u8]> {
    let bytes = needle.as_bytes();
    let mut tokens: Vec<&[u8]> = Vec::new();
    let mut start = None;
    for (idx, &b) in bytes.iter().enumerate() {
        if b.is_ascii_alphanumeric() {
            if start.is_none() {
                start = Some(idx);
            }
        } else if let Some(s) = start.take()
            && idx - s >= 2
        {
            tokens.push(&bytes[s..idx]);
        }
    }
    if let Some(s) = start
        && bytes.len() - s >= 2
    {
        tokens.push(&bytes[s..]);
    }
    if tokens.iter().any(|t| t.len() >= 3) {
        tokens.retain(|t| t.len() >= 3);
    }
    tokens.sort_unstable_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
    tokens.dedup();
    tokens.truncate(3);
    tokens
}

fn eval_faces_indexed<'a>(
    q: &mut Q<'a>,
    col: &[i32],
    at: usize,
    m: &Matcher,
    dom: &[u64],
    want: bool,
) -> Res<Option<Cow<'a, [u64]>>> {
    let text_ext = &q.loaded.card_part.text_ext;
    // 1. Exact single ASCII-alphanumeric word lookups (`o:`, `fo:`, `ft:`).
    if let Some(part) = m.word_part() {
        match at {
            ORACLE_TEXT => return Ok(Some(oracle_word_part(q, &part, dom, want))),
            FULL_ORACLE_TEXT => {
                return Ok(Some(full_oracle_word_part(q, &part, m, dom, want)?));
            }
            FLAVOR_TEXT => {
                return Ok(Some(Cow::Owned(
                    text_ext.flavor(q.c).matches_word(&part, dom, want),
                )));
            }
            _ => {}
        }
    }

    let Some(needle) = m.ilike_needle() else {
        return Ok(None);
    };

    // 2. Exact `o:~` / `fo:~` lookups directly from 14 KB presence bitsets.
    if needle == "~" {
        let bits = match at {
            TILDE_ORACLE_TEXT => &text_ext.tilde_oracle(q.c).has_tilde,
            TILDE_FULL_ORACLE_TEXT => &text_ext.tilde_full(q.c).has_tilde,
            _ => return Ok(None),
        };
        return Ok(Some(if want {
            Cow::Borrowed(bits)
        } else {
            Cow::Owned(without(dom, bits))
        }));
    }

    // 3. Multi-word / punctuated `Ilike` phrase prefiltering for broad domains.
    if !matches!(
        at,
        ORACLE_TEXT | FULL_ORACLE_TEXT | TILDE_ORACLE_TEXT | TILDE_FULL_ORACLE_TEXT | FLAVOR_TEXT
    ) || !has_at_least(dom, 256)
    {
        return Ok(None);
    }
    let need_tilde = matches!(at, TILDE_ORACLE_TEXT | TILDE_FULL_ORACLE_TEXT)
        && needle.as_bytes().contains(&b'~');
    let tokens = phrase_tokens(needle);
    if tokens.is_empty() && !need_tilde {
        return Ok(None);
    }

    let mut cand = dom.to_vec();
    if need_tilde {
        let tilde_bits = if at == TILDE_ORACLE_TEXT {
            &text_ext.tilde_oracle(q.c).has_tilde
        } else {
            &text_ext.tilde_full(q.c).has_tilde
        };
        bits::and(&mut cand, tilde_bits);
    }
    for tok in tokens {
        if cand.iter().all(|&w| w == 0) {
            break;
        }
        let mut mask: Cow<'_, [u64]> = match at {
            ORACLE_TEXT | TILDE_ORACLE_TEXT => oracle_word_part(q, tok, &cand, true),
            FULL_ORACLE_TEXT | TILDE_FULL_ORACLE_TEXT => {
                let mut base = oracle_word_part(q, tok, &cand, true);
                let full = text_ext.full_delta(q.c);
                if !full.delta.is_empty() {
                    full.delta.or_into(tok, base.to_mut());
                }
                base
            }
            FLAVOR_TEXT => Cow::Owned(text_ext.flavor(q.c).matches_word(tok, &cand, true)),
            _ => unreachable!(),
        };
        let extra = match at {
            TILDE_ORACLE_TEXT => &text_ext.tilde_oracle(q.c).extra_rows[..],
            TILDE_FULL_ORACLE_TEXT => &text_ext.tilde_full(q.c).extra_rows[..],
            _ => &[],
        };
        if !extra.is_empty() {
            let out = mask.to_mut();
            for &i in extra {
                set(out, i as usize);
            }
        }
        bits::and(&mut cand, &mask);
    }
    if cand.iter().all(|&w| w == 0) {
        return Ok(Some(Cow::Owned(if want {
            q.zeros()
        } else {
            dom.to_vec()
        })));
    }
    let hits = eval_faces_scan(q, col, at, m, &cand, true)?;
    Ok(Some(Cow::Owned(if want {
        hits
    } else {
        without(dom, &hits)
    })))
}

/// The printings having at least one non-NaN value for `side`.
fn has_side<'a>(q: &Q<'a>, side: Side) -> Cow<'a, [u64]> {
    let column = match side {
        Side::Mv => 0,
        Side::Pow => 1,
        Side::Tou => 2,
        Side::Loy => 3,
        Side::Pt => return Cow::Borrowed(&q.loaded.card_part.stat_ext.has_pt),
    };
    let c = q.c;
    let from = c.stats_off[column] as usize;
    let to = c.stats_off[column + 1] as usize;
    if from == to {
        return Cow::Owned(q.zeros());
    }
    let first = c.postings().terms(CardIndex::Stats as usize).start + 3 * from;
    c.postings().any([first])
}

pub(crate) fn eval_faces_scan(
    q: &mut Q,
    col: &[i32],
    at: usize,
    m: &Matcher,
    dom: &[u64],
    want: bool,
) -> Res<Bits> {
    if is_small_dom(dom) {
        // Every face of every printing is tried, as below, so that a pattern that takes
        // too long on one of them stops this search too.
        let c = q.c;
        let mut by_tuple: HashMap<i32, bool> = HashMap::new();
        let mut by_text: HashMap<i32, bool> = HashMap::new();
        for i in ones(dom) {
            let t = col[i];
            if t < 0 || by_tuple.contains_key(&t) {
                continue;
            }
            let from = c.tup_off[t as usize] as usize;
            let mut found = false;
            for &id in &c.tup_items[from..c.tup_off[t as usize + 1] as usize] {
                if id < 0 {
                    continue;
                }
                found |= match by_text.get(&id) {
                    Some(&held) => held,
                    None => {
                        let held = matches(c, &mut q.clock, &mut q.scratch, m, id as usize)?;
                        by_text.insert(id, held);
                        held
                    }
                };
            }
            by_tuple.insert(t, found);
        }
        return each(q.w, q.clock.deadline(), dom, want, |i| {
            Ok(tri(col[i] >= 0 && by_tuple[&col[i]]))
        });
    }
    let loaded = q.loaded;
    let val_t = if broad(q, dom) {
        let marks = loaded.card_part.face_marks[at].get_or_init(|| {
            let tuples = marked(col, &q.all(), q.tuples());
            Marks {
                strings: tuple_strings(q, &tuples),
                tuples,
            }
        });
        let val = matching(q, &marks.strings, m)?;
        tuples_holding(q, &marks.tuples, &val)
    } else {
        let need_t = marked(col, dom, q.tuples());
        let val = matching(q, &tuple_strings(q, &need_t), m)?;
        tuples_holding(q, &need_t, &val)
    };
    each(q.w, q.clock.deadline(), dom, want, |i| {
        Ok(tri(col[i] >= 0 && get(&val_t, col[i] as usize)))
    })
}

pub fn eval_op<'a>(q: &mut Q<'a>, op: &Op<'_>, dom: &[u64], want: bool) -> Res<Cow<'a, [u64]>> {
    let c = q.c;
    let w = q.w;
    let end = q.clock.deadline();
    let target = if want { T } else { F };
    Ok(match op {
        Op::Const(v) => Cow::Owned(if *v == target {
            dom.to_vec()
        } else {
            q.zeros()
        }),
        Op::Closed(k) => {
            let t = &c.closed_true[k * w..(k + 1) * w];
            if want {
                Cow::Borrowed(t)
            } else {
                let null = c.closed_null_index[*k];
                let f = if null >= 0 {
                    let nb = &c.closed_null[null as usize * w..(null as usize + 1) * w];
                    (0..w).map(|x| dom[x] & !t[x] & !nb[x]).collect()
                } else {
                    (0..w).map(|x| dom[x] & !t[x]).collect()
                };
                Cow::Owned(f)
            }
        }
        Op::NameExact { matched, folded } => {
            let mut dom = Cow::Borrowed(dom);
            let mut failed: Option<Bits> = None;
            if want {
                let Some(matched) = *matched else {
                    return Ok(Cow::Owned(q.zeros()));
                };
                // A printing matches only if its folded name or flavor name holds the letters and
                // digits of `matched`, which the postings know. `folded` can hold others: a
                // typed æ with an accent of its own is ae there.
                let mut letters = q.text(matched as usize).to_vec();
                letters.retain(|&b| super::name_index::character(b).is_some());
                if super::name_index::fits(&letters, false, false, &dom) {
                    let held = super::name_index::plain(q, &letters, false, &dom, want)?;
                    dom = bits::both(&dom, &held).into();
                }
            } else if let Some(matched) = *matched {
                let mut letters = q.text(matched as usize).to_vec();
                letters.retain(|&b| super::name_index::character(b).is_some());
                if super::name_index::fits(&letters, false, false, &dom) {
                    let mut guaranteed_f =
                        super::name_index::plain(q, &letters, false, &dom, false)?.into_owned();
                    if let Some(special) = q.loaded.card_part.name_exact_special() {
                        bits::and_not(&mut guaranteed_f, special);
                    }
                    dom = without(&dom, &guaranteed_f).into();
                    failed = Some(guaranteed_f);
                }
            } else {
                let guaranteed_f = match q.loaded.card_part.name_exact_special() {
                    Some(special) => without(&dom, special),
                    None => dom.to_vec(),
                };
                dom = without(&dom, &guaranteed_f).into();
                failed = Some(guaranteed_f);
            }
            let dom = &*dom;
            // Neighbouring printings mostly share their names.
            let (mut names, mut is_name) = (-1, NUL);
            let mut found = each(w, end, dom, want, |i| {
                let t = c.p_exact_names[i];
                if t != names {
                    names = t;
                    is_name = of_id(t, |t| q.tuple(t).iter().any(|&id| Some(id) == *matched));
                }
                if c.p_flavor_present[i] == F {
                    return Ok(is_name);
                }
                let in_flavor = and3(
                    and3(
                        c.p_flavor_present[i],
                        of_id(c.p_flavor_folded[i], |id| *folded == Some(id as i32)),
                    ),
                    of_id(c.p_flavor_whole_matched[i], |id| {
                        *matched == Some(id as i32)
                    }),
                );
                Ok(or3(is_name, in_flavor))
            })?;
            if let Some(failed) = failed {
                bits::or(&mut found, &failed);
            }
            Cow::Owned(found)
        }
        Op::NameQuoted {
            folded,
            typed,
            trigram,
        } => {
            // A printing matches only if its folded name holds `folded`, which the postings know.
            let (mut dom, mut failed) = (Cow::Borrowed(dom), None);
            if super::name_index::fits(folded, *trigram, false, &dom) {
                let held = super::name_index::plain(q, folded, *trigram, &dom, want)?;
                if want {
                    dom = bits::both(&dom, &held).into();
                } else {
                    dom = without(&dom, &held).into();
                    failed = Some(held);
                }
            }
            let dom = &*dom;
            let small = is_small_dom(dom);
            let (vf, vt) = if small {
                (Vec::new(), Vec::new())
            } else {
                let s = q.strings();
                let (mut nf, mut nt) = (vec![0; s.div_ceil(64)], vec![0; s.div_ceil(64)]);
                mark_into(&mut nf, c.p_folded_name, dom);
                mark_into(&mut nf, c.p_flavor_folded, dom);
                mark_into(&mut nt, c.p_name_phrase, dom);
                mark_into(&mut nt, c.p_flavor_front_phrase, dom);
                (holding(q, &nf, folded)?, holding(q, &nt, typed)?)
            };
            // A few printings read their own texts. Neighbours often share one.
            let (f_finder, t_finder) = (memmem::Finder::new(folded), memmem::Finder::new(typed));
            let (mut last_f, mut last_t) = ((usize::MAX, false), (usize::MAX, false));
            let mut has_folded = |id: usize| {
                if !small {
                    return get(&vf, id);
                }
                if last_f.0 != id {
                    let held = folded.is_empty() || f_finder.find(loaded::text(c, id)).is_some();
                    last_f = (id, held);
                }
                last_f.1
            };
            let mut has_typed = |id: usize| {
                if !small {
                    return get(&vt, id);
                }
                if last_t.0 != id {
                    let held = typed.is_empty() || t_finder.find(loaded::text(c, id)).is_some();
                    last_t = (id, held);
                }
                last_t.1
            };
            let mut found = each(w, end, dom, want, |i| {
                let in_name = and3(
                    of_id(c.p_folded_name[i], &mut has_folded),
                    of_id(c.p_name_phrase[i], &mut has_typed),
                );
                let ffp = c.p_flavor_front_phrase[i];
                let in_front = if ffp < 0 {
                    F
                } else {
                    tri(has_typed(ffp as usize))
                };
                let mut in_flavor = and3(
                    and3(
                        c.p_flavor_present[i],
                        of_id(c.p_flavor_folded[i], &mut has_folded),
                    ),
                    in_front,
                );
                if !trigram && in_flavor == NUL {
                    in_flavor = F;
                }
                Ok(or3(in_name, in_flavor))
            })?;
            if let Some(failed) = failed {
                bits::or(&mut found, &failed);
            }
            Cow::Owned(found)
        }
        Op::NamePlain {
            folded,
            trigram,
            more,
            ..
        } if super::name_index::fits(folded, *trigram, *more, dom) => {
            super::name_index::plain(q, folded, *trigram, dom, want)?
        }
        // A name typed with punctuation, like `urza's`, must also hold its letters and
        // digits, which the postings know. Only the printings that do are scanned.
        Op::NamePlain {
            folded,
            matched,
            trigram,
            more: true,
        } if super::name_index::fits(folded, *trigram, false, dom) => {
            let held = super::name_index::plain(q, folded, *trigram, dom, want)?;
            let narrow = if want {
                bits::both(dom, &held)
            } else {
                without(dom, &held)
            };
            let mut found = if narrow.iter().all(|&word| word == 0) {
                q.zeros()
            } else {
                name_plain_scan(q, folded, matched, *trigram, true, &narrow, want)?
            };
            if !want {
                bits::or(&mut found, &held);
            }
            Cow::Owned(found)
        }
        Op::NamePlain {
            folded,
            matched,
            trigram,
            more,
        } => Cow::Owned(name_plain_scan(
            q, folded, matched, *trigram, *more, dom, want,
        )?),
        Op::StrCol { col, at, m } => {
            match m {
                Matcher::Eq(None) => {
                    return Ok(Cow::Owned(if want {
                        q.zeros()
                    } else {
                        bits::both(dom, &bits::small_within(col, 0, i64::MAX))
                    }));
                }
                Matcher::Eq(Some(id)) => {
                    let found = if want {
                        bits::small_eq(col, *id)
                    } else {
                        bits::small_ne_nonneg(col, *id)
                    };
                    return Ok(Cow::Owned(bits::both(dom, &found)));
                }
                Matcher::Cn(needle) if *at == STR_COLLECTOR_NUMBER => {
                    let ids = q.loaded.card_part.cn_index().matching_ids(c, needle);
                    return Ok(Cow::Owned(match ids.as_slice() {
                        [] => {
                            if want {
                                q.zeros()
                            } else {
                                bits::both(dom, &bits::small_within(col, 0, i64::MAX))
                            }
                        }
                        &[id] => {
                            let found = if want {
                                bits::small_eq(col, id)
                            } else {
                                bits::small_ne_nonneg(col, id)
                            };
                            bits::both(dom, &found)
                        }
                        many => {
                            let mut found = q.zeros();
                            for &id in many {
                                bits::or(&mut found, &bits::small_eq(col, id));
                            }
                            if want {
                                bits::both(dom, &found)
                            } else {
                                let mut out =
                                    bits::both(dom, &bits::small_within(col, 0, i64::MAX));
                                bits::and_not(&mut out, &found);
                                out
                            }
                        }
                    }));
                }
                Matcher::Inc(inc)
                    if *at == STR_FOLDED_KEYWORDS
                        && inc.needle.len() >= 3
                        && inc.needle.starts_with(b"|")
                        && inc.needle.ends_with(b"|")
                        && !inc.needle[1..inc.needle.len() - 1].contains(&b'|') =>
                {
                    let kw = &inc.needle[1..inc.needle.len() - 1];
                    let idx = q.loaded.card_part.keyword_index();
                    if want {
                        return Ok(match idx.map.get(kw) {
                            Some(KwPosting::Bits(bits)) => Cow::Borrowed(bits),
                            Some(KwPosting::List(items)) => {
                                let mut out = q.zeros();
                                for &i in items {
                                    let i = i as usize;
                                    if get(dom, i) {
                                        set(&mut out, i);
                                    }
                                }
                                Cow::Owned(out)
                            }
                            None => Cow::Owned(q.zeros()),
                        });
                    } else {
                        let mut out = bits::both(dom, &idx.non_null);
                        match idx.map.get(kw) {
                            Some(KwPosting::Bits(bits)) => bits::and_not(&mut out, bits),
                            Some(KwPosting::List(items)) => {
                                for &i in items {
                                    let i = i as usize;
                                    out[i >> 6] &= !(1u64 << (i & 63));
                                }
                            }
                            None => {}
                        }
                        return Ok(Cow::Owned(out));
                    }
                }
                Matcher::Re(_) if *at == STR_NAME || *at == STR_TYPE_LINE => {
                    if let Some(found) = prefilter_strcol_regex(q, col, *at, m, dom, want)? {
                        return Ok(Cow::Owned(found));
                    }
                }
                _ => {}
            }
            if *at == STR_FOLDED_ARTIST
                && let Some(res) = eval_artist_col(q, m, dom, want)?
            {
                return Ok(res);
            }
            let loaded = q.loaded;
            // A pattern held to the start of a text can only match those that start as it does.
            let ranges = match m.start_prefix()? {
                Some(sp) => {
                    let by_line = sp.line_anchor && {
                        let marks = loaded.card_part.str_marks[*at]
                            .get_or_init(|| marked(col, &q.all(), q.strings()));
                        loaded.card_part.str_has_newline(*at, marks)
                    };
                    (!by_line).then(|| start_prefix_ranges(c, sp))
                }
                None => None,
            };
            if ranges.is_none() && is_small_dom(dom) {
                let mut by_text: HashMap<i32, bool> = HashMap::new();
                let mut last = (-1i32, false);
                return Ok(Cow::Owned(each(w, end, dom, want, |i| {
                    let id = col[i];
                    if id < 0 {
                        return Ok(NUL);
                    }
                    if id != last.0 {
                        let held = match by_text.get(&id) {
                            Some(&held) => held,
                            None => {
                                let held =
                                    matches(c, &mut q.clock, &mut q.scratch, m, id as usize)?;
                                by_text.insert(id, held);
                                held
                            }
                        };
                        last = (id, held);
                    }
                    Ok(tri(last.1))
                })?));
            }
            let val = if broad(q, dom) {
                let marks = loaded.card_part.str_marks[*at]
                    .get_or_init(|| marked(col, &q.all(), q.strings()));
                match &ranges {
                    Some(ranges) => matching_in_ranges(q, marks, ranges, m)?,
                    None => matching(q, marks, m)?,
                }
            } else {
                let need = marked(col, dom, q.strings());
                match &ranges {
                    Some(ranges) => matching_in_ranges(q, &need, ranges, m)?,
                    None => matching(q, &need, m)?,
                }
            };
            Cow::Owned(each(w, end, dom, want, |i| {
                Ok(of_id(col[i], |id| get(&val, id)))
            })?)
        }
        Op::Faces { col, at, m } => {
            if let Some(printings) = eval_faces_indexed(q, col, *at, m, dom, want)? {
                printings
            } else {
                if *at == ORACLE_TEXT
                    && let Some(printings) = eval_oracle_re(q, col, *at, m, dom, want)?
                {
                    return Ok(printings);
                }
                if (*at == ORACLE_TEXT || *at == TILDE_ORACLE_TEXT)
                    && broad_for_prefilter(dom)
                    && let Some(clauses) = m.re_required()?
                {
                    let clauses = clauses.to_vec();
                    q.clock.check()?;
                    // A word of a text with `~` for the card's name is part of a word of the
                    // text with the name, but for the printings kept apart.
                    let apart = (*at == TILDE_ORACLE_TEXT)
                        .then(|| &q.loaded.card_part.text_ext.tilde_oracle(c).extra_rows[..])
                        .filter(|rows| !rows.is_empty())
                        .map(|rows| {
                            let mut bits = q.zeros();
                            for &i in rows {
                                set(&mut bits, i as usize);
                            }
                            bits
                        });
                    let cand = cnf_printing_candidates(q, &clauses, dom, apart.as_deref(), |lit| {
                        oracle_terms_for(c, lit)
                    });
                    if let Some(cand) = cand {
                        let matched = eval_faces_scan(q, col, *at, m, &cand, true)?;
                        return Ok(Cow::Owned(if want {
                            matched
                        } else {
                            without(dom, &matched)
                        }));
                    }
                }
                Cow::Owned(eval_faces_scan(q, col, *at, m, dom, want)?)
            }
        }
        Op::FlavorRe(m) => {
            let normal = q.loaded.card_part.normal;
            if broad_for_prefilter(dom)
                && let Some(clauses) = m.re_required()?
            {
                let clauses = clauses.to_vec();
                q.clock.check()?;
                let fidx = q.loaded.card_part.flavor_index();
                if let Some(cand_flavors) = fidx.candidates(&clauses) {
                    let mut matched = q.zeros();
                    let mut front_cache: HashMap<i32, bool> = HashMap::new();
                    for f in ones(&cand_flavors) {
                        let ps = fidx.printings(f);
                        if !ps.iter().any(|&p| get(dom, p as usize)) {
                            continue;
                        }
                        if matches(c, &mut q.clock, &mut q.scratch, m, fidx.str_ids[f] as usize)? {
                            for &p in ps {
                                let i = p as usize;
                                if !get(dom, i) {
                                    continue;
                                }
                                if Some(c.p_layout[i]) == normal {
                                    set(&mut matched, i);
                                } else {
                                    let front = c.p_front_flavor[i];
                                    if front >= 0 {
                                        let ok = match front_cache.get(&front) {
                                            Some(&v) => v,
                                            None => {
                                                let v = matches(
                                                    c,
                                                    &mut q.clock,
                                                    &mut q.scratch,
                                                    m,
                                                    front as usize,
                                                )?;
                                                front_cache.insert(front, v);
                                                v
                                            }
                                        };
                                        if ok {
                                            set(&mut matched, i);
                                        }
                                    }
                                }
                            }
                        }
                    }
                    return Ok(Cow::Owned(if want {
                        matched
                    } else {
                        without(dom, &matched)
                    }));
                }
            }
            let firsts = q.loaded.card_part.first_flavors();
            let first_flavor = |i: usize| firsts[i];
            if is_small_dom(dom) {
                // As below: every first flavor text is tried, then the front ones of the
                // printings whose first matched and whose layout isn't the usual one.
                let mut by_text: HashMap<i32, bool> = HashMap::new();
                let mut test = |q: &mut Q, id: i32| -> Res<bool> {
                    if let Some(&held) = by_text.get(&id) {
                        return Ok(held);
                    }
                    let held = matches(c, &mut q.clock, &mut q.scratch, m, id as usize)?;
                    by_text.insert(id, held);
                    Ok(held)
                };
                let mut first_held = q.zeros();
                for i in ones(dom) {
                    if first_flavor(i) >= 0 && test(q, first_flavor(i))? {
                        set(&mut first_held, i);
                    }
                }
                let mut found = q.zeros();
                for i in ones(&first_held) {
                    let front = c.p_front_flavor[i];
                    if Some(c.p_layout[i]) == normal || front >= 0 && test(q, front)? {
                        set(&mut found, i);
                    }
                }
                return Ok(Cow::Owned(rows_that(found, dom, want)));
            }
            let s = q.strings();
            let mut n_first = vec![0; s.div_ceil(64)];
            for i in ones(dom) {
                if first_flavor(i) >= 0 {
                    set(&mut n_first, first_flavor(i) as usize);
                }
            }
            let v_first = matching(q, &n_first, m)?;
            let mut n_front = vec![0; s.div_ceil(64)];
            for i in ones(dom) {
                let first = first_flavor(i);
                if first >= 0
                    && get(&v_first, first as usize)
                    && Some(c.p_layout[i]) != normal
                    && c.p_front_flavor[i] >= 0
                {
                    set(&mut n_front, c.p_front_flavor[i] as usize);
                }
            }
            let v_front = matching(q, &n_front, m)?;
            Cow::Owned(each(w, end, dom, want, |i| {
                let first = first_flavor(i);
                Ok(if first < 0 || !get(&v_first, first as usize) {
                    F
                } else if Some(c.p_layout[i]) == normal {
                    T
                } else {
                    let front = c.p_front_flavor[i];
                    tri(front >= 0 && get(&v_front, front as usize))
                })
            })?)
        }
        Op::TypeKnown { line, given } => match parse_type_known_words(line, given) {
            Some(words) => type_words(q, &words, dom, want),
            None => Cow::Owned(eval_type_known_scan(q, line, given, dom, want)?),
        },
        Op::TupleHas { col, at, id } => match *at {
            WATERMARKS => {
                let idx = q.loaded.card_part.watermarks_index();
                if want {
                    let mut out = q.zeros();
                    if let Some(sid) = *id {
                        for &p in idx.get(sid) {
                            set(&mut out, p as usize);
                        }
                    }
                    Cow::Owned(out)
                } else {
                    let mut out = if idx.all_non_null {
                        dom.to_vec()
                    } else {
                        bits::both(dom, &idx.non_null)
                    };
                    if let Some(sid) = *id {
                        for &p in idx.get(sid) {
                            out[p as usize >> 6] &= !(1u64 << (p & 63));
                        }
                    }
                    Cow::Owned(out)
                }
            }
            GAMES => {
                let idx = q.loaded.card_part.games_index();
                if want {
                    match (*id).and_then(|sid| idx.get(sid)) {
                        Some(bits) => Cow::Borrowed(bits),
                        None => Cow::Owned(q.zeros()),
                    }
                } else {
                    let mut out = if idx.all_non_null {
                        dom.to_vec()
                    } else {
                        bits::both(dom, &idx.non_null)
                    };
                    if let Some(bits) = (*id).and_then(|sid| idx.get(sid)) {
                        bits::and_not(&mut out, bits);
                    }
                    Cow::Owned(out)
                }
            }
            _ => Cow::Owned(each(w, end, dom, want, |i| {
                Ok(of_id(col[i], |t| {
                    id.is_some_and(|id| q.tuple(t).contains(&id))
                }))
            })?),
        },
        Op::Colours(index, table) => colours(q, *index, table, dom, want),
        Op::Mana {
            cmp,
            generic,
            symbols,
        } => {
            if !has_at_least(dom, 256) {
                let mut scratch = std::mem::take(&mut q.scratch);
                let qr = &*q;
                let r = each(w, end, dom, want, |i| {
                    let t = c.p_f_cost[i];
                    if t < 0 {
                        return Ok(F);
                    }
                    let v = qr.tuple(t as usize).iter().any(|&id| {
                        id >= 0
                            && mana_test(
                                &mut scratch,
                                *cmp,
                                *generic,
                                symbols,
                                qr.text(id as usize),
                            )
                    });
                    Ok(tri(v))
                });
                q.scratch = scratch;
                Cow::Owned(r?)
            } else {
                q.clock.check()?;
                let index = &q.loaded.card_part.cost_index;
                let need_all = matches!(cmp, Cmp::Eq | Cmp::Ge | Cmp::Gt);
                let mut req_mask = 0u128;
                if need_all {
                    if *generic > 0 {
                        req_mask |= (1u128 << b'{') | (1u128 << b'}');
                    }
                    for (sym, want_count) in symbols {
                        if *want_count > 0 {
                            for &b in sym {
                                if b < 128 {
                                    req_mask |= 1u128 << b;
                                }
                            }
                        }
                    }
                }
                let mut scratch = std::mem::take(&mut q.scratch);
                let mut matched = Vec::new();
                let mut hit_rows = 0usize;
                for (idx, entry) in index.entries.iter().enumerate() {
                    if !entry.has_face {
                        continue;
                    }
                    if need_all && (entry.ascii_mask & req_mask) != req_mask {
                        continue;
                    }
                    let v = q.tuple(entry.tuple_id as usize).iter().any(|&id| {
                        id >= 0
                            && mana_test(&mut scratch, *cmp, *generic, symbols, q.text(id as usize))
                    });
                    if v {
                        matched.push(idx);
                        hit_rows += entry.count as usize;
                    }
                }
                q.scratch = scratch;
                index.answer(q.n, &matched, hit_rows, dom, want)
            }
        }
        Op::Devotion { cmp, mask, count } => {
            if !has_at_least(dom, 256) {
                Cow::Owned(each(w, end, dom, want, |i| {
                    let t = c.p_f_perm_cost[i];
                    if t < 0 {
                        return Ok(F);
                    }
                    let v = q.tuple(t as usize).iter().any(|&id| {
                        id >= 0
                            && cmp.test_ord(devotion_count(q.text(id as usize), *mask).cmp(count))
                    });
                    Ok(tri(v))
                })?)
            } else {
                q.clock.check()?;
                let index = &q.loaded.card_part.perm_cost_index;
                let zero_passes = cmp.test_ord(0i64.cmp(count));
                let mut matched = Vec::new();
                let mut hit_rows = 0usize;
                for (idx, entry) in index.entries.iter().enumerate() {
                    if !entry.has_face {
                        continue;
                    }
                    let v = if entry.colour_mask & *mask == 0 {
                        zero_passes
                    } else {
                        q.tuple(entry.tuple_id as usize).iter().any(|&id| {
                            id >= 0
                                && cmp
                                    .test_ord(devotion_count(q.text(id as usize), *mask).cmp(count))
                        })
                    };
                    if v {
                        matched.push(idx);
                        hit_rows += entry.count as usize;
                    }
                }
                index.answer(q.n, &matched, hit_rows, dom, want)
            }
        }
        Op::Side { side, by } => {
            if let Some(printings) = stat(q, *side, by, dom, want) {
                printings
            } else if *side == Side::Pt
                && let Some(printings) = q.loaded.card_part.stat_ext.pt(by, dom, want)
            {
                printings
            } else if matches!(
                (*side, by.against),
                (Side::Pow, Against::Stat(Side::Tou)) | (Side::Tou, Against::Stat(Side::Pow))
            ) {
                q.loaded
                    .card_part
                    .stat_ext
                    .pow_vs_tou(by.cmp, *side == Side::Tou, dom, want)
            } else {
                // Prefilter stat-vs-stat scans to printings that actually have both stats.
                let mut cand = dom.to_vec();
                bits::and(&mut cand, &has_side(q, *side));
                if let Against::Stat(other) = by.against {
                    bits::and(&mut cand, &has_side(q, other));
                }
                let hits = each(w, end, &cand, true, |i| {
                    let hit = side_values(q, *side, i).as_slice().iter().any(|&v| {
                        !v.is_nan()
                            && match by.against {
                                Against::Number(n) => {
                                    n.cmp_f64(v).is_some_and(|o| by.cmp.test_ord(o))
                                }
                                Against::Stat(stat) => some_vs_stat(q, by.cmp, stat, i, v),
                            }
                    });
                    Ok(tri(hit))
                })?;
                Cow::Owned(if want { hits } else { without(dom, &hits) })
            }
        }
        Op::MvParity { odd, neg } => {
            let first = c.postings().terms(CardIndex::Parity as usize).start;
            let term = first + usize::from(*odd) + 2 * usize::from(*neg);
            printings(q, [term], None, dom, want)
        }
        Op::Num {
            col,
            by:
                By {
                    cmp,
                    against: Against::Number(number),
                },
        } => match col {
            // An unranked card matches no edhrec: comparison, so -edhrec<1 finds it.
            NumCol::Year | NumCol::Edhrec => {
                let (values, least) = match col {
                    NumCol::Edhrec => (c.p_edhrec, 0),
                    _ => (c.p_year, i64::MIN),
                };
                let turns = turns(least, |v| number.cmp_f64(v as f64));
                let found = comparing(*cmp, least, turns, |from, to| {
                    bits::small_within(values, from, to)
                });
                Cow::Owned(rows_that(found, dom, want))
            }
            NumCol::Artists => {
                // Unknown artist count (`< 0`) is NUL: excluded from both `want` and `!want`.
                let turns = turns(0, |v| number.cmp_f64(v as f64));
                let found = comparing(*cmp, 0, turns, |from, to| {
                    bits::small_within(c.p_artist_count, from, to)
                });
                if want {
                    Cow::Owned(bits::both(&found, dom))
                } else {
                    let mut out =
                        bits::both(dom, &bits::small_within(c.p_artist_count, 0, i64::MAX));
                    bits::and_not(&mut out, &found);
                    Cow::Owned(out)
                }
            }
            NumCol::CollectorValue => {
                let found = bits::f64_matching(c.p_collector_value, number.f64_test(*cmp));
                Cow::Owned(rows_that(found, dom, want))
            }
            NumCol::Prints
            | NumCol::PaperPrints
            | NumCol::Sets
            | NumCol::PaperSets
            | NumCol::Illustrations => {
                let (slot, raw) = match col {
                    NumCol::Prints => (0, c.card_prints),
                    NumCol::PaperPrints => (1, c.card_paper_prints),
                    NumCol::Sets => (2, c.card_sets),
                    NumCol::PaperSets => (3, c.card_paper_sets),
                    NumCol::Illustrations => (4, c.card_illustrations),
                    _ => unreachable!(),
                };
                let run_col = q.loaded.card_part.card_num_col(slot, raw);
                let turns = turns(i64::MIN, |v| number.cmp_f64(v as f64));
                let mut packed = comparing(*cmp, i64::MIN, turns, |from, to| {
                    bits::small_within(run_col, from, to)
                });
                packed.extend_from_slice(&[0, 0]);
                let found = q.loaded.card_part.cards.runs.fill(&packed);
                Cow::Owned(rows_that(found, dom, want))
            }
        },
        Op::Num { col, by } => Cow::Owned(each(w, end, dom, want, |i| {
            Ok(match num_col(q, *col, i) {
                None if *col == NumCol::Edhrec => F,
                v => compare(q, by, i, v),
            })
        })?),
        Op::Date { cmp, first, last } => {
            // A day from the first to the last counts as equal.
            let turns = (i64::from(*first), i64::from(*last) + 1);
            let found = comparing(*cmp, i64::MIN, Some(turns), |from, to| {
                bits::small_within(c.p_released, from, to)
            });
            Cow::Owned(rows_that(found, dom, want))
        }
        Op::SetIn(codes) => {
            if codes.is_empty() {
                Cow::Owned(if want { q.zeros() } else { dom.to_vec() })
            } else {
                let idx = q.loaded.card_part.set_code_index();
                let mut found = q.zeros();
                for &code in codes {
                    if let Some(rows) = idx.map.get(&code) {
                        for &i in rows {
                            set(&mut found, i as usize);
                        }
                    }
                }
                Cow::Owned(rows_that(found, dom, want))
            }
        }
        Op::CardsWhose(sub) => {
            let r = eval_op(q, sub, c.bits_shown, true)?;
            let shown_hits = bits::both(&r, c.bits_shown);
            let spread = q.loaded.card_part.cards.runs.spread(&shown_hits);
            Cow::Owned(rows_that(spread, dom, want))
        }
        Op::OwnSetIn(sets) => {
            let idx = q.loaded.card_part.own_set_index();
            if want {
                let mut out = q.zeros();
                for &s in sets {
                    for &p in idx.get(s as i32) {
                        set(&mut out, p as usize);
                    }
                }
                Cow::Owned(out)
            } else {
                let mut out = dom.to_vec();
                for &s in sets {
                    for &p in idx.get(s as i32) {
                        out[p as usize >> 6] &= !(1u64 << (p & 63));
                    }
                }
                Cow::Owned(out)
            }
        }
        Op::RarityIn {
            rarity,
            sld,
            left_out,
        } => {
            let r_idx = q.loaded.card_part.rarity_index();
            let Some(rarity_bits) = (*rarity).and_then(|r| r_idx.get(r)) else {
                return Ok(Cow::Owned(if want {
                    q.zeros()
                } else if r_idx.all_non_null {
                    dom.to_vec()
                } else {
                    bits::both(dom, &r_idx.non_null)
                }));
            };
            let mut hits = rarity_bits.to_vec();
            if let Some(sld_id) = *sld {
                let s_idx = q.loaded.card_part.set_code_index();
                for &p in s_idx.map.get(&sld_id).map_or(&[][..], |rows| rows) {
                    hits[p as usize >> 6] &= !(1u64 << (p & 63));
                }
            }
            if !left_out.is_empty() {
                let o_idx = q.loaded.card_part.own_set_index();
                for &s in left_out {
                    for &p in o_idx.get(s as i32) {
                        hits[p as usize >> 6] &= !(1u64 << (p & 63));
                    }
                }
            }
            if want {
                Cow::Owned(hits)
            } else {
                let mut out = if r_idx.all_non_null {
                    dom.to_vec()
                } else {
                    bits::both(dom, &r_idx.non_null)
                };
                bits::and_not(&mut out, &hits);
                Cow::Owned(out)
            }
        }
        Op::Tag { art, key } => {
            q.clock.check()?;
            let named = named_tags(q, key);
            if named.is_empty() {
                return Ok(Cow::Owned(if want { q.zeros() } else { dom.to_vec() }));
            }
            let mut hit = q.zeros();
            if *art {
                for t in named {
                    for &il in &c.tag_illus_items
                        [c.tag_illus_off[t] as usize..c.tag_illus_off[t + 1] as usize]
                    {
                        let il = il as usize;
                        for &p in &c.illus_print_items
                            [c.illus_print_off[il] as usize..c.illus_print_off[il + 1] as usize]
                        {
                            set(&mut hit, p as usize);
                        }
                    }
                }
            } else {
                // A card's printings lie together, so its tag marks them without a look at
                // the printings of any other card.
                let ranges = q.loaded.card_part.card_ranges();
                let repeats = named.len() > 1;
                for t in named {
                    for &card in &c.tag_card_items
                        [c.tag_card_off[t] as usize..c.tag_card_off[t + 1] as usize]
                    {
                        let (start, end) = ranges[card as usize];
                        // A card under two of the tags is marked once.
                        if start == end || repeats && get(&hit, start as usize) {
                            continue;
                        }
                        let (start, end) = (start as usize, end as usize);
                        for (i, &null) in c.p_oracle_null[start..end].iter().enumerate() {
                            if null == 0 {
                                set(&mut hit, start + i);
                            }
                        }
                    }
                }
            }
            Cow::Owned(rows_that(hit, dom, want))
        }
        Op::Price {
            col,
            by:
                By {
                    cmp,
                    against: Against::Number(number),
                },
        } => {
            let turns = turns(0, |cents| number.cmp_cents(cents));
            let found = comparing(*cmp, 0, turns, |from, to| bits::within(col, from, to));
            Cow::Owned(rows_that(found, dom, want))
        }
        Op::Price {
            col,
            by:
                By {
                    cmp,
                    against: Against::Stat(stat),
                },
        } => {
            if let Some(stat_col) = stat_column(c, *stat) {
                let preds = build_tuple_preds(q, *cmp);
                if broad(q, dom) {
                    q.clock.check()?;
                    let found = eval_price_vs_stat_col(q, stat_col, col, *cmp, &preds);
                    Cow::Owned(rows_that(found, dom, want))
                } else {
                    let exact = ntup_exact(q);
                    Cow::Owned(each(w, end, dom, want, |i| {
                        let cents = col[i];
                        if cents < 0 {
                            return Ok(F);
                        }
                        let t = stat_col[i];
                        if t < 0 {
                            return Ok(F);
                        }
                        let tu = t as usize;
                        Ok(tri(preds[tu].test(
                            cents,
                            *cmp,
                            &exact[c.ntup_off[tu] as usize..c.ntup_off[tu + 1] as usize],
                        )))
                    })?)
                }
            } else {
                Cow::Owned(each(w, end, dom, want, |i| {
                    let cents = col[i];
                    if cents < 0 {
                        return Ok(F);
                    }
                    let n = ExactNumber::of_f64(pt_value(q, i));
                    Ok(tri(n.cmp_cents(cents).is_some_and(|o| cmp.test_ord(o))))
                })?)
            }
        }
        Op::OracleId(want_id) => {
            let Some(u) = want_id else {
                return Ok(Cow::Owned(if want { q.zeros() } else { dom.to_vec() }));
            };
            let idx = q.loaded.card_part.oracle_id_index();
            let ranges = idx.ranges(u);
            if want {
                let mut out = q.zeros();
                for &(start, end) in ranges {
                    let (start, end) = (start as usize, end as usize);
                    for (off, &is_null) in c.p_oracle_null[start..end].iter().enumerate() {
                        if is_null == 0 {
                            set(&mut out, start + off);
                        }
                    }
                }
                Cow::Owned(out)
            } else {
                let mut out = dom.to_vec();
                for &(start, end) in ranges {
                    let (start, end) = (start as usize, end as usize);
                    for (off, &is_null) in c.p_oracle_null[start..end].iter().enumerate() {
                        if is_null == 0 {
                            let i = start + off;
                            out[i >> 6] &= !(1u64 << (i & 63));
                        }
                    }
                }
                Cow::Owned(out)
            }
        }
        Op::Lang(want_lang) => match want_lang {
            LangFilter::Any => Cow::Owned(if want { dom.to_vec() } else { q.zeros() }),
            LangFilter::Unknown => Cow::Owned(if want {
                q.zeros()
            } else {
                bits::both(dom, &bits::small_within(c.p_lang, 0, i64::MAX))
            }),
            LangFilter::Known(id) => {
                let found = if want {
                    bits::small_eq(c.p_lang, *id)
                } else {
                    bits::small_ne_nonneg(c.p_lang, *id)
                };
                Cow::Owned(bits::both(dom, &found))
            }
        },
        Op::PFinish(_) | Op::PLang(_) | Op::PUsd(_) | Op::PShopPrice(_) | Op::PShop(_) => {
            return fail("a pair op on the printing side");
        }
    })
}

/// The first `count` of the listings that have a price, from the lowest up.
fn cheapest<'a>(s: &StockView<'a>, count: usize) -> Cow<'a, [u64]> {
    let lines = s.priced_lines;
    let words = s.stock_printing.len().div_ceil(64);
    let ends = |step: usize| step * lines.len() / PRICE_STEPS;
    let step = (1..=PRICE_STEPS).find(|&step| ends(step) >= count);
    let step = step.unwrap_or(PRICE_STEPS);
    let mut rows = Cow::Borrowed(&s.priced_bits[(step - 1) * words..step * words]);
    if ends(step) > count {
        let rows = rows.to_mut();
        for &l in &lines[count..ends(step)] {
            rows[l as usize / 64] &= !(1 << (l % 64));
        }
    }
    rows
}

/// The listings with a price that compares so with a number, or None against a stat.
fn shop_price<'a>(q: &Q<'a>, by: &By, ldom: &[u64], want: bool) -> Option<Cow<'a, [u64]>> {
    let Against::Number(number) = by.against else {
        return None;
    };
    let s = q.s;
    let count = s.priced_lines.len();
    let up_to = |past: Ordering| {
        (s.priced_lines).partition_point(|&l| {
            let price = number.cmp_cents(s.stock_price_cents[l as usize]);
            price.is_some_and(|price| price < past)
        })
    };
    let (below, up_to) = (up_to(Ordering::Equal), up_to(Ordering::Greater));
    let is_number = number.cmp_cents(0).is_some();
    let (from, to) = match by.cmp {
        _ if !is_number => (0, 0),
        Cmp::Lt => (0, below),
        Cmp::Le => (0, up_to),
        Cmp::Ge => (below, count),
        Cmp::Gt => (up_to, count),
        Cmp::Eq | Cmp::Ne => (below, up_to),
    };
    let mut lines = cheapest(s, to);
    if from > 0 {
        bits::and_not(lines.to_mut(), &cheapest(s, from));
    }
    if by.cmp == Cmp::Ne && is_number {
        lines = without(&cheapest(s, count), &lines).into();
    }
    Some(if want {
        lines
    } else {
        without(ldom, &lines).into()
    })
}

/// The first values, from `least` up, that equal and that pass what `order` compares them
/// with, or None if they don't compare.
fn turns(least: i64, order: impl Fn(i64) -> Option<Ordering>) -> Option<(i64, i64)> {
    order(least)?;
    let first = |past: Ordering| {
        let (mut from, mut to) = (least, i64::MAX);
        while from < to {
            let middle = from + (from.abs_diff(to) / 2) as i64;
            if order(middle).is_some_and(|order| order < past) {
                from = middle + 1;
            } else {
                to = middle;
            }
        }
        from
    };
    Some((first(Ordering::Equal), first(Ordering::Greater)))
}

/// The rows whose value, `least` or more, compares so with a number that `turns` was given.
/// `within` finds the rows from one value up to another.
fn comparing(
    cmp: Cmp,
    least: i64,
    turns: Option<(i64, i64)>,
    within: impl Fn(i64, i64) -> Bits,
) -> Bits {
    let Some((equal, greater)) = turns else {
        return within(least, least);
    };
    match cmp {
        Cmp::Eq => within(equal, greater),
        Cmp::Ne => without(&within(least, i64::MAX), &within(equal, greater)),
        Cmp::Lt => within(least, equal),
        Cmp::Le => within(least, greater),
        Cmp::Gt => within(greater, i64::MAX),
        Cmp::Ge => within(equal, i64::MAX),
    }
}

/// The rows of `dom` in `found`, or those that aren't.
fn rows_that(mut found: Bits, dom: &[u64], want: bool) -> Bits {
    if want {
        bits::and(&mut found, dom);
        found
    } else {
        without(dom, &found)
    }
}

fn without(rows: &[u64], others: &[u64]) -> Bits {
    let mut rows = rows.to_vec();
    bits::and_not(&mut rows, others);
    rows
}

/// Evaluates a leaf over the listings of `ldom`, as `eval_op` does over printings.
pub fn eval_pair_op<'a>(
    q: &mut Q<'a>,
    op: &Op<'_>,
    ldom: &[u64],
    want: bool,
) -> Res<Cow<'a, [u64]>> {
    let (c, s) = (q.c, q.s);
    let term = |index: LineIndex, at: usize| {
        let postings = s.postings();
        let term = postings.terms(index as usize).nth(at);
        if want {
            postings.any(term)
        } else {
            postings.none(term, ldom).into()
        }
    };
    let by = match op {
        Op::PLang(LangFilter::Any) if want => return Ok(ldom.to_vec().into()),
        Op::PLang(LangFilter::Any) => return Ok(q.line_zeros().into()),
        Op::PLang(LangFilter::Unknown) => return Ok(term(LineIndex::Langs, usize::MAX)),
        Op::PLang(LangFilter::Known(lang)) => return Ok(term(LineIndex::Langs, *lang as usize)),
        Op::PFinish(bit) => return Ok(term(LineIndex::Finishes, usize::from(*bit))),
        Op::PShop(shops) => {
            let lines = shop_rows_disjoint(s.stock_shop_bits, q.wl, shops, || {
                Cow::Owned(ones_below(q.loaded.lines))
            });
            return Ok(if want {
                lines
            } else {
                without(ldom, &lines).into()
            });
        }
        Op::PShopPrice(by) => match shop_price(q, by, ldom, want) {
            Some(lines) => return Ok(lines),
            None => by,
        },
        Op::PUsd(By {
            cmp,
            against: Against::Number(number),
        }) => {
            let turns = turns(0, |cents| number.cmp_cents(cents));
            let holding =
                |price: &[i64]| comparing(*cmp, 0, turns, |from, to| bits::within(price, from, to));
            let nonfoil = holding(c.p_price_nonfoil);
            let (foil, etched) = (holding(c.p_price_foil), holding(c.p_price_etched));
            let lines = each(q.wl, q.clock.deadline(), ldom, want, |l| {
                let found = match s.stock_finish[l] {
                    FINISH_NONFOIL => &nonfoil,
                    FINISH_FOIL => &foil,
                    FINISH_ETCHED => &etched,
                    _ => return Ok(F),
                };
                Ok(tri(get(found, s.stock_printing[l] as usize)))
            });
            return lines.map(Cow::Owned);
        }
        Op::PUsd(by) => by,
        _ => return fail("a printing op on the pair side"),
    };
    let Against::Stat(stat) = by.against else {
        unreachable!("number comparisons are handled above");
    };
    let cmp = by.cmp;
    let exact = ntup_exact(q);
    let col = stat_column(c, stat);
    let lines = match op {
        Op::PShopPrice(_) => match col {
            Some(col) => {
                let preds = build_tuple_preds(q, cmp);
                match cmp {
                    Cmp::Lt | Cmp::Le => {
                        let limits: Vec<u64> = preds
                            .iter()
                            .map(|p| match *p {
                                TupleCentsPred::Below(limit) => limit,
                                _ => unreachable!(),
                            })
                            .collect();
                        let deadline = q.clock.deadline();
                        let mut out = vec![0u64; q.wl];
                        for (w, &dom_word) in ldom.iter().enumerate() {
                            if w % WORDS_A_LOOK == WORDS_A_LOOK - 1 && Instant::now() > deadline {
                                return Err(Stop::TimedOut);
                            }
                            if dom_word == 0 {
                                continue;
                            }
                            let base = w << 6;
                            let end_l = (base + 64).min(q.loaded.lines);
                            let mut acc = 0u64;
                            if dom_word == u64::MAX && end_l == base + 64 {
                                let p_slice = &s.stock_price_cents[base..end_l];
                                let pr_slice = &s.stock_printing[base..end_l];
                                for bit in 0..64 {
                                    let cents = p_slice[bit];
                                    if cents >= 0 {
                                        let t = col[pr_slice[bit] as usize];
                                        if t >= 0 && (cents as u64) < limits[t as usize] {
                                            acc |= 1u64 << bit;
                                        }
                                    }
                                }
                                out[w] = if want { acc } else { !acc };
                            } else {
                                let mut m = dom_word;
                                while m != 0 {
                                    let low = m.isolate_lowest_one();
                                    let l = base | m.trailing_zeros() as usize;
                                    m ^= low;
                                    let cents = s.stock_price_cents[l];
                                    let hit = cents >= 0 && {
                                        let t = col[s.stock_printing[l] as usize];
                                        t >= 0 && (cents as u64) < limits[t as usize]
                                    };
                                    if hit == want {
                                        acc |= low;
                                    }
                                }
                                out[w] = acc;
                            }
                        }
                        Ok(out)
                    }
                    Cmp::Ge | Cmp::Gt => {
                        let los: Vec<u64> = preds
                            .iter()
                            .map(|p| match *p {
                                TupleCentsPred::AtLeast(lo) => lo,
                                _ => unreachable!(),
                            })
                            .collect();
                        let deadline = q.clock.deadline();
                        let mut out = vec![0u64; q.wl];
                        for (w, &dom_word) in ldom.iter().enumerate() {
                            if w % WORDS_A_LOOK == WORDS_A_LOOK - 1 && Instant::now() > deadline {
                                return Err(Stop::TimedOut);
                            }
                            if dom_word == 0 {
                                continue;
                            }
                            let base = w << 6;
                            let end_l = (base + 64).min(q.loaded.lines);
                            let mut acc = 0u64;
                            if dom_word == u64::MAX && end_l == base + 64 {
                                let p_slice = &s.stock_price_cents[base..end_l];
                                let pr_slice = &s.stock_printing[base..end_l];
                                for bit in 0..64 {
                                    let cents = p_slice[bit];
                                    if cents >= 0 {
                                        let t = col[pr_slice[bit] as usize];
                                        if t >= 0 {
                                            let lo = los[t as usize];
                                            if (cents as u64).wrapping_sub(lo) < CENTS_MAX_U - lo {
                                                acc |= 1u64 << bit;
                                            }
                                        }
                                    }
                                }
                                out[w] = if want { acc } else { !acc };
                            } else {
                                let mut m = dom_word;
                                while m != 0 {
                                    let low = m.isolate_lowest_one();
                                    let l = base | m.trailing_zeros() as usize;
                                    m ^= low;
                                    let cents = s.stock_price_cents[l];
                                    let hit = cents >= 0 && {
                                        let t = col[s.stock_printing[l] as usize];
                                        t >= 0 && {
                                            let lo = los[t as usize];
                                            (cents as u64).wrapping_sub(lo) < CENTS_MAX_U - lo
                                        }
                                    };
                                    if hit == want {
                                        acc |= low;
                                    }
                                }
                                out[w] = acc;
                            }
                        }
                        Ok(out)
                    }
                    _ => each(q.wl, q.clock.deadline(), ldom, want, |l| {
                        let cents = s.stock_price_cents[l];
                        if cents < 0 {
                            return Ok(F);
                        }
                        let t = col[s.stock_printing[l] as usize];
                        if t < 0 {
                            return Ok(F);
                        }
                        let tu = t as usize;
                        Ok(tri(preds[tu].test(
                            cents,
                            cmp,
                            &exact[c.ntup_off[tu] as usize..c.ntup_off[tu + 1] as usize],
                        )))
                    }),
                }
            }
            None => {
                let mut last_i = usize::MAX;
                let mut last_n = ExactNumber::of_f64(f64::NAN);
                each(q.wl, q.clock.deadline(), ldom, want, |l| {
                    let cents = s.stock_price_cents[l];
                    if cents < 0 {
                        return Ok(F);
                    }
                    let i = s.stock_printing[l] as usize;
                    if i != last_i {
                        last_i = i;
                        last_n = ExactNumber::of_f64(pt_value(q, i));
                    }
                    Ok(tri(last_n
                        .cmp_cents(cents)
                        .is_some_and(|o| cmp.test_ord(o))))
                })
            }
        },
        Op::PUsd(_) => {
            if let Some(col) = col
                && bits::count(ldom) > q.n / 4
            {
                q.clock.check()?;
                let preds = build_tuple_preds(q, cmp);
                let of = &q.loaded.lines_by_printing;
                let postings = s.postings();
                let finish_base = postings.terms(LineIndex::Finishes as usize).start;
                let mut matched = vec![0u64; q.wl];
                for (finish_bit, prices) in [
                    (FINISH_NONFOIL, c.p_price_nonfoil),
                    (FINISH_FOIL, c.p_price_foil),
                    (FINISH_ETCHED, c.p_price_etched),
                ] {
                    let pr = eval_price_vs_stat_col(q, col, prices, cmp, &preds);
                    if pr.iter().all(|&w| w == 0) {
                        continue;
                    }
                    let lines_for_pr = of.lines(s, &pr);
                    let fin_lines = postings.any([finish_base + usize::from(finish_bit)]);
                    for ((m, &lp), &fl) in
                        matched.iter_mut().zip(&lines_for_pr).zip(fin_lines.iter())
                    {
                        *m |= lp & fl;
                    }
                }
                return Ok(if want {
                    Cow::Owned(matched)
                } else {
                    without(ldom, &matched).into()
                });
            }
            let preds = col.map(|_| build_tuple_preds(q, cmp));
            let mut last_i = usize::MAX;
            let mut last_ok = [false; 3];
            each(q.wl, q.clock.deadline(), ldom, want, |l| {
                let i = s.stock_printing[l] as usize;
                if i != last_i {
                    last_i = i;
                    let prices = [c.p_price_nonfoil[i], c.p_price_foil[i], c.p_price_etched[i]];
                    last_ok = match (col, &preds) {
                        (Some(col), Some(preds)) => {
                            let t = col[i];
                            if t < 0 {
                                [false; 3]
                            } else {
                                let tu = t as usize;
                                let stats =
                                    &exact[c.ntup_off[tu] as usize..c.ntup_off[tu + 1] as usize];
                                let pred = preds[tu];
                                prices.map(|cents| pred.test(cents, cmp, stats))
                            }
                        }
                        _ => {
                            let n = ExactNumber::of_f64(pt_value(q, i));
                            prices.map(|cents| {
                                cents >= 0 && n.cmp_cents(cents).is_some_and(|o| cmp.test_ord(o))
                            })
                        }
                    };
                }
                Ok(tri(match s.stock_finish[l] {
                    FINISH_NONFOIL => last_ok[0],
                    FINISH_FOIL => last_ok[1],
                    FINISH_ETCHED => last_ok[2],
                    _ => false,
                }))
            })
        }
        _ => unreachable!(),
    };
    lines.map(Cow::Owned)
}

#[cfg(test)]
mod laws;

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod site_requests;

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::intern::{Strings, remap};
    use crate::query::name_index::plain_tri;
    use crate::testing::{blank_sections, open, put_strings};

    #[test]
    fn counts_devotion_as_postgres_does() {
        let (w, u, b, r) = (1, 2, 4, 8);
        assert_eq!(devotion_count(b"{1}{W}{W}", w), 2);
        assert_eq!(devotion_count(b"{1}{W}{W}", u), 0);
        assert_eq!(devotion_count(b"{W/U}{U}{2/U}", u), 3);
        assert_eq!(devotion_count(b"{W/U}{U}", w | u), 2);
        assert_eq!(devotion_count(b"{U/P}{B}", u | b), 2);
        assert_eq!(devotion_count(b"{R}{R}{G}", r), 2);
        assert_eq!(devotion_count(b"{{R}", r), 1);
        assert_eq!(devotion_count(b"{2{R}{R}", r), 2);
        assert_eq!(devotion_count(b"{2}{R", r), 0);
        assert_eq!(devotion_count(b"R{2}", r), 0);
        assert_eq!(devotion_count(b"", r), 0);
        assert_eq!(devotion_count(b"{X}{r}", r), 0);
    }

    #[test]
    fn stops_a_scan_past_its_deadline() {
        let dom = vec![u64::MAX; 4 * WORDS_A_LOOK];
        let past = Instant::now() - Duration::from_millis(1);
        let mut seen = 0;
        let stopped = each(dom.len(), past, &dom, true, |_| {
            seen += 1;
            Ok(T)
        });
        assert_eq!(stopped.err(), Some(Stop::TimedOut));
        assert_eq!(seen, 64 * (WORDS_A_LOOK - 1));
        let later = Instant::now() + Duration::from_secs(60);
        let done = each(dom.len(), later, &dom, true, |i| {
            Ok(if i % 2 == 0 { T } else { F })
        })
        .unwrap();
        assert_eq!(ones(&done).count(), 32 * dom.len());
        let done_f = each(dom.len(), later, &dom, false, |i| {
            Ok(if i % 2 == 0 { T } else { F })
        })
        .unwrap();
        assert_eq!(ones(&done_f).count(), 32 * dom.len());
    }

    #[test]
    fn compares_a_whole_column_as_one_value_at_a_time() {
        let days = [-9, -3, -2, -1, 0, 1, 2, 3, 9];
        let column: Vec<i64> = (0..200).map(|i| days[i % days.len()]).collect();
        let small: Vec<i32> = column.iter().map(|&v| v as i32).collect();
        let every = vec![!0; 200_usize.div_ceil(64)];
        let each_that = |holds: &dyn Fn(i64) -> bool| {
            let mut rows = vec![0; every.len()];
            (0..200)
                .filter(|&i| holds(column[i]))
                .for_each(|i| set(&mut rows, i));
            rows
        };
        for cmp in [Cmp::Eq, Cmp::Ne, Cmp::Lt, Cmp::Le, Cmp::Gt, Cmp::Ge] {
            for number in [
                "-3",
                "-2.5",
                "0",
                "0.02",
                "0.021",
                "2",
                "Infinity",
                "-Infinity",
                "NaN",
            ] {
                let number = ExactNumber::read(Some(&json!(number))).unwrap();
                let holds = |order: Option<Ordering>| order.is_some_and(|o| cmp.test_ord(o));
                let found = comparing(cmp, 0, turns(0, |v| number.cmp_cents(v)), |from, to| {
                    bits::within(&column, from, to)
                });
                assert_eq!(found, each_that(&|v| v >= 0 && holds(number.cmp_cents(v))));
                let order = |v: i64| number.cmp_f64(v as f64);
                let found = comparing(cmp, i64::MIN, turns(i64::MIN, order), |from, to| {
                    bits::small_within(&small, from, to)
                });
                assert_eq!(found, each_that(&|v| holds(order(v))));
                let others = rows_that(found.clone(), &every, false);
                assert_eq!(rows_that(others, &every, false), found);
            }
        }
    }

    #[test]
    fn scans_names_as_each_printings_texts_say() {
        // Each printing's folded name and flavor name, then both as typed.
        let texts = [
            [Some("urzas saga"), None, Some("urza's saga"), None],
            [Some("urzas saga"), None, Some("urza's saga"), None],
            [Some("urzas saga"), None, Some("urzas saga"), None],
            [Some("urzas saga"), None, None, None],
            [None, None, Some("urza's saga"), None],
            [
                Some("zilortha"),
                Some("godzilla king"),
                Some("zilortha"),
                Some("godzilla, king"),
            ],
            [
                Some("zilortha"),
                Some("godzilla king"),
                Some("zilortha"),
                Some("godzilla king"),
            ],
            [None, Some("godzilla king"), None, None],
            [None, None, None, Some("godzilla, king")],
            [None; 4],
        ];
        let rows: Vec<_> = (texts.iter())
            .flat_map(|text| [T, F, NUL].map(|shown| (shown, text)))
            .collect();
        let (mut card, stock) = blank_sections(rows.len());
        let mut strings = Strings::default();
        for (i, &(shown, text)) in rows.iter().enumerate() {
            card.p_flavor_present[i] = shown;
            let [name, flavor, name_typed, flavor_typed] = text.map(|text| strings.opt(text));
            card.p_folded_name[i] = name;
            card.p_flavor_folded[i] = flavor;
            card.p_name_matched[i] = name_typed;
            card.p_flavor_whole_matched[i] = flavor_typed;
        }
        let new_id = put_strings(&mut card, strings);
        for column in [
            &mut card.p_folded_name,
            &mut card.p_flavor_folded,
            &mut card.p_name_matched,
            &mut card.p_flavor_whole_matched,
        ] {
            remap(column, &new_id);
        }
        let (_dir, loaded) = open(card, stock);
        let (card, stock) = (loaded.card_view(), loaded.stock());
        let query = |time| {
            Q::new(
                &loaded,
                &card,
                &stock,
                &json!({ "today": 0 }),
                Clock::new(time),
            )
        };
        let mut q = query(Duration::from_secs(60)).unwrap();

        let every_third = (0..rows.len()).filter(|i| i % 3 == 0);
        let mut some = q.zeros();
        every_third.for_each(|i| set(&mut some, i));
        for (folded, typed) in [
            ("urzas", "urza's"),
            ("godzilla", "godzilla,"),
            ("zilortha", "zilortha"),
            ("missing", "missing"),
            ("", ""),
        ] {
            for case in 0..8 {
                let [trigram, more, want] = [1, 2, 4].map(|bit| case & bit != 0);
                let holds = |text: Option<&str>, part| text.map_or(NUL, |t| tri(t.contains(part)));
                let answers = |i: usize| {
                    let (shown, text) = rows[i];
                    let more = |text| if more { holds(text, typed) } else { T };
                    let answer = plain_tri(
                        shown,
                        trigram,
                        holds(text[0], folded),
                        holds(text[1], folded),
                        more(text[2]),
                        more(text[3]),
                    );
                    answer == if want { T } else { F }
                };
                for dom in [q.zeros(), some.clone(), q.all()] {
                    let (part, whole) = (folded.as_bytes(), typed.as_bytes());
                    let found = name_plain_scan(&mut q, part, whole, trigram, more, &dom, want);
                    let found: Vec<usize> = ones(&found.unwrap()).collect();
                    let expected = ones(&dom).filter(|&i| answers(i));
                    assert_eq!(found, expected.collect::<Vec<_>>(), "{typed} {case}");
                }
            }
        }

        let mut late = query(Duration::ZERO).unwrap();
        std::thread::sleep(Duration::from_millis(2));
        let dom = late.all();
        let stopped = name_plain_scan(&mut late, b"urzas", b"urzas", true, false, &dom, true);
        assert_eq!(stopped.err(), Some(Stop::TimedOut));
    }

    #[test]
    fn finds_exact_names_as_a_scan_does() {
        // Each printing's exact names, its folded name, and its flavor name's two forms.
        type Names = (
            &'static [&'static str],
            &'static str,
            Option<[&'static str; 2]>,
        );
        let names: [Names; 10] = [
            (&["solring"], "solring", None),
            (&["solringer"], "solringer", None),
            (&["fire", "ice", "fireice"], "fireice", None),
            (&["+2mace"], "2mace", None),
            (&["x"], "x", None),
            (&[""], "", None),
            // Stored as ǽ, which folds to nothing. Typed as æ and an accent, it folds to ae.
            (&["æther"], "ther", None),
            (&["aether"], "aether", None),
            (&["zilortha"], "zilortha", Some(["godzilla", "godzilla"])),
            (&["dirgebat"], "dirgebat", Some(["fire", "+fire"])),
        ];
        let rows = 2 * super::super::name_index::FEWEST_FOR_INDEX;
        let (mut card, stock) = blank_sections(rows);
        let mut strings = Strings::default();
        let shown = |i: usize| [T, F, NUL][i / names.len() % 3];
        for (exact, ..) in names {
            let ids = exact.iter().map(|name| strings.intern(name));
            card.tup_items.extend(ids);
            card.tup_off.push(card.tup_items.len() as u32);
        }
        for i in 0..rows {
            let (_, folded, flavor) = names[i % names.len()];
            card.p_exact_names[i] = (i % names.len()) as i32;
            card.p_folded_name[i] = strings.intern(folded);
            card.p_flavor_present[i] = shown(i);
            card.p_flavor_folded[i] = strings.opt(flavor.map(|[folded, _]| folded));
            card.p_flavor_whole_matched[i] = strings.opt(flavor.map(|[_, typed]| typed));
        }
        let new_id = put_strings(&mut card, strings);
        for column in [
            &mut card.tup_items,
            &mut card.p_folded_name,
            &mut card.p_flavor_folded,
            &mut card.p_flavor_whole_matched,
        ] {
            remap(column, &new_id);
        }
        let (_dir, loaded) = open(card, stock);
        let (card, stock) = (loaded.card_view(), loaded.stock());
        let clock = Clock::new(Duration::from_secs(60));
        let mut q = Q::new(&loaded, &card, &stock, &json!({ "today": 0 }), clock).unwrap();

        let mut few = q.zeros();
        (0..names.len() * 3).for_each(|i| set(&mut few, i));
        for (matched, folded) in [
            ("solring", "solring"),
            ("ring", "ring"),
            ("ice", "ice"),
            ("fireice", "fireice"),
            ("+2mace", "2mace"),
            ("2mace", "2mace"),
            ("x", "x"),
            ("", ""),
            ("æther", "aether"),
            ("godzilla", "godzilla"),
            ("+fire", "fire"),
            ("fire", "fire"),
            ("missing", "missing"),
        ] {
            let request = json!({ "op": "nameExact", "matched": matched, "folded": folded });
            let op = Op::read(&q, &request).unwrap();
            for want in [true, false] {
                let answers = |i: usize| {
                    let (exact, _, flavor) = names[i % names.len()];
                    let in_flavor = and3(
                        shown(i),
                        flavor.map_or(NUL, |f| tri(f == [folded, matched])),
                    );
                    or3(tri(exact.contains(&matched)), in_flavor) == if want { T } else { F }
                };
                for dom in [few.clone(), q.all()] {
                    let found = eval_op(&mut q, &op, &dom, want).unwrap();
                    let expected = ones(&dom).filter(|&i| answers(i));
                    let found: Vec<usize> = ones(&found).collect();
                    assert_eq!(found, expected.collect::<Vec<_>>(), "{matched} {want}");
                }
            }
        }
    }

    #[test]
    fn finds_a_text_within_another() {
        let texts = ["", "a", "aa", "aaab", "aab", "baab", "abab"];
        for (hay, needle) in texts.iter().flat_map(|a| texts.map(|b| (a, b))) {
            let holds = holds_bytes(hay.as_bytes(), needle.as_bytes());
            assert_eq!(holds, hay.contains(needle), "{hay} {needle}");
        }
    }

    #[test]
    fn oracle_prefilter_and_str_prefix_match_exact_scan() {
        use crate::intern::Interner;

        let oracle_rows: [(&str, &str, &str); 8] = [
            ("Abzan Guide", "Draw a card.", "Draw a card."),
            (
                "Azorius Guildgate",
                "Azorius Guildgate enters tapped.\n{T}: Add {W} or {U}.",
                "~ enters tapped.\n{T}: Add {W} or {U}.",
            ),
            (
                "Lightning Bolt",
                "Lightning Bolt deals 3 damage to any target.",
                "~ deals 3 damage to any target.",
            ),
            (
                "Blighted Woodland",
                "Target creature gets \u{2212}1/\u{2212}1 until end of turn.",
                "Target creature gets \u{2212}1/\u{2212}1 until end of turn.",
            ),
            (
                "Craterhoof Behemoth",
                "Trample\nWhen Craterhoof Behemoth enters, creatures get +X/+X.",
                "Trample\nWhen ~ enters, creatures get +X/+X.",
            ),
            (
                "Strample Beast",
                "Exile target creature. Create a token with indestructible.",
                "Exile target creature. Create a token with indestructible.",
            ),
            (
                "Destroyer",
                "Destroy target creature. Draw a card.",
                "Destroy target creature. Draw a card.",
            ),
            ("Vanilla", "", ""),
        ];
        // Enough printings for the prefilters to run (`FEWEST_FOR_INDEX`).
        let n = 1600;
        let (mut card, stock) = blank_sections(n);
        let (mut strings, mut tuples) = (Strings::default(), Interner::default());
        for i in 0..n {
            let (name, oracle, tilde) = oracle_rows[i % oracle_rows.len()];
            card.p_name[i] = strings.intern(name);
            let o_id = strings.intern(oracle);
            let t_id = strings.intern(tilde);
            card.p_f_oracle[i] = tuples.intern(&[o_id]) as i32;
            card.p_f_tilde[i] = tuples.intern(&[t_id]) as i32;
        }
        let new_id = put_strings(&mut card, strings);
        remap(&mut card.p_name, &new_id);
        (card.tup_items, card.tup_off) = tuples.into_parts();
        remap(&mut card.tup_items, &new_id);
        let (_dir, loaded) = open(card, stock);
        let (c, s) = (loaded.card_view(), loaded.stock());
        let mut q = Q::new(
            &loaded,
            &c,
            &s,
            &json!({ "today": 0 }),
            Clock::new(Duration::from_secs(30)),
        )
        .unwrap();
        let dom = q.all();

        let face_cases = [
            (
                "fOracle",
                json!({ "k": "ilike", "s": "draw a card", "minus": false }),
            ),
            (
                "fOracle",
                json!({ "k": "ilike", "s": "{t}:", "minus": false }),
            ),
            (
                "fOracle",
                json!({ "k": "ilike", "s": "-1/-1", "minus": true }),
            ),
            (
                "fTilde",
                json!({ "k": "ilike", "s": "~ enters tapped", "minus": false }),
            ),
            (
                "fOracle",
                json!({ "k": "re", "src": r"(?in)draw.*card", "icase": false, "minus": false }),
            ),
            (
                "fOracle",
                json!({ "k": "re", "src": r"(?in)(draw|exile|destroy)", "icase": false, "minus": false }),
            ),
            (
                "fOracle",
                json!({ "k": "re", "src": r"(?in)(?<=draw ).*card", "icase": false, "minus": false }),
            ),
            (
                "fOracle",
                json!({ "k": "re", "src": r"(?in)\ytrample\y", "icase": false, "minus": false }),
            ),
            (
                "fOracle",
                json!({ "k": "re", "src": r"(?in)token(.|\n)*indestructible", "icase": false, "minus": false }),
            ),
            (
                "fOracle",
                json!({ "k": "re", "src": r"(?in)^(?!.*creature).*draw", "icase": false, "minus": false }),
            ),
        ];
        for (col_name, matcher) in face_cases {
            let op =
                Op::read(&q, &json!({ "op": "faces", "col": col_name, "m": matcher })).unwrap();
            let Op::Faces { col, at, m } = &op else {
                unreachable!()
            };
            for want in [true, false] {
                let fast = eval_op(&mut q, &op, &dom, want).unwrap();
                let scan = eval_faces_scan(&mut q, col, *at, m, &dom, want).unwrap();
                assert_eq!(&*fast, scan.as_slice(), "{col_name} {matcher} want={want}");
            }
        }

        for pat in [r"(?in)^a", r"(?in)^lightning", r"(?in)^[a-c]", r"(?in)^z"] {
            let m_json = json!({ "k": "re", "src": pat, "icase": false, "minus": false });
            let op = Op::read(&q, &json!({ "op": "strcol", "col": "name", "m": m_json })).unwrap();
            let Op::StrCol { m, .. } = &op else {
                unreachable!()
            };
            for want in [true, false] {
                let fast = eval_op(&mut q, &op, &dom, want).unwrap();
                let need = marked(c.p_name, &dom, q.strings());
                let val = matching(&mut q, &need, m).unwrap();
                let scan = each(q.w, q.clock.deadline(), &dom, want, |i| {
                    Ok(of_id(c.p_name[i], |id| get(&val, id)))
                })
                .unwrap();
                assert_eq!(&*fast, scan.as_slice(), "name {pat} want={want}");
            }
        }
    }

    #[test]
    fn oracle_prefilter_and_start_prefix_match_brute_force_on_diverse_corpus() {
        use crate::intern::Interner;
        use crate::laws::random;

        // Diverse corpus: multi-face/split/DFC cards (with terms split across faces), Unicode
        // diacritics & case-folding (ß, İ, K, ſ, é, combining marks, Æ, U+2212 minus), tilde
        // cards with commas/punctuation/long names, underscores, multiline text, and nulls.
        // Each entry: (name, oracle_faces, tilde_faces)
        type CorpusRow<'a> = (&'a str, Option<&'a [&'a str]>, Option<&'a [&'a str]>);
        let templates: &[CorpusRow<'_>] = &[
            (
                "Abzan Guide",
                Some(&["Draw a card."]),
                Some(&["Draw a card."]),
            ),
            (
                "Azorius Guildgate",
                Some(&["Azorius Guildgate enters tapped.\n{T}: Add {W} or {U}."]),
                Some(&["~ enters tapped.\n{T}: Add {W} or {U}."]),
            ),
            (
                "Alirios, Enraptured",
                Some(&["Alirios enters tapped.\nAlirios, Enraptured doesn't untap."]),
                Some(&["~ enters tapped.\n~ doesn't untap."]),
            ),
            (
                "Urza's Saga",
                Some(&["Urza's Saga's chapter triggers.\n{T}: Add {C}."]),
                Some(&["~'s chapter triggers.\n{T}: Add {C}."]),
            ),
            (
                "+2 Mace",
                Some(&["Equip +2 Mace {3}.\nEquipped creature gets +2/+2."]),
                Some(&["Equip ~ {3}.\nEquipped creature gets +2/+2."]),
            ),
            (
                "Split // Card",
                Some(&[
                    "When Split enters",
                    "the battlefield, exile target creature.",
                ]),
                Some(&["When ~ enters", "the battlefield, exile target creature."]),
            ),
            (
                "DFC Front // DFC Back",
                Some(&[
                    "Draw two cards, then discard a card.",
                    "Whenever this creature attacks, create a token with indestructible.",
                ]),
                Some(&[
                    "Draw two cards, then discard a card.",
                    "Whenever ~ attacks, create a token with indestructible.",
                ]),
            ),
            (
                "Blighted Woodland",
                Some(&["Target creature gets \u{2212}1/\u{2212}1 until end of turn."]),
                Some(&["Target creature gets \u{2212}1/\u{2212}1 until end of turn."]),
            ),
            (
                "Unicode Case \u{0130}stanbul",
                Some(&[
                    "\u{212a}night with \u{17f}torm and \u{0130}nk, stra\u{00df}e, caf\u{00e9}, \u{00e9}draw.",
                ]),
                Some(&[
                    "\u{212a}night with \u{17f}torm and \u{0130}nk, stra\u{00df}e, caf\u{00e9}, \u{00e9}draw.",
                ]),
            ),
            (
                "\u{00c6}ther Vial",
                Some(&["foo_bar bar_baz foo\u{0301} trample strample\nindestructible"]),
                Some(&["foo_bar bar_baz foo\u{0301} trample strample\nindestructible"]),
            ),
            (
                "Craterhoof Behemoth",
                Some(&["Trample\nHaste\nWhen Craterhoof Behemoth enters, creatures get +X/+X."]),
                Some(&["Trample\nHaste\nWhen ~ enters, creatures get +X/+X."]),
            ),
            (
                "a_card_lower",
                Some(&[" aaaa \na ba b\ndra\nDestroy all artifacts."]),
                Some(&[" aaaa \na ba b\ndra\nDestroy all artifacts."]),
            ),
            (
                "Lightning Bolt",
                Some(&["Lightning Bolt deals 3 damage to any target."]),
                Some(&["~ deals 3 damage to any target."]),
            ),
            ("1996 World Champion", Some(&[""]), Some(&[""])),
            ("Vanilla", Some(&[]), Some(&[])),
            ("NullOracle", None, None),
        ];

        let build = |with_name_newline: bool| {
            // Enough printings for the prefilters to run on both domains (`FEWEST_FOR_INDEX`).
            let n = 1600;
            let (mut card, stock) = blank_sections(n);
            let (mut strings, mut tuples) = (Strings::default(), Interner::default());
            for i in 0..n {
                let (name, oracle, tilde) = templates[i % templates.len()];
                let name_owned;
                let name_str = if with_name_newline && i % templates.len() == 0 {
                    name_owned = format!("{name}\nlightning line");
                    name_owned.as_str()
                } else {
                    name
                };
                card.p_name[i] = strings.intern(name_str);
                if let Some(faces) = oracle {
                    let ids: Vec<i32> = faces.iter().map(|s| strings.intern(s)).collect();
                    card.p_f_oracle[i] = tuples.intern(&ids) as i32;
                }
                if let Some(faces) = tilde {
                    let ids: Vec<i32> = faces.iter().map(|s| strings.intern(s)).collect();
                    card.p_f_tilde[i] = tuples.intern(&ids) as i32;
                }
            }
            let new_id = put_strings(&mut card, strings);
            remap(&mut card.p_name, &new_id);
            (card.tup_items, card.tup_off) = tuples.into_parts();
            remap(&mut card.tup_items, &new_id);
            open(card, stock)
        };

        let (_dir, loaded) = build(false);
        let (c, s) = (loaded.card_view(), loaded.stock());
        let mut q = Q::new(
            &loaded,
            &c,
            &s,
            &json!({ "today": 0 }),
            Clock::new(Duration::from_secs(60)),
        )
        .unwrap();
        let all = q.all();
        let mut partial = q.zeros();
        for i in (0..q.n).filter(|i| i % 3 != 1) {
            set(&mut partial, i);
        }

        // 1. Hand-crafted tricky ILIKE patterns (phrases, punctuation, Unicode, minus, tilde)
        let ilike_patterns = [
            "",
            " ",
            "draw",
            "draw a card",
            "enters the battlefield",
            "{t}:",
            "-1/-1",
            "~ enters tapped",
            "~'s",
            "whenever ~ attacks",
            "equip ~",
            "knight",
            "storm",
            "ink",
            "straße",
            "café",
            "édraw",
            "foo_bar",
            "trample",
            "a ba b",
            "missing phrase",
            "---",
        ];
        for pat in ilike_patterns {
            for col_name in ["fOracle", "fTilde"] {
                for minus in [false, true] {
                    let m_json = json!({ "k": "ilike", "s": pat, "minus": minus });
                    let op = Op::read(&q, &json!({ "op": "faces", "col": col_name, "m": m_json }))
                        .unwrap();
                    let Op::Faces { col, at, m } = &op else {
                        unreachable!()
                    };
                    for want in [true, false] {
                        for dom in [&all, &partial] {
                            let fast = bits::both(&eval_op(&mut q, &op, dom, want).unwrap(), dom);
                            let scan = eval_faces_scan(&mut q, col, *at, m, dom, want).unwrap();
                            assert_eq!(
                                fast, scan,
                                "ilike mismatch col={col_name} pat={pat:?} minus={minus} want={want}"
                            );
                        }
                    }
                }
            }
        }

        // 2. Randomized + adversarial regex fuzzing across fOracle, fTilde, and name
        let prefixes = ["", "(?i)", "(?c)", "(?in)", "(?m)", "(?s)", "(?q)"];
        let atoms = [
            "draw",
            "card",
            "enters",
            "battlefield",
            "trample",
            "exile",
            "destroy",
            "a",
            "t",
            "1",
            "~",
            " ",
            "-",
            "_",
            "foo",
            "bar",
            "knight",
            "storm",
            "ink",
            "café",
            "straße",
            "\\y",
            "\\m",
            "\\M",
            "\\s",
            "\\w",
            "\\W",
            "\\d",
            ".",
            "^",
            "$",
            "\\A",
            "\\Z",
            "[a-c]",
            "[A-Z]",
            "[^a]",
            "[aé]",
            "(?=card)",
            "(?!creature)",
            "(?<=draw )",
            "(?<!str)",
        ];
        let quants = ["", "", "", "?", "*", "+", "{0,2}", "{1,2}", "{0}", "{2}"];
        let mut next = random(0xC0DE_5EED);
        let mut pick = |len: usize| (next() as usize) % len;
        let scale = std::env::var("LCB_PROPERTY_SCALE")
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(1)
            .clamp(1, 20);
        let fuzz_count = 180 * scale;

        let mut regexes: Vec<String> = vec![
            r"(?in)^a".into(),
            r"(?in)^lightning".into(),
            r"(?in)^[a-c]".into(),
            r"(?c)^a".into(),
            r"(?c)^A".into(),
            r"(?in)^a?b".into(),
            r"(?in)^a*b".into(),
            r"(?in)^(?:a|b)".into(),
            r"(?in)^(?:|a)b".into(),
            r"(?in)^((?:)a)".into(),
            r"(?in)^foo|bar".into(),
            r"(?in)^a{0}b".into(),
            r"(?in)^ab{0}c".into(),
            r"(?in)^a{2}".into(),
            r"(?in)^(?<=x)a".into(),
            r"(?in)^(?=a)a".into(),
            r"(?in)^$".into(),
            r"(?in)\ytrample\y".into(),
            r"(?in)\yfoo\y".into(),
            r"(?in)\ydraw".into(),
            r"(?in)draw\y".into(),
            r"(?in)draw?".into(),
            r"(?in) a+ ".into(),
            r"(?in)(a b)+".into(),
            r"(?in)(draw|exile|destroy)".into(),
            r"(?in)(draw|)".into(),
            r"(?in)(?<=draw ).*card".into(),
            r"(?in)^(?!.*creature).*draw".into(),
            r"(?in)(draw).*\1".into(),
            r"(?in)(\w+)\s+\1".into(),
            r"(?in)foo\u{212a}bar".into(),
            r"(?in)café".into(),
            r"(?in)édraw".into(),
            r"(?in)\y_".into(),
            r"(?q)enters the battlefield".into(),
            r"(?q)^a".into(),
            r"(?s)^abzan".into(),
            r"(?m)^indestructible".into(),
        ];
        for _ in 0..fuzz_count {
            let pfx = prefixes[pick(prefixes.len())];
            let kind = pick(5);
            let body = match kind {
                0 => {
                    // Sequence of 2-4 atoms with optional quantifiers
                    let len = 2 + pick(3);
                    let mut s = String::new();
                    for _ in 0..len {
                        let a = atoms[pick(atoms.len())];
                        s.push_str(a);
                        if !matches!(
                            a,
                            "\\y"
                                | "\\m"
                                | "\\M"
                                | "^"
                                | "$"
                                | "\\A"
                                | "\\Z"
                                | "(?=card)"
                                | "(?!creature)"
                                | "(?<=draw )"
                                | "(?<!str)"
                        ) {
                            s.push_str(quants[pick(quants.len())]);
                        }
                    }
                    s
                }
                1 => {
                    // Alternation of 2-3 branches
                    let a = atoms[pick(atoms.len())];
                    let b = atoms[pick(atoms.len())];
                    if pick(4) == 0 {
                        format!("({a}|{b}|)")
                    } else {
                        let c = atoms[pick(atoms.len())];
                        format!("({a}|{b}|{c})")
                    }
                }
                2 => {
                    // Anchored prefix variant
                    let anchor = if pick(2) == 0 { "^" } else { "\\A" };
                    let a = atoms[pick(atoms.len())];
                    let q = quants[pick(quants.len())];
                    let b = atoms[pick(atoms.len())];
                    format!("{anchor}{a}{q}{b}")
                }
                3 => {
                    // Lookaround + literal
                    let la = ["(?=", "(?!", "(?<=", "(?<!"][pick(4)];
                    let inner = atoms[pick(15)];
                    let rest = atoms[pick(15)];
                    format!("{la}{inner}).*{rest}")
                }
                _ => {
                    // Grouped repeat
                    let a = atoms[pick(18)];
                    let b = atoms[pick(18)];
                    let q = quants[pick(quants.len())];
                    format!("(?:{a} {b}){q}")
                }
            };
            regexes.push(format!("{pfx}{body}"));
        }

        for pat in &regexes {
            // Only test valid patterns that PostgreSQL/regex_engine accepts.
            if crate::regex_engine::translate(pat, false).is_err() {
                continue;
            }
            // Each pattern is an independent search with its own per-search pattern budget.
            q.clock = Clock::new(Duration::from_secs(60));
            let icase = pick(2) == 0;
            let minus = pick(2) == 0;
            let m_json = json!({ "k": "re", "src": pat, "icase": icase, "minus": minus });
            for col_name in ["fOracle", "fTilde"] {
                let op =
                    Op::read(&q, &json!({ "op": "faces", "col": col_name, "m": m_json })).unwrap();
                let Op::Faces { col, at, m } = &op else {
                    unreachable!()
                };
                for want in [true, false] {
                    let fast = bits::both(&eval_op(&mut q, &op, &all, want).unwrap(), &all);
                    let scan = eval_faces_scan(&mut q, col, *at, m, &all, want).unwrap();
                    assert_eq!(
                        fast, scan,
                        "regex face mismatch col={col_name} pat={pat:?} icase={icase} minus={minus} want={want}"
                    );
                }
            }
            let name_op = Op::read(
                &q,
                &json!({ "op": "strcol", "col": "name", "m": { "k": "re", "src": pat, "icase": icase, "minus": false } }),
            )
            .unwrap();
            let Op::StrCol { m, .. } = &name_op else {
                unreachable!()
            };
            for want in [true, false] {
                let fast = bits::both(&eval_op(&mut q, &name_op, &all, want).unwrap(), &all);
                let need = marked(c.p_name, &all, q.strings());
                let val = matching(&mut q, &need, m).unwrap();
                let scan = each(q.w, q.clock.deadline(), &all, want, |i| {
                    Ok(of_id(c.p_name[i], |id| get(&val, id)))
                })
                .unwrap();
                assert_eq!(
                    fast, scan,
                    "regex name mismatch pat={pat:?} icase={icase} want={want}"
                );
            }
        }

        // 3. Snapshot WITH newlines in `p_name`: multiline `(?in)^lightning` must NOT miss lines after `\n`!
        let (_dir_nl, loaded_nl) = build(true);
        let (c_nl, s_nl) = (loaded_nl.card_view(), loaded_nl.stock());
        let mut q_nl = Q::new(
            &loaded_nl,
            &c_nl,
            &s_nl,
            &json!({ "today": 0 }),
            Clock::new(Duration::from_secs(30)),
        )
        .unwrap();
        let all_nl = q_nl.all();
        for pat in [
            r"(?in)^lightning",
            r"(?m)^lightning",
            r"(?s)^lightning",
            r"\Aabzan",
        ] {
            let op = Op::read(
                &q_nl,
                &json!({ "op": "strcol", "col": "name", "m": { "k": "re", "src": pat, "icase": false, "minus": false } }),
            )
            .unwrap();
            let Op::StrCol { m, .. } = &op else {
                unreachable!()
            };
            for want in [true, false] {
                let fast = bits::both(&eval_op(&mut q_nl, &op, &all_nl, want).unwrap(), &all_nl);
                let need = marked(c_nl.p_name, &all_nl, q_nl.strings());
                let val = matching(&mut q_nl, &need, m).unwrap();
                let scan = each(q_nl.w, q_nl.clock.deadline(), &all_nl, want, |i| {
                    Ok(of_id(c_nl.p_name[i], |id| get(&val, id)))
                })
                .unwrap();
                assert_eq!(
                    fast, scan,
                    "multiline name mismatch pat={pat:?} want={want}"
                );
            }
        }
    }

    #[test]
    fn name_plain_with_punctuation_matches_scan_fuzz() {
        let samples = [
            (Some("urzas saga"), Some("urza's saga"), F, None, None),
            (Some("urzas saga"), Some("urzas saga"), F, None, None),
            (Some("urzas saga"), None, F, None, None),
            (
                Some("fable of the mirrorbreaker"),
                Some("fable of the mirror-breaker"),
                F,
                None,
                None,
            ),
            (Some("fire ice"), Some("fire // ice"), F, None, None),
            (
                Some("limduls vault"),
                Some("lim-dûl's vault"),
                F,
                None,
                None,
            ),
            (
                Some("zilortha"),
                Some("zilortha"),
                T,
                Some("godzilla king"),
                Some("godzilla, king"),
            ),
            (
                Some("zilortha"),
                Some("zilortha"),
                NUL,
                Some("godzilla king"),
                Some("godzilla, king"),
            ),
            (None, None, T, Some("urzas mine"), Some("urza's mine")),
            (None, None, NUL, None, None),
        ];
        let rows = 1400;
        let (mut card, stock) = blank_sections(rows);
        let mut strings = Strings::default();
        for i in 0..rows {
            let (f, m, fp, ff, fm) = samples[i % samples.len()];
            card.p_folded_name[i] = strings.opt(f);
            card.p_name_matched[i] = strings.opt(m);
            card.p_flavor_present[i] = fp;
            card.p_flavor_folded[i] = strings.opt(ff);
            card.p_flavor_whole_matched[i] = strings.opt(fm);
        }
        let new_id = put_strings(&mut card, strings);
        for col in [
            &mut card.p_folded_name,
            &mut card.p_name_matched,
            &mut card.p_flavor_folded,
            &mut card.p_flavor_whole_matched,
        ] {
            remap(col, &new_id);
        }
        let (_dir, loaded) = open(card, stock);
        let (c, s) = (loaded.card_view(), loaded.stock());
        let mut q = Q::new(
            &loaded,
            &c,
            &s,
            &json!({ "today": 0 }),
            Clock::new(Duration::from_secs(30)),
        )
        .unwrap();

        let mut partial = q.zeros();
        for i in (0..rows).filter(|i| i % 5 != 0) {
            set(&mut partial, i);
        }
        let mut narrow = q.zeros();
        for i in 0..80 {
            set(&mut narrow, i);
        }
        for (folded, matched) in [
            ("urzas", "urza's"),
            ("mirrorbreaker", "mirror-breaker"),
            ("fire", "fire //"),
            ("limduls", "lim-dûl's"),
            ("godzilla", "godzilla,"),
            ("missing", "miss'ing"),
            ("u", "u'"),
        ] {
            for trigram in [false, true] {
                let op = Op::NamePlain {
                    folded: folded.as_bytes().to_vec(),
                    matched: matched.as_bytes().to_vec(),
                    trigram,
                    more: true,
                };
                for want in [true, false] {
                    for dom in [q.all(), partial.clone(), narrow.clone()] {
                        let actual = bits::both(&eval_op(&mut q, &op, &dom, want).unwrap(), &dom);
                        let expected = name_plain_scan(
                            &mut q,
                            folded.as_bytes(),
                            matched.as_bytes(),
                            trigram,
                            true,
                            &dom,
                            want,
                        )
                        .unwrap();
                        assert_eq!(actual, expected, "{matched} tri={trigram} want={want}");
                    }
                }
            }
        }
    }

    #[test]
    fn oracle_lookahead_prefilter_matches_scan_fuzz() {
        use crate::intern::Interner;

        let face_sets: &[Option<&[&str]>] = &[
            Some(&["Draw a card, then discard a card."]),
            Some(&["Discard a card, then draw a card."]),
            Some(&["Draw a card.", "Discard a card."]), // DFC: different faces!
            Some(&["Draw two cards. Exile your graveyard."]),
            Some(&["Target creature gets \u{2212}1/\u{2212}1 until end of turn. Draw a card."]),
            Some(&["Flying, vigilance"]),
            Some(&[""]),
            None,
        ];
        let rows = 1200;
        let (mut card, stock) = blank_sections(rows);
        let (mut strings, mut tuples) = (Strings::default(), Interner::default());
        for i in 0..rows {
            if let Some(faces) = face_sets[i % face_sets.len()] {
                let ids: Vec<i32> = faces.iter().map(|f| strings.intern(f)).collect();
                card.p_f_oracle[i] = tuples.intern(&ids) as i32;
            }
        }
        let new_id = put_strings(&mut card, strings);
        (card.tup_items, card.tup_off) = tuples.into_parts();
        remap(&mut card.tup_items, &new_id);
        let (_dir, loaded) = open(card, stock);
        let (c, s) = (loaded.card_view(), loaded.stock());
        let mut q = Q::new(
            &loaded,
            &c,
            &s,
            &json!({ "today": 0 }),
            Clock::new(Duration::from_secs(30)),
        )
        .unwrap();

        let mut narrow = q.zeros();
        for i in 0..40 {
            set(&mut narrow, i);
        }
        for pattern in [
            "(?in)(?=.*draw)(?=.*discard)",
            "(?in)(?=.*draw)(?!.*discard)",
            "(?in)(?=.*draw)(?=.*exile)(?=.*graveyard)",
            "(?c)(?=.*Draw)(?=.*discard)",
            "(?in)(?=.*-1/-1)(?=.*draw)",
            "(?in)(?=.*nonexistent)(?=.*draw)",
            r"(?in)(\w+)\s+\1",
        ] {
            for minus in [false, true] {
                let op = Op::read(
                    &q,
                    &json!({
                        "op": "faces",
                        "col": "fOracle",
                        "m": { "k": "re", "src": pattern, "icase": false, "minus": minus }
                    }),
                )
                .unwrap();
                let Op::Faces { col, at, ref m } = op else {
                    unreachable!()
                };
                for want in [true, false] {
                    for dom in [q.all(), narrow.clone()] {
                        let actual = bits::both(&eval_op(&mut q, &op, &dom, want).unwrap(), &dom);
                        let expected = eval_faces_scan(&mut q, col, at, m, &dom, want).unwrap();
                        assert_eq!(actual, expected, "{pattern} minus={minus} want={want}");
                    }
                }
            }
        }
    }

    #[test]
    fn pusd_vectorized_matches_scalar_fuzz() {
        use crate::stock::index_lines;

        let mut seed = 0x1111_2222_3333_4444u64;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };

        let printings = 3000;
        let (mut card, mut stock) = blank_sections(printings);
        let price_choices = [-1i64, 0, 1, 99, 100, 499, 500, 501, 1000, 2500];
        for i in 0..printings {
            card.p_price_nonfoil[i] = price_choices[(next() as usize) % price_choices.len()];
            card.p_price_foil[i] = price_choices[(next() as usize) % price_choices.len()];
            card.p_price_etched[i] = price_choices[(next() as usize) % price_choices.len()];
        }
        stock.shop_id = vec![1, 2];
        stock.fill_empty(
            |name| name.starts_with("shop.") && !name.contains(".bytes"),
            2,
        );
        (stock.shop_slug_off, stock.shop_name_off) = (vec![0; 3], vec![0; 3]);
        (stock.stock_langs_off, stock.stock_langs_bytes) = crate::intern::pool(["en"]);
        let finishes = [
            0u8,
            FINISH_NONFOIL,
            FINISH_NONFOIL,
            FINISH_FOIL,
            FINISH_ETCHED,
        ];
        for i in 0..printings {
            let copies = (next() as usize) % 6;
            for _ in 0..copies {
                stock.stock_printing.push(i as u32);
                stock.stock_shop.push((next() % 2) as u32);
                stock
                    .stock_finish
                    .push(finishes[(next() as usize) % finishes.len()]);
                stock.stock_lang.push(0);
                stock.stock_price_cents.push(100);
            }
        }
        index_lines(&mut stock, printings).unwrap();
        let (_dir, loaded) = open(card, stock);
        let (c, s) = (loaded.card_view(), loaded.stock());
        let mut q = Q::new(
            &loaded,
            &c,
            &s,
            &json!({ "today": 0 }),
            Clock::new(Duration::from_secs(30)),
        )
        .unwrap();

        let all_lines = crate::query::ones_below(loaded.lines);
        let mut foil_only = q.line_zeros();
        let mut every_third = q.line_zeros();
        let mut every_fortieth = q.line_zeros();
        for (l, &finish) in s.stock_finish.iter().enumerate().take(loaded.lines) {
            if finish == FINISH_FOIL {
                set(&mut foil_only, l);
            }
            if l % 3 == 0 {
                set(&mut every_third, l);
            }
            if l % 40 == 0 {
                set(&mut every_fortieth, l);
            }
        }

        for cmp_str in ["=", "!=", "<", "<=", ">", ">="] {
            for num in ["-1", "0", "0.99", "5", "5.005", "10", "Infinity", "NaN"] {
                let op = Op::read(&q, &json!({ "op": "pUsd", "cmp": cmp_str, "n": num })).unwrap();
                let Op::PUsd(by) = op else { unreachable!() };
                for want in [true, false] {
                    for ldom in [&all_lines, &foil_only, &every_third, &every_fortieth] {
                        let actual =
                            bits::both(&eval_pair_op(&mut q, &op, ldom, want).unwrap(), ldom);
                        let expected = each(q.wl, q.clock.deadline(), ldom, want, |l| {
                            let i = s.stock_printing[l] as usize;
                            let cents = match s.stock_finish[l] {
                                FINISH_NONFOIL => c.p_price_nonfoil[i],
                                FINISH_FOIL => c.p_price_foil[i],
                                FINISH_ETCHED => c.p_price_etched[i],
                                _ => -1,
                            };
                            Ok(compare_cents(&q, &by, i, cents))
                        })
                        .unwrap();
                        assert_eq!(actual, expected, "cmp={cmp_str} num={num} want={want}");
                    }
                }
            }
        }
    }

    #[test]
    fn tag_eval_matches_reference_including_hidden_hierarchy() {
        // 4 tags: 0 ("parent") -> child 1 (hidden) -> child 2 ("grandchild") -> cycle back to 0,
        // plus tag 3 ("arttag").
        let printings = 60;
        let num_cards = 20;
        let (mut card, stock) = blank_sections(printings);
        card.card_key = (0..num_cards).map(|k| [k as u8; 16]).collect();
        card.card_rank = (0..num_cards as u32).collect();
        card.card_prints = vec![3; num_cards];
        card.card_paper_prints = vec![3; num_cards];
        card.card_sets = vec![1; num_cards];
        card.card_paper_sets = vec![1; num_cards];
        card.card_illustrations = vec![1; num_cards];
        for i in 0..printings {
            card.p_card[i] = (i / 3) as u32;
            card.p_oracle_null[i] = u8::from(i / 3 == 19);
        }
        let mut strings = Strings::default();
        let k_parent = strings.intern("function|parent");
        let k_hidden = strings.intern("function|hidden");
        let k_art = strings.intern("art|squirrel");
        let new_id = put_strings(&mut card, strings);
        let [k_parent, k_hidden, k_art] = [k_parent, k_hidden, k_art].map(|id| new_id[id as usize]);

        card.tag_id = vec![[1; 16], [2; 16], [3; 16], [4; 16]];
        let mut name_entries = vec![
            (k_parent, vec![0u32]),
            (k_hidden, vec![1u32]),
            (k_art, vec![3u32]),
        ];
        name_entries.sort_by_key(|(k, _)| *k);
        card.tag_name_off = vec![0];
        for (k, items) in name_entries {
            card.tag_name_keys.push(k);
            card.tag_name_items.extend(items);
            card.tag_name_off.push(card.tag_name_items.len() as u32);
        }
        // Children: 0 -> [1], 1 -> [2], 2 -> [0], 3 -> []
        card.tag_child_off = vec![0, 1, 2, 3, 3];
        card.tag_child_items = vec![1, 2, 0];
        // Card taggings: tag 0 -> [0, 1], tag 1 (hidden) -> [5], tag 2 -> [10, 19], tag 3 -> []
        card.tag_card_off = vec![0, 2, 3, 5, 5];
        card.tag_card_items = vec![0, 1, 5, 10, 19];
        // Art taggings: tag 3 -> illus 0 -> printings [4, 7]
        card.tag_illus_off = vec![0, 0, 0, 0, 1];
        card.tag_illus_items = vec![0];
        card.illus_print_off = vec![0, 2];
        card.illus_print_items = vec![4, 7];

        let (_dir, loaded) = open(card, stock);
        let (c, s) = (loaded.card_view(), loaded.stock());
        let hidden_uuid = "02020202-0202-0202-0202-020202020202";
        let mut q = Q::new(
            &loaded,
            &c,
            &s,
            &json!({ "today": 0, "hidden": [hidden_uuid] }),
            Clock::new(Duration::from_secs(30)),
        )
        .unwrap();
        let all = q.all();

        // "function|parent": hits cards 0, 1 (from tag 0) and card 10 (from grandchild tag 2
        // reached through hidden tag 1!), skips card 5 (hidden tag 1) and card 19 (oracle_null).
        let op_parent = Op::Tag {
            art: false,
            key: b"function|parent".to_vec(),
        };
        let got_t: Vec<usize> = ones(&eval_op(&mut q, &op_parent, &all, true).unwrap()).collect();
        assert_eq!(got_t, vec![0, 1, 2, 3, 4, 5, 30, 31, 32]);
        let got_f: Vec<usize> = ones(&eval_op(&mut q, &op_parent, &all, false).unwrap()).collect();
        assert_eq!(got_f.len(), printings - 9);

        // Hidden root tag directly: matches nothing (does NOT traverse children of hidden root).
        let op_hidden = Op::Tag {
            art: false,
            key: b"function|hidden".to_vec(),
        };
        assert_eq!(
            ones(&eval_op(&mut q, &op_hidden, &all, true).unwrap()).count(),
            0
        );
        assert_eq!(
            ones(&eval_op(&mut q, &op_hidden, &all, false).unwrap()).count(),
            printings
        );

        // Art tag: hits printings [4, 7].
        let op_art = Op::Tag {
            art: true,
            key: b"art|squirrel".to_vec(),
        };
        assert_eq!(
            ones(&eval_op(&mut q, &op_art, &all, true).unwrap()).collect::<Vec<_>>(),
            vec![4, 7]
        );
    }

    #[test]
    fn a_few_printings_answer_as_they_do_among_many() {
        use crate::intern::Interner;
        use crate::laws::random;

        // (name, type line, oracle faces, flavor faces, front flavor, layout, flavor name)
        type Row<'a> = (
            &'a str,
            Option<&'a str>,
            Option<&'a [&'a str]>,
            Option<&'a [&'a str]>,
            Option<&'a str>,
            &'a str,
            Option<&'a str>,
        );
        let rows: &[Row<'_>] = &[
            (
                "Urza's Saga",
                Some("Enchantment Land — Urza's Saga"),
                Some(&["Draw a card, then discard a card."]),
                Some(&["The saga of Urza."]),
                Some("The saga of Urza."),
                "normal",
                None,
            ),
            (
                "Fire // Ice",
                Some("Instant // Instant"),
                Some(&[
                    "Fire deals 2 damage.",
                    "Tap target permanent.\nDraw a card.",
                ]),
                None,
                None,
                "split",
                None,
            ),
            (
                "Delver of Secrets",
                Some("Creature — Human Wizard"),
                Some(&["Look at the top card.", "Flying"]),
                Some(&["Secrets secrets.", "It flew flew away."]),
                Some("Secrets secrets."),
                "transform",
                Some("Godzilla, King"),
            ),
            (
                "Storm Crow",
                Some("Creature — Bird"),
                Some(&["Flying"]),
                Some(&["Storm crow descending, winter unending."]),
                None,
                "transform",
                None,
            ),
            ("Vanilla", None, Some(&[]), Some(&[]), None, "normal", None),
            (
                "Blighted Æther",
                Some("Land"),
                Some(&["Target creature gets \u{2212}1/\u{2212}1.\nExile your graveyard."]),
                Some(&["café straße"]),
                Some("another front"),
                "normal",
                Some("Æther, the Blighted"),
            ),
            ("Null", None, None, None, None, "token", None),
        ];
        let fold = |text: &str| -> String {
            (text
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == ' '))
            .collect::<String>()
            .to_ascii_lowercase()
        };
        // Fewer than the indexes need, so each leaf is answered by a scan.
        let n = 1000;
        assert!(n < super::super::name_index::FEWEST_FOR_INDEX);
        let (mut card, stock) = blank_sections(n);
        let (mut strings, mut tuples) = (Strings::default(), Interner::default());
        let mut next = random(0x5EED_F00D);
        for i in 0..n {
            let (name, type_line, oracle, flavor, front, layout, flavor_name) =
                rows[next() as usize % rows.len()];
            card.p_name[i] = strings.intern(name);
            card.p_type_line[i] = strings.opt(type_line);
            card.p_layout[i] = strings.intern(layout);
            card.p_folded_name[i] = strings.intern(&fold(name));
            card.p_name_phrase[i] = strings.intern(&name.to_lowercase());
            if let Some(faces) = oracle {
                let ids: Vec<i32> = faces.iter().map(|s| strings.intern(s)).collect();
                card.p_f_oracle[i] = tuples.intern(&ids) as i32;
            }
            if let Some(faces) = flavor {
                let ids: Vec<i32> = faces.iter().map(|s| strings.intern(s)).collect();
                card.p_f_flavor[i] = tuples.intern(&ids) as i32;
            }
            card.p_front_flavor[i] = strings.opt(front);
            card.p_flavor_present[i] = [T, F, NUL][next() as usize % 3];
            if let Some(shown) = flavor_name {
                card.p_flavor_folded[i] = strings.intern(&fold(shown));
                card.p_flavor_front_phrase[i] = strings.intern(&shown.to_lowercase());
            }
        }
        let new_id = put_strings(&mut card, strings);
        for col in [
            &mut card.p_name,
            &mut card.p_type_line,
            &mut card.p_layout,
            &mut card.p_folded_name,
            &mut card.p_name_phrase,
            &mut card.p_front_flavor,
            &mut card.p_flavor_folded,
            &mut card.p_flavor_front_phrase,
        ] {
            remap(col, &new_id);
        }
        (card.tup_items, card.tup_off) = tuples.into_parts();
        remap(&mut card.tup_items, &new_id);
        let (_dir, loaded) = open(card, stock);
        let (c, s) = (loaded.card_view(), loaded.stock());
        let mut q = Q::new(
            &loaded,
            &c,
            &s,
            &json!({ "today": 0 }),
            Clock::new(Duration::from_secs(60)),
        )
        .unwrap();

        let re = |src: &str| json!({ "k": "re", "src": src, "icase": false, "minus": true });
        let mut ops = Vec::new();
        for src in [
            "(?in)draw",
            "(?in)(?=.*draw)(?=.*discard)",
            "(?in)(?=.*draw)(?!.*discard)",
            r"(?in)(\w+)\s+\1",
            r"(?in)\ysaga\y",
            "(?in)^(fire|storm|urza)",
            "(?c)^[A-F]",
            "(?in)-1/-1",
            "(?in)é|æ",
            "(?in)nothing has this",
            "",
        ] {
            for col in ["name", "typeLine"] {
                ops.push(json!({ "op": "strcol", "col": col, "m": re(src) }));
            }
            for col in ["fOracle", "fFlavor"] {
                ops.push(json!({ "op": "faces", "col": col, "m": re(src) }));
            }
            ops.push(json!({ "op": "flavorRegex", "m": re(src) }));
        }
        for needle in ["draw a card", "flying", "é", ""] {
            let m = json!({ "k": "ilike", "s": needle, "minus": false });
            ops.push(json!({ "op": "faces", "col": "fOracle", "m": m }));
            ops.push(json!({ "op": "strcol", "col": "name", "m": m }));
        }
        for (folded, typed) in [
            ("urzas saga", "urza's saga"),
            ("urzas", "urza's"),
            ("urzas", "urzas"),
            ("godzilla king", "godzilla, king"),
            ("ther", "æther"),
            ("fire", "fire //"),
            ("", ""),
            ("missing", "missing"),
        ] {
            for trigram in [false, true] {
                ops.push(json!({
                    "op": "nameQuoted", "folded": folded, "typed": typed, "trigram": trigram
                }));
            }
        }

        for round in 0..12 {
            // A few printings, then the same with others added until they count as many.
            let (mut few, mut many) = (q.zeros(), q.zeros());
            let share = 2 + next() as usize % 40;
            for i in (0..n).filter(|_| (next() as usize).is_multiple_of(share)) {
                set(&mut few, i);
            }
            assert!(is_small_dom(&few), "round {round}");
            many.copy_from_slice(&few);
            for i in (0..n).filter(|i| i % 3 != round % 3) {
                set(&mut many, i);
            }
            assert!(!is_small_dom(&many), "round {round}");
            for op in &ops {
                let read = Op::read(&q, op).unwrap();
                for want in [true, false] {
                    let alone = bits::both(&eval_op(&mut q, &read, &few, want).unwrap(), &few);
                    let among = bits::both(&eval_op(&mut q, &read, &many, want).unwrap(), &few);
                    assert_eq!(alone, among, "{op} want={want} round={round}");
                }
            }
        }
    }

    #[test]
    fn price_vs_stat_matches_brute_force_across_all_operators_and_edge_cases() {
        // Multi-face tuples including NaN, Infinity, -Infinity, empty, negative, fractional, exact, huge.
        let tuples: &[&[f64]] = &[
            &[],
            &[f64::NAN],
            &[0.0],
            &[-0.0],
            &[-1.0],
            &[0.005],
            &[0.5],
            &[1.005],
            &[2.5],
            &[2.5, 2.5],
            &[1.0, 3.0],
            &[f64::NAN, 2.5],
            &[f64::INFINITY],
            &[f64::NEG_INFINITY],
            &[f64::NEG_INFINITY, f64::INFINITY],
            &[1e20],
            &[2.0, 1.005],
        ];
        let n = 40usize;
        let (mut card, mut stock) = blank_sections(n);
        card.ntup_off = vec![0];
        for tup in tuples {
            card.ntup_items.extend_from_slice(tup);
            card.ntup_off.push(card.ntup_items.len() as u32);
        }
        let price_pool = [-1i64, 0, 1, 50, 100, 101, 249, 250, 251, 300, i64::MAX];
        for i in 0..n {
            // Mix null tuple (-1) and every tuple.
            let t_mv = if i % 9 == 0 {
                -1
            } else {
                (i % tuples.len()) as i32
            };
            let t_pow = if i % 7 == 0 {
                -1
            } else {
                ((i + 3) % tuples.len()) as i32
            };
            let t_tou = if i % 5 == 0 {
                -1
            } else {
                ((i + 6) % tuples.len()) as i32
            };
            card.p_f_mv[i] = t_mv;
            card.p_f_pow[i] = t_pow;
            card.p_f_tou[i] = t_tou;
            card.p_f_loy[i] = t_mv;
            card.p_price[i] = price_pool[i % price_pool.len()];
            card.p_price_nonfoil[i] = price_pool[i % price_pool.len()];
            card.p_price_foil[i] = price_pool[(i + 3) % price_pool.len()];
            card.p_price_etched[i] = price_pool[(i + 6) % price_pool.len()];
        }
        stock.shop_id = vec![1, 2];
        stock.fill_empty(
            |name| name.starts_with("shop.") && !name.contains(".bytes"),
            2,
        );
        stock.shop_slug_off = vec![0; 3];
        stock.shop_name_off = vec![0; 3];
        stock.stock_langs_off = vec![0, 0];
        let finishes = [0u8, FINISH_NONFOIL, FINISH_FOIL, FINISH_ETCHED, 3];
        for i in 0..n {
            for k in 0..10 {
                stock.stock_printing.push(i as u32);
                stock.stock_shop.push((k % 2) as u32);
                stock.stock_finish.push(finishes[(i + k) % finishes.len()]);
                stock.stock_lang.push(0);
                stock
                    .stock_price_cents
                    .push(price_pool[(i * 3 + k) % price_pool.len()]);
            }
        }
        let (_dir, loaded) = open(card, stock);
        let (c, s) = (loaded.card_view(), loaded.stock());
        let clock = Clock::new(Duration::from_secs(60));
        let mut q = Q::new(&loaded, &c, &s, &json!({ "today": 0 }), clock).unwrap();

        let brute = |q: &Q, cmp: Cmp, stat: Side, i: usize, cents: i64| -> bool {
            cents >= 0
                && side_values(q, stat, i).as_slice().iter().any(|&o| {
                    ExactNumber::of_f64(o)
                        .cmp_cents(cents)
                        .is_some_and(|ord| cmp.test_ord(ord))
                })
        };

        let all_p = q.all();
        let mut sparse_p = q.zeros();
        for i in (0..n).step_by(4) {
            set(&mut sparse_p, i);
        }
        let all_l = ones_below(loaded.lines);
        let mut sparse_l = q.line_zeros();
        for l in (0..loaded.lines).step_by(17) {
            set(&mut sparse_l, l);
        }

        for (cmp_str, cmp) in [
            ("<", Cmp::Lt),
            ("<=", Cmp::Le),
            ("=", Cmp::Eq),
            ("!=", Cmp::Ne),
            (">=", Cmp::Ge),
            (">", Cmp::Gt),
        ] {
            for (stat_str, stat) in [
                ("mv", Side::Mv),
                ("pow", Side::Pow),
                ("tou", Side::Tou),
                ("loy", Side::Loy),
                ("pt", Side::Pt),
            ] {
                let op_price = Op::read(
                    &q,
                    &json!({ "op": "price", "col": "price", "cmp": cmp_str, "stat": stat_str }),
                )
                .unwrap();
                let op_sp = Op::read(
                    &q,
                    &json!({ "op": "pShopPrice", "cmp": cmp_str, "stat": stat_str }),
                )
                .unwrap();
                let op_usd = Op::read(
                    &q,
                    &json!({ "op": "pUsd", "cmp": cmp_str, "stat": stat_str }),
                )
                .unwrap();

                for want in [true, false] {
                    for pdom in [&all_p, &sparse_p] {
                        let got = eval_op(&mut q, &op_price, pdom, want).unwrap();
                        let got: Vec<usize> = ones(&bits::both(&got, pdom)).collect();
                        let exp: Vec<usize> = ones(pdom)
                            .filter(|&i| brute(&q, cmp, stat, i, c.p_price[i]) == want)
                            .collect();
                        assert_eq!(got, exp, "price {cmp_str} {stat_str} {want}");
                    }
                    for ldom in [&all_l, &sparse_l] {
                        let got_sp = eval_pair_op(&mut q, &op_sp, ldom, want).unwrap();
                        let got_sp: Vec<usize> = ones(&bits::both(&got_sp, ldom)).collect();
                        let exp_sp: Vec<usize> = ones(ldom)
                            .filter(|&l| {
                                brute(
                                    &q,
                                    cmp,
                                    stat,
                                    s.stock_printing[l] as usize,
                                    s.stock_price_cents[l],
                                ) == want
                            })
                            .collect();
                        assert_eq!(got_sp, exp_sp, "pShopPrice {cmp_str} {stat_str} {want}");

                        let got_usd = eval_pair_op(&mut q, &op_usd, ldom, want).unwrap();
                        let got_usd: Vec<usize> = ones(&bits::both(&got_usd, ldom)).collect();
                        let exp_usd: Vec<usize> = ones(ldom)
                            .filter(|&l| {
                                let i = s.stock_printing[l] as usize;
                                let cents = match s.stock_finish[l] {
                                    FINISH_NONFOIL => c.p_price_nonfoil[i],
                                    FINISH_FOIL => c.p_price_foil[i],
                                    FINISH_ETCHED => c.p_price_etched[i],
                                    _ => -1,
                                };
                                brute(&q, cmp, stat, i, cents) == want
                            })
                            .collect();
                        assert_eq!(got_usd, exp_usd, "pUsd {cmp_str} {stat_str} {want}");
                    }
                }
            }
        }
    }
}
