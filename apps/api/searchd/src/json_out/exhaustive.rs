//! `str`, `iso_day` and `float` against what they should write.

use super::*;

fn full() -> bool {
    std::env::var("LCB_PROOFS").as_deref() == Ok("full")
}

fn parsed(text: &str) -> String {
    let mut out = Vec::new();
    str(&mut out, text.as_bytes());
    serde_json::from_slice(&out).unwrap()
}

/// `str` looks at one byte at a time and escapes only ASCII, so each character on its own
/// and each pair of ASCII bytes stand for every text.
#[test]
fn every_character_reads_back_as_itself() {
    let every: String = ('\0'..=char::MAX).collect();
    assert_eq!(every.chars().count(), 1_112_064);
    assert!(parsed(&every) == every);
    let ascii = || '\0'..='\x7f';
    let pairs: String = ascii()
        .flat_map(|a| ascii().flat_map(move |b| [a, b]))
        .collect();
    assert_eq!(pairs.len(), 2 * 128 * 128);
    assert!(parsed(&pairs) == pairs);
}

/// The calendar repeats every 400 years, so a normal run reads the 146,097 days from 2000 to
/// 2399, and `LCB_PROOFS=full` all 3,652,059 of the years 1 to 9999. Each checksum is of the
/// days' texts one after another, without quotes. Postgres's dates give the site the same
/// two in test/proofs/daemon-store.test.ts.
#[test]
fn every_day_is_the_calendars() {
    let (days, first_year, checksum) = if full() {
        (-719_162..=2_932_896, 1, 2_312_649_048)
    } else {
        (10_957..=157_053, 2000, 1_431_580_304)
    };
    let (mut year, mut month, mut day) = (first_year, 1, 1);
    let mut texts = crc32fast::Hasher::new();
    let mut out = Vec::new();
    for number in days {
        out.clear();
        iso_day(&mut out, number);
        let want = |text: &[u8], n: i32| {
            text.iter()
                .fold(0, |sum, digit| sum * 10 + i32::from(digit - b'0'))
                == n
        };
        assert!(
            out.len() == 12
                && [out[0], out[5], out[8], out[11]] == *b"\"--\""
                && want(&out[1..5], year)
                && want(&out[6..8], month)
                && want(&out[9..11], day),
            "day {number} is {year}-{month}-{day}, not {}",
            String::from_utf8_lossy(&out)
        );
        texts.update(&out[1..11]);
        let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
        let last = match month {
            2 => 28 + i32::from(leap),
            4 | 6 | 9 | 11 => 30,
            _ => 31,
        };
        day += 1;
        if day > last {
            (day, month) = (1, month + 1);
        }
        if month > 12 {
            (month, year) = (1, year + 1);
        }
    }
    let end = if full() { 10_000 } else { 2400 };
    assert_eq!((year, month, day), (end, 1, 1));
    assert_eq!(texts.finalize(), checksum);
}

/// Random floats of every sign and exponent, against the standard library's shortest text.
/// `.agents/skills/verify-invariants/smt/daemon-store.py` proves why `shortest` finds it.
#[test]
fn floats_of_every_size_are_written_as_display_does() {
    let each = if full() { 40_000 } else { 20 };
    let mut seed = 0x9E37_79B9_7F4A_7C15_u64;
    let (mut out, mut want) = (Vec::new(), String::new());
    for top in 0..1_u64 << 12 {
        for _ in 0..each {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            let f = f64::from_bits(top << 52 | seed >> 12);
            if !f.is_finite() {
                continue;
            }
            out.clear();
            want.clear();
            float(&mut out, f);
            std::fmt::Write::write_fmt(&mut want, format_args!("{f}")).unwrap();
            assert_eq!(out, want.as_bytes());
        }
    }
}
