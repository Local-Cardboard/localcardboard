use std::io::Write;

/// True for a byte `str` writes as an escape.
pub fn is_escaped(b: u8) -> bool {
    b < 0x20 || b == b'"' || b == b'\\'
}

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

/// Writes a float in the shortest form that reads back at its own width, or null.
pub fn float<F: Into<f64> + std::fmt::Display + Copy>(out: &mut Vec<u8>, f: F) {
    if f.into().is_finite() {
        write!(out, "{f}").unwrap();
    } else {
        out.extend_from_slice(b"null");
    }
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

pub fn integer(out: &mut Vec<u8>, mut n: u64) {
    let mut digits = [0; 20];
    let mut at = digits.len();
    loop {
        at -= 1;
        digits[at] = b'0' + (n % 10) as u8;
        n /= 10;
        if n == 0 {
            break;
        }
    }
    out.extend_from_slice(&digits[at..]);
}

pub fn price(out: &mut Vec<u8>, cents: i64) {
    if cents < 0 {
        out.extend_from_slice(b"null");
        return;
    }
    let (whole, part) = (cents / 100, (cents % 100) as u8);
    out.push(b'"');
    integer(out, whole as u64);
    out.extend_from_slice(&[b'.', b'0' + part / 10, b'0' + part % 10, b'"']);
}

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
        for b in 0..=u8::MAX {
            let mut written = Vec::new();
            str(&mut written, &[b]);
            assert_eq!(is_escaped(b), written != [b'"', b, b'"'], "{b}");
        }
        assert_eq!(
            text(|o| uuid(
                o,
                &[
                    0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 1, 2, 3, 4, 5, 6, 7, 8
                ]
            )),
            r#""12345678-9abc-def0-0102-030405060708""#
        );
        assert_eq!(text(|o| float(o, 0.3_f32)), "0.3");
        assert_eq!(text(|o| float(o, 0.42857143_f32)), "0.42857143");
        assert_eq!(text(|o| float(o, 4.5_f64)), "4.5");
        assert_eq!(text(|o| iso_day(o, 0)), r#""1970-01-01""#);
        assert_eq!(text(|o| iso_day(o, 20_429)), r#""2025-12-07""#);
        assert_eq!(text(|o| iso_day(o, -1)), r#""1969-12-31""#);
        assert_eq!(text(|o| iso_day(o, 2_932_896)), r#""9999-12-31""#);
        assert_eq!(text(|o| iso_day(o, 2_932_897)), r#""10000-01-01""#);
        assert_eq!(text(|o| iso_day(o, -719_529)), r#""-001-12-31""#);
        assert_eq!(text(|o| integer(o, 0)), "0");
        assert_eq!(text(|o| integer(o, u64::MAX)), u64::MAX.to_string());
        assert_eq!(text(|o| price(o, 1205)), r#""12.05""#);
        assert_eq!(text(|o| price(o, 7)), r#""0.07""#);
        assert_eq!(text(|o| price(o, -1)), "null");
    }
}
