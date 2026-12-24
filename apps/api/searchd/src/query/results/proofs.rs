//! Kani proofs of the price preferences in `results.rs`. Run one with
//! `cargo kani --lib -Z stubbing --harness <name>`.
//!
//! They run the real `Pick::rank` on any two printings whose market price is one the price
//! import can store: `MAX_PRICE_CENTS` in `src/lib/mtgjson/csv.ts` is $100,000.

use super::*;
use crate::layout::CardSections;

const MOST_CENTS: i64 = 100_000_00;

/// The ranks of two printings of one card, given their prices.
fn ranks(prices: &[i64; 2], prefer: Prefer) -> [u64; 2] {
    let sections = CardSections::default();
    let mut c = sections.view();
    let (tails, released): ([u32; 2], [i32; 2]) = (kani::any(), kani::any());
    kani::assume(tails[0] < 1 << 24 && tails[1] < 1 << 24);
    c.p_price = prices;
    c.rank_tail = &tails;
    c.p_released = &released;
    let pick = Pick {
        c: &c,
        prefer,
        today: kani::any(),
    };
    [pick.rank(0), pick.rank(1)]
}

fn any_price() -> i64 {
    let price: i64 = kani::any();
    kani::assume(price >= -1 && price <= MOST_CENTS);
    price
}

#[kani::proof]
fn the_dearest_printing_comes_first() {
    let prices = [any_price(), any_price()];
    let [a, b] = ranks(&prices, Prefer::UsdHigh);
    if prices[0] > prices[1] {
        assert!(a < b);
    }
}

#[kani::proof]
fn the_cheapest_printing_comes_first_and_one_without_a_price_last() {
    let prices = [any_price(), any_price()];
    let [a, b] = ranks(&prices, Prefer::UsdLow);
    if prices[0] >= 0 && (prices[1] < 0 || prices[0] < prices[1]) {
        assert!(a < b);
    }
}

/// Prices past $21,474,836.47 tie, so the proofs above can fail.
#[kani::proof]
#[kani::should_panic]
fn very_dear_printings_tie() {
    let prices: [i64; 2] = kani::any();
    kani::assume(prices[0] > prices[1] && prices[1] >= 0 && prices[0] < 10_000_000_000);
    let [a, b] = ranks(&prices, Prefer::UsdHigh);
    assert!(a >> 25 < b >> 25);
}
