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
use super::results::shop_rows;
use super::texts::{Texts, Trigrams};
use super::{Bits, Clock, F, Memo, NUL, Q, Res, Stop, T, and3, fail, get, ones, or3, set, tri};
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

/// Substring search with no setup cost, for scanning short card names directly.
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

struct PlainScan<'a> {
    folded: &'a [u8],
    matched: &'a [u8],
    trigram: bool,
    more: bool,
    target: u8,
    last_fn: (i32, bool),
    last_nm: (i32, bool),
}

/// Evaluates one non-zero word of `dom`; kept out of line so the outer zero-word scan
/// stays spill-free.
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
        let in_name = cached(c.p_folded_name[i], scan.folded, &mut scan.last_fn);
        let name_more = if scan.more && in_name != F {
            cached(c.p_name_matched[i], scan.matched, &mut scan.last_nm)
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
        last_fn: (-1, false),
        last_nm: (-1, false),
    };
    let (chunks, tail) = dom.as_chunks::<4>();
    let mut w = 0usize;
    for chunk in chunks {
        if chunk[0] | chunk[1] | chunk[2] | chunk[3] != 0 {
            for (off, &word) in chunk.iter().enumerate() {
                if word != 0 {
                    out[w + off] = name_plain_word(q, w + off, word, &mut scan)?;
                }
            }
        }
        w += 4;
    }
    for &word in tail {
        if word != 0 {
            out[w] = name_plain_word(q, w, word, &mut scan)?;
        }
        w += 1;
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
    // A printing has one identity and makes one set of mana, so the fewer values answer.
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
        Op::NameExact { matched, folded } => Cow::Owned(each(w, end, dom, want, |i| {
            let t = c.p_exact_names[i];
            let is_name = of_id(t, |t| q.tuple(t).iter().any(|&id| Some(id) == *matched));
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
        })?),
        Op::NameQuoted {
            folded,
            typed,
            trigram,
        } => {
            let s = q.strings();
            let (mut nf, mut nt) = (vec![0; s.div_ceil(64)], vec![0; s.div_ceil(64)]);
            mark_into(&mut nf, c.p_folded_name, dom);
            mark_into(&mut nf, c.p_flavor_folded, dom);
            mark_into(&mut nt, c.p_name_phrase, dom);
            mark_into(&mut nt, c.p_flavor_front_phrase, dom);
            let vf = holding(q, &nf, folded)?;
            let vt = holding(q, &nt, typed)?;
            Cow::Owned(each(w, end, dom, want, |i| {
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
            })?)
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
        Op::Num { col, by } => Cow::Owned(each(w, end, dom, want, |i| {
            Ok(match num_col(q, *col, i) {
                // An unranked card matches no edhrec: comparison, so -edhrec<1 finds it.
                None if *col == NumCol::Edhrec => F,
                v => compare(q, by, i, v),
            })
        })?),
        Op::Date { cmp, first, last } => {
            let bound = if matches!(cmp, Cmp::Lt | Cmp::Ge) {
                *first
            } else {
                *last
            };
            Cow::Owned(each(w, end, dom, want, |i| {
                let d = c.p_released[i];
                let inside = d >= *first && d <= *last;
                Ok(tri(match cmp {
                    Cmp::Eq => inside,
                    Cmp::Ne => !inside,
                    _ => cmp.test(f64::from(d), f64::from(bound)),
                }))
            })?)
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
                Cow::Owned(each(w, end, dom, want, |i| Ok(tri(get(&hit, i))))?)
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

/// The first `count` of the lines that have a price, from the lowest up.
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

/// The lines with a price that compares so with a number, or None against a stat.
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

fn without(rows: &[u64], others: &[u64]) -> Bits {
    let mut rows = rows.to_vec();
    bits::and_not(&mut rows, others);
    rows
}

/// Evaluates a leaf over the stock lines of `ldom`, as `eval_op` does over printings.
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
mod tests {
    use super::*;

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
    fn direct_name_scan_matches_marked_scan_on_all_three_valued_cases() {
        use serde_json::json;

        use crate::intern::{Strings, remap};
        use crate::testing::{blank_sections, open, put_strings};

        struct Row(
            Option<&'static str>,
            Option<&'static str>,
            u8,
            Option<&'static str>,
            Option<&'static str>,
        );
        let rows = [
            Row(Some("urzas saga"), Some("urza's saga"), F, None, None),
            Row(Some("urzas saga"), Some("urza's saga"), F, None, None),
            Row(Some("urzas saga"), Some("urzas saga"), F, None, None),
            Row(Some("urzas saga"), None, F, None, None),
            Row(None, Some("urza's saga"), F, None, None),
            Row(
                Some("zilortha"),
                Some("zilortha"),
                T,
                Some("godzilla king"),
                Some("godzilla, king"),
            ),
            Row(
                Some("zilortha"),
                Some("zilortha"),
                T,
                Some("godzilla king"),
                Some("godzilla king"),
            ),
            Row(
                Some("zilortha"),
                Some("zilortha"),
                F,
                Some("godzilla king"),
                Some("godzilla, king"),
            ),
            Row(
                Some("unsure"),
                Some("unsure"),
                NUL,
                Some("godzilla king"),
                Some("godzilla, king"),
            ),
            Row(Some("unsure"), Some("unsure"), NUL, None, None),
            Row(None, None, T, Some("godzilla king"), None),
            Row(None, None, T, None, Some("godzilla, king")),
            Row(None, None, NUL, None, None),
            Row(
                Some("lightning bolt"),
                Some("lightning bolt"),
                F,
                None,
                None,
            ),
        ];
        let (mut card, stock) = blank_sections(rows.len());
        let mut strings = Strings::default();
        for (i, Row(f, m, p, ff, fm)) in rows.iter().enumerate() {
            card.p_folded_name[i] = strings.opt(*f);
            card.p_name_matched[i] = strings.opt(*m);
            card.p_flavor_present[i] = *p;
            card.p_flavor_folded[i] = strings.opt(*ff);
            card.p_flavor_whole_matched[i] = strings.opt(*fm);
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
        let (card, stock) = (loaded.card_view().unwrap(), loaded.stock().unwrap());
        let mut q = Q::new(
            &loaded,
            &card,
            &stock,
            &json!({ "today": 0 }),
            Clock::new(Duration::from_secs(60)),
        )
        .unwrap();

        let doms = [
            q.zeros(),
            vec![0b0000_0000_0000_0111u64],
            vec![0b0010_1010_1010_1010u64],
            q.all(),
        ];
        let needles: [(&[u8], &[u8]); 5] = [
            (b"urzas", b"urza's"),
            (b"godzilla", b"godzilla,"),
            (b"bolt", b"bolt"),
            (b"", b""),
            (b"missing", b"missing"),
        ];
        assert!(holds_bytes(b"aaab", b"aab"));
        assert!(!holds_bytes(b"aa", b"aaa"));
        assert!(holds_bytes(b"", b""));
        assert!(holds_bytes(b"a", b"a"));

        let marked = |q: &mut Q,
                      folded: &[u8],
                      matched: &[u8],
                      trigram: bool,
                      more: bool,
                      dom: &[u64],
                      want: bool| {
            let c = q.c;
            let s = q.strings();
            let mut nf = vec![0; s.div_ceil(64)];
            mark_into(&mut nf, c.p_folded_name, dom);
            mark_into(&mut nf, c.p_flavor_folded, dom);
            let vf = holding(q, &nf, folded).unwrap();
            let vm = if more {
                let mut nm = vec![0; s.div_ceil(64)];
                mark_into(&mut nm, c.p_name_matched, dom);
                mark_into(&mut nm, c.p_flavor_whole_matched, dom);
                holding(q, &nm, matched).unwrap()
            } else {
                Vec::new()
            };
            each(q.w, q.clock.deadline(), dom, want, |i| {
                let in_name = of_id(c.p_folded_name[i], |id| get(&vf, id));
                let in_flavor = of_id(c.p_flavor_folded[i], |id| get(&vf, id));
                let (name_more, flavor_more) = if more {
                    (
                        of_id(c.p_name_matched[i], |id| get(&vm, id)),
                        of_id(c.p_flavor_whole_matched[i], |id| get(&vm, id)),
                    )
                } else {
                    (T, T)
                };
                Ok(crate::query::name_index::plain_tri(
                    c.p_flavor_present[i],
                    trigram,
                    in_name,
                    in_flavor,
                    name_more,
                    flavor_more,
                ))
            })
            .unwrap()
        };

        for dom in &doms {
            for &(folded, matched) in &needles {
                for trigram in [false, true] {
                    for more in [false, true] {
                        for want in [false, true] {
                            let direct =
                                name_plain_scan(&mut q, folded, matched, trigram, more, dom, want)
                                    .unwrap();
                            let want_bits =
                                marked(&mut q, folded, matched, trigram, more, dom, want);
                            assert_eq!(direct, want_bits, "{trigram} {more} {want}");
                        }
                    }
                }
            }
        }

        let mut expired = Q::new(
            &loaded,
            &card,
            &stock,
            &json!({ "today": 0 }),
            Clock::new(Duration::ZERO),
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(2));
        assert_eq!(
            name_plain_scan(&mut expired, b"bolt", b"bolt", true, false, &doms[0], true).err(),
            Some(Stop::TimedOut)
        );
        assert_eq!(
            name_plain_scan(&mut expired, b"bolt", b"bolt", true, false, &doms[1], true).err(),
            Some(Stop::TimedOut)
        );
    }
}
