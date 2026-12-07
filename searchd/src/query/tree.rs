//! The search's tree of "and" and "or" groups over leaves, worked out as engine.ts's
//! evalGroup does: an "and" works each part out only where the parts before found no
//! false, an "or" only where they found no true. The client sends the parts cheap first.

use std::rc::Rc;

use serde_json::Value;

use super::eval::{eval_op, eval_pair_op};
use super::ops::Op;
use super::{Bits, Q, Res, Tri, fail, flag, get, need_arr, need_str, number, ones, set};

/// A leaf: its printing side, and the pair side of a copy word.
pub struct Leaf<'a> {
    pub p: Op<'a>,
    pub q: Option<Op<'a>>,
}

pub struct Node {
    /// None for a group.
    pub leaf: Option<usize>,
    pub neg: bool,
    pub and: bool,
    pub kids: Vec<Node>,
}

impl Node {
    /// `{"l": leaf, "n": negated}` or `{"j": "and" | "or", "n": negated, "c": [nodes]}`.
    pub fn read(j: &Value, leaves: usize) -> Res<Node> {
        let neg = flag(j, "n");
        if let Some(l) = j.get("l") {
            let l = number(Some(l))?;
            if !(0.0..leaves as f64).contains(&l) {
                return fail("leaf out of range");
            }
            return Ok(Node {
                leaf: Some(l as usize),
                neg,
                and: false,
                kids: Vec::new(),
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
        Ok(Node {
            leaf: None,
            neg,
            and,
            kids,
        })
    }
}

fn subset_of(a: &[u64], b: &[u64]) -> bool {
    a.iter().zip(b).all(|(a, b)| a & !b == 0)
}

/// A leaf's answer over `dom`, from the memo when an earlier domain covered it.
pub fn leaf_tri(q: &mut Q, leaf: usize, op: &Op, dom: &Rc<Bits>) -> Res<Tri> {
    if let Some(Some((known, tri))) = q.memo.get(leaf)
        && subset_of(dom, known)
    {
        return Ok(tri.clone());
    }
    let tri = eval_op(q, op, dom)?;
    if q.memo.len() <= leaf {
        q.memo.resize(leaf + 1, None);
    }
    q.memo[leaf] = Some((dom.clone(), tri.clone()));
    Ok(tri)
}

pub fn eval_part(q: &mut Q, n: &Node, leaves: &[Leaf], dom: &Rc<Bits>) -> Res<Tri> {
    let r = match n.leaf {
        Some(leaf) => leaf_tri(q, leaf, &leaves[leaf].p, dom)?,
        None => {
            let (t, f) = group(q.w, n, dom, |kid, domain| eval_part(q, kid, leaves, domain))?;
            Tri::new(t, f)
        }
    };
    Ok(if n.neg { r.negated() } else { r })
}

/// An "and" or "or" over `start`, each part worked out over what the parts before left
/// open.
fn group(
    words: usize,
    g: &Node,
    start: &Rc<Bits>,
    mut part: impl FnMut(&Node, &Rc<Bits>) -> Res<Tri>,
) -> Res<(Bits, Bits)> {
    let mut domain = start.clone();
    let (mut out_t, mut out_f) = (vec![0u64; words], vec![0u64; words]);
    if g.and {
        out_t.copy_from_slice(start);
    } else {
        out_f.copy_from_slice(start);
    }
    for kid in &g.kids {
        let r = part(kid, &domain)?;
        let mut next = vec![0u64; words];
        let mut any = 0;
        for w in 0..words {
            let (d, rt, rf) = (domain[w], r.t[w] & domain[w], r.f[w] & domain[w]);
            if g.and {
                out_t[w] = (out_t[w] & !d) | (out_t[w] & rt);
                out_f[w] |= rf;
                next[w] = d & !rf;
            } else {
                out_f[w] = (out_f[w] & !d) | (out_f[w] & rf);
                out_t[w] |= rt;
                next[w] = d & !rt;
            }
            any |= next[w];
        }
        domain = Rc::new(next);
        if any == 0 {
            break;
        }
    }
    Ok((out_t, out_f))
}

/// The pair side: copy words over stock lines, other terms through their printing. Exact
/// on the lines of `ldom` (only in-area lines of allowed printings are asked about); an
/// "and" or "or" narrows the lines as `group` narrows printings.
pub fn eval_pair(q: &mut Q, n: &Node, leaves: &[Leaf], ldom: &Rc<Bits>) -> Res<Tri> {
    let s = q.s;
    let r = match n.leaf {
        Some(leaf) => match &leaves[leaf].q {
            Some(pair) => eval_pair_op(q, pair, ldom)?,
            None => {
                let mut pdom = q.zeros();
                for l in ones(ldom) {
                    set(&mut pdom, s.stock_printing[l] as usize);
                }
                let pr = leaf_tri(q, leaf, &leaves[leaf].p, &Rc::new(pdom))?;
                let (mut t, mut f) = (q.line_zeros(), q.line_zeros());
                for l in ones(ldom) {
                    let i = s.stock_printing[l] as usize;
                    if get(&pr.t, i) {
                        set(&mut t, l);
                    } else if get(&pr.f, i) {
                        set(&mut f, l);
                    }
                }
                Tri::new(t, f)
            }
        },
        None => {
            let (t, f) = group(q.wl, n, ldom, |kid, domain| {
                eval_pair(q, kid, leaves, domain)
            })?;
            Tri::new(t, f)
        }
    };
    Ok(if n.neg { r.negated() } else { r })
}
