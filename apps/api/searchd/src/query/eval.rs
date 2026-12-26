use std::borrow::Cow;
use std::cmp::Ordering;
use std::time::{Duration, Instant};

use memchr::memmem;

use super::bits;
use super::decimal::ExactNumber;
use super::matcher::{Matcher, matches, matches_raw};
use super::ops::{
    Against, By, Cmp, LangFilter, MANA_CAP, NumCol, ORACLE_TEXT, Op, Side, TILDE_ORACLE_TEXT,
    colour_bit,
};
use super::results::shop_rows;
use super::texts::{Texts, Trigrams};
use super::{Bits, Clock, F, Memo, NUL, Q, Res, Stop, T, and3, fail, get, ones, or3, set, tri};
use crate::layout::{
    COLOUR_MASKS, CardIndex, CardView, FINISH_ETCHED, FINISH_FOIL, FINISH_NONFOIL, LineIndex,
    PRICE_STEPS, StockView,
};
use crate::loaded::{self, Marks};
use crate::regex_engine::{OracleReq, StartPrefix, WordMatch};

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
    let hidden = q.hidden_flags();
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
        if !hidden[t] && !seen[t] {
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
        *s &= !hidden[t];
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

/// Resolves one `WordMatch` to term indices in `CardIndex::Oracle`.
fn oracle_terms_for(c: &CardView, wm: &WordMatch, out: &mut Vec<usize>) {
    let words = Texts {
        off: c.oracle_off,
        bytes: c.oracle_bytes,
    };
    let n_words = c.oracle_off.len().saturating_sub(1);
    let first = c.postings().terms(CardIndex::Oracle as usize).start;
    match wm {
        WordMatch::Exact(tok) => {
            if tok.len() < 64 {
                let mut buf = [0u8; 64];
                buf[..tok.len()].copy_from_slice(tok);
                buf[tok.len()] = 0;
                if let Some(w) = loaded::pool_find(c.oracle_off, c.oracle_bytes, &buf[..=tok.len()])
                {
                    out.push(first + w as usize);
                }
            } else {
                let mut buf = Vec::with_capacity(tok.len() + 1);
                buf.extend_from_slice(tok);
                buf.push(0);
                if let Some(w) = loaded::pool_find(c.oracle_off, c.oracle_bytes, &buf) {
                    out.push(first + w as usize);
                }
            }
        }
        WordMatch::Prefix(tok) => {
            let (mut lo, mut hi) = (0usize, n_words);
            while lo < hi {
                let mid = (lo + hi) / 2;
                if words.get(mid) < tok.as_slice() {
                    lo = mid + 1;
                } else {
                    hi = mid;
                }
            }
            let start = lo;
            let (mut lo, mut hi) = (start, n_words);
            while lo < hi {
                let mid = (lo + hi) / 2;
                if words.get(mid).starts_with(tok) {
                    lo = mid + 1;
                } else {
                    hi = mid;
                }
            }
            out.extend((start..lo).map(|w| first + w));
        }
        WordMatch::Suffix(tok) => {
            let ends_with = |w: usize| {
                words
                    .get(w)
                    .strip_suffix(b"\0")
                    .is_some_and(|b| b.ends_with(tok))
            };
            if tok.len() < 3 {
                let finder = memmem::Finder::new(tok);
                out.extend(
                    words
                        .holding(&finder)
                        .filter(|&w| ends_with(w))
                        .map(|w| first + w),
                );
            } else {
                let trigrams = Trigrams {
                    keys: c.oracle_trigram_keys,
                    off: c.oracle_trigram_off,
                    items: c.oracle_trigram_items,
                };
                out.extend(
                    trigrams
                        .holding(tok)
                        .into_iter()
                        .map(|w| w as usize)
                        .filter(|&w| ends_with(w))
                        .map(|w| first + w),
                );
            }
        }
        WordMatch::Contains(tok) => {
            let finder = memmem::Finder::new(tok);
            if tok.len() < 3 {
                out.extend(words.holding(&finder).map(|w| first + w));
            } else {
                let trigrams = Trigrams {
                    keys: c.oracle_trigram_keys,
                    off: c.oracle_trigram_off,
                    items: c.oracle_trigram_items,
                };
                out.extend(
                    trigrams
                        .holding(tok)
                        .into_iter()
                        .map(|w| w as usize)
                        .filter(|&w| tok.len() == 3 || finder.find(words.get(w)).is_some())
                        .map(|w| first + w),
                );
            }
        }
    }
}

/// Conservative candidate printings inside `dom` that satisfy `req` in `CardIndex::Oracle`.
/// Never drops a matching printing (zero false negatives).
fn oracle_candidates(q: &Q, req: &OracleReq, dom: &[u64]) -> Bits {
    let c = q.c;
    let postings = c.postings();
    // Evaluate single-alternative exact/prefix clauses first to short-circuit fast.
    let mut order: Vec<usize> = (0..req.clauses.len()).collect();
    order.sort_unstable_by_key(|&k| {
        let clause = &req.clauses[k];
        let kind = clause
            .iter()
            .map(|wm| match wm {
                WordMatch::Exact(_) => 0u8,
                WordMatch::Prefix(_) => 1,
                WordMatch::Suffix(_) => 2,
                WordMatch::Contains(_) => 3,
            })
            .max()
            .unwrap_or(3);
        let min_len = clause.iter().map(|wm| wm.bytes().len()).min().unwrap_or(0);
        (clause.len(), kind, usize::MAX - min_len)
    });
    let mut cand = dom.to_vec();
    let mut terms = Vec::new();
    for k in order {
        terms.clear();
        for wm in &req.clauses[k] {
            oracle_terms_for(c, wm, &mut terms);
        }
        if terms.is_empty() {
            cand.fill(0);
            return cand;
        }
        let held = postings.any(terms.iter().copied());
        bits::and(&mut cand, &held);
        if cand.iter().all(|&word| word == 0) {
            return cand;
        }
    }
    cand
}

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
            let is_broad = broad(q, dom);
            let ranges = match m.start_prefix()? {
                Some(sp) => {
                    let has_nl = if sp.line_anchor {
                        let marks = loaded.str_marks[*at]
                            .get_or_init(|| marked(col, &q.all(), q.strings()));
                        *loaded.str_has_newline[*at]
                            .get_or_init(|| ones(marks).any(|id| q.text(id).contains(&b'\n')))
                    } else {
                        false
                    };
                    (!has_nl).then(|| start_prefix_ranges(c, &sp))
                }
                None => None,
            };
            let val = match (is_broad, &ranges) {
                (true, Some(ranges)) => {
                    let marks =
                        loaded.str_marks[*at].get_or_init(|| marked(col, &q.all(), q.strings()));
                    matching_in_ranges(q, marks, ranges, m)?
                }
                (false, Some(ranges)) => {
                    matching_in_ranges(q, &marked(col, dom, q.strings()), ranges, m)?
                }
                (true, None) => {
                    let marks =
                        loaded.str_marks[*at].get_or_init(|| marked(col, &q.all(), q.strings()));
                    matching(q, marks, m)?
                }
                (false, None) => matching(q, &marked(col, dom, q.strings()), m)?,
            };
            Cow::Owned(each(w, end, dom, want, |i| {
                Ok(of_id(col[i], |id| get(&val, id)))
            })?)
        }
        Op::Faces { col, at, m } => {
            if *at == ORACLE_TEXT
                && let Some(printings) = oracle_word(q, m, dom, want)
            {
                return Ok(printings);
            }
            let can_prefilter =
                *at == ORACLE_TEXT || (*at == TILDE_ORACLE_TEXT && q.loaded.tilde_matches_oracle);
            if can_prefilter
                && bits::count(dom) > 64
                && let Some(req) = m.oracle_req()?
            {
                let cand = oracle_candidates(q, &req, dom);
                let cand_count = bits::count(&cand);
                if cand_count == 0 {
                    return Ok(Cow::Owned(if want { q.zeros() } else { dom.to_vec() }));
                }
                if cand_count * 10 < bits::count(dom) * 9 {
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
        Op::TupleHas { col, id } => {
            let mut cache = [(-1i32, NUL); 64];
            Cow::Owned(each(w, end, dom, want, |i| {
                let t = col[i];
                if t < 0 {
                    return Ok(NUL);
                }
                let slot = &mut cache[(t as usize) & 63];
                if slot.0 == t {
                    return Ok(slot.1);
                }
                let v = tri(id.is_some_and(|id| q.tuple(t as usize).contains(&id)));
                *slot = (t, v);
                Ok(v)
            })?)
        }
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
        Op::SetIn(codes) => match codes.as_slice() {
            [] => Cow::Owned(if want { q.zeros() } else { dom.to_vec() }),
            &[code] => {
                let found = bits::small_within(c.p_set_code, i64::from(code), i64::from(code) + 1);
                Cow::Owned(rows_that(found, dom, want))
            }
            _ => Cow::Owned(each(w, end, dom, want, |i| {
                Ok(tri(codes.contains(&c.p_set_code[i])))
            })?),
        },
        Op::CardsWhose(sub) => {
            q.clock.check()?;
            let r = eval_op(q, sub, c.bits_shown, true)?;
            let shown_hits = bits::both(&r, c.bits_shown);
            let cards = q.loaded.cards.runs.expand(&shown_hits);
            Cow::Owned(rows_that(cards, dom, want))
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
        let n = 128;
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
            let n = 160; // > 64 so oracle prefilter always activates on full & partial doms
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
}
