//! Puts results in the order a search asks for and takes a page of them.

use std::borrow::Cow;
use std::cmp::{Ordering, Reverse};
use std::collections::BinaryHeap;
use std::ops::Range;

use super::{bits, first_in, get, runs::Cards};
use crate::layout::CardView;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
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

pub const STATIC_ORDERS: usize = 12;

impl Order {
    pub fn static_index(self) -> Option<usize> {
        Some(match self {
            Order::Cmc => 0,
            Order::Released => 1,
            Order::Power => 2,
            Order::Toughness => 3,
            Order::Edhrec => 4,
            Order::Rarity => 5,
            Order::Set => 6,
            Order::Artist => 7,
            Order::Penny => 8,
            Order::Spoiled => 9,
            Order::Color => 10,
            Order::Usd => 11,
            Order::Name | Order::ShopPrice => return None,
        })
    }

    pub fn nulls_first(self, desc: bool) -> bool {
        match self {
            Order::Power | Order::Toughness | Order::Usd => !desc,
            Order::Edhrec | Order::Penny => desc,
            _ => false,
        }
    }
}

/// Precomputed permutation of all printings for one static `Order`, built lazily on first use.
pub struct SortedOrder {
    /// Non-null printings (`0..null_start`) sorted by primary key ASC then static tie-break ASC,
    /// followed by null printings (`null_start..n`) sorted by static tie-break ASC.
    pub order: Box<[u32]>,
    pub null_start: usize,
    /// Boundaries `0 = g[0] < g[1] < ... < g[m] = null_start` of equal primary-key groups
    /// within `order[..null_start]`. Empty if every printing in `0..null_start` has a distinct
    /// primary key (so `desc` can simply walk `order[..null_start]` in reverse).
    pub groups: Box<[u32]>,
    /// True if an edge case (non-finite float or rank overflow) requires falling back to `Sort::page`.
    pub fallback: bool,
}

#[inline]
fn static_tie(c: &CardView, i: usize) -> (u32, u32, u32) {
    (
        c.p_name_rank[i],
        c.card_rank[c.p_card[i] as usize],
        c.rank_tail[i],
    )
}

fn build_groups(order: &[u32], same: impl Fn(usize, usize) -> bool) -> Box<[u32]> {
    let n = order.len();
    if n < 2 {
        return Box::new([]);
    }
    let has_tie = order.windows(2).any(|w| same(w[0] as usize, w[1] as usize));
    if !has_tie {
        return Box::new([]);
    }
    let mut groups = Vec::new();
    groups.push(0);
    for at in 1..n {
        if !same(order[at - 1] as usize, order[at] as usize) {
            groups.push(at as u32);
        }
    }
    groups.push(n as u32);
    groups.into_boxed_slice()
}

fn same_primary(c: &CardView, order: Order, a: usize, b: usize) -> bool {
    match order {
        Order::Cmc => (c.p_mv1[a] + 0.0).to_bits() == (c.p_mv1[b] + 0.0).to_bits(),
        Order::Released => {
            c.p_released[a] == c.p_released[b] && c.p_setnum_rank[a] == c.p_setnum_rank[b]
        }
        Order::Power => (c.p_power[a] + 0.0).to_bits() == (c.p_power[b] + 0.0).to_bits(),
        Order::Toughness => {
            (c.p_toughness[a] + 0.0).to_bits() == (c.p_toughness[b] + 0.0).to_bits()
        }
        Order::Edhrec => c.p_edhrec[a] == c.p_edhrec[b],
        Order::Rarity => c.p_rarity_place[a] == c.p_rarity_place[b],
        Order::Set => c.p_setnum_rank[a] == c.p_setnum_rank[b],
        Order::Artist => c.p_artist_rank[a] == c.p_artist_rank[b],
        Order::Penny => c.p_penny[a] == c.p_penny[b],
        Order::Spoiled => c.p_spoiled[a] == c.p_spoiled[b],
        Order::Color => c.p_colour_place[a] == c.p_colour_place[b],
        Order::Usd => (c.p_price[a] as f64).to_bits() == (c.p_price[b] as f64).to_bits(),
        Order::Name | Order::ShopPrice => false,
    }
}

fn sort_if_unsorted(slice: &mut [u32], c: &CardView) {
    if slice
        .windows(2)
        .any(|w| static_tie(c, w[0] as usize) > static_tie(c, w[1] as usize))
    {
        // Printings are already nearly in static tie-break order (except renamed cards),
        // so Rust's driftsort finishes in linear time.
        slice.sort_by_key(|&i| static_tie(c, i as usize));
    }
}

fn counting_sort_nullable(c: &CardView, col: &[i32]) -> Option<SortedOrder> {
    let n = col.len();
    let mut max_val: i32 = -1;
    let mut null_count = 0usize;
    for &v in col {
        if v < 0 {
            null_count += 1;
        } else if v > max_val {
            max_val = v;
        }
    }
    if max_val >= 256 {
        return None;
    }
    let buckets = if max_val < 0 {
        0
    } else {
        (max_val as usize) + 1
    };
    let mut counts = vec![0usize; buckets];
    for &v in col {
        if v >= 0 {
            counts[v as usize] += 1;
        }
    }
    let mut starts = vec![0usize; buckets + 1];
    for b in 0..buckets {
        starts[b + 1] = starts[b] + counts[b];
    }
    let null_start = starts[buckets];
    debug_assert_eq!(null_start + null_count, n);
    let mut fill = starts[..buckets].to_vec();
    let mut null_pos = null_start;
    let mut order = vec![0u32; n];
    for (i, &v) in col.iter().enumerate() {
        if v < 0 {
            order[null_pos] = i as u32;
            null_pos += 1;
        } else {
            let b = v as usize;
            order[fill[b]] = i as u32;
            fill[b] += 1;
        }
    }
    let mut groups = Vec::with_capacity(buckets + 1);
    let mut has_tie = false;
    groups.push(0u32);
    for b in 0..buckets {
        let (from, to) = (starts[b], starts[b + 1]);
        if to > from {
            if to - from > 1 {
                has_tie = true;
                sort_if_unsorted(&mut order[from..to], c);
            }
            groups.push(to as u32);
        }
    }
    sort_if_unsorted(&mut order[null_start..], c);
    let groups = if has_tie {
        groups.into_boxed_slice()
    } else {
        Box::new([])
    };
    Some(SortedOrder {
        order: order.into_boxed_slice(),
        null_start,
        groups,
        fallback: false,
    })
}

fn sort_nullable_i32(c: &CardView, col: &[i32]) -> SortedOrder {
    let n = col.len();
    let mut non_null = Vec::with_capacity(n);
    let mut nulls = Vec::new();
    for (i, &v) in col.iter().enumerate() {
        if v < 0 {
            nulls.push(i as u32);
        } else {
            non_null.push(i as u32);
        }
    }
    non_null.sort_unstable_by_key(|&i| (col[i as usize], static_tie(c, i as usize)));
    sort_if_unsorted(&mut nulls, c);
    let null_start = non_null.len();
    let groups = build_groups(&non_null, |a, b| col[a] == col[b]);
    non_null.extend_from_slice(&nulls);
    SortedOrder {
        order: non_null.into_boxed_slice(),
        null_start,
        groups,
        fallback: false,
    }
}

fn sort_nullable_f64(c: &CardView, col: &[f64], allow_pos_inf: bool) -> SortedOrder {
    let n = col.len();
    let mut non_null = Vec::with_capacity(n);
    let mut nulls = Vec::new();
    for (i, &v) in col.iter().enumerate() {
        if v.is_nan() {
            nulls.push(i as u32);
        } else if v.is_infinite() && !(allow_pos_inf && v.is_sign_positive()) {
            return SortedOrder {
                order: Box::new([]),
                null_start: 0,
                groups: Box::new([]),
                fallback: true,
            };
        } else {
            non_null.push(i as u32);
        }
    }
    non_null.sort_unstable_by(|&a, &b| {
        let (va, vb) = (col[a as usize] + 0.0, col[b as usize] + 0.0);
        va.total_cmp(&vb)
            .then_with(|| static_tie(c, a as usize).cmp(&static_tie(c, b as usize)))
    });
    sort_if_unsorted(&mut nulls, c);
    let null_start = non_null.len();
    let groups = build_groups(&non_null, |a, b| {
        (col[a] + 0.0).to_bits() == (col[b] + 0.0).to_bits()
    });
    non_null.extend_from_slice(&nulls);
    SortedOrder {
        order: non_null.into_boxed_slice(),
        null_start,
        groups,
        fallback: false,
    }
}

impl SortedOrder {
    pub fn build(c: &CardView, order: Order) -> SortedOrder {
        let n = c.p_card.len();
        let ranks_fit = (0..n).all(|i| {
            c.p_name_rank[i] < (1 << 20)
                && c.card_rank[c.p_card[i] as usize] < (1 << 18)
                && c.rank_tail[i] < (1 << 24)
        });
        if !ranks_fit {
            return SortedOrder {
                order: Box::new([]),
                null_start: 0,
                groups: Box::new([]),
                fallback: true,
            };
        }
        match order {
            Order::Set => {
                // O(N) scatter when p_setnum_rank is a bijection on 0..n (all real snapshots).
                let mut out = vec![u32::MAX; n];
                let mut bijective = true;
                for (i, &rank) in c.p_setnum_rank.iter().enumerate() {
                    let r = rank as usize;
                    if r >= n || out[r] != u32::MAX {
                        bijective = false;
                        break;
                    }
                    out[r] = i as u32;
                }
                if bijective {
                    SortedOrder {
                        order: out.into_boxed_slice(),
                        null_start: n,
                        groups: Box::new([]),
                        fallback: false,
                    }
                } else {
                    let mut out: Vec<u32> = (0..n as u32).collect();
                    out.sort_unstable_by_key(|&i| {
                        (c.p_setnum_rank[i as usize], static_tie(c, i as usize))
                    });
                    let groups =
                        build_groups(&out, |a, b| c.p_setnum_rank[a] == c.p_setnum_rank[b]);
                    SortedOrder {
                        order: out.into_boxed_slice(),
                        null_start: n,
                        groups,
                        fallback: false,
                    }
                }
            }
            Order::Rarity => counting_sort_nullable(c, c.p_rarity_place)
                .unwrap_or_else(|| sort_nullable_i32(c, c.p_rarity_place)),
            Order::Color => counting_sort_nullable(c, c.p_colour_place)
                .unwrap_or_else(|| sort_nullable_i32(c, c.p_colour_place)),
            Order::Edhrec => sort_nullable_i32(c, c.p_edhrec),
            Order::Artist => sort_nullable_i32(c, c.p_artist_rank),
            Order::Penny => sort_nullable_i32(c, c.p_penny),
            Order::Cmc => sort_nullable_f64(c, c.p_mv1, false),
            Order::Power => sort_nullable_f64(c, c.p_power, true),
            Order::Toughness => sort_nullable_f64(c, c.p_toughness, true),
            Order::Spoiled => {
                let mut out: Vec<u32> = (0..n as u32).collect();
                out.sort_unstable_by_key(|&i| (c.p_spoiled[i as usize], static_tie(c, i as usize)));
                let groups = build_groups(&out, |a, b| c.p_spoiled[a] == c.p_spoiled[b]);
                SortedOrder {
                    order: out.into_boxed_slice(),
                    null_start: n,
                    groups,
                    fallback: false,
                }
            }
            Order::Released => {
                let mut out: Vec<u32> = (0..n as u32).collect();
                out.sort_unstable_by_key(|&i| {
                    (
                        c.p_released[i as usize],
                        c.p_setnum_rank[i as usize],
                        static_tie(c, i as usize),
                    )
                });
                let groups = build_groups(&out, |a, b| {
                    c.p_released[a] == c.p_released[b] && c.p_setnum_rank[a] == c.p_setnum_rank[b]
                });
                SortedOrder {
                    order: out.into_boxed_slice(),
                    null_start: n,
                    groups,
                    fallback: false,
                }
            }
            Order::Usd => {
                let mut non_null = Vec::with_capacity(n);
                let mut nulls = Vec::new();
                for (i, &p) in c.p_price.iter().enumerate() {
                    if p < 0 {
                        nulls.push(i as u32);
                    } else {
                        non_null.push(i as u32);
                    }
                }
                non_null.sort_unstable_by(|&a, &b| {
                    (c.p_price[a as usize] as f64)
                        .total_cmp(&(c.p_price[b as usize] as f64))
                        .then_with(|| static_tie(c, a as usize).cmp(&static_tie(c, b as usize)))
                });
                sort_if_unsorted(&mut nulls, c);
                let null_start = non_null.len();
                let groups = build_groups(&non_null, |a, b| {
                    (c.p_price[a] as f64).to_bits() == (c.p_price[b] as f64).to_bits()
                });
                non_null.extend_from_slice(&nulls);
                SortedOrder {
                    order: non_null.into_boxed_slice(),
                    null_start,
                    groups,
                    fallback: false,
                }
            }
            Order::Name | Order::ShopPrice => SortedOrder {
                order: Box::new([]),
                null_start: 0,
                groups: Box::new([]),
                fallback: true,
            },
        }
    }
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

fn count_in_range(bits: &[u64], range: Range<usize>) -> usize {
    if range.is_empty() {
        return 0;
    }
    let first_w = range.start / 64;
    let last_w = (range.end - 1) / 64;
    if first_w == last_w {
        let mut word = bits[first_w] & (!0u64 << (range.start % 64));
        if !range.end.is_multiple_of(64) {
            word &= (1u64 << (range.end % 64)) - 1;
        }
        return word.count_ones() as usize;
    }
    let mut total = (bits[first_w] & (!0u64 << (range.start % 64))).count_ones() as usize;
    for &w in &bits[first_w + 1..last_w] {
        total += w.count_ones() as usize;
    }
    let mut tail = bits[last_w];
    if !range.end.is_multiple_of(64) {
        tail &= (1u64 << (range.end % 64)) - 1;
    }
    total + tail.count_ones() as usize
}

fn last_in(bits: &[u64], range: Range<usize>) -> Option<usize> {
    if range.is_empty() {
        return None;
    }
    let first_w = range.start / 64;
    let mut w = (range.end - 1) / 64;
    let mut word = bits[w];
    if !range.end.is_multiple_of(64) {
        word &= (1u64 << (range.end % 64)) - 1;
    }
    loop {
        if w == first_w {
            word &= !0u64 << (range.start % 64);
        }
        if word != 0 {
            return Some(w * 64 + 63 - word.leading_zeros() as usize);
        }
        if w == first_w {
            return None;
        }
        w -= 1;
        word = bits[w];
    }
}

fn nth_from_start(bits: &[u64], range: Range<usize>, mut skip: usize) -> Option<usize> {
    if range.is_empty() {
        return None;
    }
    let first_w = range.start / 64;
    let last_w = (range.end - 1) / 64;
    for (w, &raw) in bits.iter().enumerate().take(last_w + 1).skip(first_w) {
        let mut word = raw;
        if w == first_w {
            word &= !0u64 << (range.start % 64);
        }
        if w == last_w && !range.end.is_multiple_of(64) {
            word &= (1u64 << (range.end % 64)) - 1;
        }
        let count = word.count_ones() as usize;
        if skip < count {
            for _ in 0..skip {
                word &= word - 1;
            }
            return Some(w * 64 + word.trailing_zeros() as usize);
        }
        skip -= count;
    }
    None
}

fn nth_from_end(bits: &[u64], range: Range<usize>, mut skip: usize) -> Option<usize> {
    if range.is_empty() {
        return None;
    }
    let first_w = range.start / 64;
    let mut w = (range.end - 1) / 64;
    let mut word = bits[w];
    if !range.end.is_multiple_of(64) {
        word &= (1u64 << (range.end % 64)) - 1;
    }
    loop {
        if w == first_w {
            word &= !0u64 << (range.start % 64);
        }
        let count = word.count_ones() as usize;
        if skip < count {
            for _ in 0..skip {
                let top = 63 - word.leading_zeros();
                word &= !(1u64 << top);
            }
            return Some(w * 64 + 63 - word.leading_zeros() as usize);
        }
        skip -= count;
        if w == first_w {
            return None;
        }
        w -= 1;
        word = bits[w];
    }
}

/// A page of cards in descending name order (ascending `card_rank` on ties).
pub fn by_name_desc(
    c: &CardView,
    cards: &Cards,
    firsts: &mut [u64],
    page: Range<usize>,
    shown_for: impl Fn(usize) -> usize,
) -> Vec<usize> {
    let n = c.p_card.len();
    let mut moved: Vec<(Reverse<u32>, u32, usize)> = Vec::new();
    for card in &cards.renamed {
        let run = card.first..card.first + card.places.len();
        let Some(first) = first_in(firsts, run) else {
            continue;
        };
        let shown = shown_for(first);
        if card.places[shown - card.first].is_some() {
            firsts[first / 64] &= !(1u64 << (first % 64));
            moved.push((
                Reverse(c.p_name_rank[shown]),
                c.card_rank[c.p_card[shown] as usize],
                shown,
            ));
        }
    }
    moved.sort_unstable();

    let skip_safe = page.start.saturating_sub(moved.len());
    let (mut cursor, mut m_idx, mut skip) = if skip_safe > 0 {
        if let Some(cut) = nth_from_end(firsts, 0..n, skip_safe) {
            let r_cut = c.p_name_rank[shown_for(cut)];
            let mut block_end = cut + 1;
            while let Some(next) = first_in(firsts, block_end..n) {
                if c.p_name_rank[shown_for(next)] == r_cut {
                    block_end = next + 1;
                } else {
                    break;
                }
            }
            let unmoved_above = count_in_range(firsts, block_end..n);
            let m_idx = moved.partition_point(|&(Reverse(nr), ..)| nr > r_cut);
            let above = unmoved_above + m_idx;
            (block_end, m_idx, page.start - above)
        } else {
            // Fewer than skip_safe unmoved cards exist (impossible when page is in range).
            (n, 0, page.start)
        }
    } else {
        (n, 0, page.start)
    };

    let mut rows = Vec::with_capacity(page.len());
    let mut group: Vec<usize> = Vec::new();
    while rows.len() < page.len() {
        let prev_u = last_in(firsts, 0..cursor).map(|b| {
            let s = shown_for(b);
            (b, s, c.p_name_rank[s])
        });
        let next_m = moved.get(m_idx).map(|&(Reverse(nr), _, s)| (nr, s));
        let target_r = match (prev_u, next_m) {
            (Some((_, _, ru)), Some((rm, _))) => ru.max(rm),
            (Some((_, _, ru)), None) => ru,
            (None, Some((rm, _))) => rm,
            (None, None) => break,
        };
        group.clear();
        if let Some((b, s, ru)) = prev_u
            && ru == target_r
        {
            group.push(s);
            let mut left = b;
            while let Some(pb) = last_in(firsts, 0..left) {
                let ps = shown_for(pb);
                if c.p_name_rank[ps] == target_r {
                    group.push(ps);
                    left = pb;
                } else {
                    break;
                }
            }
            cursor = left;
            group.reverse();
        }
        let had_unmoved = !group.is_empty();
        let mut added_moved = false;
        while let Some(&(Reverse(nr), _, s)) = moved.get(m_idx)
            && nr == target_r
        {
            group.push(s);
            m_idx += 1;
            added_moved = true;
        }
        if had_unmoved && added_moved {
            group.sort_unstable_by_key(|&s| c.card_rank[c.p_card[s] as usize]);
        }
        if skip >= group.len() {
            skip -= group.len();
        } else {
            let take = (page.len() - rows.len()).min(group.len() - skip);
            rows.extend_from_slice(&group[skip..skip + take]);
            skip = 0;
        }
    }
    rows
}

fn collect_card_run_sorted(
    c: &CardView,
    bits: &[u64],
    in_stock: &[u64],
    today: i32,
    run: Range<usize>,
    out: &mut Vec<usize>,
) {
    let base = out.len();
    let mut prev_key = (false, false);
    let mut needs_sort = false;
    let first_w = run.start / 64;
    let last_w = (run.end - 1) / 64;
    for (w, &raw) in bits.iter().enumerate().take(last_w + 1).skip(first_w) {
        let mut word = raw;
        if w == first_w {
            word &= !0u64 << (run.start % 64);
        }
        if w == last_w && !run.end.is_multiple_of(64) {
            word &= (1u64 << (run.end % 64)) - 1;
        }
        while word != 0 {
            let i = w * 64 + word.trailing_zeros() as usize;
            word &= word - 1;
            let k = (!get(in_stock, i), c.p_released[i] > today);
            if out.len() > base && k < prev_key {
                needs_sort = true;
            }
            prev_key = k;
            out.push(i);
        }
    }
    if needs_sort {
        out[base..].sort_unstable_by_key(|&i| {
            (!get(in_stock, i), c.p_released[i] > today, c.rank_tail[i])
        });
    }
}

/// A page of printings in ascending or descending name order, preserving exact tie-break
/// order `(card_rank, !in_stock, future, rank_tail)`.
pub fn prints_by_name(
    c: &CardView,
    cards: &Cards,
    listed: &[u64],
    in_stock: &[u64],
    today: i32,
    desc: bool,
    page: Range<usize>,
) -> Vec<usize> {
    let n = c.p_card.len();
    let mut moved: Vec<usize> = Vec::new();
    for card in &cards.renamed {
        for (off, place) in card.places.iter().enumerate() {
            if place.is_some() {
                let i = card.first + off;
                if get(listed, i) {
                    moved.push(i);
                }
            }
        }
    }
    let unmoved: Cow<[u64]> = if moved.is_empty() {
        Cow::Borrowed(listed)
    } else {
        let mut copy = listed.to_vec();
        for &i in &moved {
            copy[i / 64] &= !(1u64 << (i % 64));
        }
        Cow::Owned(copy)
    };
    let unmoved = &*unmoved;
    let tie_key = |i: usize| {
        (
            c.card_rank[c.p_card[i] as usize],
            !get(in_stock, i),
            c.p_released[i] > today,
            c.rank_tail[i],
        )
    };
    if desc {
        moved.sort_unstable_by_key(|&i| (Reverse(c.p_name_rank[i]), tie_key(i)));
    } else {
        moved.sort_unstable_by_key(|&i| (c.p_name_rank[i], tie_key(i)));
    }

    let mut rows = Vec::with_capacity(page.len());
    let mut buf: Vec<usize> = Vec::new();
    let skip_safe = page.start.saturating_sub(moved.len());

    if !desc {
        let (mut cursor, mut m_idx, mut skip) = if skip_safe > 0 {
            if let Some(cut) = nth_from_start(unmoved, 0..n, skip_safe) {
                let run_start = cards.runs.start(cut);
                let key_cut = (c.p_name_rank[cut], c.card_rank[c.p_card[cut] as usize]);
                let unmoved_before = count_in_range(unmoved, 0..run_start);
                let m_idx = moved.partition_point(|&i| {
                    (c.p_name_rank[i], c.card_rank[c.p_card[i] as usize]) < key_cut
                });
                (run_start, m_idx, page.start - (unmoved_before + m_idx))
            } else {
                (0, 0, page.start)
            }
        } else {
            (0, 0, page.start)
        };

        while rows.len() < page.len() {
            let next_u = first_in(unmoved, cursor..n);
            let next_m = moved.get(m_idx).copied();
            let take_moved = match (next_u, next_m) {
                (Some(u), Some(m)) => {
                    (c.p_name_rank[m], c.card_rank[c.p_card[m] as usize])
                        < (c.p_name_rank[u], c.card_rank[c.p_card[u] as usize])
                }
                (None, Some(_)) => true,
                (Some(_), None) => false,
                (None, None) => break,
            };
            if take_moved {
                let m = next_m.unwrap();
                m_idx += 1;
                if skip > 0 {
                    skip -= 1;
                } else {
                    rows.push(m);
                }
            } else {
                let u = next_u.unwrap();
                let run_end = cards.runs.end(u) + 1;
                buf.clear();
                collect_card_run_sorted(c, unmoved, in_stock, today, u..run_end, &mut buf);
                cursor = run_end;
                if skip >= buf.len() {
                    skip -= buf.len();
                } else {
                    let take = (page.len() - rows.len()).min(buf.len() - skip);
                    rows.extend_from_slice(&buf[skip..skip + take]);
                    skip = 0;
                }
            }
        }
        return rows;
    }

    // Descending name order (`desc == true`): emit equal-`p_name_rank` blocks from right to left.
    let (mut cursor, mut m_idx, mut skip) = if skip_safe > 0 {
        if let Some(cut) = nth_from_end(unmoved, 0..n, skip_safe) {
            let r_cut = c.p_name_rank[cut];
            let mut block_end = cards.runs.end(cut) + 1;
            while let Some(next) = first_in(unmoved, block_end..n) {
                if c.p_name_rank[next] == r_cut {
                    block_end = cards.runs.end(next) + 1;
                } else {
                    break;
                }
            }
            let unmoved_above = count_in_range(unmoved, block_end..n);
            let m_idx = moved.partition_point(|&i| c.p_name_rank[i] > r_cut);
            (block_end, m_idx, page.start - (unmoved_above + m_idx))
        } else {
            (n, 0, page.start)
        }
    } else {
        (n, 0, page.start)
    };

    while rows.len() < page.len() {
        let prev_u = last_in(unmoved, 0..cursor);
        let next_m = moved.get(m_idx).copied();
        let target_r = match (prev_u, next_m) {
            (Some(u), Some(m)) => c.p_name_rank[u].max(c.p_name_rank[m]),
            (Some(u), None) => c.p_name_rank[u],
            (None, Some(m)) => c.p_name_rank[m],
            (None, None) => break,
        };
        buf.clear();
        if let Some(u) = prev_u
            && c.p_name_rank[u] == target_r
        {
            let block_end = cards.runs.end(u) + 1;
            let mut block_start = cards.runs.start(u);
            while let Some(pu) = last_in(unmoved, 0..block_start) {
                if c.p_name_rank[pu] == target_r {
                    block_start = cards.runs.start(pu);
                } else {
                    break;
                }
            }
            cursor = block_start;
            let mut pos = block_start;
            while let Some(fu) = first_in(unmoved, pos..block_end) {
                let run_end = cards.runs.end(fu) + 1;
                collect_card_run_sorted(c, unmoved, in_stock, today, fu..run_end, &mut buf);
                pos = run_end;
            }
        }
        let had_unmoved = !buf.is_empty();
        let mut added_moved = false;
        while let Some(&m) = moved.get(m_idx)
            && c.p_name_rank[m] == target_r
        {
            buf.push(m);
            m_idx += 1;
            added_moved = true;
        }
        if had_unmoved && added_moved {
            buf.sort_unstable_by_key(|&i| tie_key(i));
        }
        if skip >= buf.len() {
            skip -= buf.len();
        } else {
            let take = (page.len() - rows.len()).min(buf.len() - skip);
            rows.extend_from_slice(&buf[skip..skip + take]);
            skip = 0;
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
        let tail = self.tail(i);
        Key { k1, k2, tail, i }
    }

    #[inline]
    pub fn tail(&self, i: usize) -> u64 {
        let c = self.c;
        u64::from(c.p_name_rank[i]) << 44
            | u64::from(c.card_rank[c.p_card[i] as usize]) << 26
            | u64::from(!super::get(self.in_stock, i)) << 25
            | u64::from(c.p_released[i] > self.today) << 24
            | u64::from(c.rank_tail[i])
    }

    /// Takes `page` of the printings `accept` accepts from a precomputed `SortedOrder`,
    /// stopping early once `page.end` is reached and resolving dynamic `(!in_stock, future)`
    /// ties exactly as `Sort::page` does.
    pub fn page_ordered(
        &self,
        so: &SortedOrder,
        page: Range<usize>,
        mut accept: impl FnMut(usize) -> bool,
    ) -> Vec<usize> {
        if page.is_empty() {
            return Vec::new();
        }
        struct Collector<'a> {
            sort: &'a Sort<'a>,
            page: Range<usize>,
            emitted: usize,
            rows: Vec<usize>,
            tie_buf: Vec<usize>,
            last: Option<(usize, bool)>,
        }
        impl Collector<'_> {
            fn flush(&mut self) {
                let len = self.tie_buf.len();
                if len == 0 {
                    return;
                }
                if self.emitted + len <= self.page.start {
                    self.emitted += len;
                    self.tie_buf.clear();
                    return;
                }
                if len > 1 {
                    self.tie_buf.sort_unstable_by_key(|&i| self.sort.tail(i));
                }
                let from = self.page.start.saturating_sub(self.emitted);
                let to = len.min(self.page.end.saturating_sub(self.emitted));
                if from < to {
                    self.rows.extend_from_slice(&self.tie_buf[from..to]);
                }
                self.emitted += len;
                self.tie_buf.clear();
            }

            #[inline]
            fn push(&mut self, i: usize, is_null: bool) -> bool {
                let c = self.sort.c;
                let ties = self.last.is_some_and(|(prev, prev_null)| {
                    prev_null == is_null
                        && c.p_name_rank[prev] == c.p_name_rank[i]
                        && c.card_rank[c.p_card[prev] as usize] == c.card_rank[c.p_card[i] as usize]
                        && (is_null || same_primary(c, self.sort.order, prev, i))
                });
                if !ties && !self.tie_buf.is_empty() {
                    self.flush();
                    if self.emitted >= self.page.end {
                        return true;
                    }
                }
                self.tie_buf.push(i);
                self.last = Some((i, is_null));
                false
            }
        }

        let mut col = Collector {
            sort: self,
            page: page.clone(),
            emitted: 0,
            rows: Vec::with_capacity(page.len()),
            tie_buf: Vec::new(),
            last: None,
        };
        let nulls = &so.order[so.null_start..];
        let non_null = &so.order[..so.null_start];

        let visit_nulls = |col: &mut Collector, accept: &mut dyn FnMut(usize) -> bool| -> bool {
            for &p in nulls {
                let i = p as usize;
                if accept(i) && col.push(i, true) {
                    return true;
                }
            }
            false
        };
        let visit_non_null = |col: &mut Collector, accept: &mut dyn FnMut(usize) -> bool| -> bool {
            if !self.desc {
                for &p in non_null {
                    let i = p as usize;
                    if accept(i) && col.push(i, false) {
                        return true;
                    }
                }
            } else if so.groups.is_empty() {
                for &p in non_null.iter().rev() {
                    let i = p as usize;
                    if accept(i) && col.push(i, false) {
                        return true;
                    }
                }
            } else {
                for w in so.groups.windows(2).rev() {
                    for &p in &non_null[w[0] as usize..w[1] as usize] {
                        let i = p as usize;
                        if accept(i) && col.push(i, false) {
                            return true;
                        }
                    }
                }
            }
            false
        };

        let done = if self.order.nulls_first(self.desc) {
            if visit_nulls(&mut col, &mut accept) {
                true
            } else {
                visit_non_null(&mut col, &mut accept)
            }
        } else if visit_non_null(&mut col, &mut accept) {
            true
        } else {
            visit_nulls(&mut col, &mut accept)
        };
        if !done && col.emitted < col.page.end {
            col.flush();
        }
        col.rows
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
    fn by_name_desc_and_prints_by_name_match_sort_page_with_ties_and_renames() {
        // Cards with equal name ranks (ties on 40), renamed printings (card 1's printing 3
        // moves to 40, card 4's printing 9 moves to 90), mixed in_stock and future printings.
        let (mut card, _) = empty_sections();
        card.p_card = vec![0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5];
        card.card_rank = vec![0, 5, 2, 3, 4, 1];
        card.p_name_rank = vec![10, 10, 20, 40, 40, 40, 40, 40, 50, 90, 60, 60];
        card.rank_tail = (0..12).collect();
        card.p_released = vec![10, 5, 10, 5, 15, 5, 5, 15, 5, 5, 15, 5];
        let c = &card.view();
        let cards = Cards::of(c);
        let today = 10;
        let listed = [0b1111_1111_1111u64];
        let in_stock = [0b0101_1010_0110u64];

        // Cards desc: check both `first` and `second` printing choices across every slice.
        let sort_cards_desc = Sort {
            c,
            today,
            order: Order::Name,
            desc: true,
            in_stock: &in_stock,
        };
        for pick_second in [false, true] {
            let shown_for = |first: usize| {
                if pick_second {
                    cards.runs.end(first)
                } else {
                    first
                }
            };
            let (firsts, count) = cards.runs.firsts(&listed);
            let want =
                sort_cards_desc.page(super::super::ones(&firsts).map(shown_for), 0..count, |_| {
                    None
                });
            for start in 0..count {
                for end in start + 1..=count {
                    let mut f = firsts.clone();
                    assert_eq!(
                        by_name_desc(c, &cards, &mut f, start..end, shown_for),
                        want[start..end],
                        "cards desc pick_second={pick_second} {start}..{end}"
                    );
                }
            }
        }

        // Prints asc and desc: compare every slice against `Sort::page`.
        for desc in [false, true] {
            let sort = Sort {
                c,
                today,
                order: Order::Name,
                desc,
                in_stock: &in_stock,
            };
            let want = sort.page(super::super::ones(&listed), 0..12, |_| None);
            for start in 0..12 {
                for end in start + 1..=12 {
                    assert_eq!(
                        prints_by_name(c, &cards, &listed, &in_stock, today, desc, start..end),
                        want[start..end],
                        "prints desc={desc} {start}..{end}"
                    );
                }
            }
        }
    }
}
