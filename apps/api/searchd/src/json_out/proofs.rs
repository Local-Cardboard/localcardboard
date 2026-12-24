//! `shortest` neither overflows nor panics for any double at all.

use super::*;

#[kani::proof]
#[kani::unwind(20)]
fn shortest_never_overflows() {
    let _ = shortest(f64::from_bits(kani::any()));
}
