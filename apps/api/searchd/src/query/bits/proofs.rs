//! Kani proofs of the bit kernels and the runs built on them. Run one with
//! `cargo kani --lib -Z stubbing --harness <name>`.
//!
//! They cover the plain build of `bits.rs`: `Any::gather` and `Any::scatter` on every word
//! and mask, `Packed::push`, `from`, and the run kernels. Kani can't run `pext` and
//! `pdep`, so `laws.rs` compares the wide build with this one on the CPU.

use super::*;

/// Stands for `wide` on a CPU without AVX2 and BMI2.
fn plain() -> bool {
    false
}

fn get(bits: &[u64], at: usize) -> bool {
    bits[at / 64] >> (at % 64) & 1 != 0
}

/// How many of the first `at` bits are set.
fn set_before(bits: &[u64], at: usize) -> u32 {
    let mut count = 0;
    for (w, word) in bits.iter().enumerate() {
        if w < at / 64 {
            count += word.count_ones();
        } else if w == at / 64 {
            count += (word & ((1 << (at % 64)) - 1)).count_ones();
        }
    }
    count
}

/// Whether any bit from `from` up to, but not including, `to` is set.
fn any_between(bits: &[u64], from: usize, to: usize) -> bool {
    set_before(bits, to) > set_before(bits, from)
}

/// Any way to split 0..n into runs, as `Runs::new` writes it, and n. The rows fill the last
/// of `W` words in part or whole.
fn any_runs<const W: usize>() -> ([u64; W], [u64; W], usize) {
    let n: usize = kani::any();
    kani::assume(n > 64 * (W - 1) && n <= 64 * W);
    let mut last: [u64; W] = kani::any();
    let tail = !0 >> (64 * W - n);
    last[W - 1] &= tail;
    kani::assume(get(&last, n - 1));
    let mut first = [0; W];
    let mut carry = 1;
    for w in 0..W {
        first[w] = last[w] << 1 | carry;
        carry = last[w] >> 63;
    }
    first[W - 1] &= tail;
    (first, last, n)
}

/// Any run of `runs`, by its first and last rows.
fn any_run<const W: usize>(first: &[u64; W], last: &[u64; W], n: usize) -> (usize, usize) {
    let (start, end): (usize, usize) = (kani::any(), kani::any());
    kani::assume(start <= end && end < n);
    kani::assume(get(first, start) && get(last, end) && !any_between(last, start, end));
    (start, end)
}

fn any_rows<const W: usize>(n: usize) -> [u64; W] {
    let mut rows: [u64; W] = kani::any();
    rows[W - 1] &= !0 >> (64 * W - n);
    rows
}

#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(66)]
fn gather_packs_the_bits_under_the_mask() {
    let (x, mask): (u64, u64) = (kani::any(), kani::any());
    let packed = Any::gather(x, mask);
    let at: u32 = kani::any();
    kani::assume(at < 64 && mask >> at & 1 != 0);
    let place = (mask & ((1 << at) - 1)).count_ones();
    assert_eq!(packed >> place & 1, x >> at & 1);
    let held = mask.count_ones();
    assert!(held == 64 || packed >> held == 0);
}

#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(66)]
fn scatter_spreads_the_low_bits_over_the_mask() {
    let (x, mask): (u64, u64) = (kani::any(), kani::any());
    let spread = Any::scatter(x, mask);
    assert_eq!(spread & !mask, 0);
    let at: u32 = kani::any();
    kani::assume(at < 64 && mask >> at & 1 != 0);
    let place = (mask & ((1 << at) - 1)).count_ones();
    assert_eq!(spread >> at & 1, x >> place & 1);
}

/// Four words' worth of bits pushed in any four pieces land in order, and neither the
/// writes nor the reads leave the buffer.
#[kani::proof]
#[kani::unwind(8)]
fn packed_bits_stay_in_order_and_in_bounds() {
    let mut packed = Packed::new(4);
    let mut starts = [0; 4];
    let pieces: [(u64, u32); 4] = kani::any();
    for (start, &(bits, count)) in starts.iter_mut().zip(&pieces) {
        kani::assume(count <= 64 && (count == 64 || bits >> count == 0));
        *start = packed.at;
        packed.push(bits, count);
    }
    let k: usize = kani::any();
    kani::assume(k < 4);
    let (bits, count) = pieces[k];
    let read = from(&packed.bits, starts[k]);
    assert_eq!(
        if count == 64 {
            read
        } else {
            read & ((1 << count) - 1)
        },
        bits
    );
}

/// Reading 64 bits at any place up to the end of four words finds each where it lies.
#[kani::proof]
fn reads_any_64_bits() {
    let mut bits: [u64; 6] = kani::any();
    (bits[4], bits[5]) = (0, 0);
    let (at, k): (usize, usize) = (kani::any(), kani::any());
    kani::assume(at <= 256 && k < 64);
    assert_eq!(from(&bits, at) >> k & 1 != 0, get(&bits, at + k));
}

fn first_of_every_run<const W: usize>() {
    let (first, last, n) = any_runs::<W>();
    let rows = any_rows::<W>(n);
    let open: Vec<usize> = (0..W).filter(|&w| last[w] == 0).collect();
    let (firsts, count) = first_of_runs(&rows, &first, &last, &open);
    assert_eq!(
        count,
        set_before(&firsts, 64 * W - 1) as usize + usize::from(get(&firsts, 64 * W - 1))
    );
    let (start, end) = any_run(&first, &last, n);
    let row: usize = kani::any();
    kani::assume(start <= row && row <= end);
    let is_first = get(&rows, row) && !any_between(&rows, start, row);
    assert_eq!(get(&firsts, row), is_first);
}

/// Every split of 65 to 128 rows into runs, and every set of them held.
#[kani::proof]
#[kani::stub(wide, plain)]
#[kani::unwind(4)]
fn finds_the_first_held_row_of_each_run_in_two_words() {
    first_of_every_run::<2>();
}

/// A run may cover a whole word here, which only `open` sees through.
#[kani::proof]
#[kani::stub(wide, plain)]
#[kani::unwind(5)]
fn finds_the_first_held_row_of_each_run_in_three_words() {
    first_of_every_run::<3>();
}

/// A run may cover two whole words here, so a carry must pass from one to the next.
#[kani::proof]
#[kani::stub(wide, plain)]
#[kani::unwind(6)]
fn finds_the_first_held_row_of_each_run_in_four_words() {
    first_of_every_run::<4>();
}
