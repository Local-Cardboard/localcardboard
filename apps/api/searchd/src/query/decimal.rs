use std::cmp::Ordering;

use serde_json::Value;

use super::ops::Cmp;
use super::{Res, fail};

/// A single IEEE-754 comparison equivalent to `ExactNumber::cmp_f64(v).is_some_and(|o| cmp.test_ord(o))`.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum F64Test {
    Never,
    NotNan,
    Eq(f64),
    Ne(f64),
    Lt(f64),
    Le(f64),
    Gt(f64),
    Ge(f64),
}

/// Past any `i64` either side of 0, so a clamped price never equals a stored one.
const CENTS_CAP: i128 = 100_000_000_000_000_000_000;

/// A typed number compared exactly, as Postgres compares `numeric`, though the snapshot
/// holds stats as `f64` and prices as `i64` cents. An `f64` stands for the shortest decimal
/// that reads back as it, so a stat of 0.1 is 0.1.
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
            let (f_int, f_frac) = shortest_digits(nearest);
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
            let (int, frac) = shortest_digits(x);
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

    /// Reduces `self.cmp_f64(v).is_some_and(|o| cmp.test_ord(o))` to a branchless IEEE-754 test
    /// suitable for SIMD scanning over `&[f64]`.
    pub fn f64_test(&self, cmp: Cmp) -> F64Test {
        if self.f.is_nan() {
            return F64Test::Never;
        }
        match self.bias.cmp(&0) {
            Ordering::Equal => match cmp {
                Cmp::Eq => F64Test::Eq(self.f),
                Cmp::Ne => F64Test::Ne(self.f),
                Cmp::Lt => F64Test::Lt(self.f),
                Cmp::Le => F64Test::Le(self.f),
                Cmp::Gt => F64Test::Gt(self.f),
                Cmp::Ge => F64Test::Ge(self.f),
            },
            Ordering::Greater => match cmp {
                Cmp::Eq => F64Test::Never,
                Cmp::Ne => F64Test::NotNan,
                Cmp::Lt | Cmp::Le => F64Test::Le(self.f),
                Cmp::Gt | Cmp::Ge => F64Test::Gt(self.f),
            },
            Ordering::Less => match cmp {
                Cmp::Eq => F64Test::Never,
                Cmp::Ne => F64Test::NotNan,
                Cmp::Lt | Cmp::Le => F64Test::Lt(self.f),
                Cmp::Gt | Cmp::Ge => F64Test::Ge(self.f),
            },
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

    /// Exact `(equal, greater)` cutoffs in `0..=(i64::MAX as u64 + 1)` for `cmp_cents` on
    /// non-negative `i64` cents, or `None` when NaN:
    /// - `c < equal` iff `cmp_cents(c) == Some(Less)`
    /// - `equal <= c < greater` iff `cmp_cents(c) == Some(Equal)`
    /// - `c >= greater` iff `cmp_cents(c) == Some(Greater)`
    pub fn cents_cuts(&self) -> Option<(u64, u64)> {
        const MAX_U: u64 = (i64::MAX as u64) + 1;
        if self.f.is_nan() {
            return None;
        }
        if self.cents < 0 {
            return Some((0, 0));
        }
        if self.cents > i128::from(i64::MAX) {
            return Some((MAX_U, MAX_U));
        }
        let v = self.cents as u64;
        let equal = if self.cents_bias > 0 { v + 1 } else { v };
        let greater = if self.cents_bias >= 0 { v + 1 } else { v };
        Some((equal, greater))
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

/// The digits before and after the point of the shortest decimal that reads back as a finite
/// `f64`. That's the decimal it was read from, if that had at most 15 digits.
fn shortest_digits(x: f64) -> (Vec<u8>, Vec<u8>) {
    let text = x.abs().to_string();
    let (int, frac) = text.split_once('.').unwrap_or((&text, ""));
    let int = strip_leading(int.as_bytes());
    (int.to_vec(), frac.as_bytes().to_vec())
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
    fn writes_the_shortest_digits_of_an_f64() {
        let text = |x: f64| {
            let (int, frac) = shortest_digits(x);
            format!(
                "{}.{}",
                String::from_utf8(int).unwrap(),
                String::from_utf8(frac).unwrap()
            )
        };
        assert_eq!(text(1.0), "1.");
        assert_eq!(text(0.5), ".5");
        assert_eq!(text(1e21), "1000000000000000000000.");
        assert_eq!(text(-0.1), ".1");
        assert_eq!(text(123.456), "123.456");
        assert_eq!(text(f64::from_bits(1)).len(), 1 + 324);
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
        assert_eq!(n("0.1").cmp_f64(0.1), Some(Equal));
        assert_eq!(n("0.10000000000000001").cmp_f64(0.1), Some(Less));
        assert_eq!(n("0.09999999999999999999").cmp_f64(0.1), Some(Greater));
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
        assert_eq!(stat(0.1).cmp_cents(10), Some(Equal));
        assert_eq!(stat(1.005).cmp_cents(100), Some(Less));
        assert_eq!(stat(-1.0).cmp_cents(0), Some(Greater));
        assert_eq!(stat(1e300).cmp_cents(i64::MAX), Some(Less));
        assert_eq!(stat(f64::INFINITY).cmp_cents(i64::MAX), Some(Less));
        assert_eq!(stat(f64::NEG_INFINITY).cmp_cents(0), Some(Greater));
    }

    #[test]
    fn cents_cuts_matches_cmp_cents_across_edge_values() {
        let numbers = [
            ExactNumber::of_f64(f64::NAN),
            ExactNumber::of_f64(f64::NEG_INFINITY),
            ExactNumber::of_f64(f64::INFINITY),
            ExactNumber::of_f64(-10.0),
            ExactNumber::of_f64(-0.005),
            ExactNumber::of_f64(-0.0),
            ExactNumber::of_f64(0.0),
            ExactNumber::of_f64(0.001),
            ExactNumber::of_f64(0.01),
            ExactNumber::of_f64(0.5),
            ExactNumber::of_f64(1.005),
            ExactNumber::of_f64(2.5),
            ExactNumber::of_f64(1e18),
            ExactNumber::of_f64(1e300),
            n("92233720368547758.07"),
            n("92233720368547758.071"),
            n("92233720368547758.069"),
        ];
        let probe_cents = [
            0i64,
            1,
            2,
            50,
            100,
            101,
            249,
            250,
            251,
            i64::MAX - 1,
            i64::MAX,
        ];
        for num in numbers {
            match num.cents_cuts() {
                None => {
                    for c in probe_cents {
                        assert_eq!(num.cmp_cents(c), None);
                    }
                }
                Some((eq, gt)) => {
                    assert!(eq <= gt);
                    for c in probe_cents {
                        let u = c as u64;
                        let expected = if u < eq {
                            Some(Less)
                        } else if u < gt {
                            Some(Equal)
                        } else {
                            Some(Greater)
                        };
                        assert_eq!(num.cmp_cents(c), expected, "c={c} eq={eq} gt={gt}");
                    }
                }
            }
        }
    }
}
