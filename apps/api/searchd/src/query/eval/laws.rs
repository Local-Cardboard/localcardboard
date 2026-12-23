//! `turns` against the plain answer. `.agents/skills/verify-invariants/smt/daemon-query.py`
//! proves its steps for every `i64`, and this ties that proof to the real code.

use super::*;
use crate::laws::{cases, random};

fn check(least: i64, equal: i64, greater: i64) {
    let order = |v: i64| {
        Some(if v < equal {
            Ordering::Less
        } else if v < greater {
            Ordering::Equal
        } else {
            Ordering::Greater
        })
    };
    let right = (equal.max(least), greater.max(least));
    assert_eq!(
        turns(least, order),
        Some(right),
        "{least} {equal} {greater}"
    );
}

/// Every pair of edges over a short range, then edges beside every power of two and random
/// ones over the ranges that searches use: prices from 0, and dates and years from the
/// least `i64`.
#[test]
fn turns_finds_an_edge_wherever_it_is() {
    for case in cases(1 << 22, 40_000) {
        let (equal, greater) = ((case >> 11) as i64, (case & 2047) as i64);
        if equal <= greater {
            check(
                i64::MAX - 2000,
                i64::MAX - equal.max(greater),
                i64::MAX - equal.min(greater),
            );
        }
    }
    let powers = (0..63).flat_map(|n| [-1, 0, 1].map(|by| (1i64 << n) + by));
    let edges: Vec<i64> = powers
        .flat_map(|v| [v, -v])
        .chain([i64::MIN, i64::MAX])
        .collect();
    let mut next = random(73);
    for least in [0, i64::MIN] {
        for &a in &edges {
            for b in [a, a.saturating_add(1), next() as i64, next() as i64 >> 32] {
                check(least, a.min(b), a.max(b));
            }
        }
    }
    assert_eq!(turns(0, |_| None), None);
}
