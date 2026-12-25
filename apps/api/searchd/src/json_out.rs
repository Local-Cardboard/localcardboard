use std::io::Write;

pub fn str(out: &mut Vec<u8>, s: &[u8]) {
    out.push(b'"');
    let mut from = 0;
    for (at, &b) in s.iter().enumerate() {
        let escape: &[u8] = match b {
            b'"' => b"\\\"",
            b'\\' => b"\\\\",
            b'\n' => b"\\n",
            b'\r' => b"\\r",
            b'\t' => b"\\t",
            0..=0x1f => b"",
            _ => continue,
        };
        out.extend_from_slice(&s[from..at]);
        if escape.is_empty() {
            write!(out, "\\u{b:04x}").unwrap();
        } else {
            out.extend_from_slice(escape);
        }
        from = at + 1;
    }
    out.extend_from_slice(&s[from..]);
    out.push(b'"');
}

pub fn str_or_null(out: &mut Vec<u8>, s: Option<&[u8]>) {
    match s {
        Some(s) => str(out, s),
        None => out.extend_from_slice(b"null"),
    }
}

pub fn uuid(out: &mut Vec<u8>, bytes: &[u8; 16]) {
    let digit = |n: u8| n + if n < 10 { b'0' } else { b'a' - 10 };
    let mut hex = [0; 32];
    for (pair, &b) in hex.as_chunks_mut::<2>().0.iter_mut().zip(bytes) {
        *pair = [digit(b >> 4), digit(b & 15)];
    }
    let mut text = *b"\"........-....-....-....-............\"";
    text[1..9].copy_from_slice(&hex[..8]);
    text[10..14].copy_from_slice(&hex[8..12]);
    text[15..19].copy_from_slice(&hex[12..16]);
    text[20..24].copy_from_slice(&hex[16..20]);
    text[25..37].copy_from_slice(&hex[20..]);
    out.extend_from_slice(&text);
}

pub fn integer(out: &mut Vec<u8>, n: u64) {
    digits(out, n, 1);
}

/// Formats `n` in ASCII base 10 at the end of `buf` (at least `width` digits, 1..=20).
#[inline]
pub(crate) fn digits_into(buf: &mut [u8; 20], mut n: u64, width: usize) -> &[u8] {
    *buf = [b'0'; 20];
    let mut at = buf.len();
    while n >= 10 {
        at -= 2;
        buf[at..at + 2].copy_from_slice(&PAIRS[(n % 100) as usize]);
        n /= 100;
    }
    if n > 0 {
        at -= 1;
        buf[at] = b'0' + n as u8;
    }
    &buf[at.min(buf.len() - width)..]
}

/// The two ASCII digits of a number below 100.
#[inline]
pub(crate) fn pair(n: u8) -> [u8; 2] {
    PAIRS[usize::from(n)]
}

/// Writes `n`, with zeros before it to fill `width` digits.
fn digits(out: &mut Vec<u8>, n: u64, width: usize) {
    let mut text = [0; 20];
    out.extend_from_slice(digits_into(&mut text, n, width));
}

/// The two digits of each number below 100.
const PAIRS: [[u8; 2]; 100] = {
    let mut pairs = [[0; 2]; 100];
    let mut n = 0;
    while n < 100 {
        pairs[n] = [b'0' + n as u8 / 10, b'0' + n as u8 % 10];
        n += 1;
    }
    pairs
};

/// Writes a float in the shortest form that reads back the same, or null.
pub fn float(out: &mut Vec<u8>, f: f64) {
    match shortest(f) {
        Some((n, places)) => {
            let one = 10_u64.pow(places);
            integer(out, n / one);
            if places > 0 {
                out.push(b'.');
                digits(out, n % one, places as usize);
            }
        }
        None if f.is_finite() => write!(out, "{f}").unwrap(),
        None => out.extend_from_slice(b"null"),
    }
}

/// `f` as an integer over a power of ten, with the fewest digits that read back as `f`
/// and the closest to it of those, as `Display` writes. Exact, for most floats from
/// 1/1024 up to 1024, and None for the rest.
fn shortest(f: f64) -> Option<(u64, u32)> {
    const FRACTION: u64 = (1 << 52) - 1;
    let mut places = match f {
        1.0..1024.0 => 16,
        0.000_976_562_5..1.0 => 19,
        _ => return None,
    };
    let bits = f.to_bits();
    // f is mantissa / 2^shift. Below a power of two, floats lie closer together.
    let mantissa = u128::from(bits & FRACTION | 1 << 52);
    let shift = 1075 - (bits >> 52);
    if bits & FRACTION == 0 {
        return None;
    }
    // Twice the mantissa, so that halfway to the next float is a whole number too.
    let scale = u128::from(10_u64.pow(places));
    let (value, half) = (2 * mantissa * scale, scale);
    let whole = |scaled: u128| (scaled >> (shift + 1)) as u64;
    let part = |scaled: u128| scaled & ((1 << (shift + 1)) - 1);
    let (least, most) = (value - half, value + half);
    if part(least) == 0 || part(most) == 0 {
        return None;
    }
    // Every integer from `low` to `high` reads back as f.
    let (mut low, mut high) = (whole(least) + 1, whole(most));
    let mut one = 1;
    while places > 0 && high / 10 * 10 >= low {
        (low, high) = (low.div_ceil(10), high / 10);
        one *= 10;
        places -= 1;
    }
    let (n, left) = (whole(value) / one, whole(value) % one);
    let up = match (u128::from(left) << (shift + 1) | part(value)).cmp(&(u128::from(one) << shift))
    {
        std::cmp::Ordering::Less => 0,
        std::cmp::Ordering::Greater => 1,
        std::cmp::Ordering::Equal => return None,
    };
    Some((n + up, places))
}

pub fn iso_day(out: &mut Vec<u8>, day: i32) {
    let z = i64::from(day) + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    if !(0..10_000).contains(&y) {
        write!(out, "\"{y:04}-{m:02}-{d:02}\"").unwrap();
        return;
    }
    let digit = |n: i64| b'0' + (n % 10) as u8;
    let mut text = *b"\"yyyy-mm-dd\"";
    (text[1], text[2], text[3], text[4]) =
        (digit(y / 1000), digit(y / 100), digit(y / 10), digit(y));
    (text[6], text[7]) = (digit(m / 10), digit(m));
    (text[9], text[10]) = (digit(d / 10), digit(d));
    out.extend_from_slice(&text);
}

#[cfg(test)]
mod exhaustive;

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod tests {
    use super::*;

    fn text(f: impl FnOnce(&mut Vec<u8>)) -> String {
        let mut out = Vec::new();
        f(&mut out);
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn writes_json_forms() {
        assert_eq!(
            text(|o| str(o, "a\"b\\c\nd\u{1}é".as_bytes())),
            r#""a\"b\\c\nd\u0001é""#
        );
        assert_eq!(
            text(|o| uuid(
                o,
                &[
                    0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 1, 2, 3, 4, 5, 6, 7, 8
                ]
            )),
            r#""12345678-9abc-def0-0102-030405060708""#
        );
        assert_eq!(text(|o| float(o, 4.5)), "4.5");
        assert_eq!(text(|o| float(o, f64::NAN)), "null");
        assert_eq!(text(|o| iso_day(o, 0)), r#""1970-01-01""#);
        assert_eq!(text(|o| iso_day(o, 20_429)), r#""2025-12-07""#);
        assert_eq!(text(|o| iso_day(o, -1)), r#""1969-12-31""#);
        assert_eq!(text(|o| iso_day(o, 2_932_896)), r#""9999-12-31""#);
        assert_eq!(text(|o| iso_day(o, 2_932_897)), r#""10000-01-01""#);
        assert_eq!(text(|o| iso_day(o, -719_529)), r#""-001-12-31""#);
    }

    #[test]
    fn writes_floats_as_display_does() {
        let mut seed = 0x9E37_79B9_7F4A_7C15_u64;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        let same = |f: f64| assert_eq!(text(|o| float(o, f)), f.to_string());
        for _ in 0..200_000 {
            let exponent = 1023 - 12 + next() % 24;
            same(f64::from_bits(exponent << 52 | next() >> 12));
            // Short decimals, and the floats beside them.
            let (n, places) = (next() % 10_000_000, next() % 9);
            let short = n as f64 / 10_f64.powi(places as i32);
            same(short);
            same(short.next_up());
            same(short.next_down());
        }
        for f in [
            0.0,
            -1.5,
            1.0,
            1024.0,
            0.5,
            1e300,
            5e-324,
            999.999_999_999_999_9,
        ] {
            same(f);
        }
    }
}
