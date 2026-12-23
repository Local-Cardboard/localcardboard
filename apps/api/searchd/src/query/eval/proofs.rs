//! A Kani proof of a column's comparison with a number in `eval.rs`. Run it with
//! `cargo kani --lib -Z stubbing --harness comparing_holds_exactly_the_values_that_pass`.
//!
//! It runs the real `comparing` over one row of any `i64`. The number is stood for by the
//! first value that equals it and the first above it, which `turns` finds: see `laws.rs`.

use super::*;

/// How a value compares with a number that `equal..greater` equal.
fn order(equal: i64, greater: i64, v: i64) -> Ordering {
    if v < equal {
        Ordering::Less
    } else if v < greater {
        Ordering::Equal
    } else {
        Ordering::Greater
    }
}

/// Any value but `i64::MAX`, which no column holds, passes exactly when it compares so.
#[kani::proof]
#[kani::stub(bits::wide, plain)]
#[kani::unwind(3)]
fn comparing_holds_exactly_the_values_that_pass() {
    let (least, equal, greater, v): (i64, i64, i64, i64) =
        (kani::any(), kani::any(), kani::any(), kani::any());
    kani::assume(least <= equal && equal <= greater && v < i64::MAX);
    let known: bool = kani::any();
    let turns = known.then_some((equal, greater));
    let within = |from: i64, to: i64| vec![u64::from(v >= from && v < to)];
    let found = |cmp| comparing(cmp, least, turns, within)[0] == 1;
    let by = order(equal, greater, v);
    // A value below `least` stands for none.
    let there = known && v >= least;
    assert_eq!(found(Cmp::Eq), there && by.is_eq());
    assert_eq!(found(Cmp::Ne), there && by.is_ne());
    assert_eq!(found(Cmp::Lt), there && by.is_lt());
    assert_eq!(found(Cmp::Le), there && by.is_le());
    assert_eq!(found(Cmp::Gt), there && by.is_gt());
    assert_eq!(found(Cmp::Ge), there && by.is_ge());
}

fn plain() -> bool {
    false
}
