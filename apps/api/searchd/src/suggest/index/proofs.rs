//! Kani proofs of where the daemon keeps hashed keys (index.rs), for every 64-bit key.

use super::*;

// The range Postgres reads (keyRange in suggest-keys.ts) starts at range_low and holds
// every key sharing the kept bits.
fn a_slot_is_a_range(table: &[(u8, u32)]) {
    let (key, other): (u64, u64) = (kani::any(), kani::any());
    kani::assume(key >> HASH_BITS == other >> HASH_BITS);
    let found = slot(table, key);
    let kind = (key >> HASH_BITS) as u8;
    assert_eq!(found.is_some(), table.iter().any(|&(k, _)| k == kind));
    kani::assume(found.is_some());
    let low = range_low(key);
    let below = (1u64 << (HASH_BITS - key_bits(kind))) - 1;
    assert_eq!(
        found == slot(table, other),
        low <= other && other <= low + below
    );
    assert!(
        found.is_some_and(|(bucket, fragment)| bucket < buckets(table) && fragment <= LOW_HALF)
    );
}

#[kani::proof]
#[kani::unwind(9)]
fn a_word_keys_slot_is_its_range() {
    a_slot_is_a_range(&WORD_KEY_BITS);
}

#[kani::proof]
#[kani::unwind(9)]
fn a_name_keys_slot_is_its_range() {
    a_slot_is_a_range(&NAME_KEY_BITS);
}

#[kani::proof]
#[kani::unwind(9)]
fn two_kinds_never_share_a_bucket() {
    let (key, other): (u64, u64) = (kani::any(), kani::any());
    kani::assume(key >> HASH_BITS != other >> HASH_BITS);
    for table in [&WORD_KEY_BITS[..], &NAME_KEY_BITS[..]] {
        if let (Some((a, _)), Some((b, _))) = (slot(table, key), slot(table, other)) {
            assert!(a != b);
        }
    }
}

#[kani::proof]
#[kani::unwind(9)]
fn an_item_gives_back_its_fragment_and_id() {
    let (fragment, id): (u32, u16) = (kani::any(), kani::any());
    kani::assume(fragment <= LOW_HALF);
    assert_eq!(item(fragment, id) >> FRAGMENT_BITS, fragment);
    assert_eq!(item(fragment, id) & LOW_HALF, u32::from(id));
}
