//! The first four bytes of each folded name, vocabulary word, name without "The" and
//! acronym, read once when a snapshot loads. The texts and these numbers sort in the same
//! order, so a search over the numbers narrows a search by text to the few texts that
//! share those bytes.

use crate::layout::CardView;
use crate::loaded;

const BYTES: usize = 4;

/// A text's first four bytes, big-endian, with zeros after a shorter text. Zero is the
/// lowest byte, so the numbers rise as the texts do.
fn prefix(text: &[u8]) -> u32 {
    let mut bytes = [0; BYTES];
    let n = text.len().min(BYTES);
    bytes[..n].copy_from_slice(&text[..n]);
    u32::from_be_bytes(bytes)
}

pub struct Prefixes {
    /// One for each place in name.by_folded.
    pub folded: Vec<u32>,
    /// One for each vocabulary word.
    pub words: Vec<u32>,
    /// One for each name without "The".
    pub stripped: Vec<u32>,
    /// One for each acronym.
    pub acronyms: Vec<u32>,
}

impl Prefixes {
    pub fn of(c: &CardView) -> Prefixes {
        let text = |id: i32| loaded::text(c, id as usize);
        let folded_of = |rank: u16| text(c.name_folded[c.name_by_rank[rank as usize] as usize]);
        Prefixes {
            folded: c
                .name_by_folded
                .iter()
                .map(|&r| prefix(folded_of(r)))
                .collect(),
            words: c.sug_word.iter().map(|&id| prefix(text(id))).collect(),
            stripped: c
                .sug_stripped_text
                .iter()
                .map(|&id| prefix(text(id)))
                .collect(),
            acronyms: c
                .sug_acronym_text
                .iter()
                .map(|&id| prefix(text(id)))
                .collect(),
        }
    }
}

/// Where in `prefixes` the texts sharing their first bytes with `start` sit, and where
/// those whose four bytes equal `start`'s, zero-padded, end. Each text in the span starts
/// with `start` when it is four bytes or shorter, and one equal to a shorter `start` is
/// among the first part.
pub fn span(prefixes: &[u32], start: &[u8]) -> (usize, usize, usize) {
    let low = prefix(start);
    let width = 1u64 << (8 * (BYTES - start.len().min(BYTES)));
    let from = prefixes.partition_point(|&p| p < low);
    let padded = from + prefixes[from..].partition_point(|&p| p == low);
    let to =
        padded + prefixes[padded..].partition_point(|&p| u64::from(p) < u64::from(low) + width);
    (from, padded, to)
}

/// Whether every text in a span starts with `start`.
pub fn starts_all(start: &[u8]) -> bool {
    start.len() <= BYTES
}

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spans_the_texts_starting_with_a_short_start() {
        let texts: [&[u8]; 7] = [b"ab", b"li", b"lia", b"liabc", b"light", b"lim", b"m"];
        let prefixes: Vec<u32> = texts.iter().map(|t| prefix(t)).collect();
        assert_eq!(span(&prefixes, b"li"), (1, 2, 6));
        assert_eq!(span(&prefixes, b"lia"), (2, 3, 4));
        assert_eq!(span(&prefixes, b"ligh"), (4, 5, 5));
        assert_eq!(span(&prefixes, b"lightning"), (4, 5, 5));
        assert_eq!(span(&prefixes, b"zz"), (7, 7, 7));
    }
}
