//! The order results come in, and the printing each card is shown by: `Sort::page`,
//! `by_name`, `Pick::card` and the count of results left out.

use std::cmp::Ordering;

use super::{asking, cases, digits, random, rows_where};
use crate::layout::CardSections;
use crate::query::results::{Pick, Prefer, count_arts, one_of_each_art};
use crate::query::runs::{Cards, Runs};
use crate::query::sort::{Order, Sort, by_name};
use crate::query::{F, NUL, T, bits, first_in, get, ones};
use crate::testing::{blank_sections, empty_sections, open};

/// The rows of `keys` in order.
fn sorted<K: Ord>(rows: impl Iterator<Item = usize>, key: impl Fn(usize) -> K) -> Vec<usize> {
    let mut rows: Vec<usize> = rows.collect();
    rows.sort_by_key(|&i| key(i));
    rows
}

/// Checks every page of up to `most` rows of a list of cards in name order, both ways to
/// make one, where `shown` picks the printing shown of a card by its first listed.
fn check_name_order(
    card: &CardSections,
    listed: &[u64],
    pages: impl Iterator<Item = (usize, usize)>,
    shown: impl Fn(usize) -> usize + Copy,
) {
    let c = &card.view();
    let cards = Cards::of(c);
    let (firsts, total) = cards.runs.firsts(listed);
    let whole = sorted(ones(&firsts).map(shown), |i| {
        (c.p_name_rank[i], c.card_rank[c.p_card[i] as usize])
    });
    assert_eq!(whole.len(), total);
    let sort = Sort {
        c,
        today: 0,
        order: Order::Name,
        desc: false,
        in_stock: &vec![0; listed.len()],
    };
    for (start, end) in pages {
        let page = start.min(total)..end.min(total);
        if page.is_empty() {
            continue;
        }
        let right = &whole[page.clone()];
        let found = by_name(c, &cards, (&mut firsts.clone(), total), page.clone(), shown);
        assert_eq!(found, right, "by_name {page:?}");
        assert_eq!(sort.page(ones(&firsts).map(shown), page, |_| None), right);
    }
}

/// Three cards of two printings, each printing by one of three names: every order of the
/// cards, every set of printings listed, every printing shown and every page.
#[test]
fn name_order_is_the_same_by_both_ways_on_every_small_list() {
    const RANKS: [[u32; 3]; 6] = [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ];
    let (mut card, _) = empty_sections();
    card.p_card = vec![0, 0, 1, 1, 2, 2];
    card.p_released = vec![0; 6];
    card.rank_tail = (0..6).collect();
    let mut lists = 0;
    for case in cases(729 * 6 * 64 * 8, 60_000) {
        let names: [usize; 6] = digits(case, 3);
        let (ranks, listed, picks) = (
            RANKS[case / 729 % 6],
            [(case / (729 * 6) % 64) as u64],
            case / (729 * 6 * 64),
        );
        let key = |k: usize| (names[2 * k].min(names[2 * k + 1]), ranks[k]);
        if key(0) >= key(1) || key(1) >= key(2) {
            // The builder lays no snapshot out like this.
            continue;
        }
        card.p_name_rank = names.map(|name| name as u32).to_vec();
        card.card_rank = ranks.to_vec();
        let shown = |first: usize| {
            let second = first | 1;
            let picks_second = picks >> (first / 2) & 1 == 1 && get(&listed, second);
            if picks_second { second } else { first }
        };
        let pages = (0..3).flat_map(|start| (start + 1..=3).map(move |end| (start, end)));
        check_name_order(&card, &listed, pages, shown);
        lists += 1;
    }
    assert!(lists > 5_000, "{lists}");
}

/// Hundreds of cards, so that a page can end before the last word.
#[test]
fn name_order_is_the_same_by_both_ways_on_long_lists() {
    let mut next = random(3);
    for _ in 0..200 {
        let mut below = |n: u64| next() % n;
        let cards = 100 + below(200) as usize;
        let mut groups: Vec<Vec<u32>> = (0..cards)
            .map(|k| {
                let own = 10 * k as u32;
                (0..1 + below(4))
                    .map(|_| {
                        if below(20) == 0 {
                            below(3000) as u32
                        } else {
                            own
                        }
                    })
                    .collect()
            })
            .collect();
        // Cards lie by their first name, then their rank, which is their place here.
        groups.sort_by_key(|names| names.iter().copied().min());
        let (mut card, _) = empty_sections();
        for (k, names) in groups.iter().enumerate() {
            card.p_card.extend(names.iter().map(|_| k as u32));
            card.p_name_rank.extend(names);
        }
        card.card_rank = (0..cards as u32).collect();
        let n = card.p_card.len();
        card.p_released = vec![0; n];
        card.rank_tail = (0..n as u32).collect();
        let kept = 1 + below(3);
        let picked: Vec<bool> = (0..n).map(|_| below(kept) == 0).collect();
        let listed = rows_where(n, |i| picked[i]);
        let start = below(cards as u64) as usize;
        let pages = [(0, 60), (60, 120), (start, start + 7), (0, 1)].into_iter();
        let c = &card.view();
        let runs = Cards::of(c).runs;
        // The last printing listed of a card is as good a pick as any.
        let shown = |first: usize| {
            let run = first..runs.end(first) + 1;
            run.rev().find(|&i| get(&listed, i)).unwrap()
        };
        check_name_order(&card, &listed, pages, shown);
    }
}

/// How `ORDER BY` puts two values: a missing one on its own side whatever the direction.
fn as_postgres(a: Option<f64>, b: Option<f64>, desc: bool, nulls_first: bool) -> Ordering {
    match (a, b) {
        (None, None) => Ordering::Equal,
        (None, _) if nulls_first => Ordering::Less,
        (None, _) => Ordering::Greater,
        (_, None) => as_postgres(b, a, desc, nulls_first).reverse(),
        (Some(a), Some(b)) => {
            let by = a.partial_cmp(&b).unwrap();
            if desc { by.reverse() } else { by }
        }
    }
}

/// Every page of every order is that slice of the whole sort, with missing values where
/// `ORDERS` and `NULLS` in `src/db/search/order.ts` put them.
#[test]
fn a_page_is_a_slice_of_the_whole_order() {
    let mut next = random(11);
    for _ in 0..if super::full() { 20_000 } else { 400 } {
        let n = 1 + next() as usize % 12;
        let mut column =
            |most: u64| -> Vec<i32> { (0..n).map(|_| (next() % (most + 1)) as i32 - 1).collect() };
        let known = |v: Vec<i32>| -> Vec<i32> { v.into_iter().map(|v| v.max(0)).collect() };
        let ranks = |v: Vec<i32>| -> Vec<u32> { v.into_iter().map(|v| v.max(0) as u32).collect() };
        let stat = |v: Vec<i32>| -> Vec<f64> {
            let value = |v| match v {
                -1 => f64::NAN,
                3 => f64::INFINITY,
                v => f64::from(v) - 0.5,
            };
            v.into_iter().map(value).collect()
        };
        let (mut card, _) = empty_sections();
        card.p_card = ranks(column(3));
        card.card_rank = vec![2, 0, 3, 1];
        card.p_name_rank = ranks(column(3));
        card.p_setnum_rank = ranks(column(3));
        card.p_released = known(column(3));
        card.p_spoiled = known(column(3));
        card.p_mv1 = stat(column(3));
        card.p_power = stat(column(4));
        card.p_toughness = stat(column(4));
        card.p_edhrec = column(3);
        card.p_rarity_place = column(3);
        card.p_artist_rank = column(3);
        card.p_penny = column(3);
        card.p_colour_place = column(3);
        card.p_price = column(3).into_iter().map(i64::from).collect();
        card.rank_tail = (0..n as u32).rev().collect();
        let shop: Vec<Option<i64>> = (column(3).into_iter())
            .map(|v| (v >= 0).then_some(i64::from(v)))
            .collect();
        let in_stock = [next()];
        let c = &card.view();
        let number = |v: i32| (v >= 0).then_some(f64::from(v));
        let real = |v: f64| (!v.is_nan()).then_some(v);
        let rank = |v: u32| Some(f64::from(v));
        // Each order's values, and the direction in which a missing one comes first.
        type Value<'a> = Box<dyn Fn(usize) -> [Option<f64>; 2] + 'a>;
        let orders: [(Order, Option<bool>, Value); 14] = [
            (
                Order::Name,
                None,
                Box::new(|i| [rank(c.p_name_rank[i]), None]),
            ),
            (Order::Cmc, None, Box::new(|i| [real(c.p_mv1[i]), None])),
            (
                Order::Released,
                None,
                Box::new(|i| [number(c.p_released[i]), rank(c.p_setnum_rank[i])]),
            ),
            (
                Order::Power,
                Some(false),
                Box::new(|i| [real(c.p_power[i]), None]),
            ),
            (
                Order::Toughness,
                Some(false),
                Box::new(|i| [real(c.p_toughness[i]), None]),
            ),
            (
                Order::Edhrec,
                Some(true),
                Box::new(|i| [number(c.p_edhrec[i]), None]),
            ),
            (
                Order::Rarity,
                None,
                Box::new(|i| [number(c.p_rarity_place[i]), None]),
            ),
            (
                Order::Set,
                None,
                Box::new(|i| [rank(c.p_setnum_rank[i]), None]),
            ),
            (
                Order::Artist,
                None,
                Box::new(|i| [number(c.p_artist_rank[i]), None]),
            ),
            (
                Order::Penny,
                Some(true),
                Box::new(|i| [number(c.p_penny[i]), None]),
            ),
            (
                Order::Spoiled,
                None,
                Box::new(|i| [number(c.p_spoiled[i]), None]),
            ),
            (
                Order::Color,
                None,
                Box::new(|i| [number(c.p_colour_place[i]), None]),
            ),
            (
                Order::Usd,
                Some(false),
                Box::new(|i| [number(c.p_price[i] as i32), None]),
            ),
            (
                Order::ShopPrice,
                None,
                Box::new(|i| [shop[i].map(|cents| cents as f64), None]),
            ),
        ];
        for (order, nulls_first, value) in &orders {
            for desc in [false, true] {
                let first = *nulls_first == Some(desc);
                let mut whole: Vec<usize> = (0..n).collect();
                whole.sort_by(|&a, &b| {
                    let (va, vb) = (value(a), value(b));
                    let tie = |i: usize| {
                        (
                            c.p_name_rank[i],
                            c.card_rank[c.p_card[i] as usize],
                            !get(&in_stock, i),
                            c.p_released[i] > 1,
                            c.rank_tail[i],
                        )
                    };
                    as_postgres(va[0], vb[0], desc, first)
                        .then(as_postgres(va[1], vb[1], desc, first))
                        .then(tie(a).cmp(&tie(b)))
                });
                let sort = Sort {
                    c,
                    today: 1,
                    order: *order,
                    desc,
                    in_stock: &in_stock,
                };
                for start in 0..n {
                    for end in [start + 1, start + 3, n].map(|end| end.min(n)) {
                        let page = start..end.max(start);
                        let found = sort.page(0..n, page.clone(), |i| shop[i]);
                        assert_eq!(found, whole[page]);
                    }
                }
            }
        }
    }
}

/// A card of four printings, each unlisted, listed or in stock, out or not out yet, and
/// with one of three values in the column a preference reads: the printing shown is the
/// least by the steps `PREFERENCES` in `src/db/search/representative.ts` lists.
#[test]
fn the_pictured_printing_is_the_first_by_every_step() {
    const PREFERS: [Prefer; 10] = [
        Prefer::Best,
        Prefer::Oldest,
        Prefer::Newest,
        Prefer::Promo,
        Prefer::Default,
        Prefer::Atypical,
        Prefer::Ub,
        Prefer::NotUb,
        Prefer::UsdLow,
        Prefer::UsdHigh,
    ];
    let (mut card, _) = empty_sections();
    card.p_card = vec![0; 4];
    card.card_rank = vec![0];
    card.p_name_rank = vec![0; 4];
    card.rank_tail = (0..4).collect();
    let mut shown = 0;
    for case in cases(6 * 6 * 6 * 6 * 81, 20_000) {
        let states: [usize; 4] = digits(case, 6);
        let values: [usize; 4] = digits(case / 1296, 3);
        let in_state = |least: usize| [rows_where(4, |i| states[i] / 2 >= least)[0]];
        let (listed, in_stock) = (in_state(1), in_state(2));
        let Some(first) = first_in(&listed, 0..4) else {
            continue;
        };
        card.p_released = states.map(|state| (state % 2) as i32).to_vec();
        // Every preference by date has a rank of its own for each printing.
        let own: Vec<u32> = (0..4).map(|i| (values[i] * 4 + 3 - i) as u32).collect();
        card.rank_oldest = own.clone();
        card.rank_newest = own.clone();
        card.rank_promo = own.clone();
        card.rank_atypical = own.clone();
        card.p_is_default = values.map(|v| u8::from(v == 1)).to_vec();
        card.p_ub = values.map(|v| [F, T, NUL][v]).to_vec();
        card.p_price = values.map(|v| v as i64 * 150 - 1).to_vec();
        let c = &card.view();
        let cards = Cards::of(c);
        for prefer in PREFERS {
            let pick = Pick {
                c,
                prefer,
                today: 0,
            };
            let step = |i: usize| -> i64 {
                match prefer {
                    Prefer::Best => 0,
                    Prefer::Oldest | Prefer::Newest | Prefer::Promo | Prefer::Atypical => {
                        i64::from(own[i])
                    }
                    Prefer::Default => i64::from(values[i] != 1),
                    Prefer::Ub => [1, 0, 2][values[i]],
                    Prefer::NotUb => [0, 1, 2][values[i]],
                    Prefer::UsdLow => [i64::MAX, 149, 299][values[i]],
                    Prefer::UsdHigh => [i64::MAX, -149, -299][values[i]],
                }
            };
            let right = (0..4)
                .filter(|&i| get(&listed, i))
                .min_by_key(|&i| (!get(&in_stock, i), step(i), states[i] % 2, i));
            assert_eq!(Some(pick.card(&cards, &listed, &in_stock, first)), right);
            shown += 1;
        }
    }
    assert!(shown > 10_000);
}

/// Five printings split into cards and into arts in every way: listing fewer never finds
/// more, so the number left out never goes below zero.
#[test]
fn listing_fewer_printings_never_finds_more_results() {
    for case in cases(3usize.pow(5), 30) {
        // Printings that share an art share its key, and one with its own has none.
        let keys: [usize; 5] = digits(case, 3);
        let (mut card, stock) = blank_sections(5);
        card.p_art_key = keys
            .map(|key| {
                let shared = keys.iter().filter(|&&other| other == key).count() > 1;
                if shared { key as i32 } else { -1 }
            })
            .to_vec();
        let (_dir, loaded) = open(card, stock);
        asking(&loaded, |q| {
            let pick = Pick {
                c: q.c,
                prefer: Prefer::Best,
                today: 0,
            };
            for split in 0..16 {
                let runs = Runs::new(
                    (1..=5).filter(|&end| end == 5 || split >> (end - 1) & 1 == 1),
                    5,
                );
                for states in 0..3usize.pow(5) {
                    let states: [usize; 5] = digits(states, 3);
                    let matching = rows_where(5, |i| states[i] > 0);
                    let listed = rows_where(5, |i| states[i] == 2);
                    assert!(runs.count(&matching) >= runs.count(&listed));
                    assert!(bits::count(&matching) >= bits::count(&listed));
                    let arts = one_of_each_art(q, &pick, &listed, &listed).len();
                    assert_eq!(arts, count_arts(q, &listed));
                    assert!(count_arts(q, &matching) >= arts);
                }
            }
        });
    }
}
