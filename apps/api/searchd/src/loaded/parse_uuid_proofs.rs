//! Proves which text `parse_uuid` reads as a UUID, and as which 16 bytes, for every text of
//! 36 bytes and every shorter one. The IDs come from hidden tags in a search request.
use super::parse_uuid;

fn is_hyphen_place(at: usize) -> bool {
    matches!(at, 8 | 13 | 18 | 23)
}

/// The half byte a hex digit stands for, in either case.
fn half_byte(digit: u8) -> Option<u8> {
    match digit {
        b'0'..=b'9' => Some(digit - b'0'),
        b'a'..=b'f' => Some(digit - b'a' + 10),
        b'A'..=b'F' => Some(digit - b'A' + 10),
        _ => None,
    }
}

/// `parse_uuid` reads only the bytes, so every byte string stands in for every text.
fn text(bytes: &[u8]) -> &str {
    // SAFETY: nothing here or in `parse_uuid` reads the text as characters.
    unsafe { std::str::from_utf8_unchecked(bytes) }
}

#[kani::proof]
#[kani::unwind(38)]
fn parse_uuid_reads_exactly_8_4_4_4_12_hex_digits() {
    let bytes: [u8; 36] = kani::any();
    let mut well_formed = true;
    let mut expected = [0u8; 16];
    let mut digits = 0;
    for at in 0..36 {
        if is_hyphen_place(at) {
            well_formed &= bytes[at] == b'-';
        } else {
            match half_byte(bytes[at]) {
                Some(half) => expected[digits / 2] = expected[digits / 2] * 16 + half,
                None => well_formed = false,
            }
            digits += 1;
        }
    }
    assert_eq!(parse_uuid(text(&bytes)), well_formed.then_some(expected));
}

#[kani::proof]
#[kani::unwind(66)]
fn parse_uuid_reads_no_other_length_up_to_64() {
    let bytes: [u8; 64] = kani::any();
    let length: usize = kani::any();
    kani::assume(length <= 64 && length != 36);
    assert!(parse_uuid(text(&bytes[..length])).is_none());
}
