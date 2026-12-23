//! `Interner` gives equal sequences one id and different ones different ids, whatever
//! collides and through its growth. Every list of 3 keys drawn from the 40 texts of up to 3
//! bytes over 0, 1 and 255 (in a normal run the 21 of up to 2 over 0, 1, 2 and 255), and 3
//! around the 8-byte word `hash` reads, in a table of 4 slots instead of 1,024, so the third
//! key grows it.

use super::*;

fn keys() -> Vec<Vec<u8>> {
    let full = std::env::var("LCB_PROOFS").as_deref() == Ok("full");
    let (bytes, most): (&[u8], _) = if full {
        (&[0, 1, 255], 3)
    } else {
        (&[0, 1, 2, 255], 2)
    };
    let mut keys = vec![Vec::new()];
    let mut from = 0;
    for _ in 0..most {
        let to = keys.len();
        for at in from..to {
            for byte in bytes {
                let mut longer: Vec<u8> = keys[at].clone();
                longer.push(*byte);
                keys.push(longer);
            }
        }
        from = to;
    }
    keys.extend([vec![0; 7], vec![0; 8], vec![0; 9]]);
    keys
}

#[test]
fn every_list_of_three_keys_gets_one_id_for_each() {
    let keys = keys();
    let mut homes = std::collections::HashSet::new();
    for a in 0..keys.len() {
        for b in 0..keys.len() {
            for c in 0..keys.len() {
                let mut interner = Interner {
                    items: Vec::new(),
                    off: vec![0],
                    slots: vec![None; 4],
                };
                let list = [a, b, c];
                let ids = list.map(|k| interner.intern(&keys[k]));
                assert_eq!(list.map(|k| interner.intern(&keys[k])), ids);
                for (x, id) in list.into_iter().zip(ids) {
                    assert_eq!(interner.get(id), keys[x]);
                    for (y, other) in list.into_iter().zip(ids) {
                        assert_eq!(id == other, x == y, "{:?} {:?}", keys[x], keys[y]);
                    }
                }
                assert!(interner.len() * 2 <= interner.slots.len());
                if interner.len() == 3 {
                    homes.insert(list.map(|k| hash(&keys[k]) & 3));
                }
            }
        }
    }
    // Every way three keys can collide in the first table came up.
    assert_eq!(homes.len(), 4 * 4 * 4);
}
