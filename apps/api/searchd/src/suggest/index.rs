//! Where the snapshot keeps the suggest index's hashed keys, and how a lookup finds them.
//!
//! A key is its kind in the top 8 bits over a 56-bit hash. Each kind keeps only the
//! hash's first bits (KEY_BITS in src/lib/search/suggest-plan.ts): the first of them pick
//! a bucket, and the next 16 are a fragment stored in each item's high half. A lookup
//! finds every key that shares those bits, as Postgres finds every key in the range.

use crate::layout::CardView;

pub const HASH_BITS: u32 = 56;
const FRAGMENT_BITS: u32 = 16;
const LOW_HALF: u32 = 0xFFFF;

/// Word key kinds and the hash bits each keeps. Items hold vocabulary word ids.
pub const WORD_KEY_BITS: [(u8, u32); 5] = [(1, 30), (2, 30), (3, 28), (4, 28), (5, 29)];
/// Name key kinds and the hash bits each keeps. Items hold name places.
pub const NAME_KEY_BITS: [(u8, u32); 3] = [(7, 29), (8, 28), (9, 28)];
pub const RUN_KIND: u8 = 6;
pub const ACRONYM_KIND: u8 = 10;

/// The hash bits a kind keeps: trigram runs and acronyms keep all of them.
pub fn key_bits(kind: u8) -> u32 {
    WORD_KEY_BITS
        .iter()
        .chain(&NAME_KEY_BITS)
        .find(|&&(k, _)| k == kind)
        .map_or(HASH_BITS, |&(_, bits)| bits)
}

/// The lowest key of a kind whose hash starts with the same kept bits as `key`.
pub fn range_low(key: u64) -> u64 {
    let kind = (key >> HASH_BITS) as u8;
    let below = (1u64 << (HASH_BITS - key_bits(kind))) - 1;
    key & !below
}

/// How many buckets a table's kinds take together.
pub fn buckets(table: &[(u8, u32)]) -> usize {
    table
        .iter()
        .map(|&(_, bits)| 1usize << (bits - FRAGMENT_BITS))
        .sum()
}

/// A key's bucket within the table and its fragment, or None for a kind the table lacks.
pub fn slot(table: &[(u8, u32)], key: u64) -> Option<(usize, u32)> {
    let kind = (key >> HASH_BITS) as u8;
    let hash = key & ((1u64 << HASH_BITS) - 1);
    let mut base = 0;
    for &(k, bits) in table {
        let bucket_bits = bits - FRAGMENT_BITS;
        if k == kind {
            let bucket = (hash >> (HASH_BITS - bucket_bits)) as usize;
            let fragment = (hash >> (HASH_BITS - bits)) as u32 & LOW_HALF;
            return Some((base + bucket, fragment));
        }
        base += 1 << bucket_bits;
    }
    None
}

/// An item: a key's fragment over a word id or a place.
pub fn item(fragment: u32, id: u16) -> u32 {
    fragment << FRAGMENT_BITS | u32::from(id)
}

/// The ids under every key sharing `key`'s kept bits, each once, in ascending order.
fn found<'a>(table: &[(u8, u32)], off: &[u32], items: &'a [u32], key: u64) -> &'a [u32] {
    let Some((bucket, fragment)) = slot(table, key) else {
        return &[];
    };
    let all = &items[off[bucket] as usize..off[bucket + 1] as usize];
    let from = all.partition_point(|&i| i >> FRAGMENT_BITS < fragment);
    let to = all.partition_point(|&i| i >> FRAGMENT_BITS <= fragment);
    &all[from..to]
}

/// The vocabulary words under a word key, in word order.
pub fn words_under(c: &CardView, key: u64) -> impl Iterator<Item = usize> {
    found(
        &WORD_KEY_BITS,
        c.sug_word_key_off,
        c.sug_word_key_items,
        key,
    )
    .iter()
    .map(|&i| (i & LOW_HALF) as usize)
}

/// The places of the names under a name key, best first.
pub fn names_under(c: &CardView, key: u64) -> impl Iterator<Item = u16> {
    found(
        &NAME_KEY_BITS,
        c.sug_name_key_off,
        c.sug_name_key_items,
        key,
    )
    .iter()
    .map(|&i| (i & LOW_HALF) as u16)
}

/// The places of the names holding a three-letter run, best first, or None when no name
/// holds it.
pub fn names_with_run<'a>(c: &CardView<'a>, key: u64) -> Option<&'a [u16]> {
    let at = c.sug_run_keys.binary_search(&key).ok()?;
    Some(&c.sug_run_ranks[c.sug_run_off[at] as usize..c.sug_run_off[at + 1] as usize])
}

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_sharing_the_kept_bits_share_a_slot() {
        let kind = 1u64 << HASH_BITS;
        let key = kind | 0x00AB_CDEF_1234_5678;
        let near = key ^ 1;
        let far = key ^ (1 << (HASH_BITS - 30));
        assert_eq!(slot(&WORD_KEY_BITS, key), slot(&WORD_KEY_BITS, near));
        assert_ne!(slot(&WORD_KEY_BITS, key), slot(&WORD_KEY_BITS, far));
        assert_eq!(range_low(key), range_low(near));
        assert_eq!(slot(&WORD_KEY_BITS, 7u64 << HASH_BITS), None);
    }

    #[test]
    fn later_kinds_start_past_the_earlier_buckets() {
        let first = slot(&NAME_KEY_BITS, 8u64 << HASH_BITS).unwrap().0;
        assert_eq!(first, 1 << (29 - 16));
        assert_eq!(buckets(&NAME_KEY_BITS), (1 << 13) + (1 << 12) + (1 << 12));
    }
}
