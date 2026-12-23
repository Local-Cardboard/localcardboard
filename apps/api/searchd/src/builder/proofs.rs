//! The suggest index's slots (suggest/index.rs), for every key.

use crate::suggest::index::{HASH_BITS, NAME_KEY_BITS, WORD_KEY_BITS, buckets, key_bits, slot};

/// Two keys of a table share a slot exactly when their kinds match and so do the bits their
/// kind keeps, and every slot's bucket lies inside the table. Bounds: none, every u64.
fn slots_are_one_to_one(table: &[(u8, u32)]) {
    let (a, b): (u64, u64) = (kani::any(), kani::any());
    let kind = |key: u64| (key >> HASH_BITS) as u8;
    let listed = |key: u64| table.iter().any(|&(k, _)| k == kind(key));
    assert!(slot(table, a).is_some() == listed(a));
    kani::assume(listed(a) && listed(b));
    let kept = |key: u64| key >> (HASH_BITS - key_bits(kind(key)));
    let (at_a, at_b) = (slot(table, a).unwrap(), slot(table, b).unwrap());
    assert!((at_a == at_b) == (kind(a) == kind(b) && kept(a) == kept(b)));
    assert!(at_a.0 < buckets(table) && at_a.1 <= 0xFFFF);
}

#[kani::proof]
#[kani::unwind(7)]
fn word_key_slots_are_one_to_one() {
    slots_are_one_to_one(&WORD_KEY_BITS);
}

#[kani::proof]
#[kani::unwind(7)]
fn name_key_slots_are_one_to_one() {
    slots_are_one_to_one(&NAME_KEY_BITS);
}
