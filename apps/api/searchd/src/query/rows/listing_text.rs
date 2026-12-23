//! Claim: a listing's shop and price are written as Postgres writes them, whether the text
//! is kept in the snapshot or made for the page, and a listing with no price says null.
//! Bounds: with LCB_PROOFS=full, all 9,999,999,999 prices a `numeric(10,2)` holds above 0
//! (about five minutes in release). Otherwise about 100,000 of them, spread out. Each price
//! is checked at a shop ID of one digit, and the spread at the shortest and longest IDs too.
//! `cents` reads the same text back (`db::proofs`), and test/proofs/shops-stock-prices.test.ts
//! compares it with Postgres.
//! Stands for `line_text` and `written` (src/query/rows.rs).
//! Run: `LCB_PROOFS=full cargo test --release --lib rows::listing_text`.

use super::{TOO_LONG, line_text, written};
use crate::db::cents;

const WHOLE_DOLLARS: u64 = 100_000_000;

/// The text a snapshot keeps for a listing, or none if it doesn't fit.
fn kept(shop: u32, cents: i64) -> Option<Vec<u8>> {
    let text = line_text(shop, cents);
    (text[15] < TOO_LONG).then(|| text[..text[15] as usize].to_vec())
}

fn writes_exactly(from: u64, to: u64, step: usize) -> u64 {
    let mut checked = 0;
    for dollars in (from..to).step_by(step) {
        let mut wanted = format!(",7,\"{dollars}.00\"").into_bytes();
        let point = wanted.len() - 4;
        for part in 0..100 {
            wanted[point + 1] = b'0' + part / 10;
            wanted[point + 2] = b'0' + part % 10;
            let price = (dollars * 100) as i64 + i64::from(part);
            if step == 1 && wanted.len() < 16 {
                let text = line_text(7, price);
                assert_eq!(text[15] as usize, wanted.len(), "{price}");
                assert_eq!(text[..wanted.len()], wanted, "{price}");
            } else {
                assert_eq!(written(7, price).as_bytes(), wanted, "{price}");
            }
            checked += 1;
        }
    }
    checked
}

#[test]
fn every_price_is_written_as_postgres_writes_it() {
    let full = std::env::var("LCB_PROOFS").is_ok_and(|v| v == "full");
    let threads = 4;
    let share = WHOLE_DOLLARS / threads;
    let step = if full { 1 } else { 99_991 };
    let checked: u64 = std::thread::scope(|scope| {
        let parts: Vec<_> = (0..threads)
            .map(|part| scope.spawn(move || writes_exactly(part * share, (part + 1) * share, step)))
            .collect();
        parts.into_iter().map(|part| part.join().unwrap()).sum()
    });
    assert!(checked >= if full { WHOLE_DOLLARS * 100 } else { 100_000 });
}

#[test]
fn a_text_is_kept_whole_or_not_at_all() {
    let mut fits = [0, 0];
    for shop in [0, 9, 10, 99_999, 100_000, u32::MAX] {
        for digits in 0..=10 {
            for price in [10_i64.pow(digits) - 1, 10_i64.pow(digits)] {
                let whole = written(shop, price);
                let dollars = whole.strip_prefix(&format!(",{shop},\"")).unwrap();
                assert_eq!(cents(dollars.strip_suffix('"').unwrap()).ok(), Some(price));
                assert_eq!(
                    kept(shop, price),
                    (whole.len() < 16).then(|| whole.clone().into_bytes()),
                    "{whole}"
                );
                fits[usize::from(whole.len() < 16)] += 1;
            }
        }
        // A listing without a price is -1 cent.
        assert_eq!(written(shop, -1), format!(",{shop},null"));
    }
    assert!(fits[0] > 0 && fits[1] > 0, "{fits:?}");
}
