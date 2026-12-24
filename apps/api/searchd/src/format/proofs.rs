//! `align` gives the next multiple of 64, less than 64 bytes on, so `Writer::pad` never
//! slices past its 64 zeros. Bounds: any place a file can reach (below 2^63).

use super::*;

#[kani::proof]
fn aligns_to_the_next_64_bytes() {
    let at: u64 = kani::any();
    kani::assume(at < 1 << 63);
    let to = align(at);
    assert!(to % ALIGN == 0 && to >= at && to - at < ALIGN);
}
