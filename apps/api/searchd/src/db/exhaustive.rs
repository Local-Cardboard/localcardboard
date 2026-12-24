//! `cents` gives exactly 100 times every price `numeric(10,2)` can hold, as Postgres prints
//! it: 1 to 8 digits, a point and 2 digits. A normal run reads every price below $1,000 and
//! those around each power of ten. `LCB_PROOFS=full cargo test --release` reads all
//! 10,000,000,000 in about 3 minutes on 4 threads.

use super::*;

fn reads_each(from: u64, to: u64) {
    let mut text = Vec::with_capacity(16);
    for dollars in from..to {
        text.clear();
        text.extend_from_slice(dollars.to_string().as_bytes());
        text.extend_from_slice(b".00");
        let end = text.len();
        for fraction in 0..100u8 {
            (text[end - 2], text[end - 1]) = (b'0' + fraction / 10, b'0' + fraction % 10);
            let price = std::str::from_utf8(&text).unwrap();
            let want = dollars as i64 * 100 + i64::from(fraction);
            assert_eq!(cents(price).ok(), Some(want), "{price}");
        }
    }
}

#[test]
fn reads_every_price_a_column_can_hold() {
    const END: u64 = 100_000_000;
    if std::env::var("LCB_PROOFS").as_deref() != Ok("full") {
        reads_each(0, 1_000);
        for power in 3..8 {
            reads_each(10u64.pow(power) - 2, 10u64.pow(power) + 2);
        }
        return reads_each(END - 2, END);
    }
    std::thread::scope(|scope| {
        for part in 0..4 {
            scope.spawn(move || reads_each(END / 4 * part, END / 4 * (part + 1)));
        }
    });
}
