//! Puts results in the order a search asks for and takes a page of them.

use std::cmp::Ordering;
use std::collections::BinaryHeap;
use std::ops::{ControlFlow, Range};

use super::{bits, runs::Cards};
use crate::layout::CardView;

/// Order-preserving `u64` encoding of a non-NaN `f64`, with `-0.0` normalized to `+0.0`.
#[inline]
fn f64_key(v: f64) -> u64 {
    let b = (v + 0.0).to_bits();
    if b >> 63 != 0 { !b } else { b ^ (1 << 63) }
}

/// Static upper bits of `Sort::key`'s tie-breaker (`p_name_rank`, `card_rank`).
#[inline]
fn tail_prefix(c: &CardView, i: usize) -> u64 {
    u64::from(c.p_name_rank[i]) << 44 | u64::from(c.card_rank[c.p_card[i] as usize]) << 26
}

/// Precomputed in-memory printing permutations built once at `LoadedSnapshot::open` for
/// the four most common non-name orders. Each stores one `u32` per printing (~444 KB on
/// 111k printings, ~1.7 MiB total) with zero snapshot format changes.
pub struct SortOrders {
    /// Nulls (`p_price < 0`) first, then non-null `p_price as f64` ascending.
    usd: Vec<u32>,
    usd_non_null: usize,
    /// Non-null `p_edhrec >= 0` ascending, then nulls (`p_edhrec < 0`) last.
    edhrec: Vec<u32>,
    edhrec_nulls: usize,
    /// `(p_released, p_setnum_rank)` ascending.
    released: Vec<u32>,
    /// Non-null `!p_mv1.is_nan()` ascending, then NaNs last.
    cmc: Vec<u32>,
    cmc_nulls: usize,
}

impl SortOrders {
    pub fn of(c: &CardView) -> SortOrders {
        let n = c.p_card.len();

        let mut usd_keys: Vec<(bool, u64, u64, u32, u32)> = (0..n)
            .map(|i| {
                let p = c.p_price[i];
                let non_null = p >= 0;
                let pk = if non_null { (p as f64).to_bits() } else { 0 };
                (non_null, pk, tail_prefix(c, i), c.rank_tail[i], i as u32)
            })
            .collect();
        usd_keys.sort_unstable();
        let usd_non_null = usd_keys.partition_point(|&(non_null, ..)| !non_null);
        let usd = usd_keys.into_iter().map(|(.., i)| i).collect();

        let mut edhrec_keys: Vec<(bool, i32, u64, u32, u32)> = (0..n)
            .map(|i| {
                let e = c.p_edhrec[i];
                let null = e < 0;
                (
                    null,
                    if null { 0 } else { e },
                    tail_prefix(c, i),
                    c.rank_tail[i],
                    i as u32,
                )
            })
            .collect();
        edhrec_keys.sort_unstable();
        let edhrec_nulls = edhrec_keys.partition_point(|&(null, ..)| !null);
        let edhrec = edhrec_keys.into_iter().map(|(.., i)| i).collect();

        let mut released_keys: Vec<(i32, u32, u64, u32, u32)> = (0..n)
            .map(|i| {
                (
                    c.p_released[i],
                    c.p_setnum_rank[i],
                    tail_prefix(c, i),
                    c.rank_tail[i],
                    i as u32,
                )
            })
            .collect();
        released_keys.sort_unstable();
        let released = released_keys.into_iter().map(|(.., i)| i).collect();

        let mut cmc_keys: Vec<(bool, u64, u64, u32, u32)> = (0..n)
            .map(|i| {
                let m = c.p_mv1[i];
                let null = m.is_nan();
                (
                    null,
                    if null { 0 } else { f64_key(m) },
                    tail_prefix(c, i),
                    c.rank_tail[i],
                    i as u32,
                )
            })
            .collect();
        cmc_keys.sort_unstable();
        let cmc_nulls = cmc_keys.partition_point(|&(null, ..)| !null);
        let cmc = cmc_keys.into_iter().map(|(.., i)| i).collect();

        SortOrders {
            usd,
            usd_non_null,
            edhrec,
            edhrec_nulls,
            released,
            cmc,
            cmc_nulls,
        }
    }
}

/// Visits `slice` either forward or in reverse primary-key runs (walking each equal-key run
/// forward so tie-breakers keep `(p_name_rank, card_rank, rank_tail)` ascending).
fn walk_segment<K: PartialEq>(
    slice: &[u32],
    reverse_runs: bool,
    key_of: impl Fn(usize) -> K,
    visit: &mut impl FnMut(usize) -> ControlFlow<()>,
) -> ControlFlow<()> {
    if !reverse_runs {
        for &i in slice {
            visit(i as usize)?;
        }
        return ControlFlow::Continue(());
    }
    let mut hi = slice.len();
    while hi > 0 {
        let k = key_of(slice[hi - 1] as usize);
        let lo = if hi == 1 || key_of(slice[hi - 2] as usize) != k {
            hi - 1
        } else {
            slice[..hi].partition_point(|&i| key_of(i as usize) != k)
        };
        for &i in &slice[lo..hi] {
            visit(i as usize)?;
        }
        hi = lo;
    }
    ControlFlow::Continue(())
}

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
    let most = page.end + cards.renamed.len();
    let words = (total > most).then(|| bits::words_with(firsts, most));
    let past = words.flatten().map_or(usize::MAX, |words| words * 64);
    let mut moved = Vec::new();
    for card in cards.renamed.iter().take_while(|card| card.first < past) {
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

    /// Walks a precomputed permutation for `Order::{Usd, Edhrec, Released, Cmc}` with early
    /// exit once `page.end` results are settled, preserving exact tie-breaks (`in_stock`,
    /// `today`, `rank_tail`, nulls-first/last).
    pub fn page_precomputed(
        &self,
        orders: &SortOrders,
        page: Range<usize>,
        mut accept: impl FnMut(usize) -> bool,
    ) -> Vec<usize> {
        if page.is_empty() {
            return Vec::new();
        }
        let c = self.c;
        let mut heap: BinaryHeap<Key> = BinaryHeap::with_capacity(page.end + 1);
        let mut visit = |i: usize| -> ControlFlow<()> {
            if heap.len() == page.end {
                let top = heap.peek().unwrap();
                if self.lower_bound_key(i) > *top {
                    return ControlFlow::Break(());
                }
            }
            if !accept(i) {
                return ControlFlow::Continue(());
            }
            let key = self.key(i, |_| None);
            if heap.len() < page.end {
                heap.push(key);
            } else if heap.peek().is_some_and(|top| key < *top) {
                heap.pop();
                heap.push(key);
            }
            ControlFlow::Continue(())
        };
        match (self.order, self.desc) {
            (Order::Usd, false) => {
                let _ = walk_segment(&orders.usd, false, |_| (), &mut visit);
            }
            (Order::Usd, true) => {
                if walk_segment(
                    &orders.usd[orders.usd_non_null..],
                    true,
                    |i| (c.p_price[i] as f64).to_bits(),
                    &mut visit,
                )
                .is_continue()
                {
                    let _ = walk_segment(
                        &orders.usd[..orders.usd_non_null],
                        false,
                        |_| (),
                        &mut visit,
                    );
                }
            }
            (Order::Edhrec, false) => {
                let _ = walk_segment(&orders.edhrec, false, |_| (), &mut visit);
            }
            (Order::Edhrec, true) => {
                if walk_segment(
                    &orders.edhrec[orders.edhrec_nulls..],
                    false,
                    |_| (),
                    &mut visit,
                )
                .is_continue()
                {
                    let _ = walk_segment(
                        &orders.edhrec[..orders.edhrec_nulls],
                        true,
                        |i| c.p_edhrec[i],
                        &mut visit,
                    );
                }
            }
            (Order::Released, false) => {
                let _ = walk_segment(&orders.released, false, |_| (), &mut visit);
            }
            (Order::Released, true) => {
                let _ = walk_segment(
                    &orders.released,
                    true,
                    |i| (c.p_released[i], c.p_setnum_rank[i]),
                    &mut visit,
                );
            }
            (Order::Cmc, false) => {
                let _ = walk_segment(&orders.cmc, false, |_| (), &mut visit);
            }
            (Order::Cmc, true) => {
                if walk_segment(
                    &orders.cmc[..orders.cmc_nulls],
                    true,
                    |i| f64_key(c.p_mv1[i]),
                    &mut visit,
                )
                .is_continue()
                {
                    let _ =
                        walk_segment(&orders.cmc[orders.cmc_nulls..], false, |_| (), &mut visit);
                }
            }
            _ => unreachable!("page_precomputed called for unsupported order"),
        }
        let sorted = heap.into_sorted_vec();
        sorted[page.start.min(sorted.len())..]
            .iter()
            .map(|key| key.i)
            .collect()
    }

    fn lower_bound_key(&self, i: usize) -> Key {
        let (k1, k2) = self.primary_key(i, |_| None);
        Key {
            k1,
            k2,
            tail: tail_prefix(self.c, i),
            i,
        }
    }

    fn primary_key(&self, i: usize, lowest: impl Fn(usize) -> Option<i64>) -> (f64, f64) {
        let (c, desc) = (self.c, self.desc);
        let int = |v: i32| (f64::from(v), v < 0);
        match self.order {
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
        }
    }

    fn key(&self, i: usize, lowest: impl Fn(usize) -> Option<i64>) -> Key {
        let c = self.c;
        let (k1, k2) = self.primary_key(i, lowest);
        let tail = tail_prefix(c, i)
            | u64::from(!super::get(self.in_stock, i)) << 25
            | u64::from(c.p_released[i] > self.today) << 24
            | u64::from(c.rank_tail[i]);
        Key { k1, k2, tail, i }
    }
}

#[cfg(kani)]
mod proofs;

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

    #[test]
    fn precomputed_sort_orders_match_sort_page_fuzz() {
        use std::collections::HashMap;

        use crate::query::results::{Pick, Prefer};
        use crate::query::{first_in, get, ones, set};

        let mut seed = 0xCAFE_BABE_DEAD_BEEFu64;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };

        let orders_to_test = [Order::Usd, Order::Edhrec, Order::Released, Order::Cmc];
        let prefers = [
            Prefer::Best,
            Prefer::UsdLow,
            Prefer::UsdHigh,
            Prefer::Newest,
            Prefer::Oldest,
            Prefer::Default,
        ];

        for trial in 0..40 {
            let num_cards = 20 + (next() as usize) % 60;
            let (mut card, _) = empty_sections();
            card.card_rank = (0..num_cards as u32).collect();
            // Shuffle card_rank with occasional duplicate card_rank on some trials.
            for i in (1..num_cards).rev() {
                let j = (next() as usize) % (i + 1);
                card.card_rank.swap(i, j);
            }

            let mut n = 0usize;
            for cid in 0..num_cards {
                let copies = 1 + (next() as usize) % 5;
                let base_name = (next() % 15) as u32;
                let base_edhrec = if next() % 5 == 0 {
                    -1
                } else {
                    (next() % 12) as i32
                };
                let base_mv = match next() % 8 {
                    0 => f64::NAN,
                    1 => -0.0,
                    2 => 0.0,
                    k => (k - 2) as f64 * 0.5,
                };
                for copy in 0..copies {
                    card.p_card.push(cid as u32);
                    // Occasionally rename a printing (e.g., flavor/split variant).
                    card.p_name_rank.push(if copy > 0 && next() % 7 == 0 {
                        (next() % 15) as u32
                    } else {
                        base_name
                    });
                    card.rank_tail.push((next() % 1000) as u32);
                    card.rank_oldest.push((next() % 100) as u32);
                    card.rank_newest.push((next() % 100) as u32);
                    card.rank_promo.push((next() % 100) as u32);
                    card.rank_atypical.push((next() % 100) as u32);
                    card.p_is_default.push((next() % 2) as u8);
                    card.p_ub.push((next() % 3) as u8);
                    card.p_price.push(if next() % 4 == 0 {
                        -1
                    } else {
                        (next() % 10) as i64 * 100
                    });
                    card.p_edhrec.push(base_edhrec);
                    card.p_released.push(19_000 + (next() % 15) as i32);
                    card.p_setnum_rank.push((next() % 8) as u32);
                    card.p_mv1.push(base_mv);
                    n += 1;
                }
            }

            let c = &card.view();
            let cards = Cards::of(c);
            let precomputed = SortOrders::of(c);
            let words = n.div_ceil(64);
            let mut listed = vec![0u64; words];
            let mut in_stock = vec![0u64; words];
            for i in 0..n {
                if next() % 3 != 0 {
                    set(&mut listed, i);
                    if next() % 2 == 0 {
                        set(&mut in_stock, i);
                    }
                }
            }
            let today = 19_007;
            let (firsts, total_cards) = cards.runs.firsts(&listed);
            let total_prints = bits::count(&listed);

            for &order in &orders_to_test {
                for desc in [false, true] {
                    let sort = Sort {
                        c,
                        today,
                        order,
                        desc,
                        in_stock: &in_stock,
                    };
                    // Test Unique::Prints across multiple pages including deep pages.
                    for (start, len) in [
                        (0, 1),
                        (0, 7),
                        (5, 10),
                        (total_prints.saturating_sub(5), 10),
                    ] {
                        let page = start..start.saturating_add(len).min(total_prints);
                        let expected = sort.page(ones(&listed), page.clone(), |_| None);
                        let actual =
                            sort.page_precomputed(&precomputed, page.clone(), |i| get(&listed, i));
                        assert_eq!(
                            actual, expected,
                            "prints mismatch trial={trial} desc={desc} page={page:?}"
                        );
                    }
                    // Test Unique::Cards across multiple prefer modes and pages.
                    let prefer = prefers[(next() as usize) % prefers.len()];
                    let pick = Pick { c, prefer, today };
                    let shown_for = |first: usize| pick.card(&cards, &listed, &in_stock, first);
                    for (start, len) in [(0, 1), (0, 7), (4, 8), (total_cards.saturating_sub(4), 8)]
                    {
                        let page = start..start.saturating_add(len).min(total_cards);
                        let expected =
                            sort.page(ones(&firsts).map(shown_for), page.clone(), |_| None);
                        let mut cache: HashMap<u32, u32> = HashMap::new();
                        let actual = sort.page_precomputed(&precomputed, page.clone(), |i| {
                            if !get(&listed, i) {
                                return false;
                            }
                            let cid = c.p_card[i];
                            let (s, e) = cards.range[cid as usize];
                            if s + 1 == e {
                                return true;
                            }
                            let shown = *cache.entry(cid).or_insert_with(|| {
                                let first = first_in(&listed, s as usize..e as usize).unwrap();
                                shown_for(first) as u32
                            });
                            shown as usize == i
                        });
                        assert_eq!(
                            actual, expected,
                            "cards mismatch trial={trial} desc={desc} page={page:?}"
                        );
                    }
                }
            }
        }
    }
}
