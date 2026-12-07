//! Interning without a second copy: each distinct sequence (a string's bytes, a tuple's
//! ids) lives once in one arena, and an open-addressing table of arena ids finds it again.

use bytemuck::Pod;

/// Distinct sequences of `T`, numbered from 0 in the order first seen.
pub struct Interner<T> {
    items: Vec<T>,
    off: Vec<u32>,
    /// Id + 1 of the sequence in each slot; 0 for an empty slot.
    slots: Vec<u32>,
}

impl<T: Pod> Default for Interner<T> {
    fn default() -> Self {
        Interner {
            items: Vec::new(),
            off: vec![0],
            slots: vec![0; 1024],
        }
    }
}

fn hash(bytes: &[u8]) -> u64 {
    // FxHash's multiply-rotate over 8-byte words, then a final mix.
    const K: u64 = 0x517c_c1b7_2722_0a95;
    let mut h = bytes.len() as u64;
    let (words, rest) = bytes.as_chunks::<8>();
    for word in words {
        h = (h.rotate_left(5) ^ u64::from_le_bytes(*word)).wrapping_mul(K);
    }
    let mut tail = [0; 8];
    tail[..rest.len()].copy_from_slice(rest);
    h = (h.rotate_left(5) ^ u64::from_le_bytes(tail)).wrapping_mul(K);
    h ^ (h >> 29)
}

impl<T: Pod> Interner<T> {
    pub fn len(&self) -> usize {
        self.off.len() - 1
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn get(&self, id: u32) -> &[T] {
        &self.items[self.off[id as usize] as usize..self.off[id as usize + 1] as usize]
    }

    pub fn intern(&mut self, key: &[T]) -> u32 {
        let bytes: &[u8] = bytemuck::cast_slice(key);
        let mask = self.slots.len() - 1;
        let mut at = hash(bytes) as usize & mask;
        loop {
            match self.slots[at] {
                0 => break,
                slot if bytemuck::cast_slice::<T, u8>(self.get(slot - 1)) == bytes => {
                    return slot - 1;
                }
                _ => at = (at + 1) & mask,
            }
        }
        let id = self.len() as u32;
        self.items.extend_from_slice(key);
        self.off
            .push(u32::try_from(self.items.len()).expect("an interner over 4 GiB"));
        self.slots[at] = id + 1;
        if self.len() * 2 > self.slots.len() {
            self.grow();
        }
        id
    }

    fn grow(&mut self) {
        let mut slots = vec![0; self.slots.len() * 2];
        let mask = slots.len() - 1;
        for id in 0..self.len() as u32 {
            let mut at = hash(bytemuck::cast_slice(self.get(id))) as usize & mask;
            while slots[at] != 0 {
                at = (at + 1) & mask;
            }
            slots[at] = id + 1;
        }
        self.slots = slots;
    }

    /// The arena and offsets, the lookup table dropped.
    pub fn into_parts(self) -> (Vec<T>, Vec<u32>) {
        (self.items, self.off)
    }
}

/// Strings, interned as UTF-8 bytes.
#[derive(Default)]
pub struct Strings(Interner<u8>);

impl Strings {
    pub fn intern(&mut self, text: &str) -> i32 {
        self.0.intern(text.as_bytes()) as i32
    }

    pub fn opt(&mut self, text: Option<&str>) -> i32 {
        text.map_or(-1, |text| self.intern(text))
    }

    /// The strings in byte order, and each old id's new one.
    pub fn sorted(self) -> (Vec<u8>, Vec<u32>, Vec<u32>) {
        let strings = self.0;
        let mut order: Vec<u32> = (0..strings.len() as u32).collect();
        order.sort_unstable_by(|&a, &b| strings.get(a).cmp(strings.get(b)));
        let mut new_id = vec![0; order.len()];
        let mut bytes = Vec::with_capacity(strings.items.len());
        let mut off = Vec::with_capacity(order.len() + 1);
        off.push(0);
        for (new, &old) in order.iter().enumerate() {
            new_id[old as usize] = new as u32;
            bytes.extend_from_slice(strings.get(old));
            off.push(bytes.len() as u32);
        }
        (bytes, off, new_id)
    }
}

/// Rewrites string ids to the sorted table's, leaving -1 (null) alone.
pub fn remap(ids: &mut [i32], new_id: &[u32]) {
    for id in ids.iter_mut().filter(|id| **id >= 0) {
        *id = new_id[*id as usize] as i32;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_each_sequence_once_across_growth() {
        let mut strings = Strings::default();
        let words: Vec<String> = (0..5000).map(|i| format!("word {i}")).collect();
        let ids: Vec<i32> = words.iter().map(|w| strings.intern(w)).collect();
        let again: Vec<i32> = words.iter().map(|w| strings.intern(w)).collect();
        assert_eq!(ids, again);
        assert_eq!(strings.0.len(), 5000);
        assert_eq!(strings.intern(""), 5000);
        assert_eq!(strings.opt(None), -1);
    }

    #[test]
    fn sorts_strings_by_bytes_and_maps_old_ids() {
        let mut strings = Strings::default();
        let pear = strings.intern("pear");
        let apple = strings.intern("apple");
        let accented = strings.intern("éclair");
        let (bytes, off, new_id) = strings.sorted();
        let text = |id: u32| {
            std::str::from_utf8(&bytes[off[id as usize] as usize..off[id as usize + 1] as usize])
                .unwrap()
                .to_owned()
        };
        assert_eq!(text(new_id[apple as usize]), "apple");
        assert_eq!(text(new_id[pear as usize]), "pear");
        assert_eq!(
            (0..3).map(text).collect::<Vec<_>>(),
            ["apple", "pear", "éclair"]
        );
        let mut column = vec![pear, -1, accented];
        remap(&mut column, &new_id);
        assert_eq!(column, [1, -1, 2]);
    }

    #[test]
    fn tuples_compare_by_value() {
        let mut tuples = Interner::<i32>::default();
        let a = tuples.intern(&[1, -1, 3]);
        let b = tuples.intern(&[1, -1]);
        assert_ne!(a, b);
        assert_eq!(tuples.intern(&[1, -1, 3]), a);
        assert_eq!(tuples.intern(&[]), 2);
        assert_eq!(tuples.get(a), [1, -1, 3]);
    }
}
