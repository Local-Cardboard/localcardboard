//! A Kani proof of the row writer in `rows.rs`. Run it with
//! `cargo kani --lib -Z stubbing --harness a_row_fits_the_room_made_for_it`.
//!
//! It runs the real `add` and `Room` through the steps of `write` for a row of two prices,
//! each short or long. A long price's text takes up to 34 bytes, which
//! `stock/exhaustive.rs` measures. `Room` checks every write against the room `add` made, so a
//! row that didn't fit would stop here, and `add` claims no byte that wasn't written.

use super::*;

const LONGEST: usize = 34;

#[kani::proof]
#[kani::unwind(3)]
fn a_row_fits_the_room_made_for_it() {
    let bytes = [b'9'; LONGEST];
    let row: usize = kani::any();
    kani::assume(row <= 3);
    let mut out = Vec::new();
    let mut written = 0;
    add(&mut out, row + 2 * PRICE_BYTES + 32, |room| {
        room.put(&bytes[..row]);
        room.put_some(b"1", 1);
        for _ in 0..2 {
            let len: usize = kani::any();
            if kani::any() {
                // `line_text` keeps a length only below `TOO_LONG`.
                kani::assume(len < usize::from(TOO_LONG));
                room.put_some(&[b'9'; 16], len);
            } else {
                kani::assume(len <= LONGEST);
                room.put(&bytes[..len]);
            }
            written += len;
        }
        room.put_some(b"],", 2);
    });
    assert_eq!(out.len(), row + 1 + written + 2);
    let at: usize = kani::any();
    kani::assume(at < out.len());
    assert!(matches!(out[at], b'9' | b'1' | b']' | b','));
}
