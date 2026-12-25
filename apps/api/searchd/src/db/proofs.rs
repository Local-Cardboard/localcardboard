//! Claims: `cents` reads every price Postgres can store exactly, and the daemon compares a
//! collector number of any length with a typed number as Postgres does.
//! Bounds: with LCB_PROOFS=full, all 10,000,000,000 values of a `numeric(10,2)` from `0.00`
//! through `99999999.99` (covering every price `card_price_price` and `stock_line_shop_price`
//! in apps/api/src/db/schema.ts let in). Otherwise every price below `$1,000`, those around
//! each power of ten and the top edge, plus a spread of 100,000 across the range. Collector
//! numbers are 280,000 random pairs, beside the proof for all of them in
//! .agents/skills/verify-invariants/smt/schema.py.
//! Stands for `cents` and `number` (src/db.rs), `p_collector_value`
//! (src/builder/printings.rs) and `ExactNumber` (src/query/decimal.rs).
//! Run: `LCB_PROOFS=full cargo test --release --lib db::proofs`.

use std::cmp::Ordering;

use serde_json::json;

use super::{cents, number};
use crate::json_out::{digits_into, pair};
use crate::query::decimal::ExactNumber;
use crate::testing::proof_threads;

const WHOLE_DOLLARS: u64 = 100_000_000;

/// Reads each price from `from` to `to` dollars as Postgres writes it, such as `0.50`.
fn reads_exactly(from: u64, to: u64, step: usize) -> u64 {
    let mut read = 0;
    let mut buf = [0u8; 32];
    let mut digits = [0u8; 20];
    for dollars in (from..to).step_by(step) {
        let whole = digits_into(&mut digits, dollars, 1);
        let point = whole.len();
        buf[..point].copy_from_slice(whole);
        buf[point] = b'.';
        let end = point + 3;
        let base = (dollars * 100) as i64;
        for part in 0..100u8 {
            buf[point + 1..end].copy_from_slice(&pair(part));
            let wanted = base + i64::from(part);
            let price = std::str::from_utf8(&buf[..end]).unwrap();
            assert_eq!(cents(price).ok(), Some(wanted), "{price}");
            read += 1;
        }
    }
    read
}

#[test]
fn every_price_reads_as_its_cents() {
    let full = std::env::var("LCB_PROOFS").is_ok_and(|v| v == "full");
    let threads = (proof_threads() as u64).min(WHOLE_DOLLARS);
    let step = if full { 1 } else { 99_991 };
    let read: u64 = std::thread::scope(|scope| {
        let parts: Vec<_> = (0..threads)
            .map(|part| {
                let start = WHOLE_DOLLARS * part / threads;
                let end = WHOLE_DOLLARS * (part + 1) / threads;
                scope.spawn(move || reads_exactly(start, end, step))
            })
            .collect();
        parts.into_iter().map(|part| part.join().unwrap()).sum()
    });
    if full {
        assert_eq!(read, WHOLE_DOLLARS * 100);
    } else {
        assert!(read >= 100_000);
        // Also cover every price below $1,000, around each power of ten, and at the top edge.
        reads_exactly(0, 1_000, 1);
        for power in 3..8 {
            reads_exactly(10u64.pow(power) - 2, 10u64.pow(power) + 2, 1);
        }
        reads_exactly(WHOLE_DOLLARS - 2, WHOLE_DOLLARS, 1);
    }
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
