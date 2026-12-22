use std::borrow::Cow;
use std::cmp::Ordering;
use std::time::{Duration, Instant};

use memchr::memmem;

use super::bits;
use super::decimal::ExactNumber;
use super::matcher::{Matcher, matches, matches_raw};
use super::ops::{Against, By, Cmp, LangFilter, MANA_CAP, NumCol, Op, Side, colour_bit};
use super::{Bits, Clock, F, Memo, NUL, Q, Res, Stop, T, and3, fail, get, ones, or3, set, tri};
use crate::layout::{FINISH_ETCHED, FINISH_FOIL, FINISH_NONFOIL};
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
    2 * dom.iter().map(|x| x.count_ones() as usize).sum::<usize>() > q.n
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

pub(crate) fn name_plain_scan(
    q: &mut Q,
    folded: &[u8],
    matched: &[u8],
    trigram: bool,
    more: bool,
    dom: &[u64],
    want: bool,
) -> Res<Bits> {
    let c = q.c;
    let s = q.strings();
    let mut nf = vec![0; s.div_ceil(64)];
    mark_into(&mut nf, c.p_folded_name, dom);
    mark_into(&mut nf, c.p_flavor_folded, dom);
    let vf = holding(q, &nf, folded)?;
    let vm = if more {
        let mut nm = vec![0; s.div_ceil(64)];
        mark_into(&mut nm, c.p_name_matched, dom);
        mark_into(&mut nm, c.p_flavor_whole_matched, dom);
        holding(q, &nm, matched)?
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
        Ok(super::name_index::plain_tri(
            c.p_flavor_present[i],
            trigram,
            in_name,
            in_flavor,
            name_more,
            flavor_more,
        ))
    })
}

fn parse_type_known_words(line: &Matcher, given: &Matcher) -> Option<Vec<String>> {
    let (l_src, true, false) = line.re_parts()? else {
        return None;
    };
    let (g_src, true, false) = given.re_parts()? else {
        return None;
    };
    let alt = l_src.strip_prefix(r"(^|\s)(")?.strip_suffix(r")(\s|$)")?;
    let g_alt = g_src
        .strip_prefix(r"(^|\n)~ is also an? ([^.\n]*[ ,])?(")?
        .strip_suffix(r")([ ,.\n]|$)")?;
    if alt != g_alt || alt.is_empty() {
        return None;
    }
    let mut words = Vec::new();
    let mut cur = String::new();
    let mut chars = alt.chars();
    while let Some(ch) = chars.next() {
        match ch {
            '\\' => {
                let next = chars.next()?;
                if !matches!(
                    next,
                    '\\' | '^'
                        | '$'
                        | '.'
                        | '*'
                        | '+'
                        | '?'
                        | '('
                        | ')'
                        | '['
                        | ']'
                        | '{'
                        | '}'
                        | '|'
                ) {
                    return None;
                }
                if !next.is_ascii() || next.is_whitespace() {
                    return None;
                }
                cur.push(next.to_ascii_lowercase());
            }
            '|' => {
                if cur.is_empty() {
                    return None;
                }
                words.push(std::mem::take(&mut cur));
            }
            '^' | '$' | '.' | '*' | '+' | '?' | '(' | ')' | '[' | ']' | '{' | '}' => return None,
            c if !c.is_ascii() || c.is_whitespace() => return None,
            c => cur.push(c.to_ascii_lowercase()),
        }
    }
    if cur.is_empty() {
        return None;
    }
    words.push(cur);
    Some(words)
}

fn eval_type_known_indexed<'a>(
    q: &Q<'a>,
    words_list: &[String],
    dom: &[u64],
    want: bool,
) -> Option<Cow<'a, [u64]>> {
    let c = q.c;
    let w = q.w;
    if q.n > 0 && c.idx_type_word_off.len() <= 1 && c.idx_type_null.is_empty() {
        return None;
    }
    let null = c.idx_type_null;
    let dom_non_null = |dom: &[u64]| -> Bits {
        let mut out = dom.to_vec();
        if !null.is_empty() {
            bits::and_not(&mut out, null);
        }
        out
    };
    let negate_bits = |src: &[u64]| -> Bits {
        let mut out = dom.to_vec();
        bits::and_not(&mut out, src);
        if !null.is_empty() {
            bits::and_not(&mut out, null);
        }
        out
    };

    let mut slots: Vec<i32> = Vec::with_capacity(words_list.len());
    for word in words_list {
        if let Some(id) =
            loaded::pool_find(c.idx_type_word_off, c.idx_type_word_bytes, word.as_bytes())
        {
            slots.push(c.idx_type_dense[id as usize]);
        }
    }
    if slots.is_empty() {
        return Some(Cow::Owned(if want { q.zeros() } else { dom_non_null(dom) }));
    }
    if slots.len() == 1 {
        let slot = slots[0];
        if slot >= 0 {
            let d = slot as usize;
            let bits = &c.idx_type_bits[d * w..(d + 1) * w];
            return Some(if want {
                Cow::Borrowed(bits)
            } else {
                Cow::Owned(negate_bits(bits))
            });
        }
        let s = (!slot) as usize;
        let items = &c.idx_type_post_items
            [c.idx_type_post_off[s] as usize..c.idx_type_post_off[s + 1] as usize];
        return Some(Cow::Owned(if want {
            let mut out = vec![0u64; w];
            for &p in items {
                set(&mut out, p as usize);
            }
            out
        } else {
            let mut out = dom_non_null(dom);
            for &p in items {
                let p = p as usize;
                out[p >> 6] &= !(1u64 << (p & 63));
            }
            out
        }));
    }
    let mut t = vec![0u64; w];
    for slot in slots {
        if slot >= 0 {
            let d = slot as usize;
            bits::or(&mut t, &c.idx_type_bits[d * w..(d + 1) * w]);
        } else {
            let s = (!slot) as usize;
            let items = &c.idx_type_post_items
                [c.idx_type_post_off[s] as usize..c.idx_type_post_off[s + 1] as usize];
            for &p in items {
                set(&mut t, p as usize);
            }
        }
    }
    Some(Cow::Owned(if want { t } else { negate_bits(&t) }))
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

fn eval_colour_faces_indexed<'a>(
    q: &Q<'a>,
    table: &[bool; 256],
    dom: &[u64],
    want: bool,
) -> Option<Cow<'a, [u64]>> {
    let c = q.c;
    let w = q.w;
    if q.n == 0 {
        return Some(Cow::Owned(Vec::new()));
    }
    if c.idx_fc_val_bits.is_empty() {
        return None;
    }
    let mut tmask = 0u32;
    for (v, &hit) in table[..32].iter().enumerate() {
        if hit {
            tmask |= 1u32 << v;
        }
    }
    if tmask == 0 {
        return Some(Cow::Owned(if want { q.zeros() } else { dom.to_vec() }));
    }
    let borrowed: Option<&'a [u64]> = if tmask.count_ones() == 1 {
        let v = tmask.trailing_zeros() as usize;
        Some(&c.idx_fc_val_bits[v * w..(v + 1) * w])
    } else if let Ok(k) = c.idx_fc_mask_keys.binary_search(&tmask) {
        Some(&c.idx_fc_mask_bits[k * w..(k + 1) * w])
    } else {
        None
    };
    if let Some(slice) = borrowed {
        return Some(if want {
            Cow::Borrowed(slice)
        } else {
            let mut out = dom.to_vec();
            bits::and_not(&mut out, slice);
            Cow::Owned(out)
        });
    }
    let mut t = vec![0u64; w];
    let mut m = tmask;
    while m != 0 {
        let v = m.trailing_zeros() as usize;
        m &= m - 1;
        bits::or(&mut t, &c.idx_fc_val_bits[v * w..(v + 1) * w]);
    }
    Some(Cow::Owned(if want {
        t
    } else {
        let mut out = dom.to_vec();
        bits::and_not(&mut out, &t);
        out
    }))
}

fn eval_colour_byte_indexed<'a>(
    q: &Q<'a>,
    col: &[i32],
    table: &[bool; 256],
    dom: &[u64],
    want: bool,
) -> Option<Cow<'a, [u64]>> {
    let c = q.c;
    let w = q.w;
    if q.n == 0 {
        return Some(Cow::Owned(Vec::new()));
    }
    if std::ptr::eq(col.as_ptr(), c.p_color_identity.as_ptr()) && !c.idx_ci_val_bits.is_empty() {
        let null = c.idx_ci_null;
        let mut tmask = 0u32;
        for (v, &hit) in table[..32].iter().enumerate() {
            if hit {
                tmask |= 1u32 << v;
            }
        }
        let negate = |src: &[u64]| -> Bits {
            let mut out = dom.to_vec();
            bits::and_not(&mut out, src);
            if !null.is_empty() {
                bits::and_not(&mut out, null);
            }
            out
        };
        if tmask == 0 {
            let mut out = if want { q.zeros() } else { dom.to_vec() };
            if !want && !null.is_empty() {
                bits::and_not(&mut out, null);
            }
            return Some(Cow::Owned(out));
        }
        let borrowed = if tmask.count_ones() == 1 {
            let v = tmask.trailing_zeros() as usize;
            Some(&c.idx_ci_val_bits[v * w..(v + 1) * w])
        } else if let Ok(k) = c.idx_ci_mask_keys.binary_search(&tmask) {
            Some(&c.idx_ci_mask_bits[k * w..(k + 1) * w])
        } else {
            None
        };
        if let Some(slice) = borrowed {
            return Some(if want {
                Cow::Borrowed(slice)
            } else {
                Cow::Owned(negate(slice))
            });
        }
        // Single byte per printing: complement when fewer than half the values are excluded.
        let use_comp = tmask.count_ones() > 16;
        let mut m = if use_comp { !tmask } else { tmask };
        let mut acc = vec![0u64; w];
        while m != 0 {
            let v = m.trailing_zeros() as usize;
            m &= m - 1;
            bits::or(&mut acc, &c.idx_ci_val_bits[v * w..(v + 1) * w]);
        }
        return Some(Cow::Owned(if want ^ use_comp { acc } else { negate(&acc) }));
    }
    if std::ptr::eq(col.as_ptr(), c.p_produced_mana.as_ptr()) && !c.idx_pm_dense.is_empty() {
        let null = c.idx_pm_null;
        let mut tmask = 0u64;
        for (v, &hit) in table[..64].iter().enumerate() {
            if hit {
                tmask |= 1u64 << v;
            }
        }
        let negate = |src: &[u64]| -> Bits {
            let mut out = dom.to_vec();
            bits::and_not(&mut out, src);
            if !null.is_empty() {
                bits::and_not(&mut out, null);
            }
            out
        };
        if tmask == 0 {
            let mut out = if want { q.zeros() } else { dom.to_vec() };
            if !want && !null.is_empty() {
                bits::and_not(&mut out, null);
            }
            return Some(Cow::Owned(out));
        }
        if tmask.count_ones() == 1 {
            let v = tmask.trailing_zeros() as usize;
            let slot = c.idx_pm_dense[v];
            if slot >= 0 {
                let d = slot as usize;
                let slice = &c.idx_pm_bits[d * w..(d + 1) * w];
                return Some(if want {
                    Cow::Borrowed(slice)
                } else {
                    Cow::Owned(negate(slice))
                });
            }
            let r = (!slot) as usize;
            let items = &c.idx_pm_post_items
                [c.idx_pm_post_off[r] as usize..c.idx_pm_post_off[r + 1] as usize];
            return Some(Cow::Owned(if want {
                let mut out = vec![0u64; w];
                for &p in items {
                    set(&mut out, p as usize);
                }
                out
            } else {
                let mut out = dom.to_vec();
                if !null.is_empty() {
                    bits::and_not(&mut out, null);
                }
                for &p in items {
                    let p = p as usize;
                    out[p >> 6] &= !(1u64 << (p & 63));
                }
                out
            }));
        }
        let use_comp = tmask.count_ones() > 32;
        let mut m = if use_comp { !tmask } else { tmask };
        let mut acc = vec![0u64; w];
        while m != 0 {
            let v = m.trailing_zeros() as usize;
            m &= m - 1;
            let slot = c.idx_pm_dense[v];
            if slot >= 0 {
                let d = slot as usize;
                bits::or(&mut acc, &c.idx_pm_bits[d * w..(d + 1) * w]);
            } else {
                let r = (!slot) as usize;
                for &p in &c.idx_pm_post_items
                    [c.idx_pm_post_off[r] as usize..c.idx_pm_post_off[r + 1] as usize]
                {
                    set(&mut acc, p as usize);
                }
            }
        }
        return Some(Cow::Owned(if want ^ use_comp { acc } else { negate(&acc) }));
    }
    None
}

fn eval_side_indexed<'a>(
    q: &Q<'a>,
    side: Side,
    by: &By,
    dom: &[u64],
    want: bool,
) -> Option<Cow<'a, [u64]>> {
    let Against::Number(num) = by.against else {
        return None;
    };
    let slot = match side {
        Side::Mv => 0,
        Side::Pow => 1,
        Side::Tou => 2,
        Side::Loy => 3,
        Side::Pt => return None,
    };
    let c = q.c;
    let w = q.w;
    if q.n == 0 {
        return Some(Cow::Owned(Vec::new()));
    }
    let (start, end) = (
        c.idx_stat_off[slot] as usize,
        c.idx_stat_off[slot + 1] as usize,
    );
    if start == end {
        // Might be an unindexed synthetic snapshot; only skip when the column actually has values.
        let col = match slot {
            0 => c.p_f_mv,
            1 => c.p_f_pow,
            2 => c.p_f_tou,
            _ => c.p_f_loy,
        };
        if col.iter().any(|&tid| tid >= 0) {
            return None;
        }
        return Some(Cow::Owned(if want { q.zeros() } else { dom.to_vec() }));
    }
    if num.cmp_f64(0.0).is_none() {
        return Some(Cow::Owned(if want { q.zeros() } else { dom.to_vec() }));
    }
    let vals = &c.idx_stat_vals[start..end];
    let k_total = c.idx_stat_vals.len();
    let lo = vals.partition_point(|&v| num.cmp_f64(v) == Some(Ordering::Less));
    let hi = vals.partition_point(|&v| num.cmp_f64(v) != Some(Ordering::Greater));
    // `kind`: 0 = ge, 1 = le, 2 = eq.
    let row_slot = |kind: usize, idx: usize| c.idx_stat_dense[kind * k_total + start + idx];
    let finish = |entry: Option<i32>| -> Cow<'a, [u64]> {
        match entry {
            Some(s) if s >= 0 => {
                let d = s as usize;
                let slice = &c.idx_stat_bits[d * w..(d + 1) * w];
                if want {
                    Cow::Borrowed(slice)
                } else {
                    let mut out = dom.to_vec();
                    bits::and_not(&mut out, slice);
                    Cow::Owned(out)
                }
            }
            Some(s) => {
                let r = (!s) as usize;
                let items = &c.idx_stat_post_items
                    [c.idx_stat_post_off[r] as usize..c.idx_stat_post_off[r + 1] as usize];
                Cow::Owned(if want {
                    let mut out = vec![0u64; w];
                    for &p in items {
                        set(&mut out, p as usize);
                    }
                    out
                } else {
                    let mut out = dom.to_vec();
                    for &p in items {
                        let p = p as usize;
                        out[p >> 6] &= !(1u64 << (p & 63));
                    }
                    out
                })
            }
            None => Cow::Owned(if want { q.zeros() } else { dom.to_vec() }),
        }
    };
    Some(match by.cmp {
        Cmp::Ge => finish((lo < vals.len()).then(|| row_slot(0, lo))),
        Cmp::Gt => finish((hi < vals.len()).then(|| row_slot(0, hi))),
        Cmp::Le => finish((hi > 0).then(|| row_slot(1, hi - 1))),
        Cmp::Lt => finish((lo > 0).then(|| row_slot(1, lo - 1))),
        Cmp::Eq => finish((lo < hi).then(|| row_slot(2, lo))),
        Cmp::Ne => {
            let left = (lo > 0).then(|| row_slot(1, lo - 1));
            let right = (hi < vals.len()).then(|| row_slot(0, hi));
            match (left, right) {
                (Some(l), Some(r)) => {
                    let mut t = vec![0u64; w];
                    for s in [l, r] {
                        if s >= 0 {
                            let d = s as usize;
                            bits::or(&mut t, &c.idx_stat_bits[d * w..(d + 1) * w]);
                        } else {
                            let run = (!s) as usize;
                            for &p in &c.idx_stat_post_items[c.idx_stat_post_off[run] as usize
                                ..c.idx_stat_post_off[run + 1] as usize]
                            {
                                set(&mut t, p as usize);
                            }
                        }
                    }
                    if want {
                        Cow::Owned(t)
                    } else {
                        let mut out = dom.to_vec();
                        bits::and_not(&mut out, &t);
                        Cow::Owned(out)
                    }
                }
                (Some(s), None) | (None, Some(s)) => finish(Some(s)),
                (None, None) => finish(None),
            }
        }
    })
}

fn eval_oracle_ilike_indexed<'a>(
    q: &Q<'a>,
    m: &Matcher,
    dom: &[u64],
    want: bool,
) -> Option<Cow<'a, [u64]>> {
    let (raw, _minus, true, _ks) = m.ilike_parts()? else {
        return None;
    };
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return None;
    }
    let c = q.c;
    let w = q.w;
    if q.n == 0 {
        return Some(Cow::Owned(Vec::new()));
    }
    let word_count = c.idx_oracle_word_off.len().saturating_sub(1);
    if word_count == 0 {
        if c.p_f_oracle.iter().any(|&tid| tid >= 0) {
            return None;
        }
        return Some(Cow::Owned(if want { q.zeros() } else { dom.to_vec() }));
    }
    let mut stack = [0u8; 64];
    let mut owned = Vec::new();
    let needle: &[u8] = if raw.len() <= stack.len() {
        for (dst, &b) in stack.iter_mut().zip(raw.as_bytes()) {
            *dst = b.to_ascii_lowercase();
        }
        &stack[..raw.len()]
    } else {
        owned.extend(raw.bytes().map(|b| b.to_ascii_lowercase()));
        &owned
    };

    let hay = c.idx_oracle_word_bytes;
    let offs = c.idx_oracle_word_off;
    let mut matched_words: Vec<u32> = Vec::new();
    if needle.len() >= 3 {
        let mut lists: Vec<&[u32]> = Vec::with_capacity(needle.len() - 2);
        for win in needle.windows(3) {
            let key = u32::from(win[0]) << 16 | u32::from(win[1]) << 8 | u32::from(win[2]);
            let Ok(at) = c.idx_oracle_tri_keys.binary_search(&key) else {
                return Some(Cow::Owned(if want { q.zeros() } else { dom.to_vec() }));
            };
            lists.push(
                &c.idx_oracle_tri_items
                    [c.idx_oracle_tri_off[at] as usize..c.idx_oracle_tri_off[at + 1] as usize],
            );
        }
        lists.sort_unstable_by_key(|l| l.len());
        if lists.len() == 1 {
            matched_words.extend_from_slice(lists[0]);
        } else {
            let mut cur = Vec::new();
            let mut next = Vec::new();
            super::name_index::intersect_sorted(lists[0], lists[1], &mut cur);
            for &list in &lists[2..] {
                if cur.is_empty() {
                    break;
                }
                super::name_index::intersect_sorted(&cur, list, &mut next);
                std::mem::swap(&mut cur, &mut next);
            }
            let finder = memmem::Finder::new(needle);
            for wid in cur {
                let idx = wid as usize;
                let word = &hay[offs[idx] as usize..offs[idx + 1] as usize - 1];
                if finder.find(word).is_some() {
                    matched_words.push(wid);
                }
            }
        }
    } else {
        let finder = memmem::Finder::new(needle);
        let (mut at, mut k) = (0usize, 0usize);
        while k < word_count
            && let Some(found) = finder.find(&hay[at..])
        {
            let pos = (at + found) as u32;
            let (mut lo, mut step) = (k, 1usize);
            while k + step < word_count && offs[k + step] <= pos {
                lo = k + step;
                step *= 2;
            }
            let hi = (k + step).min(word_count);
            k = lo + offs[lo..hi].partition_point(|&s| s <= pos) - 1;
            matched_words.push(k as u32);
            at = offs[k + 1] as usize;
            k += 1;
        }
    }

    if matched_words.is_empty() {
        return Some(Cow::Owned(if want { q.zeros() } else { dom.to_vec() }));
    }
    if matched_words.len() == 1 {
        let slot = c.idx_oracle_dense[matched_words[0] as usize];
        if slot >= 0 {
            let d = slot as usize;
            let slice = &c.idx_oracle_bits[d * w..(d + 1) * w];
            return Some(if want {
                Cow::Borrowed(slice)
            } else {
                let mut out = dom.to_vec();
                bits::and_not(&mut out, slice);
                Cow::Owned(out)
            });
        }
        let s = (!slot) as usize;
        let items = &c.idx_oracle_post_items
            [c.idx_oracle_post_off[s] as usize..c.idx_oracle_post_off[s + 1] as usize];
        return Some(Cow::Owned(if want {
            let mut out = vec![0u64; w];
            for &p in items {
                set(&mut out, p as usize);
            }
            out
        } else {
            let mut out = dom.to_vec();
            for &p in items {
                let p = p as usize;
                out[p >> 6] &= !(1u64 << (p & 63));
            }
            out
        }));
    }

    let first_dense = matched_words
        .iter()
        .position(|&wid| c.idx_oracle_dense[wid as usize] >= 0);
    if first_dense.is_none() && !want {
        let mut out = dom.to_vec();
        for &wid in &matched_words {
            let s = (!c.idx_oracle_dense[wid as usize]) as usize;
            for &p in &c.idx_oracle_post_items
                [c.idx_oracle_post_off[s] as usize..c.idx_oracle_post_off[s + 1] as usize]
            {
                let p = p as usize;
                out[p >> 6] &= !(1u64 << (p & 63));
            }
        }
        return Some(Cow::Owned(out));
    }

    let mut t = if let Some(pos) = first_dense {
        let d = c.idx_oracle_dense[matched_words[pos] as usize] as usize;
        c.idx_oracle_bits[d * w..(d + 1) * w].to_vec()
    } else {
        vec![0u64; w]
    };
    for (idx, &wid) in matched_words.iter().enumerate() {
        if Some(idx) == first_dense {
            continue;
        }
        let slot = c.idx_oracle_dense[wid as usize];
        if slot >= 0 {
            let d = slot as usize;
            bits::or(&mut t, &c.idx_oracle_bits[d * w..(d + 1) * w]);
        } else {
            let s = (!slot) as usize;
            for &p in &c.idx_oracle_post_items
                [c.idx_oracle_post_off[s] as usize..c.idx_oracle_post_off[s + 1] as usize]
            {
                set(&mut t, p as usize);
            }
        }
    }
    Some(Cow::Owned(if want {
        t
    } else {
        let mut out = dom.to_vec();
        bits::and_not(&mut out, &t);
        out
    }))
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

fn eval_mv_parity_indexed<'a>(
    q: &Q<'a>,
    rem: f64,
    neg: bool,
    dom: &[u64],
    want: bool,
) -> Option<Cow<'a, [u64]>> {
    let c = q.c;
    let w = q.w;
    if q.n == 0 {
        return Some(Cow::Owned(Vec::new()));
    }
    if c.idx_mv_parity.is_empty() {
        return None;
    }
    let idx = if rem == 0.0 {
        0
    } else if rem == 1.0 {
        1
    } else {
        return None;
    } + if neg { 2 } else { 0 };
    let slice = &c.idx_mv_parity[idx * w..(idx + 1) * w];
    Some(if want {
        Cow::Borrowed(slice)
    } else {
        let mut out = dom.to_vec();
        bits::and_not(&mut out, slice);
        Cow::Owned(out)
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
            matched,
            trigram,
            more,
        } if !*more && !*trigram && folded.len() == 1 => {
            if let Some(bits) = super::name_index::plain_char(q, folded, *trigram, *more, dom, want)
            {
                bits
            } else if super::name_index::fits(q, folded, *more, dom) {
                Cow::Owned(super::name_index::plain(q, folded, *trigram, dom, want)?)
            } else {
                Cow::Owned(name_plain_scan(
                    q, folded, matched, *trigram, *more, dom, want,
                )?)
            }
        }
        Op::NamePlain {
            folded,
            trigram,
            more,
            ..
        } if super::name_index::fits(q, folded, *more, dom) => {
            Cow::Owned(super::name_index::plain(q, folded, *trigram, dom, want)?)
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
            if std::ptr::eq(col.as_ptr(), c.p_f_oracle.as_ptr())
                && let Some(bits) = eval_oracle_ilike_indexed(q, m, dom, want)
            {
                bits
            } else {
                Cow::Owned(eval_faces_scan(q, col, *at, m, dom, want)?)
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
        Op::TypeKnown { line, given } => {
            if let Some(words_list) = parse_type_known_words(line, given)
                && let Some(bits) = eval_type_known_indexed(q, &words_list, dom, want)
            {
                bits
            } else {
                Cow::Owned(eval_type_known_scan(q, line, given, dom, want)?)
            }
        }
        Op::TupleHas { col, id } => Cow::Owned(each(w, end, dom, want, |i| {
            Ok(of_id(col[i], |t| {
                id.is_some_and(|id| q.tuple(t).contains(&id))
            }))
        })?),
        Op::ColourByte(col, table) => {
            if let Some(bits) = eval_colour_byte_indexed(q, col, table, dom, want) {
                bits
            } else {
                Cow::Owned(each(w, end, dom, want, |i| {
                    Ok(of_id(col[i], |v| table[v & 255]))
                })?)
            }
        }
        Op::ColourFaces(table) => {
            if let Some(bits) = eval_colour_faces_indexed(q, table, dom, want) {
                bits
            } else {
                Cow::Owned(each(w, end, dom, want, |i| {
                    Ok(tri(q
                        .ntuple(c.p_face_colors[i])
                        .iter()
                        .any(|&b| !b.is_nan() && table[(b as i64 & 255) as usize])))
                })?)
            }
        }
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
            if let Some(bits) = eval_side_indexed(q, *side, by, dom, want) {
                bits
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
        Op::MvParity { rem, neg } => {
            if let Some(bits) = eval_mv_parity_indexed(q, *rem, *neg, dom, want) {
                bits
            } else {
                Cow::Owned(each(w, end, dom, want, |i| {
                    let hit = q.ntuple(c.p_f_mv[i]).iter().any(|&mv| {
                        let r = mv - 2.0 * (mv / 2.0).trunc();
                        !mv.is_nan() && if *neg { r != *rem } else { r == *rem }
                    });
                    Ok(tri(hit))
                })?)
            }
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

fn eval_shop_price_indexed<'a>(
    q: &Q<'a>,
    by: &By,
    ldom: &[u64],
    want: bool,
) -> Option<Cow<'a, [u64]>> {
    let Against::Number(num) = by.against else {
        return None;
    };
    let s = q.s;
    let wl = q.wl;
    if s.stock_printing.is_empty() {
        return Some(Cow::Owned(Vec::new()));
    }
    let cents = s.idx_line_price_cents;
    let cp = s.idx_line_price_cp;
    if cp.is_empty() {
        if s.stock_price_cents.iter().any(|&c| c >= 0) {
            return None;
        }
        return Some(Cow::Owned(if want {
            q.line_zeros()
        } else {
            ldom.to_vec()
        }));
    }
    if num.cmp_cents(0).is_none() {
        return Some(Cow::Owned(if want {
            q.line_zeros()
        } else {
            ldom.to_vec()
        }));
    }
    let lines_idx = s.idx_line_price_lines;
    let prefix_tbl = s.idx_line_price_prefix;
    let m = cents.len();
    let all_priced = &prefix_tbl[(cp.len() - 1) * wl..cp.len() * wl];
    let lo = cents.partition_point(|&c| num.cmp_cents(c) == Some(Ordering::Less));
    let hi = cents.partition_point(|&c| num.cmp_cents(c) != Some(Ordering::Greater));

    let prefix_bits = |pos: usize| -> Cow<'a, [u64]> {
        if pos == 0 {
            return Cow::Owned(vec![0u64; wl]);
        }
        let idx = cp.partition_point(|&c| (c as usize) < pos);
        let hi_b = cp[idx] as usize;
        if hi_b == pos {
            return Cow::Borrowed(&prefix_tbl[idx * wl..(idx + 1) * wl]);
        }
        let lo_b = if idx == 0 { 0 } else { cp[idx - 1] as usize };
        if pos - lo_b <= hi_b - pos {
            let mut out = if idx == 0 {
                vec![0u64; wl]
            } else {
                prefix_tbl[(idx - 1) * wl..idx * wl].to_vec()
            };
            for &l in &lines_idx[lo_b..pos] {
                set(&mut out, l as usize);
            }
            Cow::Owned(out)
        } else {
            let mut out = prefix_tbl[idx * wl..(idx + 1) * wl].to_vec();
            for &l in &lines_idx[pos..hi_b] {
                let l = l as usize;
                out[l >> 6] &= !(1u64 << (l & 63));
            }
            Cow::Owned(out)
        }
    };

    let suffix_bits = |pos: usize| -> Cow<'a, [u64]> {
        if pos == 0 {
            return Cow::Borrowed(all_priced);
        }
        if pos >= m {
            return Cow::Owned(vec![0u64; wl]);
        }
        if m - pos <= 1024 {
            let mut out = vec![0u64; wl];
            for &l in &lines_idx[pos..m] {
                set(&mut out, l as usize);
            }
            return Cow::Owned(out);
        }
        let p = prefix_bits(pos);
        let mut out = all_priced.to_vec();
        bits::and_not(&mut out, &p);
        Cow::Owned(out)
    };

    let t = match by.cmp {
        Cmp::Lt => prefix_bits(lo),
        Cmp::Le => prefix_bits(hi),
        Cmp::Ge => suffix_bits(lo),
        Cmp::Gt => suffix_bits(hi),
        Cmp::Eq => {
            if lo == hi {
                Cow::Owned(vec![0u64; wl])
            } else if hi - lo <= 2048 {
                if !want {
                    let mut out = ldom.to_vec();
                    for &l in &lines_idx[lo..hi] {
                        let l = l as usize;
                        out[l >> 6] &= !(1u64 << (l & 63));
                    }
                    return Some(Cow::Owned(out));
                }
                let mut out = vec![0u64; wl];
                for &l in &lines_idx[lo..hi] {
                    set(&mut out, l as usize);
                }
                Cow::Owned(out)
            } else {
                let mut out = prefix_bits(hi).into_owned();
                let p = prefix_bits(lo);
                bits::and_not(&mut out, &p);
                Cow::Owned(out)
            }
        }
        Cmp::Ne => {
            if lo == hi {
                Cow::Borrowed(all_priced)
            } else if hi - lo <= 2048 {
                let mut out = all_priced.to_vec();
                for &l in &lines_idx[lo..hi] {
                    let l = l as usize;
                    out[l >> 6] &= !(1u64 << (l & 63));
                }
                Cow::Owned(out)
            } else {
                let mut out = prefix_bits(lo).into_owned();
                let r = suffix_bits(hi);
                bits::or(&mut out, &r);
                Cow::Owned(out)
            }
        }
    };

    Some(if want {
        t
    } else {
        let mut out = ldom.to_vec();
        bits::and_not(&mut out, &t);
        Cow::Owned(out)
    })
}

pub(crate) fn eval_pair_op_scan(q: &mut Q, op: &Op<'_>, ldom: &[u64], want: bool) -> Res<Bits> {
    let (c, s) = (q.c, q.s);
    let price = |by: &By, i: usize, cents: i64| compare_cents(q, by, i, cents);
    each(q.wl, q.clock.deadline(), ldom, want, |l| {
        Ok(match op {
            Op::PFinish(bit) => tri(s.stock_finish[l] == *bit),
            Op::PLang(LangFilter::Any) => T,
            Op::PLang(want_lang) => tri(*want_lang == LangFilter::Known(s.stock_lang[l] as i32)),
            Op::PShop(shops) => tri(shops[s.stock_shop[l] as usize]),
            Op::PShopPrice(by) => price(by, s.stock_printing[l] as usize, s.stock_price_cents[l]),
            Op::PUsd(by) => {
                let i = s.stock_printing[l] as usize;
                let cents = match s.stock_finish[l] {
                    FINISH_NONFOIL => c.p_price_nonfoil[i],
                    FINISH_FOIL => c.p_price_foil[i],
                    FINISH_ETCHED => c.p_price_etched[i],
                    _ => -1,
                };
                price(by, i, cents)
            }
            _ => return fail("a printing op on the pair side"),
        })
    })
}

pub fn eval_pair_op<'a>(
    q: &mut Q<'a>,
    op: &Op<'_>,
    ldom: &[u64],
    want: bool,
) -> Res<Cow<'a, [u64]>> {
    let s = q.s;
    let wl = q.wl;
    match op {
        Op::PLang(LangFilter::Any) => {
            return Ok(Cow::Owned(if want {
                ldom.to_vec()
            } else {
                q.line_zeros()
            }));
        }
        Op::PLang(LangFilter::Unknown) => {
            return Ok(Cow::Owned(if want {
                q.line_zeros()
            } else {
                ldom.to_vec()
            }));
        }
        Op::PLang(LangFilter::Known(id)) if !s.idx_line_lang_dense.is_empty() => {
            let slot = usize::try_from(*id)
                .ok()
                .and_then(|k| s.idx_line_lang_dense.get(k).copied());
            let Some(slot) = slot else {
                return Ok(Cow::Owned(if want {
                    q.line_zeros()
                } else {
                    ldom.to_vec()
                }));
            };
            if slot >= 0 {
                let d = slot as usize;
                let slice = &s.idx_line_lang_bits[d * wl..(d + 1) * wl];
                return Ok(if want {
                    Cow::Borrowed(slice)
                } else {
                    let mut out = ldom.to_vec();
                    bits::and_not(&mut out, slice);
                    Cow::Owned(out)
                });
            }
            let r = (!slot) as usize;
            let items = &s.idx_line_lang_post_items
                [s.idx_line_lang_post_off[r] as usize..s.idx_line_lang_post_off[r + 1] as usize];
            return Ok(Cow::Owned(if want {
                let mut out = vec![0u64; wl];
                for &l in items {
                    set(&mut out, l as usize);
                }
                out
            } else {
                let mut out = ldom.to_vec();
                for &l in items {
                    let l = l as usize;
                    out[l >> 6] &= !(1u64 << (l & 63));
                }
                out
            }));
        }
        Op::PFinish(bit) if !s.idx_line_finish.is_empty() => {
            let row = match *bit {
                FINISH_NONFOIL => Some(0),
                FINISH_FOIL => Some(1),
                FINISH_ETCHED => Some(2),
                _ => None,
            };
            if let Some(row) = row {
                let slice = &s.idx_line_finish[row * wl..(row + 1) * wl];
                return Ok(if want {
                    Cow::Borrowed(slice)
                } else {
                    let mut out = ldom.to_vec();
                    bits::and_not(&mut out, slice);
                    Cow::Owned(out)
                });
            }
        }
        Op::PShop(shops) if !s.stock_shop_bits.is_empty() => {
            let mut chosen = Vec::new();
            for (k, &on) in shops.iter().enumerate() {
                if on {
                    chosen.push(k);
                }
            }
            if chosen.is_empty() {
                return Ok(Cow::Owned(if want {
                    q.line_zeros()
                } else {
                    ldom.to_vec()
                }));
            }
            if chosen.len() == 1 {
                let k = chosen[0];
                let slice = &s.stock_shop_bits[k * wl..(k + 1) * wl];
                return Ok(if want {
                    Cow::Borrowed(slice)
                } else {
                    let mut out = ldom.to_vec();
                    bits::and_not(&mut out, slice);
                    Cow::Owned(out)
                });
            }
            let first = chosen[0];
            let mut acc = s.stock_shop_bits[first * wl..(first + 1) * wl].to_vec();
            for &k in &chosen[1..] {
                bits::or(&mut acc, &s.stock_shop_bits[k * wl..(k + 1) * wl]);
            }
            return Ok(Cow::Owned(if want {
                acc
            } else {
                let mut out = ldom.to_vec();
                bits::and_not(&mut out, &acc);
                out
            }));
        }
        Op::PShopPrice(by) => {
            if let Some(bits) = eval_shop_price_indexed(q, by, ldom, want) {
                return Ok(bits);
            }
        }
        _ => {}
    }
    Ok(Cow::Owned(eval_pair_op_scan(q, op, ldom, want)?))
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
}
