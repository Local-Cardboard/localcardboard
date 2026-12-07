//! Writing replies as JSON bytes directly: rows of cards and names are most of a reply,
//! and building them as `serde_json::Value`s first would cost more than the search.

use std::io::Write;

/// A string's JSON form. The snapshot's strings are UTF-8 (the check makes sure), so only
/// quotes, backslashes and control characters need escapes.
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

/// A string id's text, or null for -1.
pub fn str_or_null(out: &mut Vec<u8>, s: Option<&[u8]>) {
    match s {
        Some(s) => str(out, s),
        None => out.extend_from_slice(b"null"),
    }
}

/// A UUID's text, quoted.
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

/// A float4 as Postgres prints it: the fewest digits that read back as the same float4.
pub fn float4(out: &mut Vec<u8>, f: f32) {
    if f.is_finite() {
        write!(out, "{f}").unwrap();
    } else {
        out.extend_from_slice(b"null");
    }
}

/// A float8: the fewest digits that read back as the same double, as JavaScript prints it.
pub fn float8(out: &mut Vec<u8>, f: f64) {
    if f.is_finite() {
        write!(out, "{f}").unwrap();
    } else {
        out.extend_from_slice(b"null");
    }
}

/// Days since 1970-01-01 as YYYY-MM-DD.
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

/// Cents as Postgres prints numeric(10,2): "12.34".
pub fn price(out: &mut Vec<u8>, cents: i64) {
    if cents < 0 {
        out.extend_from_slice(b"null");
    } else {
        write!(out, "\"{}.{:02}\"", cents / 100, cents % 100).unwrap();
    }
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
        assert_eq!(text(|o| float4(o, 0.3)), "0.3");
        assert_eq!(text(|o| float4(o, 0.42857143)), "0.42857143");
        assert_eq!(text(|o| float8(o, 4.5)), "4.5");
        assert_eq!(text(|o| iso_day(o, 0)), r#""1970-01-01""#);
        assert_eq!(text(|o| iso_day(o, 20_429)), r#""2025-12-07""#);
        assert_eq!(text(|o| iso_day(o, -1)), r#""1969-12-31""#);
        assert_eq!(text(|o| price(o, 1205)), r#""12.05""#);
        assert_eq!(text(|o| price(o, 7)), r#""0.07""#);
        assert_eq!(text(|o| price(o, -1)), "null");
    }
}
