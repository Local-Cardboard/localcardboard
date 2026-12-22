use std::borrow::Cow;
use std::rc::Rc;

use serde_json::Value;

use super::eval::{eval_op, eval_pair_op};
use super::ops::Op;
use super::{Bits, LeafMemo, Q, Res, Tri, fail, flag, get, need_arr, need_str, number, ones, set};

pub struct Leaf<'a> {
    pub p: Op<'a>,
    pub q: Option<Op<'a>>,
}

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
        let mut acc = vec![0u64; words];
        let mut any = 0u64;
        for w in 0..words {
            let v = dom[w] & first[w];
            acc[w] = v;
            any |= v;
        }
        for kid in &kids[1..] {
            if any == 0 {
                break;
            }
            let r = part(kid, &acc, want)?;
            any = 0;
            for w in 0..words {
                acc[w] &= r[w];
                any |= acc[w];
            }
        }
        Ok(Cow::Owned(acc))
    } else {
        // Disjunction: OR with want=true, or !(AND) with want=false (De Morgan).
        let mut out = vec![0u64; words];
        let mut rem = dom.to_vec();
        let mut any = rem.iter().fold(0u64, |a, &b| a | b);
        for kid in kids {
            if any == 0 {
                break;
            }
            let r = part(kid, &rem, want)?;
            any = 0;
            for w in 0..words {
                let hit = rem[w] & r[w];
                out[w] |= hit;
                rem[w] &= !hit;
                any |= rem[w];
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

fn lines_to_printings(q: &Q, ldom: &[u64]) -> Bits {
    let s = q.s;
    let mut pdom = q.zeros();
    for l in ones(ldom) {
        set(&mut pdom, s.stock_printing[l] as usize);
    }
    pdom
}

fn printings_to_lines(q: &Q, ldom: &[u64], pbits: &[u64]) -> Bits {
    let s = q.s;
    let mut out = q.line_zeros();
    for l in ones(ldom) {
        if get(pbits, s.stock_printing[l] as usize) {
            set(&mut out, l);
        }
    }
    out
}

/// Evaluates `n` on stock-line (pair) leaves for polarity `want` (`true` = T, `false` = F).
/// Bits outside `ldom` may be anything; callers mask with `ldom`.
pub fn matching_lines<'a>(
    q: &mut Q<'a>,
    n: &Node,
    leaves: &[Leaf<'_>],
    ldom: &[u64],
    want: bool,
) -> Res<Cow<'a, [u64]>> {
    match n {
        Node::Leaf { index: leaf, neg } => {
            let pol = want ^ *neg;
            match &leaves[*leaf].q {
                Some(pair) => eval_pair_op(q, pair, ldom, pol),
                None => {
                    let pdom = lines_to_printings(q, ldom);
                    let pr = leaf_matches(q, *leaf, &leaves[*leaf].p, &pdom, pol)?;
                    Ok(Cow::Owned(printings_to_lines(q, ldom, &pr)))
                }
            }
        }
        Node::Group { and, neg, kids } => {
            group_matches(q.wl, *and, kids, ldom, want ^ *neg, |kid, domain, pol| {
                matching_lines(q, kid, leaves, domain, pol)
            })
        }
    }
}

// Temporary compatibility shims until search.rs switches directly to matches / matching_lines / leaf_matches.
pub fn leaf_tri(q: &mut Q<'_>, leaf: usize, op: &Op<'_>, dom: &Rc<Bits>) -> Res<Tri> {
    let t = leaf_matches(q, leaf, op, dom, true)?;
    Ok(Tri::new(t.into_owned(), Vec::new()))
}

pub fn eval_part(q: &mut Q<'_>, n: &Node, leaves: &[Leaf<'_>], dom: &Rc<Bits>) -> Res<Tri> {
    let t = matches(q, n, leaves, dom, true)?;
    Ok(Tri::new(t.into_owned(), Vec::new()))
}

pub fn eval_pair(q: &mut Q<'_>, n: &Node, leaves: &[Leaf<'_>], ldom: &Rc<Bits>) -> Res<Tri> {
    let t = matching_lines(q, n, leaves, ldom, true)?;
    Ok(Tri::new(t.into_owned(), Vec::new()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::{F, NUL, T, and3, or3};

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

    fn eval_demorgan(n: &Node, vals: &[u8], want: bool) -> bool {
        match n {
            Node::Leaf { index, neg } => {
                let target = if want ^ *neg { T } else { F };
                vals[*index] == target
            }
            Node::Group { and, neg, kids } => {
                let eff = want ^ *neg;
                if *and == eff {
                    kids.iter().all(|k| eval_demorgan(k, vals, eff))
                } else {
                    kids.iter().any(|k| eval_demorgan(k, vals, eff))
                }
            }
        }
    }

    #[test]
    fn demorgan_matches_kleene_three_valued_logic() {
        let trees = [
            Node::Group {
                and: true,
                neg: true,
                kids: vec![
                    Node::Leaf {
                        index: 0,
                        neg: false,
                    },
                    Node::Leaf {
                        index: 1,
                        neg: true,
                    },
                ],
            },
            Node::Group {
                and: false,
                neg: true,
                kids: vec![
                    Node::Leaf {
                        index: 0,
                        neg: false,
                    },
                    Node::Group {
                        and: true,
                        neg: true,
                        kids: vec![
                            Node::Leaf {
                                index: 1,
                                neg: false,
                            },
                            Node::Leaf {
                                index: 2,
                                neg: true,
                            },
                        ],
                    },
                ],
            },
            Node::Group {
                and: true,
                neg: false,
                kids: vec![Node::Group {
                    and: false,
                    neg: true,
                    kids: vec![
                        Node::Leaf {
                            index: 0,
                            neg: true,
                        },
                        Node::Leaf {
                            index: 1,
                            neg: false,
                        },
                        Node::Leaf {
                            index: 2,
                            neg: false,
                        },
                    ],
                }],
            },
        ];
        for tree in &trees {
            for a in [F, T, NUL] {
                for b in [F, T, NUL] {
                    for c in [F, T, NUL] {
                        let vals = [a, b, c];
                        let truth = eval_truth(tree, &vals);
                        assert_eq!(eval_demorgan(tree, &vals, true), truth == T);
                        assert_eq!(eval_demorgan(tree, &vals, false), truth == F);
                    }
                }
            }
        }
    }
}
