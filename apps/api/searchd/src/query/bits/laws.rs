//! Kani proves the plain build of the kernels (`proofs.rs`) but can't run `pext` and
//! `pdep`, so this compares them with the plain ones on the CPU, and runs every kernel on
//! the build the CPU picks.

use super::*;
use crate::laws::{cases, full, random};
use crate::query::runs::Runs;
use crate::query::{first_in, get, ones_below, set};

/// `gather` and `scatter` as `pext` and `pdep` do them, on every mask and value of eleven
/// neighbouring bits, and on random words.
#[test]
#[cfg(target_arch = "x86_64")]
fn the_processors_own_bit_moves_match_the_plain_ones() {
    if !wide() {
        return;
    }
    let same = |x: u64, mask: u64| {
        assert_eq!(
            Any::gather(x, mask),
            Wide::gather(x, mask),
            "{x:x} {mask:x}"
        );
        assert_eq!(
            Any::scatter(x, mask),
            Wide::scatter(x, mask),
            "{x:x} {mask:x}"
        );
    };
    for shift in [0, 27, 53] {
        for case in cases(1 << 22, 100_000) {
            let (x, mask) = ((case & 0x7ff) as u64, (case >> 11) as u64);
            same(x << shift, mask << shift);
            same(x, mask << shift);
        }
    }
    let mut next = random(71);
    for _ in 0..if full() { 100_000_000 } else { 100_000 } {
        let (x, mask, sparse) = (next(), next(), next());
        same(x, mask);
        same(x, mask & sparse);
        same(x, mask | sparse);
    }
}

/// Every kernel on `rows`, for rows split into runs at `ends`, against a walk over the rows.
fn check_runs(rows: &[u64], ends: &[usize]) {
    let (n, words) = (ends[ends.len() - 1], rows.len());
    let blank = || vec![0; words];
    let (mut first, mut last) = (blank(), blank());
    let (mut firsts, mut touched, mut filled) = (blank(), blank(), blank());
    let runs = Runs::new(ends.iter().copied(), n);
    let mut start = 0;
    for (k, &end) in ends.iter().enumerate() {
        set(&mut first, start);
        set(&mut last, end - 1);
        for row in start..end {
            assert_eq!((runs.start(row), runs.end(row)), (start, end - 1));
        }
        let held = (start..end).find(|&row| get(rows, row));
        assert_eq!(first_in(rows, start..end), held);
        if let Some(row) = held {
            set(&mut firsts, row);
            set(&mut touched, k);
            (start..end).for_each(|row| set(&mut filled, row));
        }
        start = end;
    }
    let held = count(&firsts);
    assert_eq!(runs.count(rows), held, "{rows:x?} {ends:?}");
    assert_eq!(runs.spread(rows), filled, "{rows:x?} {ends:?}");
    assert_eq!(runs.firsts(rows), (firsts, held), "{rows:x?} {ends:?}");
    let packed = pack_runs(rows, &first, &last);
    assert_eq!(packed[..words], touched[..], "{rows:x?} {ends:?}");
    let mut found = fill_runs(&packed, &first, &last);
    // Bits past the last row mean nothing.
    and(&mut found, &ones_below(n));
    assert_eq!(found, filled, "{rows:x?} {ends:?}");
    // Every split is a mask too, for bits packed and put back.
    let packed = pack(rows, &last);
    assert_eq!(unpack(&packed, &last), both(rows, &last));
}

/// Rows 59 to 68 lie either side of where two words meet: each split of them into runs,
/// with each set of them held. The rows before and after are runs of their own.
#[test]
fn every_kernel_reads_runs_that_cross_a_word() {
    const FROM: usize = 59;
    const ROWS: usize = 10;
    for case in cases(1 << (2 * ROWS), 10_000) {
        let (split, held) = (case >> ROWS, case & ((1 << ROWS) - 1));
        let inside = (1..=ROWS).filter(|at| split >> (at - 1) & 1 == 1);
        let ends: Vec<usize> = [FROM]
            .into_iter()
            .chain(inside.map(|at| FROM + at))
            .chain([130])
            .collect();
        let mut rows = vec![0; 3];
        (0..ROWS)
            .filter(|at| held >> at & 1 == 1)
            .for_each(|at| set(&mut rows, FROM + at));
        check_runs(&rows, &ends);
    }
}

/// Runs over many whole words, as a basic land's hundreds of printings are.
#[test]
fn every_kernel_reads_runs_of_many_words() {
    let mut next = random(4242);
    let mut far = 0;
    for _ in 0..if full() { 200_000 } else { 1_000 } {
        let n = 1 + (next() % 1400) as usize;
        let most = [2, 40, 200, 700, 1400][(next() % 5) as usize];
        let mut ends = vec![(1 + next() % most).min(n as u64) as usize];
        while ends[ends.len() - 1] < n {
            ends.push((ends[ends.len() - 1] + 1 + (next() % most) as usize).min(n));
        }
        let kind = next() % 5;
        let mut rows: Vec<u64> = (0..n.div_ceil(64))
            .map(|_| match kind {
                0 => 0,
                1 => !0,
                2 => next() & next(),
                3 => next() & next() & next() & next() & next() & next(),
                _ => u64::from(next().is_multiple_of(9)) << (next() % 64),
            })
            .collect();
        and(&mut rows, &ones_below(n));
        check_runs(&rows, &ends);
        let mut start = 0;
        for end in ends {
            far += usize::from(first_in(&rows, start..end).is_some_and(|row| row >= start + 192));
            start = end;
        }
    }
    // A row found three words into its run is behind two whole words that hold nothing.
    assert!(far > 10, "{far}");
}
