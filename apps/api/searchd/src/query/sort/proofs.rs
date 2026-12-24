//! Kani proofs of the sort keys in `sort.rs`. Run one with
//! `cargo kani --lib -Z stubbing --harness <name>`.
//!
//! They run the real `Sort::key`, `keyed` and `Key::cmp` on any two or three printings,
//! with every column they read free. The packed tie-break needs fewer than 2^18 cards, 2^20
//! names and 2^24 printings, which nothing in the snapshot's checks makes sure of.

use super::*;
use crate::layout::CardSections;

const ORDERS: [Order; 14] = [
    Order::Name,
    Order::Cmc,
    Order::Released,
    Order::Power,
    Order::Toughness,
    Order::Edhrec,
    Order::Rarity,
    Order::Set,
    Order::Artist,
    Order::Penny,
    Order::Spoiled,
    Order::Color,
    Order::Usd,
    Order::ShopPrice,
];

fn any_key() -> Key {
    let key = Key {
        k1: kani::any(),
        k2: kani::any(),
        tail: kani::any(),
        i: 0,
    };
    kani::assume(!key.k1.is_nan() && !key.k2.is_nan());
    key
}

/// Keys without a NaN are in one order, whatever they hold.
#[kani::proof]
fn keys_are_in_one_total_order() {
    let (a, b, c) = (any_key(), any_key(), any_key());
    assert_eq!(a.cmp(&b), b.cmp(&a).reverse());
    if a <= b && b <= c {
        assert!(a <= c);
    }
    let same = a.k1 == b.k1 && a.k2 == b.k2 && a.tail == b.tail;
    assert_eq!(a == b, same);
}

/// A printing with nothing there never ties with one that has a finite value, and comes on
/// the side it was asked to.
#[kani::proof]
fn nothing_never_ties_with_a_value() {
    let v: f64 = kani::any();
    kani::assume(v.is_finite());
    let (desc, first): (bool, bool) = (kani::any(), kani::any());
    let (null, value) = (keyed(0.0, true, desc, first), keyed(v, false, desc, first));
    assert_eq!(null < value, first);
    assert_eq!(null > value, !first);
    let other: f64 = kani::any();
    kani::assume(!other.is_nan());
    let other_key = keyed(other, false, desc, first);
    assert_eq!(value < other_key, if desc { v > other } else { v < other });
}

/// Every column `key` reads, for two printings of two cards.
struct Columns {
    ints: [[i32; 2]; 7],
    ranks: [[u32; 2]; 4],
    stats: [[f64; 2]; 3],
    price: [i64; 2],
    today: i32,
    in_stock: [u64; 1],
    lowest: [Option<i64>; 2],
    order: Order,
    desc: bool,
}

impl Columns {
    fn any() -> Columns {
        let at: usize = kani::any();
        kani::assume(at < ORDERS.len());
        Columns {
            ints: kani::any(),
            ranks: kani::any(),
            stats: kani::any(),
            price: kani::any(),
            today: kani::any(),
            in_stock: [kani::any()],
            lowest: kani::any(),
            order: ORDERS[at],
            desc: kani::any(),
        }
    }

    /// The keys of both printings, by the real `key`.
    fn keys(&self) -> [Key; 2] {
        let sections = CardSections::default();
        let mut c = sections.view();
        c.p_card = &[0, 1];
        c.p_name_rank = &self.ranks[0];
        c.card_rank = &self.ranks[1];
        c.rank_tail = &self.ranks[2];
        c.p_setnum_rank = &self.ranks[3];
        c.p_released = &self.ints[0];
        c.p_edhrec = &self.ints[1];
        c.p_rarity_place = &self.ints[2];
        c.p_artist_rank = &self.ints[3];
        c.p_penny = &self.ints[4];
        c.p_spoiled = &self.ints[5];
        c.p_colour_place = &self.ints[6];
        c.p_mv1 = &self.stats[0];
        c.p_power = &self.stats[1];
        c.p_toughness = &self.stats[2];
        c.p_price = &self.price;
        let sort = Sort {
            c: &c,
            today: self.today,
            order: self.order,
            desc: self.desc,
            in_stock: &self.in_stock,
        };
        [0, 1].map(|i| sort.key(i, |i| self.lowest[i]))
    }

    /// What breaks a tie between printings, field by field.
    fn ties(&self, i: usize) -> (u32, u32, bool, bool, u32) {
        (
            self.ranks[0][i],
            self.ranks[1][i],
            self.in_stock[0] >> i & 1 == 0,
            self.ints[0][i] > self.today,
            self.ranks[2][i],
        )
    }
}

/// No order gives a key that holds NaN.
#[kani::proof]
#[kani::unwind(9)]
fn no_sort_key_holds_nan() {
    for key in Columns::any().keys() {
        assert!(!key.k1.is_nan() && !key.k2.is_nan());
    }
}

/// Packed into one number, a tie-break orders printings as its fields do in turn: name,
/// card, in stock, already out, then the plain preference.
#[kani::proof]
#[kani::unwind(9)]
fn the_packed_tie_break_orders_as_its_fields_do() {
    let columns = Columns::any();
    for i in 0..2 {
        kani::assume(columns.ranks[0][i] < 1 << 20);
        kani::assume(columns.ranks[1][i] < 1 << 18);
        kani::assume(columns.ranks[2][i] < 1 << 24);
    }
    let [a, b] = columns.keys();
    assert_eq!(a.tail.cmp(&b.tail), columns.ties(0).cmp(&columns.ties(1)));
}

/// One card more than 2^18 breaks it, so the proof above can fail.
#[kani::proof]
#[kani::unwind(9)]
#[kani::should_panic]
fn the_packed_tie_break_breaks_past_its_bounds() {
    let columns = Columns::any();
    for i in 0..2 {
        kani::assume(columns.ranks[0][i] < 1 << 20);
        kani::assume(columns.ranks[1][i] <= 1 << 18);
        kani::assume(columns.ranks[2][i] < 1 << 24);
    }
    let [a, b] = columns.keys();
    assert_eq!(a.tail.cmp(&b.tail), columns.ties(0).cmp(&columns.ties(1)));
}
