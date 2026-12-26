use std::borrow::Cow;
use std::cmp::Ordering;
use std::time::{Duration, Instant};

use memchr::memmem;

use super::bits;
use super::decimal::ExactNumber;
use super::matcher::{Matcher, matches, matches_raw};
use super::ops::{
    Against, By, Cmp, LangFilter, MANA_CAP, NumCol, ORACLE_TEXT, Op, Side, colour_bit,
};
use super::results::shop_rows_disjoint;
use super::texts::{Texts, Trigrams};
use super::{
    Bits, Clock, F, Memo, NUL, Q, Res, Stop, T, and3, fail, get, ones, ones_below, or3, set, tri,
};
use crate::layout::{
    COLOUR_MASKS, CardIndex, FINISH_ETCHED, FINISH_FOIL, FINISH_NONFOIL, LineIndex, PRICE_STEPS,
    StockView,
};
use crate::loaded::{self, Marks};

const WORDS_A_LOOK: usize = 64;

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

fn marked(col: &[i32], dom: &[u64], n: usize) -> Bits {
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
    q.loaded.ntup_exact.get_or_init(|| {
        q.c.ntup_items
            .iter()
            .copied()
            .map(ExactNumber::of_f64)
            .collect()
    })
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
fn devotion_count(cost: &[u8], mask: u8) -> i64 {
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

fn named_tags(q: &Q, key: &[u8]) -> Vec<bool> {
    let c = q.c;
    let tags = c.tag_id.len();
    let mut seen = vec![false; tags];
    let Some(at) = q
        .str_id(key)
        .and_then(|id| c.tag_name_keys.binary_search(&(id as u32)).ok())
    else {
        return seen;
    };
    let mut stack = Vec::new();
    for &t in &c.tag_name_items[c.tag_name_off[at] as usize..c.tag_name_off[at + 1] as usize] {
        let t = t as usize;
        if !q.hidden[t] && !seen[t] {
            seen[t] = true;
            stack.push(t);
        }
    }
    while let Some(t) = stack.pop() {
        for &child in
            &c.tag_child_items[c.tag_child_off[t] as usize..c.tag_child_off[t + 1] as usize]
        {
            let child = child as usize;
            if !seen[child] {
                seen[child] = true;
                stack.push(child);
            }
        }
    }
    for (t, s) in seen.iter_mut().enumerate() {
        *s &= !q.hidden[t];
    }
    seen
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

/// The printings whose oracle text holds what `m` finds, or None unless that's within a
/// word.
fn oracle_word<'a>(q: &Q<'a>, m: &Matcher, dom: &[u64], want: bool) -> Option<Cow<'a, [u64]>> {
    let part = m.word_part()?;
    let c = q.c;
    let words = Texts {
        off: c.oracle_off,
        bytes: c.oracle_bytes,
    };
    let finder = memmem::Finder::new(&part);
    let first = c.postings().terms(CardIndex::Oracle as usize).start;
    let found: Vec<usize> = if part.len() < 3 {
        words.holding(&finder).collect()
    } else {
        let trigrams = Trigrams {
            keys: c.oracle_trigram_keys,
            off: c.oracle_trigram_off,
            items: c.oracle_trigram_items,
        };
        let held = trigrams
            .holding(&part)
            .into_iter()
            .map(|word| word as usize);
        held.filter(|&word| part.len() == 3 || finder.find(words.get(word)).is_some())
            .collect()
    };
    let terms = found.into_iter().map(|word| first + word);
    Some(printings(q, terms, None, dom, want))
}

pub(crate) fn eval_faces_scan(
    q: &mut Q,
    col: &[i32],
    at: usize,
    m: &Matcher,
    dom: &[u64],
    want: bool,
) -> Res<Bits> {
    let loaded = q.loaded;
    let val_t = if broad(q, dom) {
        let marks = loaded.face_marks[at].get_or_init(|| {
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
            }
            let dom = &*dom;
            // Neighbouring printings mostly share their names.
            let (mut names, mut is_name) = (-1, NUL);
            Cow::Owned(each(w, end, dom, want, |i| {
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
            })?)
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
            let s = q.strings();
            let (mut nf, mut nt) = (vec![0; s.div_ceil(64)], vec![0; s.div_ceil(64)]);
            mark_into(&mut nf, c.p_folded_name, dom);
            mark_into(&mut nf, c.p_flavor_folded, dom);
            mark_into(&mut nt, c.p_name_phrase, dom);
            mark_into(&mut nt, c.p_flavor_front_phrase, dom);
            let vf = holding(q, &nf, folded)?;
            let vt = holding(q, &nt, typed)?;
            let mut found = each(w, end, dom, want, |i| {
                let in_name = and3(
                    of_id(c.p_folded_name[i], |id| get(&vf, id)),
                    of_id(c.p_name_phrase[i], |id| get(&vt, id)),
                );
                let ffp = c.p_flavor_front_phrase[i];
                let in_front = if ffp < 0 {
                    F
                } else {
                    tri(get(&vt, ffp as usize))
                };
                let mut in_flavor = and3(
                    and3(
                        c.p_flavor_present[i],
                        of_id(c.p_flavor_folded[i], |id| get(&vf, id)),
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
        Op::NamePlain {
            folded,
            matched,
            trigram,
            more,
        } => Cow::Owned(name_plain_scan(
            q, folded, matched, *trigram, *more, dom, want,
        )?),
        Op::StrCol { col, at, m } => {
            let loaded = q.loaded;
            let val = if broad(q, dom) {
                let marks =
                    loaded.str_marks[*at].get_or_init(|| marked(col, &q.all(), q.strings()));
                matching(q, marks, m)?
            } else {
                matching(q, &marked(col, dom, q.strings()), m)?
            };
            Cow::Owned(each(w, end, dom, want, |i| {
                Ok(of_id(col[i], |id| get(&val, id)))
            })?)
        }
        Op::Faces { col, at, m } => {
            let word = if *at == ORACLE_TEXT {
                oracle_word(q, m, dom, want)
            } else {
                None
            };
            match word {
                Some(printings) => printings,
                None => Cow::Owned(eval_faces_scan(q, col, *at, m, dom, want)?),
            }
        }
        Op::FlavorRe(m) => {
            let normal = q.loaded.normal;
            let firsts = q.loaded.first_flavors.get_or_init(|| {
                (0..q.n)
                    .map(|i| match c.p_f_flavor[i] {
                        t if t < 0 => -1,
                        t => q.tuple(t as usize).first().copied().unwrap_or(-1),
                    })
                    .collect()
            });
            let first_flavor = |i: usize| firsts[i];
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
        Op::TupleHas { col, id } => Cow::Owned(each(w, end, dom, want, |i| {
            Ok(of_id(col[i], |t| {
                id.is_some_and(|id| q.tuple(t).contains(&id))
            }))
        })?),
        Op::Colours(index, table) => colours(q, *index, table, dom, want),
        Op::Mana {
            cmp,
            generic,
            symbols,
        } => {
            let mut memo = Memo::new(q.tuples());
            let mut scratch = std::mem::take(&mut q.scratch);
            let qr = &*q;
            let r = each(w, end, dom, want, |i| {
                let t = c.p_f_cost[i];
                if t < 0 {
                    return Ok(F);
                }
                let t = t as usize;
                let v = match memo.get(t) {
                    Some(v) => v,
                    None => {
                        let v = qr.tuple(t).iter().any(|&id| {
                            id >= 0
                                && mana_test(
                                    &mut scratch,
                                    *cmp,
                                    *generic,
                                    symbols,
                                    qr.text(id as usize),
                                )
                        });
                        memo.put(t, v);
                        v
                    }
                };
                Ok(tri(v))
            });
            q.scratch = scratch;
            Cow::Owned(r?)
        }
        Op::Devotion { cmp, mask, count } => {
            let mut memo = Memo::new(q.tuples());
            Cow::Owned(each(w, end, dom, want, |i| {
                let t = c.p_f_perm_cost[i];
                if t < 0 {
                    return Ok(F);
                }
                let t = t as usize;
                let v = match memo.get(t) {
                    Some(v) => v,
                    None => {
                        let v = q.tuple(t).iter().any(|&id| {
                            id >= 0
                                && cmp
                                    .test_ord(devotion_count(q.text(id as usize), *mask).cmp(count))
                        });
                        memo.put(t, v);
                        v
                    }
                };
                Ok(tri(v))
            })?)
        }
        Op::Side { side, by } => {
            if let Some(printings) = stat(q, *side, by, dom, want) {
                printings
            } else {
                Cow::Owned(each(w, end, dom, want, |i| {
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
                })?)
            }
        }
        Op::MvParity { odd, neg } => {
            let first = c.postings().terms(CardIndex::Parity as usize).start;
            let term = first + usize::from(*odd) + 2 * usize::from(*neg);
            printings(q, [term], None, dom, want)
        }
        Op::Num {
            col: col @ (NumCol::Year | NumCol::Edhrec),
            by:
                By {
                    cmp,
                    against: Against::Number(number),
                },
        } => {
            // An unranked card matches no edhrec: comparison, so -edhrec<1 finds it.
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
        Op::SetIn(codes) => Cow::Owned(each(w, end, dom, want, |i| {
            Ok(tri(codes.contains(&c.p_set_code[i])))
        })?),
        Op::CardsWhose(sub) => {
            let r = eval_op(q, sub, c.bits_shown, true)?;
            let mut passes = vec![false; c.card_key.len()];
            for i in ones(&r) {
                if get(c.bits_shown, i) {
                    passes[c.p_card[i] as usize] = true;
                }
            }
            Cow::Owned(each(w, end, dom, want, |i| {
                Ok(tri(passes[c.p_card[i] as usize]))
            })?)
        }
        Op::OwnSetIn(sets) => Cow::Owned(each(w, end, dom, want, |i| {
            let set = c.p_own_set[i];
            Ok(tri(set >= 0 && sets.get(set as usize) == Some(&true)))
        })?),
        Op::RarityIn {
            rarity,
            sld,
            left_out,
        } => Cow::Owned(each(w, end, dom, want, |i| {
            let r = c.p_rarity[i];
            if *rarity != Some(r) {
                return Ok(if r < 0 { NUL } else { F });
            }
            let set = c.p_own_set[i];
            let out = *sld == Some(c.p_set_code[i])
                || (set >= 0 && left_out.get(set as usize) == Some(&true));
            Ok(tri(!out))
        })?),
        Op::Tag { art, key } => {
            let named = named_tags(q, key);
            if *art {
                let mut hit = q.zeros();
                for (t, _) in named.iter().enumerate().filter(|(_, n)| **n) {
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
                Cow::Owned(rows_that(hit, dom, want))
            } else {
                let mut cards = vec![false; c.card_key.len()];
                for (t, _) in named.iter().enumerate().filter(|(_, n)| **n) {
                    for &card in &c.tag_card_items
                        [c.tag_card_off[t] as usize..c.tag_card_off[t + 1] as usize]
                    {
                        cards[card as usize] = true;
                    }
                }
                Cow::Owned(each(w, end, dom, want, |i| {
                    Ok(tri(c.p_oracle_null[i] == 0 && cards[c.p_card[i] as usize]))
                })?)
            }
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
        Op::OracleId(want_id) => Cow::Owned(each(w, end, dom, want, |i| {
            Ok(tri(c.p_oracle_null[i] == 0
                && want_id.is_some_and(|u| {
                    c.card_key[c.p_card[i] as usize] == u
                })))
        })?),
        Op::Lang(want_lang) => Cow::Owned(each(w, end, dom, want, |i| {
            Ok(of_id(c.p_lang[i], |l| {
                *want_lang == LangFilter::Known(l as i32)
            }))
        })?),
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
