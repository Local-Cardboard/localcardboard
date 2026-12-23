//! Kani proofs of the exact comparisons in `decimal.rs`. Run one with
//! `cargo kani --lib -Z stubbing --harness <name>`.
//!
//! They run the real `mul_pow` on any two limbs for one step of either base, and the real
//! `cmp_f64` and `cmp_cents` against any number they could hold.

use super::*;

/// One step multiplies two limbs without an overflow and leaves limbs below 10^9. A longer
/// power only repeats the step.
#[kani::proof]
#[kani::unwind(5)]
fn one_step_of_a_power_never_overflows() {
    let limbs: [u32; 2] = kani::any();
    kani::assume(u64::from(limbs[0]) < LIMB && u64::from(limbs[1]) < LIMB);
    let mut limbs = limbs.to_vec();
    if kani::any() {
        mul_pow(&mut limbs, 2, 29);
    } else {
        mul_pow(&mut limbs, 5, 13);
    }
    assert!(limbs.len() <= 4);
    let at: usize = kani::any();
    kani::assume(at < limbs.len());
    assert!(u64::from(limbs[at]) < LIMB);
}

fn any_sign() -> i8 {
    let sign: i8 = kani::any();
    kani::assume((-1..=1).contains(&sign));
    sign
}

/// A price in cents compares with a number as it does with the exact value the number
/// stands for: its whole cents, and a part of a cent away from 0.
#[kani::proof]
fn prices_compare_with_the_exact_number() {
    let (cents, bias) = (kani::any(), any_sign());
    kani::assume(cents >= -CENTS_CAP && cents <= CENTS_CAP);
    let number = ExactNumber {
        f: 0.0,
        bias: 0,
        cents,
        cents_bias: bias,
    };
    let price: i64 = kani::any();
    // Doubling leaves room for the part of a cent.
    let exact = 2 * cents + i128::from(bias);
    assert_eq!(
        number.cmp_cents(price),
        Some((2 * i128::from(price)).cmp(&exact))
    );
}

/// A stat compares with a number as it does with the number's nearest double, or by which
/// side of that double the number lies on.
#[kani::proof]
fn stats_compare_with_the_exact_number() {
    let (f, bias): (f64, i8) = (kani::any(), any_sign());
    kani::assume(!f.is_nan());
    let number = ExactNumber {
        f,
        bias,
        cents: 0,
        cents_bias: 0,
    };
    let v: f64 = kani::any();
    let found = number.cmp_f64(v);
    if v.is_nan() {
        assert_eq!(found, None);
    } else if v < f {
        assert_eq!(found, Some(Ordering::Less));
    } else if v > f {
        assert_eq!(found, Some(Ordering::Greater));
    } else {
        assert_eq!(found, Some(0.cmp(&bias)));
    }
}
