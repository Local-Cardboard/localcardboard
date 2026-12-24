//! Claims: `cents` reads every price Postgres can store exactly, and the daemon compares a
//! collector number of any length with a typed number as Postgres does.
//! Bounds: with LCB_PROOFS=full (about 2.5 minutes in release), all 9,999,999,999 values of a
//! `numeric(10,2)` above 0, the only ones card_price_price and stock_line_shop_price
//! (apps/api/src/db/schema.ts) let in. Otherwise a spread of 100,000 of them. Collector
//! numbers are 280,000 random pairs, beside the proof for all of them in
//! .agents/skills/verify-invariants/smt/schema.py.
//! Stands for `cents` and `number` (src/db.rs), `p_collector_value`
//! (src/builder/printings.rs) and `ExactNumber` (src/query/decimal.rs).
//! Run: `LCB_PROOFS=full cargo test --release --lib db::proofs`.

use std::cmp::Ordering;

use serde_json::json;

use super::{cents, number};
use crate::query::decimal::ExactNumber;

const WHOLE_DOLLARS: u64 = 100_000_000;

/// Reads each price from `from` to `to` dollars as Postgres writes it, such as `0.50`.
fn reads_exactly(from: u64, to: u64, step: usize) -> u64 {
    let mut read = 0;
    for dollars in (from..to).step_by(step) {
        let mut text = format!("{dollars}.00").into_bytes();
        let point = text.len() - 3;
        for part in 0..100 {
            text[point + 1] = b'0' + part / 10;
            text[point + 2] = b'0' + part % 10;
            let wanted = (dollars * 100) as i64 + i64::from(part);
            let price = std::str::from_utf8(&text).unwrap();
            assert_eq!(cents(price).ok(), Some(wanted), "{price}");
            read += 1;
        }
    }
    read
}

#[test]
fn every_price_reads_as_its_cents() {
    let full = std::env::var("LCB_PROOFS").is_ok_and(|v| v == "full");
    let threads = 4;
    let share = WHOLE_DOLLARS / threads;
    let step = if full { 1 } else { 99_991 };
    let read: u64 = std::thread::scope(|scope| {
        let parts: Vec<_> = (0..threads)
            .map(|part| scope.spawn(move || reads_exactly(part * share, (part + 1) * share, step)))
            .collect();
        parts.into_iter().map(|part| part.join().unwrap()).sum()
    });
    assert!(read >= if full { WHOLE_DOLLARS * 100 } else { 100_000 });
    // Any sum of fewer than 900,000 of the dearest prices stays exact as a JavaScript number.
    const { assert!(WHOLE_DOLLARS * 100 * 900_000 < 1 << 53) };
    // The daemon keeps a listing without a price as -1 cent, which no text reads as.
    for text in ["-0.01", "-1.00", "NaN", "Infinity", "", ".", "1.", "1.000"] {
        assert!(cents(text).map_or(true, |cents| cents >= 0), "{text}");
    }
}

/// What a typed number is at most (LARGEST_NUMBER, apps/api/src/lib/search/stats.ts).
const LARGEST_TYPED: u128 = 2_461_449_600;

#[test]
fn a_collector_number_compares_as_it_is_written() {
    let mut seed = 1_u64;
    let mut next = |most: u128| {
        // Any full-period mixer would do. It only spreads the numbers out, small ones too.
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        let bits = u128::from(seed >> 8) * u128::from(seed >> 8);
        (bits >> (seed % 113)) % (most + 1)
    };
    // The last two are too near a whole number for a float64 to tell them from it.
    let fractions = ["", ".", ".0", ".5", ".123456789", ".0000000000000000000001"];
    let below = ".9999999999999999999999";
    for _ in 0..10_000 {
        let whole = next(LARGEST_TYPED - 1);
        for fraction in fractions.into_iter().chain([below]) {
            let typed = format!("{whole}{fraction}");
            let read = ExactNumber::read(Some(&json!(typed))).unwrap();
            let past_whole = if fraction.contains(|digit: char| ('1'..='9').contains(&digit)) {
                Ordering::Less
            } else {
                Ordering::Equal
            };
            // The numbers beside the typed one, and one of up to 34 digits.
            let any = next(u128::MAX - 1);
            for stored in [whole.saturating_sub(1), whole, whole + 1, any] {
                let held = number(Some(&stored.to_string())).unwrap();
                let wanted = stored.cmp(&whole).then(past_whole);
                assert_eq!(read.cmp_f64(held), Some(wanted), "{stored} and {typed}");
            }
        }
    }
}
