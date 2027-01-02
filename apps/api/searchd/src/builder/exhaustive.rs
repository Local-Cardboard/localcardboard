//! The orders and lists a build works out, for every small input.

use super::assemble::rank_by_key;
use super::order::by_name;
use crate::laws::full;
use crate::layout::is_printing_column;
use crate::postings::{Builder, LISTED, Postings, push_once};
use crate::query::{ones, set};
use crate::testing::empty_sections;
use crate::trigram;

/// Every order of `0..n`.
fn orders(n: u32) -> Vec<Vec<u32>> {
    (0..n).fold(vec![vec![]], |orders, k| {
        orders
            .into_iter()
            .flat_map(|order: Vec<u32>| {
                (0..=order.len()).map(move |at| {
                    let mut order = order.clone();
                    order.insert(at, k);
                    order
                })
            })
            .collect()
    })
}

/// Every list of `len` numbers below `below`.
fn lists(len: usize, below: u32) -> impl Iterator<Item = Vec<u32>> {
    (0..below.pow(len as u32))
        .map(move |n| (0..len as u32).map(|k| n / below.pow(k) % below).collect())
}

/// Ranks are a permutation that puts lower keys first and equal ones in ID order, for every
/// way 6 printings can tie.
#[test]
fn ranks_are_strict_for_every_tie() {
    for keys in lists(6, 6) {
        let rank = rank_by_key(6, |i| keys[i]);
        let mut sorted = rank.clone();
        sorted.sort_unstable();
        assert_eq!(sorted, [0, 1, 2, 3, 4, 5]);
        for a in 0..6 {
            for b in 0..6 {
                assert_eq!(rank[a] < rank[b], (keys[a], a) < (keys[b], b), "{keys:?}");
            }
        }
    }
}

/// `by_name` keeps each card's printings together with its default pick first, cards in the
/// order of their first name and then their key, and every column with its printing. A
/// printing's ID is at the place it returns, so a stock update, which sorts those IDs, finds
/// the same places. For each way 3 printings (4 with `LCB_PROOFS=full`) can belong to 2 cards
/// and be named (by 2 names, or 3) and ranked.
#[test]
fn printings_have_one_order_with_each_card_together() {
    let (n, most_names) = if full() { (4, 3) } else { (3, 2) };
    let (tails, keys) = (orders(n as u32), orders(2));
    let mut checked = 0;
    for p_card in lists(n, 2) {
        for names in lists(n, most_names) {
            for card_rank in &keys {
                for tail in &tails {
                    let (mut c, _) = empty_sections();
                    c.p_sid = (0..n as u8).map(|i| [i; 16]).collect();
                    (c.p_card, c.p_name_rank) = (p_card.clone(), names.clone());
                    (c.card_rank, c.rank_tail) = (card_rank.clone(), tail.clone());
                    c.p_price = (0..n as i64).map(|i| 100 + i).collect();
                    c.p_illus_off = (0..=n as u32).collect();
                    c.p_illus_items = (0..n as u32).collect();
                    c.image_code =
                        [0u64, (1u64 << 62) | 100, (2u64 << 62) | 200, 3u64 << 62][..n].to_vec();
                    c.image_off = vec![0, 3];
                    c.image_json = b"ccc".to_vec();
                    let rows = |bits: u64| bits & ((1 << n) - 1);
                    (c.bits_shown, c.bits_also_a) = (vec![rows(0b0101)], vec![rows(0b1001)]);
                    c.closed_true = vec![rows(0b0010), rows(0b1100)];
                    c.fill_empty(is_printing_column, n);
                    let place = by_name(&mut c);

                    let first = |card: u32| {
                        (0..n)
                            .filter(|&i| p_card[i] == card)
                            .map(|i| names[i])
                            .min()
                    };
                    let key = |i: usize| (first(p_card[i]), card_rank[p_card[i] as usize], tail[i]);
                    for i in 0..n {
                        let at = place[i] as usize;
                        for (j, &other) in place.iter().enumerate() {
                            assert_eq!(place[i] < other, key(i) < key(j));
                        }
                        assert_eq!(c.p_sid[at], [i as u8; 16]);
                        assert_eq!((c.p_card[at], c.p_name_rank[at]), (p_card[i], names[i]));
                        assert_eq!((c.rank_tail[at], c.p_price[at]), (tail[i], 100 + i as i64));
                        let bit = |bits: u64, at: usize| bits >> at & 1;
                        assert_eq!(bit(c.bits_shown[0], at), bit(0b0101, i));
                        assert_eq!(bit(c.bits_also_a[0], at), bit(0b1001, i));
                        assert_eq!(bit(c.closed_true[0], at), bit(0b0010, i));
                        assert_eq!(bit(c.closed_true[1], at), bit(0b1100, i));
                        let run = |off: &[u32]| off[at] as usize..off[at + 1] as usize;
                        assert_eq!(c.p_illus_items[run(&c.p_illus_off)], [i as u32]);
                        let expected_code =
                            [0u64, (1u64 << 62) | 100, (2u64 << 62) | 200, 3u64 << 62][i];
                        assert_eq!(c.image_code[at], expected_code);
                    }
                    let mut seen: Vec<u32> = c.p_card.clone();
                    seen.dedup();
                    seen.sort_unstable();
                    assert!(
                        seen.is_sorted_by(|a, b| a < b),
                        "a card's printings are apart"
                    );
                    checked += 1;
                }
            }
        }
    }
    assert_eq!(checked, if full() { 62_208 } else { 768 });
}

/// Grouping up to 6 sorted pairs over 3 keys and 2 items gives each key its pairs, and
/// always at least one offset. `oracle.trigram.off` rests on that: a stock update would
/// leave out an empty section at the card part's end.
#[test]
fn groups_hold_every_pair_and_never_lack_an_offset() {
    let every: Vec<(u32, u32)> = (0..6).map(|k| (10 + k / 2, k % 2)).collect();
    let mut lists: Vec<Vec<usize>> = vec![vec![]];
    let mut checked = 0;
    while let Some(list) = lists.pop() {
        let pairs: Vec<(u32, u32)> = list.iter().map(|&k| every[k]).collect();
        let index = trigram::group(&pairs);
        assert_eq!(index.off.len(), index.keys.len() + 1);
        assert_eq!(*index.off.last().unwrap() as usize, pairs.len());
        let grouped: Vec<(u32, u32)> = (index.keys.iter().zip(index.off.windows(2)))
            .flat_map(|(&key, run)| {
                index.items[run[0] as usize..run[1] as usize]
                    .iter()
                    .map(move |&item| (key, item))
            })
            .collect();
        assert_eq!(grouped, pairs);
        assert!(index.keys.is_sorted_by(|a, b| a < b));
        checked += 1;
        if list.len() < 6 {
            let from = list.last().copied().unwrap_or(0);
            lists.extend((from..6).map(|k| list.iter().copied().chain([k]).collect()));
        }
    }
    assert_eq!(checked, 924);
}

/// A term's rows read back the same from a list, from a bitset and pushed one by one with
/// repeats, for every set of 9 rows of 130 (14 with `LCB_PROOFS=full`): those at the edges
/// of the three words.
#[test]
fn every_set_of_rows_reads_back_from_a_list_and_a_bitset() {
    const ROWS: usize = 130;
    let mut edges = vec![0, 1, 62, 63, 64, 65, 127, 128, 129];
    if full() {
        edges.extend([2, 5, 31, 100, 126]);
        edges.sort_unstable();
    }
    let mut builder = Builder::new(ROWS);
    builder.start(0);
    let sets: Vec<Vec<u32>> = (0..1u32 << edges.len())
        .map(|chosen| {
            (edges.iter().enumerate())
                .filter(|(k, _)| chosen >> k & 1 == 1)
                .map(|(_, &row)| row)
                .collect()
        })
        .collect();
    for rows in &sets {
        let mut pushed = Vec::new();
        rows.iter()
            .for_each(|&row| (0..3).for_each(|_| push_once(&mut pushed, row as usize)));
        assert_eq!(&pushed, rows);
        builder.add(rows);
        let mut bits = vec![0; ROWS.div_ceil(64)];
        rows.iter().for_each(|&row| set(&mut bits, row as usize));
        builder.add_bitset(&bits);
    }
    let (first, place, bits, off, items) = builder.finish().unwrap();
    let postings = Postings {
        words: ROWS.div_ceil(64),
        first: &first,
        place: &place,
        bits: &bits,
        off: &off,
        items: &items,
    };
    let mut every = vec![0; ROWS.div_ceil(64)];
    (0..ROWS).for_each(|row| set(&mut every, row));
    for (k, rows) in sets.iter().enumerate() {
        for term in [2 * k, 2 * k + 1] {
            assert_eq!(
                place[term] == LISTED,
                rows.len() <= postings.words,
                "{rows:?}"
            );
            let held: Vec<u32> = ones(&postings.any([term])).map(|row| row as u32).collect();
            assert_eq!(&held, rows);
            let rest: Vec<usize> = ones(&postings.none([term], &every)).collect();
            assert_eq!(
                rest,
                (0..ROWS)
                    .filter(|&row| !rows.contains(&(row as u32)))
                    .collect::<Vec<_>>()
            );
        }
    }
}
