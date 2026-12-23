//! Kani proofs of the suggester's edit distances (distance.rs), for every pair of words of
//! a-z and 0-9 of the lengths each harness names and every budget. Kani checks overflow
//! and row bounds too. Longer words rest on the induction in
//! .agents/skills/verify-invariants/smt/suggest.py.

use super::*;

fn letters<const N: usize>() -> [u8; N] {
    let letters: [u8; N] = kani::any();
    for letter in letters {
        kani::assume(letter.is_ascii_lowercase() || letter.is_ascii_digit());
    }
    letters
}

fn bounded(cost: u32, most: u32) -> u32 {
    if cost <= most { cost } else { NOT_WITHIN }
}

// ROW stands for the 24 and 64 the daemon uses. Rows only need more places than b letters.
fn bands_match_the_table<const M: usize, const N: usize, const ROW: usize>() {
    let (a, b) = (letters::<M>(), letters::<N>());
    let most = kani::any();
    let whole = whole_table(&a, &b);
    let full = bounded(whole.full, most);
    assert_eq!(full_within_band::<ROW>(&a, &b, most), full);
    let got = bounded_within_band::<ROW>(&a, &b, most);
    assert_eq!(got.full, full);
    assert_eq!(got.prefix, bounded(whole.prefix, most));
    assert!(got.prefix == NOT_WITHIN || got.prefix_end == whole.prefix_end);
}

#[kani::proof]
#[kani::unwind(6)]
fn bands_match_the_table_for_3_and_3_letters() {
    bands_match_the_table::<3, 3, 4>();
}

#[kani::proof]
#[kani::unwind(6)]
fn bands_match_the_table_for_4_and_2_letters() {
    bands_match_the_table::<4, 2, 3>();
}

#[kani::proof]
#[kani::unwind(6)]
fn bands_match_the_table_for_2_and_4_letters() {
    bands_match_the_table::<2, 4, 5>();
}

// Whether a letter is missing from the other text and wasn't counted earlier.
fn missing(from: &[u8], to: &[u8]) -> u32 {
    let mut count = 0;
    for (i, letter) in from.iter().enumerate() {
        if !to.contains(letter) && !from[..i].contains(letter) {
            count += 1;
        }
    }
    count
}

#[kani::proof]
#[kani::unwind(5)]
fn missing_letters_cost_at_least_40_each() {
    let (a, b) = (letters::<3>(), letters::<3>());
    let whole = whole_table(&a, &b);
    let (typed, named) = (missing(&a, &b), missing(&b, &a));
    assert!(whole.prefix >= 40 * typed);
    assert!(whole.full >= 40 * typed.max(named));
}

#[kani::proof]
fn swaps_cost_the_same_both_ways() {
    let (a, b): (usize, usize) = (kani::any(), kani::any());
    kani::assume(a < LETTERS && b < LETTERS);
    let cost = SWAP_COST[a][b];
    assert_eq!(cost, SWAP_COST[b][a]);
    assert!(matches!(cost, 0 | 40 | 55 | 60 | 100));
    assert_eq!(cost == 0, a == b && a < LETTERS - 1);
}
