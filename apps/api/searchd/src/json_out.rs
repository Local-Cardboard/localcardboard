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
    const HEX: &[u8; 16] = b"0123456789abcdef";
    out.push(b'"');
    for (k, &b) in bytes.iter().enumerate() {
        if matches!(k, 4 | 6 | 8 | 10) {
            out.push(b'-');
        }
        out.push(HEX[usize::from(b >> 4)]);
        out.push(HEX[usize::from(b & 15)]);
    }
    out.push(b'"');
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
    write!(out, "\"{y:04}-{m:02}-{d:02}\"").unwrap();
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
        assert_eq!(text(|o| integer(o, 0)), "0");
        assert_eq!(text(|o| integer(o, u64::MAX)), u64::MAX.to_string());
        assert_eq!(text(|o| price(o, 1205)), r#""12.05""#);
        assert_eq!(text(|o| price(o, 7)), r#""0.07""#);
        assert_eq!(text(|o| price(o, -1)), "null");
    }
}
