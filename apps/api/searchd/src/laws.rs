//! Runs the search code on every value of small domains, against the plainest way to say
//! what each part should answer. A normal run takes a spread of the larger domains.
//! `LCB_PROOFS=full cargo test --release laws` takes all of them.

use std::borrow::Cow;
use std::time::Duration;

use serde_json::json;

use crate::loaded::LoadedSnapshot;
use crate::query::eval::eval_op;
use crate::query::ops::Op;
use crate::query::{Bits, Clock, Q, bits, ones_below, set};

mod answers;
mod order;
mod prices;
mod text;
mod trees;

pub fn full() -> bool {
    std::env::var("LCB_PROOFS").as_deref() == Ok("full")
}

/// The numbers below `total`, or about `most` of them unless the run asks for all. The step
/// shares no factor with the small bases that cases are written in.
pub fn cases(total: usize, most: usize) -> impl Iterator<Item = usize> {
    let mut step = if full() { 1 } else { total.div_ceil(most) };
    while step > 1 && [2, 3, 5, 7].iter().any(|k| step.is_multiple_of(*k)) {
        step += 1;
    }
    (0..total).step_by(step)
}

/// The digits of `number` in base `base`, lowest first.
fn digits<const N: usize>(mut number: usize, base: usize) -> [usize; N] {
    std::array::from_fn(|_| {
        let digit = number % base;
        number /= base;
        digit
    })
}

/// Every character. A normal run takes those up to U+3000 and a spread of the rest.
fn characters() -> impl Iterator<Item = char> {
    ('\0'..=char::MAX).filter(|&c| full() || c <= '\u{3000}' || u32::from(c).is_multiple_of(101))
}

/// Every list of up to `most` items of `items`, joined.
pub fn joined(items: &[&str], most: usize) -> Vec<String> {
    let mut all = vec![String::new()];
    let mut from = 0;
    for _ in 0..most {
        let to = all.len();
        for at in from..to {
            for item in items {
                all.push(format!("{}{item}", all[at]));
            }
        }
        from = to;
    }
    all
}

/// A repeatable stream of random numbers.
pub fn random(mut seed: u64) -> impl FnMut() -> u64 {
    move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    }
}

fn rows_where(n: usize, holds: impl Fn(usize) -> bool) -> Bits {
    let mut rows = vec![0; n.div_ceil(64)];
    (0..n).filter(|&i| holds(i)).for_each(|i| set(&mut rows, i));
    rows
}

/// Asks with `ask` over a snapshot.
fn asking<R>(loaded: &LoadedSnapshot, ask: impl FnOnce(&mut Q) -> R) -> R {
    let (card, stock) = (loaded.card_view(), loaded.stock());
    let clock = Clock::new(Duration::from_secs(3600));
    ask(&mut Q::new(loaded, &card, &stock, &json!({ "today": 0 }), clock).unwrap())
}

/// Checks both answers to an op on every printing and on three random sets of them, against
/// the three-valued answer `value` gives each. An answer that borrows the snapshot's own
/// rows is remembered for any set of printings, so it must be right for every one. Gives how
/// many did.
fn check(q: &mut Q, op: &Op, next: &mut impl FnMut() -> u64, value: impl Fn(usize) -> u8) -> usize {
    let every = ones_below(q.n);
    let mut some = || (every.iter()).map(|word| word & next()).collect::<Bits>();
    let sets = [every.clone(), some(), some(), some()];
    let mut borrowed = 0;
    for want in [true, false] {
        let target = if want {
            crate::query::T
        } else {
            crate::query::F
        };
        let right = rows_where(q.n, |i| value(i) == target);
        for dom in &sets {
            let found = eval_op(q, op, dom, want).unwrap();
            assert_eq!(bits::both(&found, dom), bits::both(&right, dom));
            if let Cow::Borrowed(rows) = found {
                assert_eq!(bits::both(rows, &every), right);
                borrowed += 1;
            }
        }
    }
    borrowed
}
