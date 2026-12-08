//! Working one leaf op out over a domain of printings (or, for the pair side of a copy
//! word, of stock lines).

use std::time::{Duration, Instant};

use memchr::memmem;

use super::matcher::{Matcher, matches, matches_raw};
use super::ops::{Against, By, Cmp, NumCol, Op, Side, TEXT_COLUMNS};
use super::{
    Bits, Clock, F, Memo, NUL, Q, Res, Stop, T, Tri, and3, fail, get, ones, or3, set, tri,
};
use crate::loaded::Marks;

/// How many words of a domain (64 printings each) `each` works through between looks at
/// the deadline.
const WORDS_A_LOOK: usize = 64;

/// Works `f` out for each printing of `dom`; its answers gather a word at a time. Past
/// `deadline` it stops.
fn each(
    words: usize,
    deadline: Instant,
    dom: &[u64],
    mut f: impl FnMut(usize) -> Res<u8>,
) -> Res<Tri> {
    let (mut t, mut fb) = (vec![0u64; words], vec![0u64; words]);
    for (w, &word) in dom.iter().enumerate() {
        if w % WORDS_A_LOOK == WORDS_A_LOOK - 1 && Instant::now() > deadline {
            return Err(Stop::TimedOut);
        }
        let (mut m, mut ta, mut fa) = (word, 0u64, 0u64);
        while m != 0 {
            let low = m.isolate_lowest_one();
            let i = w << 6 | m.trailing_zeros() as usize;
            m ^= low;
            match f(i)? {
                T => ta |= low,
                F => fa |= low,
                _ => {}
            }
        }
        t[w] = ta;
        fb[w] = fa;
    }
    Ok(Tri::new(t, fb))
}

/// Null for a null id, else `f` of it.
fn of_id(id: i32, f: impl FnOnce(usize) -> bool) -> u8 {
    if id < 0 { NUL } else { tri(f(id as usize)) }
}

/// The strings (or tuples) a domain reaches, marked to be worked out in id order: the
/// string bytes are then read front to back once, not in printing order.
fn mark_into(need: &mut [u64], col: &[i32], dom: &[u64]) {
    for i in ones(dom) {
        if col[i] >= 0 {
            set(need, col[i] as usize);
        }
    }
}

/// Whether a domain holds most printings: then a column's marks for every printing, kept
/// with the snapshot, beat marking afresh, at the cost of testing a few more strings.
fn broad(q: &Q, dom: &[u64]) -> bool {
    2 * dom.iter().map(|x| x.count_ones() as usize).sum::<usize>() > q.n
}

fn marked(col: &[i32], dom: &[u64], n: usize) -> Bits {
    let mut need = vec![0; n.div_ceil(64)];
    mark_into(&mut need, col, dom);
    need
}

/// The marked strings `m` matches.
fn matching(q: &mut Q, need: &[u64], m: &Matcher) -> Res<Bits> {
    let mut val = vec![0u64; need.len()];
    for id in ones(need) {
        if matches(q.c, &mut q.clock, &mut q.scratch, m, id)? {
            set(&mut val, id);
        }
    }
    Ok(val)
}

/// The marked strings holding `needle`, case and all (LIKE).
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

/// The marked tuples holding some string of `val`.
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

/// The strings of the marked tuples.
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

/// A tuple's non-null strings joined with line feeds.
fn tuple_joined(q: &Q, t: usize, out: &mut Vec<u8>) {
    out.clear();
    for (k, &id) in q.tuple(t).iter().filter(|&&id| id >= 0).enumerate() {
        if k > 0 {
            out.push(b'\n');
        }
        out.extend_from_slice(q.text(id as usize));
    }
}

/// A side's values for printing `i` (stats.ts sideValues).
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

/// `v` against some non-null value of the stat side, both not NaN.
fn some_vs_stat(q: &Q, cmp: Cmp, stat: Side, i: usize, v: f64) -> bool {
    !v.is_nan()
        && side_values(q, stat, i)
            .as_slice()
            .iter()
            .any(|&o| !o.is_nan() && cmp.test(v, o))
}

/// A value against a number or a stat: null when the value is, by a number.
fn compare(q: &Q, by: &By, i: usize, v: Option<f64>) -> u8 {
    match (by.against, v) {
        (Against::Number(_), None) => NUL,
        (Against::Number(n), Some(v)) => tri(by.cmp.test(v, n)),
        (Against::Stat(_), None) => F,
        (Against::Stat(stat), Some(v)) => tri(some_vs_stat(q, by.cmp, stat, i, v)),
    }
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

const MANA_CAP: u128 = 1 << 120;

/// The end of a `{digits}` symbol starting at `i`, and its number.
fn generic_at(p: &[u8], i: usize) -> Option<(usize, u128)> {
    let mut k = i + 1;
    let mut v: u128 = 0;
    while k < p.len() && p[k].is_ascii_digit() {
        v = (v * 10 + u128::from(p[k] - b'0')).min(MANA_CAP);
        k += 1;
    }
    (p[i] == b'{' && k > i + 1 && k < p.len() && p[k] == b'}').then_some((k, v))
}

/// mana.ts compareCosts over one face's cost text.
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
    // hasNoOthers: drop each {digits}, then each wanted symbol in turn; nothing may be left.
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
        // ":" reads as hasAll, "=" as same; the client sends ":" as ">=".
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
    })
}

/// The tags a tag word names, with their children, but the hidden ones.
fn named_tags(q: &Q, key: &[u8]) -> Vec<bool> {
    let c = q.c;
    let tags = c.tag_id.len();
    let mut seen = vec![false; tags];
    let id = q.str_id(key);
    let Ok(at) = (if id < 0 {
        Err(0)
    } else {
        c.tag_name_keys.binary_search(&(id as u32))
    }) else {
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

pub fn eval_op(q: &mut Q, op: &Op, dom: &[u64]) -> Res<Tri> {
    let c = q.c;
    let w = q.w;
    let end = q.clock.deadline();
    Ok(match op {
        Op::Const(v) => {
            let all = q.all();
            match *v {
                T => Tri::new(all, q.zeros()),
                F => Tri::new(q.zeros(), all),
                _ => Tri::new(q.zeros(), q.zeros()),
            }
        }
        Op::Closed(k) => {
            let t = c.closed_true[k * w..(k + 1) * w].to_vec();
            let all = q.all();
            let null = c.closed_null_index[*k];
            let f = (0..w)
                .map(|x| {
                    let n = if null >= 0 {
                        c.closed_null[null as usize * w + x]
                    } else {
                        0
                    };
                    all[x] & !t[x] & !n
                })
                .collect();
            Tri::new(t, f)
        }
        Op::NameExact { matched, folded } => each(w, end, dom, |i| {
            let t = c.p_exact_names[i];
            let is_name = if t < 0 {
                NUL
            } else {
                tri(q
                    .tuple(t as usize)
                    .iter()
                    .any(|&id| i64::from(id) == *matched))
            };
            let in_flavor = and3(
                and3(
                    c.p_flavor_present[i],
                    of_id(c.p_flavor_folded[i], |id| id as i64 == *folded),
                ),
                of_id(c.p_flavor_whole_matched[i], |id| id as i64 == *matched),
            );
            Ok(or3(is_name, in_flavor))
        })?,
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
            each(w, end, dom, |i| {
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
        }
        Op::NamePlain {
            folded,
            matched,
            trigram,
            more,
        } => {
            let s = q.strings();
            let mut nf = vec![0; s.div_ceil(64)];
            mark_into(&mut nf, c.p_folded_name, dom);
            mark_into(&mut nf, c.p_flavor_folded, dom);
            let vf = holding(q, &nf, folded)?;
            let vm = if *more {
                let mut nm = vec![0; s.div_ceil(64)];
                mark_into(&mut nm, c.p_name_matched, dom);
                mark_into(&mut nm, c.p_flavor_whole_matched, dom);
                holding(q, &nm, matched)?
            } else {
                Vec::new()
            };
            each(w, end, dom, |i| {
                let in_name = of_id(c.p_folded_name[i], |id| get(&vf, id));
                let (mut name_matches, mut test) = (in_name, T);
                if *more {
                    name_matches = and3(in_name, of_id(c.p_name_matched[i], |id| get(&vm, id)));
                    test = of_id(c.p_flavor_whole_matched[i], |id| get(&vm, id));
                }
                let mut in_flavor = and3(
                    and3(
                        c.p_flavor_present[i],
                        of_id(c.p_flavor_folded[i], |id| get(&vf, id)),
                    ),
                    test,
                );
                if !trigram && in_flavor == NUL {
                    in_flavor = F;
                }
                Ok(or3(name_matches, in_flavor))
            })?
        }
        Op::StrCol { col, at, m } => {
            let loaded = q.loaded;
            let val = if broad(q, dom) {
                let marks = loaded.marks[*at].get_or_init(|| Marks {
                    tuples: Vec::new(),
                    strings: marked(col, &q.all(), q.strings()),
                });
                matching(q, &marks.strings, m)?
            } else {
                matching(q, &marked(col, dom, q.strings()), m)?
            };
            each(w, end, dom, |i| Ok(of_id(col[i], |id| get(&val, id))))?
        }
        Op::Faces { col, at, m } => {
            let loaded = q.loaded;
            let val_t = if broad(q, dom) {
                let marks = loaded.marks[TEXT_COLUMNS.len() + *at].get_or_init(|| {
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
            each(w, end, dom, |i| {
                Ok(tri(col[i] >= 0 && get(&val_t, col[i] as usize)))
            })?
        }
        Op::FlavorRe(m) => {
            let normal = if q.loaded.normal >= 0 {
                q.loaded.normal
            } else {
                -7
            };
            // The first face's flavor text of every printing, then the front's of those
            // that aren't normal and whose first matched.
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
                    && i64::from(c.p_layout[i]) != normal
                    && c.p_front_flavor[i] >= 0
                {
                    set(&mut n_front, c.p_front_flavor[i] as usize);
                }
            }
            let v_front = matching(q, &n_front, m)?;
            each(w, end, dom, |i| {
                let first = first_flavor(i);
                Ok(if first < 0 || !get(&v_first, first as usize) {
                    F
                } else if i64::from(c.p_layout[i]) == normal {
                    T
                } else {
                    let front = c.p_front_flavor[i];
                    tri(front >= 0 && get(&v_front, front as usize))
                })
            })?
        }
        Op::TypeKnown { line, given } => {
            let lines = matching(q, &marked(c.p_type_line, dom, q.strings()), line)?;
            let mut memo = Memo::new(q.tuples());
            let mut joined = Vec::new();
            let also_a = memmem::Finder::new(b"~ is also a");
            let mut clock = std::mem::replace(&mut q.clock, Clock::new(Duration::ZERO));
            let qr = &*q;
            let r = each(w, end, dom, |i| {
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
                            let v = also_a.find(&joined).is_some()
                                && matches_raw(&mut clock, given, &joined)?;
                            memo.put(t, v);
                            v
                        }
                    };
                    tri(v)
                };
                Ok(or3(a, b))
            });
            q.clock = clock;
            r?
        }
        Op::TupleHas { col, id } => each(w, end, dom, |i| {
            Ok(if col[i] < 0 {
                NUL
            } else {
                tri(*id >= 0
                    && q.tuple(col[i] as usize)
                        .iter()
                        .any(|&x| i64::from(x) == *id))
            })
        })?,
        Op::ColourId(table) => each(w, end, dom, |i| {
            let v = c.p_color_identity[i];
            Ok(if v < 0 {
                NUL
            } else {
                tri(table[(v & 255) as usize])
            })
        })?,
        Op::Produced(table) => each(w, end, dom, |i| {
            let v = c.p_produced_mana[i];
            Ok(if v < 0 {
                NUL
            } else {
                tri(table[(v & 255) as usize])
            })
        })?,
        Op::ColourFaces(table) => each(w, end, dom, |i| {
            Ok(tri(q
                .ntuple(c.p_face_colors[i])
                .iter()
                .any(|&b| !b.is_nan() && table[(b as i64 & 255) as usize])))
        })?,
        Op::Mana {
            cmp,
            generic,
            symbols,
        } => {
            let mut memo = Memo::new(q.tuples());
            let mut scratch = std::mem::take(&mut q.scratch);
            let qr = &*q;
            let r = each(w, end, dom, |i| {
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
            r?
        }
        Op::Side { side, by } => each(w, end, dom, |i| {
            let hit = side_values(q, *side, i).as_slice().iter().any(|&v| {
                !v.is_nan()
                    && match by.against {
                        Against::Number(n) => by.cmp.test(v, n),
                        Against::Stat(stat) => some_vs_stat(q, by.cmp, stat, i, v),
                    }
            });
            Ok(tri(hit))
        })?,
        Op::MvParity { rem, neg } => each(w, end, dom, |i| {
            let hit = q.ntuple(c.p_f_mv[i]).iter().any(|&mv| {
                let r = mv - 2.0 * (mv / 2.0).trunc();
                !mv.is_nan() && if *neg { r != *rem } else { r == *rem }
            });
            Ok(tri(hit))
        })?,
        Op::Num { col, by } => each(w, end, dom, |i| Ok(compare(q, by, i, num_col(q, *col, i))))?,
        Op::Date { cmp, first, last } => {
            let bound = if matches!(cmp, Cmp::Lt | Cmp::Ge) {
                *first
            } else {
                *last
            };
            each(w, end, dom, |i| {
                let d = c.p_released[i];
                let inside = d >= *first && d <= *last;
                Ok(tri(match cmp {
                    Cmp::Eq => inside,
                    Cmp::Ne => !inside,
                    _ => cmp.test(f64::from(d), f64::from(bound)),
                }))
            })?
        }
        Op::SetIn(codes) => each(w, end, dom, |i| Ok(tri(codes.contains(&c.p_set_code[i]))))?,
        Op::CardsWhose(sub) => {
            let shown = c.bits_shown.to_vec();
            let r = eval_op(q, sub, &shown)?;
            let mut passes = vec![false; c.card_key.len()];
            for i in ones(&r.t) {
                if get(&shown, i) {
                    passes[c.p_card[i] as usize] = true;
                }
            }
            each(w, end, dom, |i| Ok(tri(passes[c.p_card[i] as usize])))?
        }
        Op::OwnSetIn(sets) => each(w, end, dom, |i| {
            let set = c.p_own_set[i];
            Ok(tri(set >= 0 && sets.get(set as usize) == Some(&true)))
        })?,
        Op::RarityIn {
            rarity,
            sld,
            left_out,
        } => each(w, end, dom, |i| {
            let r = c.p_rarity[i];
            if *rarity < 0 || i64::from(r) != *rarity {
                return Ok(if r < 0 { NUL } else { F });
            }
            let set = c.p_own_set[i];
            let out = (*sld >= 0 && i64::from(c.p_set_code[i]) == *sld)
                || (set >= 0 && left_out.get(set as usize) == Some(&true));
            Ok(tri(!out))
        })?,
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
                each(w, end, dom, |i| Ok(tri(get(&hit, i))))?
            } else {
                let mut cards = vec![false; c.card_key.len()];
                for (t, _) in named.iter().enumerate().filter(|(_, n)| **n) {
                    for &card in &c.tag_card_items
                        [c.tag_card_off[t] as usize..c.tag_card_off[t + 1] as usize]
                    {
                        cards[card as usize] = true;
                    }
                }
                each(w, end, dom, |i| {
                    Ok(tri(c.p_oracle_null[i] == 0 && cards[c.p_card[i] as usize]))
                })?
            }
        }
        Op::Price { col, by } => each(w, end, dom, |i| {
            let cents = col[i];
            Ok(if cents < 0 {
                F
            } else {
                compare(q, by, i, Some(cents as f64 / 100.0))
            })
        })?,
        Op::OracleId(want) => each(w, end, dom, |i| {
            Ok(tri(c.p_oracle_null[i] == 0
                && want.is_some_and(|u| {
                    c.card_key[c.p_card[i] as usize] == u
                })))
        })?,
        Op::Lang(None) => {
            let all = q.all();
            Tri::new(all, q.zeros())
        }
        Op::Lang(Some(code)) => each(w, end, dom, |i| {
            Ok(of_id(c.p_lang[i], |l| l as i64 == *code))
        })?,
        Op::PFinish(_) | Op::PLang(_) | Op::PUsd(_) | Op::PShopPrice(_) | Op::PShop(_) => {
            return fail("a pair op on the printing side");
        }
    })
}

/// The pair side of a copy word, over the stock lines of `ldom`.
pub fn eval_pair_op(q: &mut Q, op: &Op, ldom: &[u64]) -> Res<Tri> {
    let (c, s) = (q.c, q.s);
    let price = |by: &By, i: usize, cents: i64| -> u8 {
        if cents < 0 {
            F
        } else {
            compare(q, by, i, Some(cents as f64 / 100.0))
        }
    };
    each(q.wl, q.clock.deadline(), ldom, |l| {
        Ok(match op {
            Op::PFinish(bit) => tri(s.stock_finish[l] == *bit),
            Op::PLang(None) => T,
            Op::PLang(Some(code)) => tri(i64::from(s.stock_lang[l]) == *code),
            Op::PShop(shops) => tri(shops[s.stock_shop[l] as usize]),
            Op::PShopPrice(by) => price(by, s.stock_printing[l] as usize, s.stock_price_cents[l]),
            Op::PUsd(by) => {
                let i = s.stock_printing[l] as usize;
                let cents = match s.stock_finish[l] {
                    1 => c.p_price_nonfoil[i],
                    2 => c.p_price_foil[i],
                    4 => c.p_price_etched[i],
                    _ => -1,
                };
                price(by, i, cents)
            }
            _ => return fail("a printing op on the pair side"),
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stops_a_scan_past_its_deadline() {
        let dom = vec![u64::MAX; 4 * WORDS_A_LOOK];
        let past = Instant::now() - Duration::from_millis(1);
        let mut seen = 0;
        let stopped = each(dom.len(), past, &dom, |_| {
            seen += 1;
            Ok(T)
        });
        assert_eq!(stopped.err(), Some(Stop::TimedOut));
        assert_eq!(seen, 64 * (WORDS_A_LOOK - 1));
        let later = Instant::now() + Duration::from_secs(60);
        let done = each(dom.len(), later, &dom, |i| {
            Ok(if i % 2 == 0 { T } else { F })
        })
        .unwrap();
        assert_eq!(ones(&done.t).count(), 32 * dom.len());
    }
}
