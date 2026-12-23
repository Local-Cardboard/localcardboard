//! Kani proof of the four-byte prefix search (prefixes.rs), for every three texts of up to
//! 5 bytes in byte order and every start of 1 to 5 bytes. No text holds a zero byte.

use super::*;

const LONGEST: usize = 5;

fn bytes() -> [u8; LONGEST] {
    let bytes: [u8; LONGEST] = kani::any();
    for byte in bytes {
        kani::assume(byte != 0);
    }
    bytes
}

fn length(least: usize) -> usize {
    let length = kani::any();
    kani::assume(length >= least && length <= LONGEST);
    length
}

#[kani::proof]
#[kani::unwind(7)]
fn a_span_holds_every_text_starting_with_the_start() {
    let (a, b, c, start) = (bytes(), bytes(), bytes(), bytes());
    let texts: [&[u8]; 3] = [&a[..length(0)], &b[..length(0)], &c[..length(0)]];
    let start = &start[..length(1)];
    kani::assume(texts[0] <= texts[1] && texts[1] <= texts[2]);
    let prefixes = [prefix(texts[0]), prefix(texts[1]), prefix(texts[2])];
    let (from, padded, to) = span(&prefixes, start);
    let i: usize = kani::any();
    kani::assume(i < texts.len());
    let within = from <= i && i < to;
    let starts = texts[i].starts_with(start);
    assert!(within || !starts);
    assert!(!starts_all(start) || !within || starts);
    assert!(texts[i] != start || (from <= i && i < padded));
}
