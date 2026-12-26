use std::borrow::Cow;
use std::cmp::Ordering;
use std::collections::HashMap;
use std::time::{Duration, Instant};

use memchr::memmem;

use super::bits;
use super::decimal::ExactNumber;
use super::matcher::{Matcher, ReFastPath, matches, matches_raw};
#[cfg(test)]
use super::ops::colour_bit;
use super::ops::{
    Against, By, Cmp, FOLDED_ARTIST, GAMES, LangFilter, MANA_CAP, NAME_COL, NumCol, ORACLE_TEXT,
    Op, Side, WATERMARKS,
};
use super::results::shop_rows;
use super::texts::{Texts, Trigrams};
use super::{Bits, Clock, F, Memo, NUL, Q, Res, Stop, T, and3, fail, get, ones, or3, set, tri};
use crate::layout::{
    COLOUR_MASKS, CardIndex, CardView, FINISH_ETCHED, FINISH_FOIL, FINISH_NONFOIL, LineIndex,
    PRICE_STEPS, StockView,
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

fn side_values<'a>(q: &Q<'a>, side: Side, i: usize) -> Values<'a> {
    let c = q.c;
    match side {
        Side::Pt => {
            let (pw, tu) = (q.ntuple(c.p_f_pow[i]), q.ntuple(c.p_f_tou[i]));
            let at = |v: &[f64], k: usize| v.get(k).copied().unwrap_or(f64::NAN);
            let own = at(pw, 0) + at(tu, 0);
            let first = at(pw, 1) + at(tu, 1);
            Values::One(if own.is_nan() { first } else { own })
        }
        Side::Pow => Values::Many(q.ntuple(c.p_f_pow[i])),
        Side::Tou => Values::Many(q.ntuple(c.p_f_tou[i])),
        Side::Loy => Values::Many(q.ntuple(c.p_f_loy[i])),
        Side::Mv => Values::Many(q.ntuple(c.p_f_mv[i])),
    }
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

/// Counts the braced symbols holding one of the colours in `mask`, as Postgres's
/// `regexp_count(cost, '\{[^}]*[colours][^}]*\}')` does.
#[cfg(test)]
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
    let terms = oracle_substr_terms(q.c, &[std::str::from_utf8(&part).ok()?]);
    Some(printings(q, terms, None, dom, want))
}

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

fn oracle_substr_terms(c: &CardView<'_>, parts: &[&str]) -> Vec<usize> {
    let words = Texts {
        off: c.oracle_off,
        bytes: c.oracle_bytes,
    };
    let trigrams = Trigrams {
        keys: c.oracle_trigram_keys,
        off: c.oracle_trigram_off,
        items: c.oracle_trigram_items,
    };
    let first = c.postings().terms(CardIndex::Oracle as usize).start;
    let mut terms = Vec::new();
    for &part_str in parts {
        let part = part_str.as_bytes();
        let finder = memmem::Finder::new(part);
        if part.len() < 3 {
            for word in words.holding(&finder) {
                terms.push(first + word);
            }
        } else {
            for word in trigrams.holding(part) {
                let word = word as usize;
                if part.len() == 3 || finder.find(words.get(word)).is_some() {
                    terms.push(first + word);
                }
            }
        }
    }
    terms.sort_unstable();
    terms.dedup();
    terms
}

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
            match q.loaded.oracle_word_edge_special() {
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
            match q.loaded.oracle_lowers_to_ascii() {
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
        ReFastPath::AlnumPrefilter(parts) => {
            let refs: Vec<&str> = parts.iter().map(String::as_str).collect();
            let terms = oracle_substr_terms(c, &refs);
            let cand = c.postings().any(terms);
            let sub_dom = bits::both(dom, &cand);
            if 2 * bits::count(&sub_dom) >= bits::count(dom) {
                return Ok(None);
            }
            let mut out = eval_faces_scan(q, col, at, m, &sub_dom, want)?;
            if !want {
                let rest = without(dom, &cand);
                bits::or(&mut out, &rest);
            }
            Ok(Some(Cow::Owned(out)))
        }
    }
}

fn eval_artist_col<'a>(
    q: &mut Q<'a>,
    m: &Matcher,
    dom: &[u64],
    want: bool,
) -> Res<Option<Cow<'a, [u64]>>> {
    let idx = q.loaded.artist_index();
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

fn eval_name_re<'a>(
    q: &mut Q<'a>,
    col: &[i32],
    m: &Matcher,
    dom: &[u64],
    want: bool,
) -> Res<Option<Cow<'a, [u64]>>> {
    if q.c.names_off.len() <= 1 || bits::count(dom) < super::name_index::FEWEST_FOR_INDEX {
        return Ok(None);
    }
    let Some(fp) = m.alnum_fast_path()? else {
        return Ok(None);
    };
    q.clock.check()?;
    let parts: Vec<&[u8]> = match &fp {
        ReFastPath::ExactWords(w) | ReFastPath::ExactAlnumSubstrs(w) => {
            w.iter().map(|s| s.as_bytes()).collect()
        }
        ReFastPath::AlnumPrefilter(v) => v.iter().map(String::as_bytes).collect(),
    };
    let cand = super::name_index::names_any(q, &parts);
    let other_0 = q.c.postings().terms(CardIndex::OtherNames as usize).start;
    let has_folded = q.c.postings().any([other_0]);
    let mut sub_dom = bits::both(dom, &cand);
    let unindexed = without(dom, &has_folded);
    bits::or(&mut sub_dom, &unindexed);
    if 2 * bits::count(&sub_dom) >= bits::count(dom) {
        return Ok(None);
    }
    let val = matching(q, &marked(col, &sub_dom, q.strings()), m)?;
    let mut out = each(q.w, q.clock.deadline(), &sub_dom, want, |i| {
        Ok(of_id(col[i], |id| get(&val, id)))
    })?;
    if !want {
        let mut rest = without(dom, &sub_dom);
        if let Some(non_null) = q.loaded.name_non_null() {
            bits::and(&mut rest, non_null);
        }
        bits::or(&mut out, &rest);
    }
    Ok(Some(Cow::Owned(out)))
}

fn eval_flavor_re_indexed<'a>(
    q: &mut Q<'a>,
    m: &Matcher,
    dom: &[u64],
    want: bool,
) -> Res<Option<Cow<'a, [u64]>>> {
    if !broad(q, dom) && !q.loaded.flavor_index_ready() {
        return Ok(None);
    }
    let Some(fp) = m.alnum_fast_path()? else {
        return Ok(None);
    };
    q.clock.check()?;
    let parts: Vec<&[u8]> = match &fp {
        ReFastPath::ExactWords(w) | ReFastPath::ExactAlnumSubstrs(w) => {
            w.iter().map(|s| s.as_bytes()).collect()
        }
        ReFastPath::AlnumPrefilter(v) => v.iter().map(String::as_bytes).collect(),
    };
    let idx = q.loaded.flavor_index();
    let cands = idx.candidates(&parts);
    let normal = q.loaded.normal;
    let c = q.c;
    let mut hits = q.zeros();
    let mut front_memo: HashMap<i32, bool> = HashMap::new();
    for f_idx in cands {
        let sid = idx.str_ids[f_idx as usize] as usize;
        if matches(c, &mut q.clock, &mut q.scratch, m, sid)? {
            for &p in idx.printings(f_idx as usize) {
                let p = p as usize;
                if !get(dom, p) {
                    continue;
                }
                if Some(c.p_layout[p]) == normal {
                    set(&mut hits, p);
                } else {
                    let front = c.p_front_flavor[p];
                    if front >= 0 {
                        let ok = match front_memo.get(&front) {
                            Some(&v) => v,
                            None => {
                                let v =
                                    matches(c, &mut q.clock, &mut q.scratch, m, front as usize)?;
                                front_memo.insert(front, v);
                                v
                            }
                        };
                        if ok {
                            set(&mut hits, p);
                        }
                    }
                }
            }
        }
    }
    Ok(Some(Cow::Owned(rows_that(hits, dom, want))))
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
                    if let Some(special) = q.loaded.name_exact_special() {
                        bits::and_not(&mut guaranteed_f, special);
                    }
                    dom = without(&dom, &guaranteed_f).into();
                    failed = Some(guaranteed_f);
                }
            } else {
                let guaranteed_f = match q.loaded.name_exact_special() {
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
            if *at == FOLDED_ARTIST
                && let Some(res) = eval_artist_col(q, m, dom, want)?
            {
                return Ok(res);
            }
            if *at == NAME_COL
                && let Some(res) = eval_name_re(q, col, m, dom, want)?
            {
                return Ok(res);
            }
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
            if *at == ORACLE_TEXT {
                if let Some(printings) = oracle_word(q, m, dom, want) {
                    return Ok(printings);
                }
                if let Some(printings) = eval_oracle_re(q, col, *at, m, dom, want)? {
                    return Ok(printings);
                }
            }
            Cow::Owned(eval_faces_scan(q, col, *at, m, dom, want)?)
        }
        Op::FlavorRe(m) => {
            if let Some(res) = eval_flavor_re_indexed(q, m, dom, want)? {
                return Ok(res);
            }
            let normal = q.loaded.normal;
            let firsts = q
                .loaded
                .first_flavors
                .get_or_init(|| loaded::first_flavors(c));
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
        Op::TupleHas { col, at, id } => match *at {
            WATERMARKS => {
                let idx = q.loaded.watermarks_index();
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
                let idx = q.loaded.games_index();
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
            let idx = q.loaded.devotion_index();
            let mut out = if want { q.zeros() } else { dom.to_vec() };
            let n_tuples = idx.face_off.len().saturating_sub(1);
            for k in 0..n_tuples {
                let f_start = idx.face_off[k] as usize;
                let f_end = idx.face_off[k + 1] as usize;
                let matched = (f_start..f_end).any(|f| {
                    let s_start = idx.sym_off[f] as usize;
                    let s_end = idx.sym_off[f + 1] as usize;
                    let count_syms = idx.sym_masks[s_start..s_end]
                        .iter()
                        .filter(|&&m| m & mask != 0)
                        .count() as i64;
                    cmp.test_ord(count_syms.cmp(count))
                });
                if matched {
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
            Cow::Owned(out)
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
        Op::SetIn(codes) => {
            let idx = q.loaded.set_code_index();
            if want {
                let mut out = q.zeros();
                for &code in codes {
                    for &p in idx.get(code) {
                        set(&mut out, p as usize);
                    }
                }
                Cow::Owned(out)
            } else {
                let mut out = dom.to_vec();
                for &code in codes {
                    for &p in idx.get(code) {
                        out[p as usize >> 6] &= !(1u64 << (p & 63));
                    }
                }
                Cow::Owned(out)
            }
        }
        Op::CardsWhose(sub) => {
            let r = eval_op(q, sub, c.bits_shown, true)?;
            let shown_hits = bits::both(&r, c.bits_shown);
            let spread = q.loaded.cards.runs.spread(&shown_hits);
            Cow::Owned(rows_that(spread, dom, want))
        }
        Op::OwnSetIn(sets) => {
            let idx = q.loaded.own_set_index();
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
            let r_idx = q.loaded.rarity_index();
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
                let s_idx = q.loaded.set_code_index();
                for &p in s_idx.get(sld_id) {
                    hits[p as usize >> 6] &= !(1u64 << (p & 63));
                }
            }
            if !left_out.is_empty() {
                let o_idx = q.loaded.own_set_index();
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
        Op::Price { col, by } => Cow::Owned(each(w, end, dom, want, |i| {
            Ok(compare_cents(q, by, i, col[i]))
        })?),
        Op::OracleId(want_id) => {
            let Some(u) = want_id else {
                return Ok(Cow::Owned(if want { q.zeros() } else { dom.to_vec() }));
            };
            let idx = q.loaded.oracle_id_index();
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
            let lines = shop_rows(s.stock_shop_bits, q.wl, shops);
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
    let lines = each(q.wl, q.clock.deadline(), ldom, want, |l| {
        let i = s.stock_printing[l] as usize;
        let cents = match (op, s.stock_finish[l]) {
            (Op::PShopPrice(_), _) => s.stock_price_cents[l],
            (_, FINISH_NONFOIL) => c.p_price_nonfoil[i],
            (_, FINISH_FOIL) => c.p_price_foil[i],
            (_, FINISH_ETCHED) => c.p_price_etched[i],
            _ => -1,
        };
        Ok(compare_cents(q, by, i, cents))
    });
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
}
