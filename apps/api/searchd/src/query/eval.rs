use std::borrow::Cow;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use memchr::memmem;

use super::bits;
use super::decimal::ExactNumber;
use super::matcher::{Matcher, matches, matches_raw};
use super::ops::{
    Against, By, Cmp, LangFilter, MANA_CAP, NumCol, ORACLE_TEXT, Op, Side, colour_bit,
};
use super::results::shop_rows;
use super::texts::{Texts, Trigrams};
use super::{Bits, Clock, F, Memo, NUL, Q, Res, Stop, T, and3, fail, get, ones, or3, set, tri};
use crate::layout::{
    COLOUR_MASKS, CardIndex, FINISH_ETCHED, FINISH_FOIL, FINISH_NONFOIL, LineIndex, PRICE_STEPS,
    StockView,
};
use crate::loaded::{self, Marks};

const WORDS_A_LOOK: usize = 64;
/// Domains with fewer printings than this scan directly instead of allocating full string
/// or tuple bitsets (~37 KB each).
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

fn named_tags(q: &Q, key: &[u8]) -> Vec<usize> {
    let c = q.c;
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
        if !q.hidden[t] && visited.insert(t) {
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
                if !q.hidden[child] {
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

/// The printings whose oracle text holds `part` (lowercase ASCII alphanumerics).
fn oracle_word_printings<'a>(q: &Q<'a>, part: &[u8], dom: &[u64], want: bool) -> Cow<'a, [u64]> {
    let c = q.c;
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
    let terms = found.into_iter().map(|word| first + word);
    printings(q, terms, None, dom, want)
}

/// The printings whose oracle text holds what `m` finds, or None unless that's within a
/// word.
fn oracle_word<'a>(q: &Q<'a>, m: &Matcher, dom: &[u64], want: bool) -> Option<Cow<'a, [u64]>> {
    let part = m.word_part()?;
    Some(oracle_word_printings(q, &part, dom, want))
}

/// Prefilters an oracle-text regex using `CardIndex::Oracle` postings for its required
/// conjunctive word literals, then scans only the surviving printings.
fn oracle_re_prefilter(
    q: &mut Q,
    col: &[i32],
    at: usize,
    m: &Matcher,
    dom: &[u64],
    want: bool,
) -> Res<Option<Bits>> {
    if at != ORACLE_TEXT || bits::words_with(dom, 64).is_none() {
        return Ok(None);
    }
    let words = m.oracle_required_words()?;
    if words.is_empty() {
        return Ok(None);
    }
    let mut cand = dom.to_vec();
    for word in &words {
        let held = oracle_word_printings(q, word, &cand, true);
        bits::and(&mut cand, &held);
        if cand.iter().all(|&w| w == 0) {
            break;
        }
    }
    if want {
        if cand.iter().all(|&w| w == 0) {
            return Ok(Some(q.zeros()));
        }
        return Ok(Some(eval_faces_scan(q, col, at, m, &cand, true)?));
    }
    let mut found = without(dom, &cand);
    if cand.iter().any(|&w| w != 0) {
        let more = eval_faces_scan(q, col, at, m, &cand, false)?;
        bits::or(&mut found, &more);
    }
    Ok(Some(found))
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
        let c = q.c;
        let target = if want { T } else { F };
        let mut out = vec![0u64; q.w];
        let mut t_cache: HashMap<i32, bool> = HashMap::new();
        let mut s_cache: HashMap<i32, bool> = HashMap::new();
        let mut last_t = (-1i32, false);
        for i in ones(dom) {
            q.clock.tick()?;
            let t = col[i];
            let hit = if t < 0 {
                false
            } else if t == last_t.0 {
                last_t.1
            } else if let Some(&v) = t_cache.get(&t) {
                last_t = (t, v);
                v
            } else {
                let mut found = false;
                let items = &c.tup_items
                    [c.tup_off[t as usize] as usize..c.tup_off[t as usize + 1] as usize];
                for &id in items {
                    if id < 0 {
                        continue;
                    }
                    let v = if let Some(&cached) = s_cache.get(&id) {
                        cached
                    } else {
                        let v = matches(c, &mut q.clock, &mut q.scratch, m, id as usize)?;
                        s_cache.insert(id, v);
                        v
                    };
                    if v {
                        found = true;
                        break;
                    }
                }
                t_cache.insert(t, found);
                last_t = (t, found);
                found
            };
            if tri(hit) == target {
                set(&mut out, i);
            }
        }
        return Ok(out);
    }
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
            let mut found = if is_small_dom(dom) {
                let f_finder = memmem::Finder::new(folded);
                let t_finder = memmem::Finder::new(typed);
                let (mut last_f, mut last_t) = ((-1i32, false), (-1i32, false));
                let check =
                    |id: i32, finder: &memmem::Finder, needle: &[u8], last: &mut (i32, bool)| {
                        if id < 0 {
                            return NUL;
                        }
                        if id == last.0 {
                            return tri(last.1);
                        }
                        let hit = needle.is_empty()
                            || finder.find(loaded::text(c, id as usize)).is_some();
                        *last = (id, hit);
                        tri(hit)
                    };
                each(w, end, dom, want, |i| {
                    let in_name = and3(
                        check(c.p_folded_name[i], &f_finder, folded, &mut last_f),
                        check(c.p_name_phrase[i], &t_finder, typed, &mut last_t),
                    );
                    let ffp = c.p_flavor_front_phrase[i];
                    let in_front = if ffp < 0 {
                        F
                    } else {
                        check(ffp, &t_finder, typed, &mut last_t)
                    };
                    let mut in_flavor = and3(
                        and3(
                            c.p_flavor_present[i],
                            check(c.p_flavor_folded[i], &f_finder, folded, &mut last_f),
                        ),
                        in_front,
                    );
                    if !trigram && in_flavor == NUL {
                        in_flavor = F;
                    }
                    Ok(or3(in_name, in_flavor))
                })?
            } else {
                let s = q.strings();
                let (mut nf, mut nt) = (vec![0; s.div_ceil(64)], vec![0; s.div_ceil(64)]);
                mark_into(&mut nf, c.p_folded_name, dom);
                mark_into(&mut nf, c.p_flavor_folded, dom);
                mark_into(&mut nt, c.p_name_phrase, dom);
                mark_into(&mut nt, c.p_flavor_front_phrase, dom);
                let vf = holding(q, &nf, folded)?;
                let vt = holding(q, &nt, typed)?;
                each(w, end, dom, want, |i| {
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
                })?
            };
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
        } => {
            if *more && super::name_index::fits(folded, *trigram, false, dom) {
                let held = super::name_index::plain(q, folded, *trigram, dom, want)?;
                if want {
                    let narrow = bits::both(dom, &held);
                    if narrow.iter().all(|&word| word == 0) {
                        Cow::Owned(q.zeros())
                    } else {
                        Cow::Owned(name_plain_scan(
                            q, folded, matched, *trigram, true, &narrow, true,
                        )?)
                    }
                } else {
                    let narrow = without(dom, &held);
                    let mut found = if narrow.iter().all(|&word| word == 0) {
                        q.zeros()
                    } else {
                        name_plain_scan(q, folded, matched, *trigram, true, &narrow, false)?
                    };
                    bits::or(&mut found, &held);
                    Cow::Owned(found)
                }
            } else {
                Cow::Owned(name_plain_scan(
                    q, folded, matched, *trigram, *more, dom, want,
                )?)
            }
        }
        Op::StrCol { col, at, m } => {
            if let Matcher::Eq(want_id) = m {
                Cow::Owned(each(w, end, dom, want, |i| {
                    Ok(of_id(col[i], |id| {
                        want_id.is_some_and(|want| id == want as usize)
                    }))
                })?)
            } else if is_small_dom(dom) {
                let mut out = vec![0u64; w];
                let mut cache: HashMap<i32, bool> = HashMap::new();
                let mut last = (-1i32, false);
                for i in ones(dom) {
                    q.clock.tick()?;
                    let id = col[i];
                    if id < 0 {
                        continue;
                    }
                    let hit = if id == last.0 {
                        last.1
                    } else if let Some(&v) = cache.get(&id) {
                        last = (id, v);
                        v
                    } else {
                        let v = matches(c, &mut q.clock, &mut q.scratch, m, id as usize)?;
                        cache.insert(id, v);
                        last = (id, v);
                        v
                    };
                    if tri(hit) == target {
                        set(&mut out, i);
                    }
                }
                Cow::Owned(out)
            } else {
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
        }
        Op::Faces { col, at, m } => {
            let word = if *at == ORACLE_TEXT {
                oracle_word(q, m, dom, want)
            } else {
                None
            };
            match word {
                Some(printings) => printings,
                None => match oracle_re_prefilter(q, col, *at, m, dom, want)? {
                    Some(printings) => Cow::Owned(printings),
                    None => Cow::Owned(eval_faces_scan(q, col, *at, m, dom, want)?),
                },
            }
        }
        Op::FlavorRe(m) => {
            let normal = q.loaded.normal;
            if is_small_dom(dom) {
                let mut out = vec![0u64; w];
                let mut cache: HashMap<i32, bool> = HashMap::new();
                let test = |q: &mut Q, cache: &mut HashMap<i32, bool>, id: i32| -> Res<bool> {
                    if id < 0 {
                        return Ok(false);
                    }
                    if let Some(&v) = cache.get(&id) {
                        return Ok(v);
                    }
                    let v = matches(c, &mut q.clock, &mut q.scratch, m, id as usize)?;
                    cache.insert(id, v);
                    Ok(v)
                };
                for i in ones(dom) {
                    q.clock.tick()?;
                    let first = match c.p_f_flavor[i] {
                        t if t < 0 => -1,
                        t => c.tup_items
                            [c.tup_off[t as usize] as usize..c.tup_off[t as usize + 1] as usize]
                            .first()
                            .copied()
                            .unwrap_or(-1),
                    };
                    let ans = if first < 0 || !test(q, &mut cache, first)? {
                        F
                    } else if Some(c.p_layout[i]) == normal {
                        T
                    } else {
                        tri(test(q, &mut cache, c.p_front_flavor[i])?)
                    };
                    if ans == target {
                        set(&mut out, i);
                    }
                }
                Cow::Owned(out)
            } else {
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
                let range = &q.loaded.cards.range;
                let dedup = named.len() > 1;
                for t in named {
                    for &card in &c.tag_card_items
                        [c.tag_card_off[t] as usize..c.tag_card_off[t + 1] as usize]
                    {
                        let (start, end) = range[card as usize];
                        if start >= end {
                            continue;
                        }
                        if dedup && get(&hit, start as usize) {
                            continue;
                        }
                        for (i, &oracle_null) in c
                            .p_oracle_null
                            .iter()
                            .enumerate()
                            .take(end as usize)
                            .skip(start as usize)
                        {
                            if oracle_null == 0 {
                                set(&mut hit, i);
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
        Op::Price { col, by } => Cow::Owned(each(w, end, dom, want, |i| {
            Ok(compare_cents(q, by, i, col[i]))
        })?),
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
            q.clock.check()?;
            let turns = turns(0, |cents| number.cmp_cents(cents));
            let holding =
                |price: &[i64]| comparing(*cmp, 0, turns, |from, to| bits::within(price, from, to));
            let postings = s.postings();
            let finishes = postings.terms(LineIndex::Finishes as usize);
            let mut found = q.line_zeros();
            for (finish, price_col) in [
                (FINISH_NONFOIL, c.p_price_nonfoil),
                (FINISH_FOIL, c.p_price_foil),
                (FINISH_ETCHED, c.p_price_etched),
            ] {
                let Some(term_id) = finishes.clone().nth(usize::from(finish)) else {
                    continue;
                };
                let finish_lines = postings.any([term_id]);
                let overlap = bits::both(ldom, &finish_lines);
                if overlap.iter().all(|&w| w == 0) {
                    continue;
                }
                if is_small_dom(&overlap) {
                    for l in ones(&overlap) {
                        let cents = price_col[s.stock_printing[l] as usize];
                        if cents >= 0
                            && number
                                .cmp_cents(cents)
                                .is_some_and(|order| cmp.test_ord(order))
                        {
                            set(&mut found, l);
                        }
                    }
                } else {
                    let printings = holding(price_col);
                    let mut lines = q.loaded.lines_by_printing.lines(s, &printings);
                    bits::and(&mut lines, &overlap);
                    bits::or(&mut found, &lines);
                }
            }
            return Ok(Cow::Owned(rows_that(found, ldom, want)));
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

        let printings = 300;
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
        for (l, &finish) in s.stock_finish.iter().enumerate().take(loaded.lines) {
            if finish == FINISH_FOIL {
                set(&mut foil_only, l);
            }
            if l % 3 == 0 {
                set(&mut every_third, l);
            }
        }

        for cmp_str in ["=", "!=", "<", "<=", ">", ">="] {
            for num in ["-1", "0", "0.99", "5", "5.005", "10", "Infinity", "NaN"] {
                let op = Op::read(&q, &json!({ "op": "pUsd", "cmp": cmp_str, "n": num })).unwrap();
                let Op::PUsd(by) = op else { unreachable!() };
                for want in [true, false] {
                    for ldom in [&all_lines, &foil_only, &every_third] {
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
}
