//! Prices on a page and typed numbers: `rows::Page`, `rows::write`, listings by price, and
//! `ExactNumber`.

use std::cmp::Ordering;

use serde_json::{Value, json};

use super::{asking, cases, digits, full, random, rows_where};
use crate::query::decimal::ExactNumber;
use crate::query::eval::eval_pair_op;
use crate::query::ops::Op;
use crate::query::results::Area;
use crate::query::rows::{Page, Row, write};
use crate::query::{bits, ones_below};
use crate::stock::index_lines;
use crate::testing::{blank_sections, empty_sections, open};

/// Each shop's lowest price among `lines`, nearest first, worked out one shop at a time.
fn lowest_at_each(
    area: &Area,
    slug_rank: &[u32],
    lines: &[(usize, i64)],
) -> Vec<(usize, Option<i64>)> {
    let mut shops: Vec<usize> = (0..area.inside.len()).filter(|&k| area.inside[k]).collect();
    shops.sort_by(|&a, &b| {
        let miles = area.miles[a].partial_cmp(&area.miles[b]);
        miles
            .unwrap_or(Ordering::Equal)
            .then(slug_rank[a].cmp(&slug_rank[b]))
    });
    let at = |k: usize| lines.iter().filter(move |line| line.0 == k);
    (shops.into_iter())
        .filter(|&k| at(k).next().is_some())
        .map(|k| {
            (
                k,
                at(k).map(|line| line.1).filter(|&cents| cents >= 0).min(),
            )
        })
        .collect()
}

/// Checks the prices of a page of two results, the first with the listings before `split`.
/// Each listing is at a shop, for a price or -1.
fn check_prices(
    area: &Area,
    slug_rank: &[u32],
    lines: &[(usize, i64)],
    counted: &[bool],
    split: usize,
) {
    let (_, mut stock) = empty_sections();
    stock.shop_id = vec![1; area.inside.len()];
    stock.shop_slug_rank = slug_rank.to_vec();
    stock.stock_printing = (0..lines.len()).map(|l| u32::from(l >= split)).collect();
    stock.stock_shop = lines.iter().map(|line| line.0 as u32).collect();
    stock.stock_price_cents = lines.iter().map(|line| line.1).collect();
    index_lines(&mut stock, 2).unwrap();
    let s = stock.view();
    let lines_of = |row: usize| {
        if row == 0 {
            0..split
        } else {
            split..lines.len()
        }
    };
    let kept = |row: usize| -> Vec<usize> { lines_of(row).filter(|&l| counted[l]).collect() };

    let mut by_scan = Page::new(area, &s, 2);
    by_scan.add_rows(&[0, 1], lines_of, |_, l| counted[l]);
    let mut by_list = Page::new(area, &s, 2);
    (0..2).for_each(|row| by_list.add_row(row, &kept(row)));
    for page in [by_scan, by_list] {
        assert_eq!(page.rows.len(), 2);
        let mut from = 0;
        for (at, row) in page.rows.iter().enumerate() {
            let prices = &page.prices[from..row.prices_end as usize];
            from = row.prices_end as usize;
            let found: Vec<(usize, Option<i64>)> = (prices.iter())
                .map(|&rank| {
                    let by_price = |l: &usize| s.stock_price_rank[*l] == rank;
                    let (shop, cents) = lines[lines_of(at).find(by_price).unwrap()];
                    (shop, (cents >= 0).then_some(cents))
                })
                .collect();
            let own: Vec<(usize, i64)> = kept(at).into_iter().map(|l| lines[l]).collect();
            assert_eq!(
                found,
                lowest_at_each(area, slug_rank, &own),
                "{lines:?} {split}"
            );
        }
        assert_eq!(from, page.prices.len());
    }
}

/// Three listings shared out between two results, each at one of two shops for no price, a
/// low one or a high one, counted or not, with either shop outside and either nearer.
#[test]
fn each_shop_shows_its_lowest_price_on_every_small_page() {
    for case in cases(12usize.pow(3) * 16, 2_500) {
        let states: [usize; 3] = digits(case, 12);
        let setting = case / 12usize.pow(3);
        let miles = if setting & 4 == 0 {
            [1.5, 0.5]
        } else {
            [1.0, 1.0]
        };
        let inside = [setting & 1 == 0, setting & 2 == 0];
        let area = Area {
            inside: inside.to_vec(),
            miles: (0..2)
                .map(|k| if inside[k] { miles[k] } else { f64::NAN })
                .collect(),
        };
        let slug_rank = if setting & 8 == 0 { [0, 1] } else { [1, 0] };
        let lines = states.map(|state| (state % 2, [-1, 100, 250][state / 2 % 3]));
        let counted = states.map(|state| state / 6 == 1);
        for split in 0..=3 {
            check_prices(&area, &slug_rank, &lines, &counted, split);
        }
    }
}

/// A result's prices are found 64 shops at a time, so lists of shops up to three times
/// that must read as one.
#[test]
fn each_shop_shows_its_lowest_price_past_64_shops() {
    let mut next = random(29);
    for _ in 0..if full() { 20_000 } else { 300 } {
        let mut below = |n: usize| next() as usize % n;
        let shops = 1 + below(140);
        let few = 1 + below(4);
        let inside: Vec<bool> = (0..shops).map(|_| below(few) == 0).collect();
        let placed = below(2) == 0;
        let miles: Vec<f64> = (inside.iter())
            .map(|&inside| {
                if inside && placed {
                    below(40) as f64 / 10.0
                } else {
                    f64::NAN
                }
            })
            .collect();
        let mut slug_rank: Vec<u32> = (0..shops as u32).collect();
        for k in (1..shops).rev() {
            slug_rank.swap(k, below(k + 1));
        }
        let lines: Vec<(usize, i64)> = (0..below(300))
            .map(|_| (below(shops), below(8) as i64 * 25 - 25))
            .collect();
        let lines: Vec<(usize, i64)> = lines
            .into_iter()
            .map(|(shop, cents)| (shop, cents.max(-1)))
            .collect();
        let counted: Vec<bool> = lines.iter().map(|_| below(4) > 0).collect();
        let split = below(lines.len() + 1);
        check_prices(&Area { inside, miles }, &slug_rank, &lines, &counted, split);
    }
}

/// Writes one row with these prices, each a shop and its cents, and gives how many bytes the
/// prices took.
fn written(prices: &[(u32, i64)]) -> usize {
    let (mut card, _) = blank_sections(1);
    card.row_off = vec![0, 0];
    card.image_off = vec![0, 0];
    let (_, mut stock) = empty_sections();
    (stock.stock_shop, stock.stock_price_cents) = prices.iter().copied().unzip();
    stock.priced_lines = (0..prices.len() as u32).collect();
    stock.stock_text = (prices.iter())
        .map(|&(shop, cents)| crate::query::rows::line_text(shop, cents))
        .collect();
    let mut out = Vec::new();
    let row = Row {
        printing: 0,
        prices_end: prices.len() as u32,
    };
    let ranks = stock.priced_lines.clone();
    let (c, s) = (card.view(), stock.view());
    write(&mut out, &c, &s, &[0], &[row], &ranks, b"");
    let right: String = (prices.iter())
        .map(|&(shop, cents)| match u64::try_from(cents) {
            Ok(cents) => format!(",{shop},\"{}.{:02}\"", cents / 100, cents % 100),
            Err(_) => format!(",{shop},null"),
        })
        .collect();
    assert_eq!(String::from_utf8(out).unwrap(), format!("0{right}]"));
    right.len()
}

/// A price's text only grows with the digits of its shop and price, so the last number of
/// each length shows the most it takes. `write` makes room for 40 bytes, and stops if a row
/// doesn't fit, so rows of the longest prices show that the room is enough.
#[test]
fn a_price_never_takes_more_room_than_a_row_makes_for_it() {
    let shops = (0..10).map(|n| 10u32.pow(n) - 1).chain([u32::MAX]);
    let mut most = 0;
    for shop in shops {
        for cents in (0..=18).map(|n| 10i64.pow(n) - 1).chain([i64::MAX, -1]) {
            most = most.max(written(&[(shop, cents)]));
        }
    }
    assert_eq!(most, 34);
    for count in [0, 2, 40, 500] {
        assert_eq!(written(&vec![(u32::MAX, i64::MAX); count]), 34 * count);
    }
}

/// Every count of the cheapest listings, for every number of listings up to 200, through a
/// search for prices up to each one. Bitsets of the cheapest are kept only 64 to a
/// snapshot, so most counts lie between two of them.
#[test]
fn listings_up_to_a_price_are_the_cheapest_ones() {
    for lines in cases(200, 40) {
        let mut next = random(31 + lines as u64);
        // No two priced alike, but for a few without a price.
        let mut cents: Vec<i64> = (0..lines as i64).map(|k| 10 * k).collect();
        for k in (1..lines).rev() {
            cents.swap(k, next() as usize % (k + 1));
        }
        for cents in cents.iter_mut().filter(|cents| **cents % 130 == 70) {
            *cents = -1;
        }
        let (card, mut stock) = blank_sections(1);
        stock.shop_id = vec![1];
        stock.fill_empty(
            |name| name.starts_with("shop.") && !name.contains(".bytes"),
            1,
        );
        stock.shop_slug_off = vec![0, 0];
        stock.shop_name_off = vec![0, 0];
        stock.stock_langs_off = vec![0, 0];
        stock.stock_printing = vec![0; lines];
        stock.stock_shop = vec![0; lines];
        stock.stock_finish = vec![0; lines];
        stock.stock_lang = vec![0; lines];
        stock.stock_price_cents = cents.clone();
        let (_dir, loaded) = open(card, stock);
        asking(&loaded, |q| {
            let every = ones_below(lines);
            for count in 0..=lines as i64 {
                for (cmp, typed) in [
                    ("<=", 0),
                    ("<", 0),
                    (">", 0),
                    (">=", 0),
                    ("=", 0),
                    ("!=", 0),
                    ("<=", 5),
                ] {
                    let typed = 10 * count + typed;
                    let price = format!("{}.{:02}", typed / 100, typed % 100);
                    let op = json!({ "op": "pShopPrice", "cmp": cmp, "n": price });
                    let op = Op::read(q, &op).unwrap();
                    let right = rows_where(lines, |l| {
                        let price = cents[l];
                        price >= 0
                            && match cmp {
                                "<=" => price <= typed,
                                "<" => price < typed,
                                ">" => price > typed,
                                ">=" => price >= typed,
                                "=" => price == typed,
                                _ => price != typed,
                            }
                    });
                    let found = eval_pair_op(q, &op, &every, true).unwrap();
                    assert_eq!(bits::both(&found, &every), right, "{lines} {cmp} {price}");
                }
            }
        });
    }
}

fn number(typed: &str) -> ExactNumber {
    ExactNumber::read(Some(&Value::String(typed.to_owned()))).unwrap()
}

/// How a price compares with every decimal of up to six characters of 0, 1, 5, 9 and a
/// point, worked out in ten-thousandths of a dollar.
#[test]
fn prices_compare_with_typed_numbers_exactly() {
    let signs = ["0", "1", "5", "9", "."];
    for case in cases(2 * 5usize.pow(6), 8_000) {
        let places: [usize; 6] = digits(case / 2, 5);
        // A leading 0 stands for nothing there, so shorter numbers are covered too.
        let typed: String = places.iter().map(|&at| signs[at]).collect();
        if typed.matches('.').count() > 1 {
            continue;
        }
        let (whole, part) = typed.split_once('.').unwrap_or((&typed, ""));
        let whole: i128 = format!("0{whole}").parse().unwrap();
        let part: i128 = format!("{part:0<6}").parse().unwrap();
        let sign = if case % 2 == 0 { 1 } else { -1 };
        let exact = sign * (whole * 1_000_000 + part);
        let typed = if sign < 0 { format!("-{typed}") } else { typed };
        let found = number(&typed);
        let near = (exact / 10_000) as i64;
        for cents in [near - 1, near, near + 1, 0, 1, i64::MIN, i64::MAX] {
            let order = (i128::from(cents) * 10_000).cmp(&exact);
            assert_eq!(found.cmp_cents(cents), Some(order), "{cents} with {typed}");
        }
    }
}

/// A number as `ExactNumber` can read it: every digit of a double, which Rust writes out
/// exactly when asked for enough of them.
fn exactly(v: f64) -> String {
    let text = format!("{v:.1074}");
    let text = text.trim_end_matches('0');
    if text.ends_with('.') {
        format!("{text}0")
    } else {
        text.to_owned()
    }
}

/// Doubles of every size, each against its own exact digits, a number just past it, one
/// just short of it, and its neighbours.
#[test]
fn stats_compare_with_typed_numbers_exactly() {
    let mut next = random(37);
    for exponent in cases(2047, 300) {
        let exponent = (exponent as u64) << 52;
        let fractions = [
            0,
            1,
            (1 << 52) - 1,
            next() >> 12,
            next() >> 12 & !0xFFFF_FFFF,
        ];
        for v in fractions.map(|fraction| f64::from_bits(exponent | fraction)) {
            if v == 0.0 {
                continue;
            }
            for v in [v, -v] {
                let typed = exactly(v);
                let grown = if v < 0.0 {
                    Ordering::Greater
                } else {
                    Ordering::Less
                };
                assert_eq!(number(&typed).cmp_f64(v), Some(Ordering::Equal), "{v:e}");
                // One more digit takes the number away from 0, past the double.
                assert_eq!(
                    number(&format!("{typed}1")).cmp_f64(v),
                    Some(grown),
                    "{v:e}"
                );
                let digit = typed.rfind(|c| ('1'..='9').contains(&c)).unwrap();
                let less = typed.as_bytes()[digit] - 1;
                let short = format!(
                    "{}{}{}",
                    &typed[..digit],
                    char::from(less),
                    typed[digit + 1..].replace('0', "9")
                );
                assert_eq!(number(&short).cmp_f64(v), Some(grown.reverse()), "{v:e}");
                for other in [v.next_up(), v.next_down()] {
                    assert_eq!(number(&typed).cmp_f64(other), other.partial_cmp(&v));
                }
            }
        }
    }
}

/// Multiplying gathers eight bytes' answers into one byte: every way eight values can pass.
#[test]
fn a_columns_answers_land_in_their_own_rows() {
    for case in 0..256usize {
        for eight in 0..8 {
            let values: Vec<i64> = (0..70)
                .map(|i| i64::from(i / 8 == eight && case >> (i % 8) & 1 == 1))
                .collect();
            let small: Vec<i32> = values.iter().map(|&v| v as i32).collect();
            let right = rows_where(70, |i| values[i] == 1);
            assert_eq!(bits::within(&values, 1, 2), right);
            assert_eq!(bits::small_within(&small, 1, 2), right);
        }
    }
}
