use std::borrow::Cow;

use serde_json::Value;

use super::bits;
use super::eval::{eval_op, eval_pair_op};
use super::ops::Op;
use super::{Bits, LeafMemo, Q, Res, fail, flag, need_arr, need_str, number};

pub struct Leaf<'a> {
    pub p: Op<'a>,
    pub q: Option<Op<'a>>,
}

#[derive(Debug)]
pub enum Node {
    Leaf {
        index: usize,
        neg: bool,
    },
    Group {
        and: bool,
        neg: bool,
        kids: Vec<Node>,
    },
}

impl Node {
    pub fn read(j: &Value, leaves: usize) -> Res<Node> {
        let neg = flag(j, "n");
        if let Some(l) = j.get("l") {
            let l = number(Some(l))?;
            if !(0.0..leaves as f64).contains(&l) {
                return fail("leaf out of range");
            }
            return Ok(Node::Leaf {
                index: l as usize,
                neg,
            });
        }
        let and = need_str(j, "j")? == "and";
        let kids = need_arr(j, "c")?
            .iter()
            .map(|kid| Node::read(kid, leaves))
            .collect::<Res<Vec<_>>>()?;
        if kids.is_empty() {
            return fail("empty group");
        }
        Ok(Node::Group { and, neg, kids })
    }

    fn count_leaf(&self, target: usize) -> usize {
        match self {
            Node::Leaf { index, .. } => usize::from(*index == target),
            Node::Group { kids, .. } => kids.iter().map(|k| k.count_leaf(target)).sum(),
        }
    }

    fn has_pair(&self, leaves: &[Leaf<'_>]) -> bool {
        match self {
            Node::Leaf { index, .. } => leaves[*index].q.is_some(),
            Node::Group { kids, .. } => kids.iter().any(|k| k.has_pair(leaves)),
        }
    }
}

fn subset_of(a: &[u64], b: &[u64]) -> bool {
    a.iter().zip(b).all(|(a, b)| a & !b == 0)
}

fn memo_entry<'a, 'b>(
    slot: &'b Option<LeafMemo<'a>>,
    want: bool,
) -> Option<&'b (Option<Bits>, Cow<'a, [u64]>)> {
    let entry = slot.as_ref()?;
    if want {
        entry.t.as_ref()
    } else {
        entry.f.as_ref()
    }
}

/// Evaluates one printing-side leaf for polarity `want` (`true` = T, `false` = F),
/// returning bits that are exact inside `dom` (bits outside `dom` may be anything).
pub fn leaf_matches<'a>(
    q: &mut Q<'a>,
    leaf: usize,
    op: &Op<'_>,
    dom: &[u64],
    want: bool,
) -> Res<Cow<'a, [u64]>> {
    leaf_matches_inner(q, leaf, op, dom, want, true)
}

fn leaf_matches_inner<'a>(
    q: &mut Q<'a>,
    leaf: usize,
    op: &Op<'_>,
    dom: &[u64],
    want: bool,
    cache_owned: bool,
) -> Res<Cow<'a, [u64]>> {
    if let Some((known, bits)) = q.memo.get(leaf).and_then(|s| memo_entry(s, want))
        && known.as_ref().is_none_or(|k| subset_of(dom, k))
    {
        return Ok(bits.clone());
    }
    let res = eval_op(q, op, dom, want)?;
    let store = match &res {
        Cow::Borrowed(slice) => Some((None, Cow::Borrowed(*slice))),
        Cow::Owned(bits) if cache_owned => Some((Some(dom.to_vec()), Cow::Owned(bits.clone()))),
        Cow::Owned(_) => None,
    };
    if let Some(val) = store {
        if q.memo.len() <= leaf {
            q.memo.resize(leaf + 1, None);
        }
        let slot = q.memo[leaf].get_or_insert_with(LeafMemo::default);
        if want {
            slot.t = Some(val);
        } else {
            slot.f = Some(val);
        }
    }
    Ok(res)
}

fn group_matches<'a>(
    words: usize,
    and: bool,
    kids: &[Node],
    dom: &[u64],
    want: bool,
    mut part: impl FnMut(&Node, &[u64], bool) -> Res<Cow<'a, [u64]>>,
) -> Res<Cow<'a, [u64]>> {
    if kids.len() == 1 {
        return part(&kids[0], dom, want);
    }
    if and == want {
        // Conjunction: AND with want=true, or !(OR) with want=false (De Morgan).
        let first = part(&kids[0], dom, want)?;
        let mut acc = dom.to_vec();
        bits::and(&mut acc, &first);
        for kid in &kids[1..] {
            if acc.iter().all(|&w| w == 0) {
                break;
            }
            let r = part(kid, &acc, want)?;
            bits::and(&mut acc, &r);
        }
        Ok(Cow::Owned(acc))
    } else {
        // Disjunction: OR with want=true, or !(AND) with want=false (De Morgan).
        let mut out = vec![0u64; words];
        let mut rem = dom.to_vec();
        let mut any_rem = rem.iter().fold(0u64, |a, &b| a | b);
        for kid in kids {
            if any_rem == 0 {
                break;
            }
            let r = part(kid, &rem, want)?;
            any_rem = 0;
            for ((o, m), &rv) in out.iter_mut().zip(&mut rem).zip(r.iter()) {
                let hit = *m & rv;
                *o |= hit;
                *m ^= hit;
                any_rem |= *m;
            }
        }
        Ok(Cow::Owned(out))
    }
}

/// Evaluates `n` on printing-side leaves for polarity `want` (`true` = T, `false` = F).
/// Bits outside `dom` may be anything; callers mask with `dom`.
pub fn matches<'a>(
    q: &mut Q<'a>,
    n: &Node,
    leaves: &[Leaf<'_>],
    dom: &[u64],
    want: bool,
) -> Res<Cow<'a, [u64]>> {
    let cache_owned = leaves.len() > 1 || n.count_leaf(0) > 1;
    matches_inner(q, n, leaves, dom, want, cache_owned)
}

fn matches_inner<'a>(
    q: &mut Q<'a>,
    n: &Node,
    leaves: &[Leaf<'_>],
    dom: &[u64],
    want: bool,
    cache_owned: bool,
) -> Res<Cow<'a, [u64]>> {
    match n {
        Node::Leaf { index, neg } => {
            leaf_matches_inner(q, *index, &leaves[*index].p, dom, want ^ *neg, cache_owned)
        }
        Node::Group { and, neg, kids } => {
            group_matches(q.w, *and, kids, dom, want ^ *neg, |kid, domain, pol| {
                matches_inner(q, kid, leaves, domain, pol, cache_owned)
            })
        }
    }
}

enum LinesMatch<'a> {
    /// No listing in `ldom` matched.
    Empty,
    /// Matched listings came from a printing-only subtree (`pr` is exact inside `pdom`).
    FromPrintings {
        lines: Bits,
        printings: Cow<'a, [u64]>,
    },
    /// Matched listings involved a pair-side op (listings of one printing may split).
    Mixed(Cow<'a, [u64]>),
}

/// Evaluates `n` on listing (pair) leaves for polarity `want` (`true` = T, `false` = F).
/// Bits outside `ldom` may be anything; callers mask with `ldom`.
pub fn matching_lines<'a>(
    q: &mut Q<'a>,
    n: &Node,
    leaves: &[Leaf<'_>],
    ldom: &[u64],
    want: bool,
) -> Res<Cow<'a, [u64]>> {
    if ldom.iter().all(|&w| w == 0) {
        return Ok(Cow::Owned(q.line_zeros()));
    }
    let mut pdom = None;
    Ok(
        match matching_lines_inner(q, n, leaves, ldom, &mut pdom, want)? {
            LinesMatch::Empty => Cow::Owned(q.line_zeros()),
            LinesMatch::FromPrintings { lines, .. } => Cow::Owned(lines),
            LinesMatch::Mixed(lines) => lines,
        },
    )
}

fn eval_printing_kids<'a>(
    q: &mut Q<'a>,
    and: bool,
    kids: &[Node],
    leaves: &[Leaf<'_>],
    ldom: &[u64],
    pdom: &mut Option<Bits>,
    want: bool,
) -> Res<LinesMatch<'a>> {
    let of = &q.loaded.lines_by_printing;
    let pdom_slice = pdom.get_or_insert_with(|| of.printings(q.s, ldom));
    let pr = group_matches(q.w, and, kids, pdom_slice, want, |kid, domain, pol| {
        matches_inner(q, kid, leaves, domain, pol, true)
    })?;
    if pr.iter().zip(pdom_slice.iter()).all(|(&a, &b)| a & b == 0) {
        return Ok(LinesMatch::Empty);
    }
    let lines = of.lines(q.s, &pr);
    Ok(LinesMatch::FromPrintings {
        lines,
        printings: pr,
    })
}

fn matching_lines_inner<'a>(
    q: &mut Q<'a>,
    n: &Node,
    leaves: &[Leaf<'_>],
    ldom: &[u64],
    pdom: &mut Option<Bits>,
    want: bool,
) -> Res<LinesMatch<'a>> {
    if !n.has_pair(leaves) {
        let of = &q.loaded.lines_by_printing;
        let pdom_slice = pdom.get_or_insert_with(|| of.printings(q.s, ldom));
        let pr = matches_inner(q, n, leaves, pdom_slice, want, true)?;
        if pr.iter().zip(pdom_slice.iter()).all(|(&a, &b)| a & b == 0) {
            return Ok(LinesMatch::Empty);
        }
        let lines = of.lines(q.s, &pr);
        return Ok(LinesMatch::FromPrintings {
            lines,
            printings: pr,
        });
    }
    match n {
        Node::Leaf { index: leaf, neg } => {
            let pair = leaves[*leaf].q.as_ref().unwrap();
            Ok(LinesMatch::Mixed(eval_pair_op(q, pair, ldom, want ^ *neg)?))
        }
        Node::Group { and, neg, kids } => {
            let group_want = want ^ *neg;
            if kids.len() == 1 {
                return matching_lines_inner(q, &kids[0], leaves, ldom, pdom, group_want);
            }
            if *and == group_want {
                // Conjunction: AND with want=true, or !(OR) with want=false (De Morgan).
                let mut acc = ldom.to_vec();
                let mut child_pdom: Option<Bits> = None;
                let mut use_parent_pdom = true;
                let mut idx = 0;
                while idx < kids.len() {
                    let active_pdom = if use_parent_pdom {
                        &mut *pdom
                    } else {
                        &mut child_pdom
                    };
                    let step = if !kids[idx].has_pair(leaves) {
                        let start = idx;
                        while idx < kids.len() && !kids[idx].has_pair(leaves) {
                            idx += 1;
                        }
                        eval_printing_kids(
                            q,
                            *and,
                            &kids[start..idx],
                            leaves,
                            &acc,
                            active_pdom,
                            group_want,
                        )?
                    } else {
                        let kid = &kids[idx];
                        idx += 1;
                        matching_lines_inner(q, kid, leaves, &acc, active_pdom, group_want)?
                    };
                    match step {
                        LinesMatch::Empty => return Ok(LinesMatch::Empty),
                        LinesMatch::FromPrintings { lines, printings } => {
                            let mut any_acc = 0u64;
                            let mut changed = false;
                            for (a, &rv) in acc.iter_mut().zip(&lines) {
                                let next = *a & rv;
                                changed |= next != *a;
                                *a = next;
                                any_acc |= next;
                            }
                            if any_acc == 0 {
                                return Ok(LinesMatch::Empty);
                            }
                            if changed {
                                if use_parent_pdom {
                                    child_pdom = pdom.as_ref().map(|p| bits::both(p, &printings));
                                    use_parent_pdom = false;
                                } else if let Some(cp) = child_pdom.as_mut() {
                                    bits::and(cp, &printings);
                                }
                            }
                        }
                        LinesMatch::Mixed(r) => {
                            let mut any_acc = 0u64;
                            let mut changed = false;
                            for (a, &rv) in acc.iter_mut().zip(r.iter()) {
                                let next = *a & rv;
                                changed |= next != *a;
                                *a = next;
                                any_acc |= next;
                            }
                            if any_acc == 0 {
                                return Ok(LinesMatch::Empty);
                            }
                            if changed {
                                use_parent_pdom = false;
                                child_pdom = None;
                            }
                        }
                    }
                }
                Ok(LinesMatch::Mixed(Cow::Owned(acc)))
            } else {
                // Disjunction: OR with want=true, or !(AND) with want=false (De Morgan).
                let mut out = vec![0u64; q.wl];
                let mut rem = ldom.to_vec();
                let mut any_rem = rem.iter().fold(0u64, |a, &b| a | b);
                let mut any_out = 0u64;
                let mut use_parent_pdom = true;
                let mut child_pdom: Option<Bits> = None;
                let mut idx = 0;
                while idx < kids.len() {
                    if any_rem == 0 {
                        break;
                    }
                    let active_pdom = if use_parent_pdom {
                        &mut *pdom
                    } else {
                        &mut child_pdom
                    };
                    let step = if !kids[idx].has_pair(leaves) {
                        let start = idx;
                        while idx < kids.len() && !kids[idx].has_pair(leaves) {
                            idx += 1;
                        }
                        eval_printing_kids(
                            q,
                            *and,
                            &kids[start..idx],
                            leaves,
                            &rem,
                            active_pdom,
                            group_want,
                        )?
                    } else {
                        let kid = &kids[idx];
                        idx += 1;
                        matching_lines_inner(q, kid, leaves, &rem, active_pdom, group_want)?
                    };
                    match step {
                        LinesMatch::Empty => continue,
                        LinesMatch::FromPrintings { lines, printings } => {
                            let mut changed = 0u64;
                            any_rem = 0;
                            for ((o, m), &rv) in out.iter_mut().zip(&mut rem).zip(&lines) {
                                let hit = *m & rv;
                                *o |= hit;
                                *m ^= hit;
                                changed |= hit;
                                any_rem |= *m;
                            }
                            any_out |= changed;
                            if changed != 0 {
                                if use_parent_pdom {
                                    if let Some(parent) = pdom.as_ref() {
                                        let mut next = parent.clone();
                                        bits::and_not(&mut next, &printings);
                                        child_pdom = Some(next);
                                    }
                                    use_parent_pdom = false;
                                } else if let Some(cp) = child_pdom.as_mut() {
                                    bits::and_not(cp, &printings);
                                }
                            }
                        }
                        LinesMatch::Mixed(r) => {
                            let mut changed = 0u64;
                            any_rem = 0;
                            for ((o, m), &rv) in out.iter_mut().zip(&mut rem).zip(r.iter()) {
                                let hit = *m & rv;
                                *o |= hit;
                                *m ^= hit;
                                changed |= hit;
                                any_rem |= *m;
                            }
                            any_out |= changed;
                            if changed != 0 {
                                use_parent_pdom = false;
                                child_pdom = None;
                            }
                        }
                    }
                }
                if any_out == 0 {
                    Ok(LinesMatch::Empty)
                } else {
                    Ok(LinesMatch::Mixed(Cow::Owned(out)))
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use serde_json::json;

    use super::*;
    use crate::query::{Clock, F, NUL, T, and3, or3};
    use crate::testing::{blank_sections, open};

    fn not3(v: u8) -> u8 {
        match v {
            T => F,
            F => T,
            _ => NUL,
        }
    }

    fn eval_truth(n: &Node, vals: &[u8]) -> u8 {
        let v = match n {
            Node::Leaf { index, .. } => vals[*index],
            Node::Group { and, kids, .. } => {
                let mut acc = if *and { T } else { F };
                for kid in kids {
                    let k = eval_truth(kid, vals);
                    acc = if *and { and3(acc, k) } else { or3(acc, k) };
                }
                acc
            }
        };
        let neg = match n {
            Node::Leaf { neg, .. } | Node::Group { neg, .. } => *neg,
        };
        if neg { not3(v) } else { v }
    }

    #[test]
    fn groups_follow_three_valued_logic() {
        let (card, stock) = blank_sections(1);
        let (_dir, loaded) = open(card, stock);
        let (card, stock) = (loaded.card_view(), loaded.stock());
        let clock = Clock::new(Duration::from_secs(60));
        let mut q = Q::new(&loaded, &card, &stock, &json!({ "today": 0 }), clock).unwrap();
        let trees = [
            json!({ "j": "and", "n": true, "c": [{ "l": 0 }, { "l": 1, "n": true }] }),
            json!({ "j": "or", "n": true, "c": [
                { "l": 0 },
                { "j": "and", "n": true, "c": [{ "l": 1 }, { "l": 2, "n": true }] },
            ] }),
            json!({ "j": "and", "c": [
                { "j": "or", "n": true, "c": [{ "l": 0, "n": true }, { "l": 1 }, { "l": 2 }] },
            ] }),
        ];
        for tree in trees.map(|tree| Node::read(&tree, 3).unwrap()) {
            for case in 0..27 {
                let vals = [1, 3, 9].map(|place| [F, T, NUL][case / place % 3]);
                let truth = eval_truth(&tree, &vals);
                let leaves = vals.map(|val| Leaf {
                    p: Op::Const(val),
                    q: None,
                });
                for (want, value) in [(true, T), (false, F)] {
                    q.memo.clear();
                    let found = matches(&mut q, &tree, &leaves, &[1], want).unwrap();
                    assert_eq!(found[0] & 1 == 1, truth == value, "{vals:?} {want}");
                }
            }
        }
    }

    #[test]
    fn matching_lines_matches_brute_force_on_mixed_copy_trees() {
        use crate::layout::{FINISH_ETCHED, FINISH_FOIL, FINISH_NONFOIL};
        use crate::query::{ones, ones_below, set};

        let n_printings = 24usize;
        let (mut card, mut stock) = blank_sections(n_printings);
        for i in 0..n_printings {
            card.p_year[i] = 2000 + (i % 6) as i32;
            card.p_edhrec[i] = if i % 4 == 0 { -1 } else { (i * 10) as i32 };
        }
        stock.shop_id = vec![1, 2, 3];
        stock.fill_empty(
            |name| name.starts_with("shop.") && !name.contains(".bytes"),
            3,
        );
        stock.shop_slug_off = vec![0; 4];
        stock.shop_name_off = vec![0; 4];
        stock.stock_langs_off = vec![0, 0];
        let finishes = [FINISH_NONFOIL, FINISH_FOIL, FINISH_ETCHED];
        for i in 0..n_printings {
            if i % 5 == 0 {
                continue;
            }
            for k in 0..4 {
                stock.stock_printing.push(i as u32);
                stock.stock_shop.push(((i + k) % 3) as u32);
                stock.stock_finish.push(finishes[(i + k) % 3]);
                stock.stock_lang.push(0);
                stock
                    .stock_price_cents
                    .push(((i * 17 + k * 50) % 500) as i64);
            }
        }
        let (_dir, loaded) = open(card, stock);
        let (c, s) = (loaded.card_view(), loaded.stock());
        let clock = Clock::new(Duration::from_secs(60));
        let mut q = Q::new(&loaded, &c, &s, &json!({ "today": 0 }), clock).unwrap();

        let leaves = vec![
            // 0: printing-only match subset
            Leaf {
                p: Op::read(
                    &q,
                    &json!({ "op": "num", "col": "year", "cmp": "=", "n": "2001" }),
                )
                .unwrap(),
                q: None,
            },
            // 1: printing-only match empty
            Leaf {
                p: Op::read(
                    &q,
                    &json!({ "op": "num", "col": "year", "cmp": "=", "n": "1990" }),
                )
                .unwrap(),
                q: None,
            },
            // 2: printing-only with NUL/F edge (edhrec)
            Leaf {
                p: Op::read(
                    &q,
                    &json!({ "op": "num", "col": "edhrec", "cmp": "<", "n": "100" }),
                )
                .unwrap(),
                q: None,
            },
            // 3: printing-only NUL
            Leaf {
                p: Op::Const(NUL),
                q: None,
            },
            // 4: pair finish foil
            Leaf {
                p: Op::Const(T),
                q: Some(Op::read(&q, &json!({ "op": "pFinish", "bit": 2 })).unwrap()),
            },
            // 5: pair finish etched
            Leaf {
                p: Op::Const(T),
                q: Some(Op::read(&q, &json!({ "op": "pFinish", "bit": 4 })).unwrap()),
            },
            // 6: pair shop price < 2.00
            Leaf {
                p: Op::Const(T),
                q: Some(
                    Op::read(&q, &json!({ "op": "pShopPrice", "cmp": "<", "n": "2" })).unwrap(),
                ),
            },
        ];

        // Compute exact 3-valued truth table of each leaf per listing.
        let n_lines = loaded.lines;
        let all_p = q.all();
        let all_l = ones_below(n_lines);
        let mut leaf_val = vec![vec![NUL; n_lines]; leaves.len()];
        for (idx, leaf) in leaves.iter().enumerate() {
            match &leaf.q {
                Some(pair) => {
                    let t = eval_pair_op(&mut q, pair, &all_l, true).unwrap();
                    let f = eval_pair_op(&mut q, pair, &all_l, false).unwrap();
                    for l in 0..n_lines {
                        leaf_val[idx][l] = if (t[l / 64] >> (l % 64)) & 1 == 1 {
                            T
                        } else if (f[l / 64] >> (l % 64)) & 1 == 1 {
                            F
                        } else {
                            NUL
                        };
                    }
                }
                None => {
                    let t = eval_op(&mut q, &leaf.p, &all_p, true).unwrap();
                    let f = eval_op(&mut q, &leaf.p, &all_p, false).unwrap();
                    for l in 0..n_lines {
                        let p = s.stock_printing[l] as usize;
                        leaf_val[idx][l] = if (t[p / 64] >> (p % 64)) & 1 == 1 {
                            T
                        } else if (f[p / 64] >> (p % 64)) & 1 == 1 {
                            F
                        } else {
                            NUL
                        };
                    }
                }
            }
        }

        let trees = [
            // Printing-only OR AND pair
            json!({ "j": "and", "c": [
                { "j": "or", "c": [{ "l": 1 }, { "l": 0 }, { "l": 2 }] },
                { "l": 4 }
            ]}),
            // Flat mixed OR with consecutive printing-only leaves + pair
            json!({ "j": "or", "c": [{ "l": 1 }, { "l": 0 }, { "l": 2 }, { "l": 5 }, { "l": 3 }] }),
            // Flat mixed AND with pair before and after printing-only leaves
            json!({ "j": "and", "c": [{ "l": 6 }, { "l": 0 }, { "l": 2 }, { "l": 4 }] }),
            // Negated mixed group (De Morgan)
            json!({ "j": "and", "n": true, "c": [
                { "l": 0 },
                { "l": 4, "n": true },
                { "j": "or", "n": true, "c": [{ "l": 1 }, { "l": 5 }, { "l": 3 }] }
            ]}),
            // All-empty printing leaves + pair
            json!({ "j": "or", "c": [{ "l": 1 }, { "l": 1 }, { "l": 5 }] }),
        ];

        let mut subset_l = q.line_zeros();
        for l in (0..n_lines).filter(|l| l % 3 != 1) {
            set(&mut subset_l, l);
        }
        let empty_l = q.line_zeros();

        for tree_json in trees {
            let tree = Node::read(&tree_json, leaves.len()).unwrap();
            for ldom in [&all_l, &subset_l, &empty_l] {
                for (want, target) in [(true, T), (false, F)] {
                    q.memo = vec![None; leaves.len()];
                    let got = matching_lines(&mut q, &tree, &leaves, ldom, want).unwrap();
                    let got: Vec<usize> = ones(&bits::both(&got, ldom)).collect();
                    let want_lines: Vec<usize> = ones(ldom)
                        .filter(|&l| {
                            let vals: Vec<u8> = (0..leaves.len()).map(|k| leaf_val[k][l]).collect();
                            eval_truth(&tree, &vals) == target
                        })
                        .collect();
                    assert_eq!(got, want_lines, "tree={tree_json} want={want}");
                }
            }
        }
    }
}
