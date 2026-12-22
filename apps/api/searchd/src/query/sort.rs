//! Puts results in the order a search asks for and takes a page of them.

use std::cmp::Ordering;
use std::collections::BinaryHeap;
use std::ops::Range;

use super::runs::Cards;
use crate::layout::CardView;

#[derive(Clone, Copy, PartialEq)]
pub enum Order {
    Name,
    Cmc,
    Released,
    Power,
    Toughness,
    Edhrec,
    Rarity,
    Set,
    Artist,
    Penny,
    Spoiled,
    Color,
    Usd,
    ShopPrice,
}

#[derive(Clone, Copy)]
struct Key {
    k1: f64,
    k2: f64,
    tail: u64,
    i: usize,
}

impl PartialEq for Key {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}

impl Eq for Key {}

impl PartialOrd for Key {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Key {
    fn cmp(&self, other: &Self) -> Ordering {
        let by = |a: f64, b: f64| {
            if a == b {
                Ordering::Equal
            } else if a < b {
                Ordering::Less
            } else {
                Ordering::Greater
            }
        };
        by(self.k1, other.k1)
            .then(by(self.k2, other.k2))
            .then(self.tail.cmp(&other.tail))
    }
}

fn keyed(v: f64, null: bool, desc: bool, nulls_first: bool) -> f64 {
    if null {
        if nulls_first {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        }
    } else if desc {
        -v
    } else {
        v
    }
}

/// A page of cards in name order. Cards already lie in that order, by the first of their
/// printings in `firsts`, except one shown by a printing that goes by another name.
pub fn by_name(
    c: &CardView,
    cards: &Cards,
    (firsts, total): (&mut [u64], usize),
    page: Range<usize>,
    shown_for: impl Fn(usize) -> usize,
) -> Vec<usize> {
    // A card shown by another name only matters if it leaves or lands before the page's
    // end, however many of them leave.
    let (mut held, most) = (0, page.end + cards.renamed.len());
    let past = if total > most {
        let word = firsts.iter().position(|word| {
            held += word.count_ones() as usize;
            held >= most
        });
        word.map_or(usize::MAX, |w| (w + 1) * 64)
    } else {
        usize::MAX
    };
    let mut moved = Vec::new();
    for card in cards.renamed.iter().take_while(|card| card.earliest < past) {
        let run = card.first..card.first + card.places.len();
        let Some(first) = super::first_in(firsts, run) else {
            continue;
        };
        let shown = shown_for(first);
        if let Some(place) = card.places[shown - card.first] {
            firsts[first / 64] &= !(1 << (first % 64));
            let rank = c.card_rank[c.p_card[shown] as usize];
            moved.push((place, c.p_name_rank[shown], rank, shown));
        }
    }
    moved.sort_unstable();

    let mut rows = Vec::with_capacity(page.len());
    let (mut skip, mut from) = (page.start, 0);
    let ends = moved
        .iter()
        .map(|&(place, _, _, shown)| (place, Some(shown)));
    for (to, shown) in ends.chain([(c.p_card.len(), None)]) {
        let words = firsts.iter().enumerate();
        for (w, &word) in words.take(to.div_ceil(64)).skip(from / 64) {
            let mut word = word;
            if w == from / 64 {
                word &= !0 << (from % 64);
            }
            if w == to / 64 {
                word &= (1 << (to % 64)) - 1;
            }
            if skip > 0 {
                let count = word.count_ones() as usize;
                if skip >= count {
                    skip -= count;
                    continue;
                }
                for _ in 0..std::mem::take(&mut skip) {
                    word &= word - 1;
                }
            }
            while word != 0 {
                rows.push(shown_for(w * 64 + word.trailing_zeros() as usize));
                if rows.len() == page.len() {
                    return rows;
                }
                word &= word - 1;
            }
        }
        from = to;
        match shown {
            Some(_) if skip > 0 => skip -= 1,
            Some(shown) => rows.push(shown),
            None => {}
        }
        if rows.len() == page.len() {
            break;
        }
    }
    rows
}

pub struct Sort<'a> {
    pub c: &'a CardView<'a>,
    pub today: i32,
    pub order: Order,
    pub desc: bool,
    pub in_stock: &'a [u64],
}

impl Sort<'_> {
    /// The printings on a page of `results`, where `lowest` gives a result's lowest price
    /// at a shop in cents.
    pub fn page(
        &self,
        results: impl Iterator<Item = usize>,
        page: Range<usize>,
        lowest: impl Fn(usize) -> Option<i64>,
    ) -> Vec<usize> {
        let mut heap: BinaryHeap<Key> = BinaryHeap::with_capacity(page.end + 1);
        for i in results {
            let key = self.key(i, &lowest);
            if heap.len() < page.end {
                heap.push(key);
            } else if heap.peek().is_some_and(|top| key < *top) {
                heap.pop();
                heap.push(key);
            }
        }
        let sorted = heap.into_sorted_vec();
        sorted[page.start.min(sorted.len())..]
            .iter()
            .map(|key| key.i)
            .collect()
    }

    fn key(&self, i: usize, lowest: impl Fn(usize) -> Option<i64>) -> Key {
        let (c, desc) = (self.c, self.desc);
        let int = |v: i32| (f64::from(v), v < 0);
        let (k1, k2) = match self.order {
            Order::Name => (keyed(f64::from(c.p_name_rank[i]), false, desc, false), 0.0),
            Order::Cmc => (keyed(c.p_mv1[i], c.p_mv1[i].is_nan(), desc, false), 0.0),
            Order::Released => (
                keyed(f64::from(c.p_released[i]), false, desc, false),
                keyed(f64::from(c.p_setnum_rank[i]), false, desc, false),
            ),
            Order::Power => (keyed(c.p_power[i], c.p_power[i].is_nan(), desc, !desc), 0.0),
            Order::Toughness => (
                keyed(c.p_toughness[i], c.p_toughness[i].is_nan(), desc, !desc),
                0.0,
            ),
            Order::Edhrec => {
                let (v, null) = int(c.p_edhrec[i]);
                (keyed(v, null, desc, desc), 0.0)
            }
            Order::Rarity => {
                let (v, null) = int(c.p_rarity_place[i]);
                (keyed(v, null, desc, false), 0.0)
            }
            Order::Set => (
                keyed(f64::from(c.p_setnum_rank[i]), false, desc, false),
                0.0,
            ),
            Order::Artist => {
                let (v, null) = int(c.p_artist_rank[i]);
                (keyed(v, null, desc, false), 0.0)
            }
            Order::Penny => {
                let (v, null) = int(c.p_penny[i]);
                (keyed(v, null, desc, desc), 0.0)
            }
            Order::Spoiled => (keyed(f64::from(c.p_spoiled[i]), false, desc, false), 0.0),
            Order::Color => {
                let (v, null) = int(c.p_colour_place[i]);
                (keyed(v, null, desc, false), 0.0)
            }
            Order::Usd => (
                keyed(c.p_price[i] as f64, c.p_price[i] < 0, desc, !desc),
                0.0,
            ),
            Order::ShopPrice => {
                let lowest = lowest(i);
                (
                    keyed(lowest.unwrap_or(0) as f64, lowest.is_none(), desc, false),
                    0.0,
                )
            }
        };
        let tail = u64::from(c.p_name_rank[i]) << 44
            | u64::from(c.card_rank[c.p_card[i] as usize]) << 26
            | u64::from(!super::get(self.in_stock, i)) << 25
            | u64::from(c.p_released[i] > self.today) << 24
            | u64::from(c.rank_tail[i]);
        Key { k1, k2, tail, i }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::runs::Renamed;
    use crate::testing::empty_sections;

    /// Six cards of two printings, by name. Card 1's second printing goes by card 3's
    /// name, and card 4's by a name after every other.
    #[test]
    fn moves_a_card_shown_by_another_name() {
        let (mut card, _) = empty_sections();
        card.p_card = (0..12).map(|i| i / 2).collect();
        card.card_rank = vec![0, 5, 2, 3, 4, 1];
        card.p_name_rank = vec![10, 10, 20, 40, 30, 30, 40, 40, 50, 90, 60, 60];
        let c = &card.view();
        let cards = Cards::of(c);
        let renamed: Vec<(usize, &[Option<usize>])> = (cards.renamed.iter())
            .map(|Renamed { first, places, .. }| (*first, places.as_slice()))
            .collect();
        assert_eq!(
            renamed,
            [(2, &[None, Some(8)][..]), (8, &[None, Some(12)][..])]
        );

        let every = [0b1111_1111_1111];
        let second = |first: usize| cards.runs.end(first);
        let whole = [1, 5, 7, 3, 11, 9];
        for start in 0..whole.len() {
            for end in start + 1..=whole.len() {
                let (mut firsts, count) = cards.runs.firsts(&every);
                assert_eq!(count, whole.len());
                assert_eq!(
                    by_name(c, &cards, (&mut firsts, count), start..end, second),
                    whole[start..end]
                );
            }
        }
        let (mut firsts, _) = cards.runs.firsts(&every);
        assert_eq!(
            by_name(c, &cards, (&mut firsts, 6), 0..6, |first| first),
            [0, 2, 4, 6, 8, 10]
        );
    }
}
