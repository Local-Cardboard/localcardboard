//! Kani proofs of stepping to the ends of a run in `runs.rs`. Run one with
//! `cargo kani --lib -Z stubbing --harness <name>`.
//!
//! They run the real `Runs::start`, `Runs::end` and `first_in` on every split of 129 to
//! 192 rows into runs, as `Runs::new` writes one. Kani checks that no step leaves the
//! bitset.

use super::*;
use crate::query::{first_in, get};

const WORDS: usize = 3;

fn any_runs() -> (Runs, usize) {
    let n: usize = kani::any();
    kani::assume(n > 64 * (WORDS - 1) && n <= 64 * WORDS);
    let mut last: [u64; WORDS] = kani::any();
    let tail = !0 >> (64 * WORDS - n);
    last[WORDS - 1] &= tail;
    kani::assume(get(&last, n - 1));
    let mut first = [0; WORDS];
    let mut carry = 1;
    for w in 0..WORDS {
        first[w] = last[w] << 1 | carry;
        carry = last[w] >> 63;
    }
    first[WORDS - 1] &= tail;
    let runs = Runs {
        first: first.to_vec(),
        last: last.to_vec(),
        open: Vec::new(),
    };
    (runs, n)
}

/// The nearest first row at or before a row, and the nearest last row at or after it.
#[kani::proof]
#[kani::unwind(5)]
fn stepping_to_a_runs_ends_stays_in_the_bitset() {
    let (runs, n) = any_runs();
    let row: usize = kani::any();
    kani::assume(row < n);
    let (start, end) = (runs.start(row), runs.end(row));
    assert!(start <= row && row <= end && end < n);
    assert!(get(&runs.first, start) && get(&runs.last, end));
    let between: usize = kani::any();
    kani::assume(start < between && between <= end);
    assert!(!get(&runs.first, between) && !get(&runs.last, between - 1));
}

#[kani::proof]
#[kani::unwind(5)]
fn the_first_row_held_in_a_range_is_found_in_the_bitset() {
    let rows: [u64; WORDS] = kani::any();
    let (from, to): (usize, usize) = (kani::any(), kani::any());
    kani::assume(from <= to && to <= 64 * WORDS);
    let found = first_in(&rows, from..to);
    let at: usize = kani::any();
    kani::assume(from <= at && at < to && get(&rows, at));
    assert!(found.is_some_and(|first| from <= first && first <= at && get(&rows, first)));
}

/// `Runs::new` writes a split in the form that the proofs here and in `bits/proofs.rs`
/// take: a bit at each run's first row and one at its last. Two runs of up to 128 rows,
/// wherever they end.
#[kani::proof]
#[kani::unwind(4)]
fn a_new_split_marks_both_ends_of_each_run() {
    let ends: [usize; 2] = kani::any();
    kani::assume(0 < ends[0] && ends[0] < ends[1]);
    kani::assume(ends[1] > 64 && ends[1] <= 128);
    let runs = Runs::new(ends.into_iter(), 128);
    let row: usize = kani::any();
    kani::assume(row < ends[1]);
    assert_eq!(get(&runs.first, row), row == 0 || row == ends[0]);
    assert_eq!(
        get(&runs.last, row),
        row + 1 == ends[0] || row + 1 == ends[1]
    );
}
