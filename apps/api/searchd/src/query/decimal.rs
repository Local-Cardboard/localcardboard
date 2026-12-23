use std::cmp::Ordering;

use serde_json::Value;

use super::{Res, fail};

/// Past any `i64` either side of 0, so a clamped price never equals a stored one.
const CENTS_CAP: i128 = 100_000_000_000_000_000_000;

const LIMB: u64 = 1_000_000_000;

/// A typed number compared exactly, as Postgres compares `numeric`, though the snapshot
/// holds stats as `f64` and prices as `i64` cents.
#[derive(Clone, Copy)]
pub struct ExactNumber {
    /// The nearest `f64`, or the largest finite one when the number is larger still.
    f: f64,
    /// Whether the number is below (-1), at (0) or above (1) `f`.
    bias: i8,
    /// The number times 100, rounded toward 0 and clamped to `CENTS_CAP`.
    cents: i128,
    /// Whether the number times 100 is below (-1), at (0) or above (1) `cents`.
    cents_bias: i8,
}

impl ExactNumber {
    pub fn read(v: Option<&Value>) -> Res<ExactNumber> {
        let parsed = match v {
            Some(Value::String(s)) => ExactNumber::parse(s),
            Some(Value::Number(n)) => n.as_f64().map(ExactNumber::of_f64),
            _ => None,
        };
        parsed.map_or_else(|| fail("number missing"), Ok)
    }

    fn parse(s: &str) -> Option<ExactNumber> {
        match s {
            "Infinity" => return Some(ExactNumber::of_f64(f64::INFINITY)),
            "-Infinity" => return Some(ExactNumber::of_f64(f64::NEG_INFINITY)),
            "NaN" => return Some(ExactNumber::of_f64(f64::NAN)),
            _ => {}
        }
        let (neg, unsigned) = match s.strip_prefix('-') {
            Some(rest) => (true, rest),
            None => (false, s),
        };
        let (int, frac) = unsigned.split_once('.').unwrap_or((unsigned, ""));
        let digits = |p: &str| p.bytes().all(|b| b.is_ascii_digit());
        if int.len() + frac.len() == 0 || !digits(int) || !digits(frac) {
            return None;
        }
        Some(ExactNumber::of_decimal(
            neg,
            int.as_bytes(),
            frac.as_bytes(),
        ))
    }

    fn of_decimal(neg: bool, int: &[u8], frac: &[u8]) -> ExactNumber {
        let (int, frac) = (strip_leading(int), strip_trailing(frac));
        let (cents, cents_bias) = cents_of(neg, int, frac);
        let sign: i8 = if neg { -1 } else { 1 };
        let mut text = Vec::with_capacity(int.len() + frac.len() + 4);
        if neg {
            text.push(b'-');
        }
        text.extend_from_slice(if int.is_empty() { b"0" } else { int });
        text.push(b'.');
        text.extend_from_slice(if frac.is_empty() { b"0" } else { frac });
        let nearest: f64 = std::str::from_utf8(&text)
            .ok()
            .and_then(|t| t.parse().ok())
            .unwrap_or(f64::NAN);
        let (f, bias) = if nearest.is_infinite() {
            (f64::MAX.copysign(nearest), sign)
        } else if nearest == 0.0 {
            let zero = int.is_empty() && frac.is_empty();
            (0.0, if zero { 0 } else { sign })
        } else {
            let (f_int, f_frac) = exact_digits(nearest);
            let magnitude = int
                .len()
                .cmp(&f_int.len())
                .then_with(|| int.cmp(f_int.as_slice()))
                .then_with(|| frac.cmp(f_frac.as_slice()));
            (nearest, sign * magnitude as i8)
        };
        ExactNumber {
            f,
            bias,
            cents,
            cents_bias,
        }
    }

    pub fn of_f64(x: f64) -> ExactNumber {
        if x.is_nan() {
            return ExactNumber {
                f: x,
                bias: 0,
                cents: 0,
                cents_bias: 0,
            };
        }
        let (cents, cents_bias) = if x.is_infinite() {
            (if x < 0.0 { -CENTS_CAP } else { CENTS_CAP }, 0)
        } else if x.fract() == 0.0 && x.abs() < 1e18 {
            (x as i128 * 100, 0)
        } else {
            let (int, frac) = exact_digits(x);
            cents_of(x < 0.0, &int, &frac)
        };
        ExactNumber {
            f: x,
            bias: 0,
            cents,
            cents_bias,
        }
    }

    /// How `v` compares with the number, or `None` when either is NaN.
    pub fn cmp_f64(&self, v: f64) -> Option<Ordering> {
        match v.partial_cmp(&self.f)? {
            Ordering::Equal => Some(reverse_sign(self.bias)),
            unequal => Some(unequal),
        }
    }

    /// How `cents` / 100 compares with the number, or `None` when it is NaN.
    pub fn cmp_cents(&self, cents: i64) -> Option<Ordering> {
        if self.f.is_nan() {
            return None;
        }
        match i128::from(cents).cmp(&self.cents) {
            Ordering::Equal => Some(reverse_sign(self.cents_bias)),
            unequal => Some(unequal),
        }
    }
}

fn reverse_sign(bias: i8) -> Ordering {
    0.cmp(&bias)
}

fn strip_leading(d: &[u8]) -> &[u8] {
    let at = d.iter().position(|&b| b != b'0').unwrap_or(d.len());
    &d[at..]
}

fn strip_trailing(d: &[u8]) -> &[u8] {
    let at = d.iter().rposition(|&b| b != b'0').map_or(0, |at| at + 1);
    &d[..at]
}

fn cents_of(neg: bool, int: &[u8], frac: &[u8]) -> (i128, i8) {
    let mut cents: i128 = 0;
    for k in 0..int.len() + 2 {
        let digit = match k.checked_sub(int.len()) {
            None => int[k],
            Some(at) => frac.get(at).copied().unwrap_or(b'0'),
        };
        cents = (cents * 10 + i128::from(digit - b'0')).min(CENTS_CAP);
    }
    let rest = i8::from(frac.iter().skip(2).any(|&b| b != b'0'));
    if neg { (-cents, -rest) } else { (cents, rest) }
}

/// The decimal digits of a finite `f64`'s magnitude, exactly: the whole part without
/// leading zeros and the fraction without trailing zeros.
fn exact_digits(x: f64) -> (Vec<u8>, Vec<u8>) {
    let bits = x.abs().to_bits();
    let exponent = (bits >> 52) as i32;
    let fraction = bits & ((1 << 52) - 1);
    let (mut sig, mut e2) = if exponent == 0 {
        (fraction, -1074)
    } else {
        (fraction | 1 << 52, exponent - 1075)
    };
    if sig == 0 {
        return (Vec::new(), Vec::new());
    }
    let zeros = sig.trailing_zeros();
    sig >>= zeros;
    e2 += zeros as i32;
    let mut limbs = vec![
        (sig % LIMB) as u32,
        (sig / LIMB % LIMB) as u32,
        (sig / LIMB / LIMB) as u32,
    ];
    let places = if e2 >= 0 {
        mul_pow(&mut limbs, 2, e2.unsigned_abs());
        0
    } else {
        mul_pow(&mut limbs, 5, e2.unsigned_abs());
        e2.unsigned_abs() as usize
    };
    let mut digits = Vec::new();
    for (k, limb) in limbs.iter().rev().enumerate() {
        if k == 0 {
            digits.extend_from_slice(limb.to_string().as_bytes());
        } else {
            digits.extend_from_slice(format!("{limb:09}").as_bytes());
        }
    }
    let digits = strip_leading(&digits);
    let (int, frac) = if digits.len() > places {
        digits.split_at(digits.len() - places)
    } else {
        (&[][..], digits)
    };
    let mut frac_digits = vec![b'0'; places - frac.len()];
    frac_digits.extend_from_slice(frac);
    (
        strip_leading(int).to_vec(),
        strip_trailing(&frac_digits).to_vec(),
    )
}

/// Multiplies little-endian base-10^9 limbs by `base` to the `power`.
fn mul_pow(limbs: &mut Vec<u32>, base: u64, power: u32) {
    let (step, chunk) = if base == 2 {
        (29, 1 << 29)
    } else {
        (13, 5u64.pow(13))
    };
    let mut left = power;
    while left > 0 {
        let take = left.min(step);
        let by = if take == step { chunk } else { base.pow(take) };
        let mut carry = 0;
        for limb in limbs.iter_mut() {
            let v = u64::from(*limb) * by + carry;
            *limb = (v % LIMB) as u32;
            carry = v / LIMB;
        }
        while carry > 0 {
            limbs.push((carry % LIMB) as u32);
            carry /= LIMB;
        }
        left -= take;
    }
    while limbs.len() > 1 && limbs.last() == Some(&0) {
        limbs.pop();
    }
}

#[cfg(kani)]
mod grammar_proofs;

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cmp::Ordering::{Equal, Greater, Less};

    fn n(s: &str) -> ExactNumber {
        ExactNumber::read(Some(&json!(s))).unwrap()
    }

    #[test]
    fn reads_every_decimal_form() {
        for s in ["1", "1.", ".5", "-1.", "-.5", "-0.0", "007.500", "0", "-0"] {
            assert!(ExactNumber::parse(s).is_some(), "{s}");
        }
        for s in ["", ".", "-", "-.", "1.2.3", "1e5", "+1", " 1", "x"] {
            assert!(ExactNumber::parse(s).is_none(), "{s}");
        }
        assert!(ExactNumber::read(Some(&json!(1.5))).is_ok());
        assert!(ExactNumber::read(None).is_err());
        assert!(ExactNumber::read(Some(&json!(true))).is_err());
    }

    #[test]
    fn writes_the_exact_digits_of_an_f64() {
        let text = |x: f64| {
            let (int, frac) = exact_digits(x);
            format!(
                "{}.{}",
                String::from_utf8(int).unwrap(),
                String::from_utf8(frac).unwrap()
            )
        };
        assert_eq!(text(1.0), "1.");
        assert_eq!(text(0.5), ".5");
        assert_eq!(text(1e21), "1000000000000000000000.");
        assert_eq!(
            text(0.1),
            ".1000000000000000055511151231257827021181583404541015625"
        );
        assert_eq!(text(f64::from_bits(1)).len(), 1 + 1074);
        assert_eq!(text(f64::MAX).len(), 309 + 1);
    }

    #[test]
    fn compares_stats_exactly() {
        assert_eq!(n("1.00000000000000001").cmp_f64(1.0), Some(Less));
        assert_eq!(n("0.99999999999999999").cmp_f64(1.0), Some(Greater));
        assert_eq!(n("0.50000000000000000").cmp_f64(0.5), Some(Equal));
        assert_eq!(n("1.").cmp_f64(1.0), Some(Equal));
        assert_eq!(n(".5").cmp_f64(0.5), Some(Equal));
        assert_eq!(n("-0.0").cmp_f64(0.0), Some(Equal));
        assert_eq!(n("-0.0").cmp_f64(-0.0), Some(Equal));
        assert_eq!(n("-0.000000000000000001").cmp_f64(0.0), Some(Greater));
        assert_eq!(n("-0.000000000000000001").cmp_f64(-1.0), Some(Less));
        assert_eq!(n("0.1").cmp_f64(0.1), Some(Greater));
        assert_eq!(
            n("0.1000000000000000055511151231257827021181583404541015625").cmp_f64(0.1),
            Some(Equal)
        );
        assert_eq!(n("2").cmp_f64(1.5), Some(Less));
        assert_eq!(n("2").cmp_f64(f64::NAN), None);
        assert_eq!(n("NaN").cmp_f64(1.0), None);
    }

    #[test]
    fn keeps_huge_numbers_below_infinity() {
        let huge = format!("{}1", "9".repeat(400));
        assert_eq!(n(&huge).cmp_f64(f64::INFINITY), Some(Greater));
        assert_eq!(n(&huge).cmp_f64(f64::MAX), Some(Less));
        let below = format!("-{huge}");
        assert_eq!(n(&below).cmp_f64(f64::NEG_INFINITY), Some(Less));
        assert_eq!(n(&below).cmp_f64(f64::MIN), Some(Greater));
        assert_eq!(n("Infinity").cmp_f64(f64::INFINITY), Some(Equal));
        assert_eq!(n("Infinity").cmp_f64(f64::MAX), Some(Less));
        assert_eq!(n("-Infinity").cmp_f64(f64::MIN), Some(Greater));
        let tiny = format!("0.{}1", "0".repeat(400));
        assert_eq!(n(&tiny).cmp_f64(0.0), Some(Less));
        assert_eq!(n(&tiny).cmp_f64(f64::from_bits(1)), Some(Greater));
    }

    #[test]
    fn compares_prices_in_whole_cents() {
        assert_eq!(n("2.50").cmp_cents(250), Some(Equal));
        assert_eq!(n("2.5").cmp_cents(250), Some(Equal));
        assert_eq!(n("2.50000000000000001").cmp_cents(250), Some(Less));
        assert_eq!(n("2.501").cmp_cents(250), Some(Less));
        assert_eq!(n("2.501").cmp_cents(251), Some(Greater));
        assert_eq!(n("0.07").cmp_cents(7), Some(Equal));
        assert_eq!(n(".07").cmp_cents(7), Some(Equal));
        assert_eq!(n("99999999.99").cmp_cents(9_999_999_999), Some(Equal));
        assert_eq!(n("99999999.99").cmp_cents(10_000_000_000), Some(Greater));
        assert_eq!(n("-0.01").cmp_cents(0), Some(Greater));
        assert_eq!(n("-1.005").cmp_cents(-100), Some(Greater));
        assert_eq!(n("-1.005").cmp_cents(-101), Some(Less));
        assert_eq!(n("-0.0").cmp_cents(0), Some(Equal));
        let huge = "9".repeat(40);
        assert_eq!(n(&huge).cmp_cents(i64::MAX), Some(Less));
        assert_eq!(n(&format!("-{huge}")).cmp_cents(i64::MIN), Some(Greater));
        assert_eq!(n("Infinity").cmp_cents(i64::MAX), Some(Less));
        assert_eq!(n("-Infinity").cmp_cents(0), Some(Greater));
        assert_eq!(n("NaN").cmp_cents(0), None);
    }

    #[test]
    fn compares_prices_with_an_f64_stat() {
        let stat = ExactNumber::of_f64;
        assert_eq!(stat(2.5).cmp_cents(250), Some(Equal));
        assert_eq!(stat(2.5).cmp_cents(249), Some(Less));
        assert_eq!(stat(0.1).cmp_cents(10), Some(Less));
        assert_eq!(stat(-1.0).cmp_cents(0), Some(Greater));
        assert_eq!(stat(1e300).cmp_cents(i64::MAX), Some(Less));
        assert_eq!(stat(f64::INFINITY).cmp_cents(i64::MAX), Some(Less));
        assert_eq!(stat(f64::NEG_INFINITY).cmp_cents(0), Some(Greater));
    }
}
