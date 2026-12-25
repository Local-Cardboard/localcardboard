//! Claim: a listing's shop and price are written as Postgres writes them, whether the text
//! is kept in the snapshot or made for the page, and a listing with no price says null.
//! Bounds: with LCB_PROOFS=full, all 10,000,000,000 prices a `numeric(10,2)` holds from
//! `0.00` through `99999999.99`. Otherwise about 100,000 of them, spread out. Each price
//! is checked at a shop ID of one digit. Shop IDs are checked from 0 through 100,000 and around
//! each power of ten above that.
//! `cents` reads the same text back (`db::proofs`), and test/proofs/shops-stock-prices.test.ts
//! compares it with Postgres.
//! Stands for `line_text` and `write_listing` (src/query/rows.rs).
//! Run: `LCB_PROOFS=full cargo test --release --lib rows::listing_text`.

use super::{PRICE_BYTES, TOO_LONG, line_text, write_listing, written};
use crate::db::cents;
use crate::testing::proof_threads;

const WHOLE_DOLLARS: u64 = 100_000_000;

/// The text a snapshot keeps for a listing, or none if it doesn't fit.
fn kept(shop: u32, cents: i64) -> Option<Vec<u8>> {
    let text = line_text(shop, cents);
    (text[15] < TOO_LONG).then(|| text[..text[15] as usize].to_vec())
}

fn writes_exactly(from: u64, to: u64, step: usize) -> u64 {
    let mut checked = 0;
    let mut buf = [0u8; 32];
    let mut out = [0u8; PRICE_BYTES];
    buf[..4].copy_from_slice(b",7,\"");
    for dollars in (from..to).step_by(step) {
        // Not the writer's own digit helpers, so a fault in those can't hide here.
        let whole = dollars.to_string();
        let point = 4 + whole.len();
        buf[4..point].copy_from_slice(whole.as_bytes());
        buf[point] = b'.';
        buf[point + 3] = b'"';
        let end = point + 4;
        let base = (dollars * 100) as i64;
        for part in 0..100u8 {
            buf[point + 1..point + 3].copy_from_slice(&[b'0' + part / 10, b'0' + part % 10]);
            let wanted = &buf[..end];
            let price = base + i64::from(part);
            if step == 1 && end < 16 {
                let text = line_text(7, price);
                assert_eq!(text[15] as usize, end, "{price}");
                assert_eq!(&text[..end], wanted, "{price}");
            } else {
                assert_eq!(write_listing(&mut out, 7, price), wanted, "{price}");
            }
            checked += 1;
        }
    }
    checked
}

#[test]
fn every_price_is_written_as_postgres_writes_it() {
    let full = std::env::var("LCB_PROOFS").is_ok_and(|v| v == "full");
    let threads = proof_threads() as u64;
    let step = if full { 1 } else { 99_991 };
    let checked: u64 = std::thread::scope(|scope| {
        let parts: Vec<_> = (0..threads)
            .map(|part| {
                let start = WHOLE_DOLLARS * part / threads;
                let end = WHOLE_DOLLARS * (part + 1) / threads;
                scope.spawn(move || writes_exactly(start, end, step))
            })
            .collect();
        parts.into_iter().map(|part| part.join().unwrap()).sum()
    });
    if full {
        assert_eq!(checked, WHOLE_DOLLARS * 100);
    } else {
        assert!(checked >= 100_000);
    }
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
    }
    assert!(fits[0] > 0 && fits[1] > 0, "{fits:?}");
    // A listing without a price is -1 cent. The shop IDs are every one up to 100,000, and those
    // around each power of ten.
    let edges = (6..10).flat_map(|digits| 10_u32.pow(digits) - 1..=10_u32.pow(digits) + 1);
    for shop in (0..=100_000).chain(edges).chain([4_000_000_000, u32::MAX]) {
        assert_eq!(written(shop, -1), format!(",{shop},null"));
    }
}
