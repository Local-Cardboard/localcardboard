//! The ranker's small hash table (rank/dedup.rs) always has a free slot, so a lookup ends.
//! Kani proves it for the smallest table, with any keys and hashes. The test checks that
//! larger tables grow with what they are asked to hold.

use super::*;

// with_room gives at least 8 slots, so 4 entries fill the smallest table to its limit.
#[cfg(kani)]
const MOST: usize = 4;

// Any hashes at all, so long as equal keys share one, so `spread` could be any function.
#[cfg(kani)]
#[kani::proof]
#[kani::unwind(10)]
fn a_small_table_holds_what_was_added_and_always_has_room() {
    let keys: [u32; MOST] = kani::any();
    let hashes: [u32; MOST] = kani::any();
    let (asked, hash): (u32, u32) = (kani::any(), kani::any());
    for i in 0..MOST {
        // EMPTY marks a free slot. Ranks and card indexes stay far below it.
        kani::assume(keys[i] != EMPTY && keys[i] != asked);
        for j in 0..i {
            kani::assume(keys[i] != keys[j] || hashes[i] == hashes[j]);
        }
    }
    let mut slots = Slots::with_room(MOST);
    for i in 0..MOST {
        let added = (0..i).any(|j| keys[j] == keys[i]);
        match slots.probe(hashes[i], |held| held == keys[i] as usize) {
            Probe::Found(held) => assert!(added && held == keys[i] as usize),
            Probe::Free(slot) => {
                assert!(!added);
                slots.fill(slot, keys[i] as usize);
            }
        }
    }
    let missing = slots.probe(hash, |held| held == asked as usize);
    assert!(matches!(missing, Probe::Free(_)));
}

#[test]
fn a_table_has_twice_the_room_asked_for() {
    for most in 0..=20_000 {
        let slots = Slots::with_room(most);
        let size = slots.slots.len();
        assert!(size >= 2 * most && size.is_power_of_two(), "{most}");
        assert_eq!(slots.mask, size - 1);
    }
}

// `clash` gives many keys one hash, so a lookup walks past the others to a free slot.
#[test]
fn a_full_table_still_finds_each_entry_and_a_free_slot() {
    for most in 1..=200 {
        for clash in [1, 7, u32::MAX] {
            let mut slots = Slots::with_room(most);
            // Without a free slot the lookups below would never end.
            assert!(slots.slots.len() > most);
            for key in 0..most {
                match slots.probe(key as u32 % clash, |held| held == key) {
                    Probe::Free(slot) => slots.fill(slot, key),
                    Probe::Found(_) => panic!("{key} of {most} was never added"),
                }
            }
            for key in 0..most {
                let found = slots.probe(key as u32 % clash, |held| held == key);
                assert!(matches!(found, Probe::Found(held) if held == key));
            }
            let missing = slots.probe(0, |held| held == most);
            assert!(matches!(missing, Probe::Free(_)));
        }
    }
}
