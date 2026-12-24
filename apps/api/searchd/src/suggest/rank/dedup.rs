//! Keeps one row per card and face, and the small hash table it uses.

use super::*;

const EMPTY: u32 = u32::MAX;

enum Probe {
    Found(usize),
    Free(usize),
}

// An open-addressed table of indexes or keys, for the per-card and per-face maps. It is
// sized for the most entries it will hold, so it never fills.
struct Slots {
    slots: Vec<u32>,
    mask: usize,
}

impl Slots {
    fn with_room(most: usize) -> Self {
        let size = (most * 2).max(8).next_power_of_two();
        Slots {
            slots: vec![EMPTY; size],
            mask: size - 1,
        }
    }

    fn probe(&self, hash: u32, mut same: impl FnMut(usize) -> bool) -> Probe {
        let mut at = hash as usize & self.mask;
        loop {
            let held = self.slots[at];
            if held == EMPTY {
                return Probe::Free(at);
            }
            if same(held as usize) {
                return Probe::Found(held as usize);
            }
            at = (at + 1) & self.mask;
        }
    }

    fn fill(&mut self, slot: usize, value: usize) {
        self.slots[slot] = value as u32;
    }
}

fn spread(key: u32) -> u32 {
    (u64::from(key).wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 32) as u32
}

fn face_hash(row: &NameRow) -> u32 {
    let mut hash: u32 = if is_alias(row) {
        0x811C_9DC5
    } else {
        0x050C_5D1F
    };
    for &byte in row.face {
        hash = (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193);
    }
    spread(hash)
}

/// A set of row ranks or card indexes.
pub(super) struct KeySet(Slots);

impl KeySet {
    pub(super) fn with_room(most: usize) -> Self {
        KeySet(Slots::with_room(most))
    }

    /// Adds the key. False when it was there already.
    pub(super) fn insert(&mut self, key: u32) -> bool {
        match self.0.probe(spread(key), |held| held == key as usize) {
            Probe::Found(_) => false,
            Probe::Free(slot) => {
                self.0.fill(slot, key as usize);
                true
            }
        }
    }

    pub(super) fn contains(&self, key: u32) -> bool {
        matches!(
            self.0.probe(spread(key), |held| held == key as usize),
            Probe::Found(_)
        )
    }
}

pub(super) struct Deduped<'c, 'a> {
    pub(super) placed: Vec<Placed<'c, 'a>>,
    pub(super) lit_faces: usize,
    pub(super) strong_anchor: bool,
}

struct FaceGroup {
    best: usize,
    count: u32,
    whole_count: u32,
}

// One name per card, then one per face: a face several cards share is listed once.
pub(super) fn dedup<'c, 'a>(rows: &[Placed<'c, 'a>]) -> Deduped<'c, 'a> {
    let mut by_card: Vec<Placed> = Vec::with_capacity(rows.len());
    let mut card_slots = Slots::with_room(rows.len());
    let mut card_at: Vec<usize> = Vec::with_capacity(rows.len());
    for row in rows {
        let card = row.row.card;
        match card_slots.probe(spread(card), |i| by_card[i].row.card == card) {
            Probe::Found(i) => {
                if card_order(row, &by_card[i]) == Ordering::Less {
                    by_card[i] = *row;
                }
                card_at.push(i);
            }
            Probe::Free(slot) => {
                card_slots.fill(slot, by_card.len());
                card_at.push(by_card.len());
                by_card.push(*row);
            }
        }
    }
    for (row, &i) in rows.iter().zip(&card_at) {
        let held = &mut by_card[i];
        if row.whole && row.tier == held.tier {
            held.whole = true;
        }
    }
    let mut groups: Vec<FaceGroup> = Vec::with_capacity(by_card.len());
    let mut face_slots = Slots::with_room(by_card.len());
    for (i, row) in by_card.iter().enumerate() {
        let is_whole = u32::from(row.row.row_kind == ROW_KIND_CARD);
        let probe = face_slots.probe(face_hash(row.row), |g| {
            same_face(by_card[groups[g].best].row, row.row)
        });
        match probe {
            Probe::Free(slot) => {
                face_slots.fill(slot, groups.len());
                groups.push(FaceGroup {
                    best: i,
                    count: 1,
                    whole_count: is_whole,
                });
            }
            Probe::Found(g) => {
                let group = &mut groups[g];
                group.count += 1;
                group.whole_count += is_whole;
                if face_order(row, &by_card[group.best]) == Ordering::Less {
                    group.best = i;
                }
            }
        }
    }
    let mut placed = Vec::with_capacity(groups.len());
    let mut lit_faces = 0;
    let mut strong_anchor = false;
    for group in &groups {
        let mut row = by_card[group.best];
        row.shared = group.count != 1 && group.whole_count != 1;
        if row.tier < FUZZY {
            lit_faces += 1;
            if row.tier <= ALIAS_THE_EXACT
                || row.tier == ACRONYM
                || row.tier == OUT_OF_ORDER_ALL
                || row.tier == OUT_OF_ORDER
                || (row.tier == WORD && row.whole)
            {
                strong_anchor = true;
            }
        }
        placed.push(row);
    }
    Deduped {
        placed,
        lit_faces,
        strong_anchor,
    }
}

#[cfg(any(test, kani))]
mod proofs;
