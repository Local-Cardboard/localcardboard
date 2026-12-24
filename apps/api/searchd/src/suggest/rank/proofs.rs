//! Kani proofs of the ranker's sort orders (rank.rs), for every value of the fields they
//! compare. A listed key is a fit less a penalty, or an acronym's rarity, so it is always a
//! finite number.

use super::*;

fn any_row(rank: u16) -> NameRow<'static> {
    let row_kind: u8 = kani::any();
    kani::assume(row_kind <= ROW_KIND_PRINTED_NAME);
    NameRow {
        rank,
        card: 0,
        name: b"",
        face: b"",
        folded: b"",
        spaced: b"",
        prior: kani::any(),
        row_kind,
        face_place: kani::any(),
        face_length: kani::any(),
        is_front: kani::any(),
        sets: 1,
        game_changer: false,
        word_count: 1,
    }
}

fn any_placed<'c>(row: &'c NameRow<'static>) -> Placed<'c, 'static> {
    let listed_key = kani::any::<bool>().then(|| {
        let key: f64 = kani::any();
        kani::assume(key.is_finite());
        key
    });
    Placed {
        listed_key,
        ..fit(row, kani::any())
    }
}

fn a_strict_total_order(order: fn(&Placed, &Placed) -> Ordering) {
    let ranks: [u16; 3] = kani::any();
    kani::assume(ranks[0] != ranks[1] && ranks[1] != ranks[2] && ranks[0] != ranks[2]);
    let rows = ranks.map(any_row);
    let (a, b, c) = (
        any_placed(&rows[0]),
        any_placed(&rows[1]),
        any_placed(&rows[2]),
    );
    assert!(order(&a, &b) != Ordering::Equal);
    assert_eq!(order(&a, &b), order(&b, &a).reverse());
    if order(&a, &b) == Ordering::Less && order(&b, &c) == Ordering::Less {
        assert_eq!(order(&a, &c), Ordering::Less);
    }
}

#[kani::proof]
fn list_order_is_a_strict_total_order() {
    a_strict_total_order(list_order);
}

#[kani::proof]
fn card_order_is_a_strict_total_order() {
    a_strict_total_order(card_order);
}

#[kani::proof]
fn face_order_is_a_strict_total_order() {
    a_strict_total_order(face_order);
}
