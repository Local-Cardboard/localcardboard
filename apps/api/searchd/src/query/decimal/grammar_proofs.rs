//! Kani proofs about the numbers a search sends (numberOrStat in
//! apps/api/src/db/search/daemon-ops.ts). Run one with
//! `cargo kani --lib -Z stubbing --harness <name>`.
//! - `parse` takes exactly the texts of an optional minus sign and digits with at most one
//!   dot among or beside them, up to 5 characters. Building the number is left out here.
//! - A price compares with a typed number as with that exact decimal, for any `i64` cents and
//!   up to 3 digits each side of the dot, zeros at either end included.

use super::*;

const TEXT: usize = 5;
const SIDE: usize = 3;

fn any_number(_: bool, _: &[u8], _: &[u8]) -> ExactNumber {
    ExactNumber {
        f: 0.0,
        bias: 0,
        cents: 0,
        cents_bias: 0,
    }
}

fn is_number(text: &[u8]) -> bool {
    let (mut digits, mut dots, mut others) = (0, 0, 0);
    let mut at = usize::from(!text.is_empty() && text[0] == b'-');
    while at < text.len() {
        match text[at] {
            b'0'..=b'9' => digits += 1,
            b'.' => dots += 1,
            _ => others += 1,
        }
        at += 1;
    }
    digits > 0 && dots <= 1 && others == 0
}

#[kani::proof]
#[kani::unwind(7)]
#[kani::stub(ExactNumber::of_decimal, any_number)]
fn parse_takes_exactly_the_decimal_forms() {
    let bytes: [u8; TEXT] = kani::any();
    let length: usize = kani::any();
    kani::assume(length <= TEXT);
    let text = &bytes[..length];
    kani::assume(text.is_ascii());
    let read = ExactNumber::parse(std::str::from_utf8(text).unwrap());
    // "NaN" is the one name short enough to be one of these texts.
    kani::assume(text != b"NaN");
    assert_eq!(read.is_some(), is_number(text));
    kani::cover!(read.is_some() && length == TEXT && text[0] == b'-');
}

#[kani::proof]
#[kani::unwind(8)]
fn a_price_compares_with_the_exact_decimal() {
    let digits: [u8; 2 * SIDE] = kani::any();
    kani::assume(digits.iter().all(u8::is_ascii_digit));
    let (whole, places): (usize, usize) = (kani::any(), kani::any());
    kani::assume(whole <= SIDE && places <= SIDE);
    let int = &digits[..whole];
    let frac = &digits[SIDE..SIDE + places];
    // The number in thousandths, exactly.
    let mut thousandths: i128 = 0;
    for &digit in int {
        thousandths = thousandths * 10 + i128::from(digit - b'0');
    }
    for place in 0..SIDE {
        let digit = frac.get(place).map_or(0, |digit| digit - b'0');
        thousandths = thousandths * 10 + i128::from(digit);
    }
    let neg: bool = kani::any();
    // As `of_decimal` reads them. The f64 it builds too has no part in a price.
    let (cents, cents_bias) = cents_of(neg, strip_leading(int), strip_trailing(frac));
    let number = ExactNumber {
        f: 0.0,
        bias: 0,
        cents,
        cents_bias,
    };
    let price: i64 = kani::any();
    let exact = if neg { -thousandths } else { thousandths };
    assert_eq!(
        number.cmp_cents(price),
        Some((i128::from(price) * 10).cmp(&exact))
    );
    kani::cover!(neg && exact % 10 != 0 && places == SIDE);
}
