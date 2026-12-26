use std::borrow::Cow;
use std::collections::HashMap;
use std::time::{Duration, Instant};

use proptest::prelude::*;
use serde_json::json;

use super::decimal::ExactNumber;
use super::eval::{eval_op, eval_pair_op};
use super::ops::{Cmp, Op};
use super::results::{Area, Found, lines_by_art, lines_of, shop_rows, shop_rows_disjoint};
use super::rows::{Page, TOO_LONG, line_text};
use super::tree::{Leaf, Node, matching_lines};
use super::{Clock, F, NUL, Q, T, and3, bits, get, ones, ones_below, or3, set};
use crate::geo::{self, Bounds, METRES_PER_MILE, Place};
use crate::layout::{FINISH_ETCHED, FINISH_FOIL, FINISH_NONFOIL};
use crate::property_helpers::runs;
use crate::stock::index_lines;
use crate::testing::{blank_sections, empty_sections, open};

/// Up to six seconds, often next to none or next to the second a lookup gets.
fn spans() -> impl Strategy<Value = Duration> {
    prop_oneof![0..3_000u64, 999_000..1_001_000u64, 0..6_000_000u64].prop_map(Duration::from_micros)
}

fn not3(v: u8) -> u8 {
    match v {
        T => F,
        F => T,
        _ => NUL,
    }
}

fn eval_tree_3val(n: &Node, vals: &[u8]) -> u8 {
    let v = match n {
        Node::Leaf { index, .. } => vals[*index],
        Node::Group { and, kids, .. } => {
            let mut acc = if *and { T } else { F };
            for kid in kids {
                let k = eval_tree_3val(kid, vals);
                acc = if *and { and3(acc, k) } else { or3(acc, k) };
            }
            acc
        }
    };
    let neg = match n {
        Node::Leaf { neg, .. } | Node::Group { neg, .. } => *neg,
    };
    if neg { not3(v) } else { v }
}

fn arb_lat() -> impl Strategy<Value = f64> {
    prop_oneof![
        -90.0f64..=90.0f64,
        89.0f64..=90.0f64,
        -90.0f64..=-89.0f64,
        -0.5f64..=0.5f64,
    ]
}

fn arb_lng() -> impl Strategy<Value = f64> {
    prop_oneof![
        -180.0f64..=180.0f64,
        179.0f64..=180.0f64,
        -180.0f64..=-179.0f64,
    ]
}

fn arb_stat_f64() -> impl Strategy<Value = f64> {
    prop_oneof![
        Just(f64::NAN),
        Just(f64::INFINITY),
        Just(f64::NEG_INFINITY),
        Just(-0.0),
        Just(0.0),
        Just(0.005),
        Just(0.5),
        Just(1.005),
        Just(2.5),
        Just(-1.0),
        Just(1e20),
        (-500i32..=1000i32).prop_map(|x| f64::from(x) / 100.0),
    ]
}

fn arb_node(n_leaves: usize, depth: u32) -> BoxedStrategy<Node> {
    let leaf = (0..n_leaves, any::<bool>()).prop_map(|(index, neg)| Node::Leaf { index, neg });
    if depth == 0 {
        return leaf.boxed();
    }
    prop_oneof![
        leaf,
        (
            any::<bool>(),
            any::<bool>(),
            prop::collection::vec(arb_node(n_leaves, depth - 1), 1..=5),
        )
            .prop_map(|(and, neg, kids)| Node::Group { and, neg, kids }),
    ]
    .boxed()
}

proptest! {
    #![proptest_config(runs(500))]

    // #489: the lookup for a "did you mean" had a second of its own after a search that
    // might have used all five, so an answer could take six.
    #[test]
    fn a_capped_clock_stops_at_its_own_limit_or_the_first_clocks_whichever_is_sooner(
        left in spans(),
        limits in prop::collection::vec(spans(), 1..4),
    ) {
        let mut clock = Clock::new(left);
        for limit in limits {
            let earliest = Instant::now() + limit;
            let capped = clock.capped(limit);
            let latest = Instant::now() + limit;
            prop_assert!(capped.deadline() <= clock.deadline());
            prop_assert!(capped.deadline() <= latest);
            prop_assert!(capped.deadline() >= clock.deadline().min(earliest));
            clock = capped;
        }
    }

    #[test]
    fn geo_bounds_never_falsely_rejects_any_point_on_earth(
        plat in arb_lat(),
        plng in arb_lng(),
        slat in arb_lat(),
        slng in arb_lng(),
        delta_m in prop_oneof![
            Just(-1.0),
            Just(-0.01),
            Just(0.0),
            Just(0.01),
            Just(1.0),
            -5000.0f64..5000.0f64,
        ],
    ) {
        let place = Place { lat: plat, lng: plng };
        let shop = Place { lat: slat, lng: slng };
        let exact = geo::metres(place, shop);
        let most = (exact + delta_m).max(0.0);
        let bounds = Bounds::new(place, most);
        if exact <= most {
            prop_assert!(
                bounds.might_contain(shop),
                "false negative: place={place:?} shop={shop:?} exact={exact} most={most}"
            );
        }
    }
}

proptest! {
    #![proptest_config(runs(100))]

    #[test]
    fn page_add_rows_matches_reference_for_arbitrary_shop_counts(
        n_shops in prop_oneof![0usize..=4, 60usize..=70, 195usize..=210],
        lines_spec in prop::collection::vec((0usize..5, 0usize..210, -1i64..=300, any::<bool>()), 0..=200),
    ) {
        let (_, mut stock) = empty_sections();
        stock.shop_id = (0..n_shops as i32).collect();
        stock.shop_slug_rank = (0..n_shops as u32).collect();
        let mut sorted = lines_spec;
        sorted.sort_by_key(|x| x.0);
        let mut counted = Vec::new();
        for &(p, shop, cents, keep) in &sorted {
            if n_shops == 0 {
                continue;
            }
            stock.stock_printing.push(p as u32);
            stock.stock_shop.push((shop % n_shops) as u32);
            stock.stock_price_cents.push(cents);
            counted.push(keep);
        }
        index_lines(&mut stock, 5).unwrap();
        let s = stock.view();
        let inside: Vec<bool> = (0..n_shops).map(|k| k % 3 != 1).collect();
        let miles: Vec<f64> = (0..n_shops)
            .map(|k| if inside[k] { ((k * 7) % 19) as f64 } else { f64::NAN })
            .collect();
        let area = Area { inside, miles };
        let rows: Vec<usize> = (0..5).collect();
        let row_lines = |r: usize| s.stock_line_start[r] as usize..s.stock_line_start[r + 1] as usize;

        let mut page = Page::new(&area, &s, rows.len());
        page.add_rows(&rows, row_lines, |_, l| counted[l]);

        let nearest = area.nearest_first(&s);
        let mut from = 0;
        for (r, row) in page.rows.iter().enumerate() {
            let got = &page.prices[from..row.prices_end as usize];
            from = row.prices_end as usize;
            let mut want = Vec::new();
            for &shop in &nearest {
                if let Some(best) = row_lines(r)
                    .filter(|&l| s.stock_shop[l] as usize == shop && counted[l])
                    .map(|l| s.stock_price_rank[l])
                    .min()
                {
                    want.push(best);
                }
            }
            prop_assert_eq!(got, want.as_slice());
        }
    }

    #[test]
    fn stock_index_lines_matches_reference_sort_and_format(
        entries in prop::collection::vec(
            (
                0u32..40,
                prop_oneof![
                    Just(-1i64),
                    Just(-2),
                    Just(0),
                    Just(2047),
                    Just(2048),
                    Just((1i64 << 22) - 1),
                    Just(1i64 << 22),
                    Just(i64::from(u32::MAX)),
                    Just(i64::from(u32::MAX) + 1),
                    Just(i64::MAX),
                    0i64..=5_000_000,
                ],
            ),
            0..=1400,
        ),
    ) {
        let n_shops = 40usize;
        let (_, mut stock) = empty_sections();
        stock.shop_id = (0..n_shops as i32).collect();
        stock.shop_listed = vec![1; n_shops];
        stock.shop_lat = vec![0.0; n_shops];
        stock.shop_lng = vec![0.0; n_shops];
        stock.shop_slug_rank = (0..n_shops as u32).collect();
        stock.shop_slug_off = vec![0; n_shops + 1];
        stock.shop_name_off = vec![0; n_shops + 1];
        stock.stock_langs_off = vec![0, 0];
        for (l, &(shop, price)) in entries.iter().enumerate() {
            stock.stock_printing.push((l / 50) as u32);
            stock.stock_shop.push(shop);
            stock.stock_finish.push(FINISH_NONFOIL);
            stock.stock_lang.push(0);
            stock.stock_price_cents.push(price);
        }
        let printings = entries.len().div_ceil(50).max(1);
        index_lines(&mut stock, printings).unwrap();

        let mut want_by_price: Vec<usize> = (0..entries.len()).collect();
        want_by_price.sort_unstable_by_key(|&l| (entries[l].1 as u64, l));
        let mut want_rank = vec![0u32; entries.len()];
        for (rank, &l) in want_by_price.iter().enumerate() {
            want_rank[l] = rank as u32;
        }
        let want_priced: Vec<u32> = want_by_price
            .iter()
            .copied()
            .take_while(|&l| entries[l].1 >= 0)
            .map(|l| l as u32)
            .collect();
        let want_text: Vec<[u8; 16]> = want_by_price
            .iter()
            .map(|&l| {
                let (shop, cents) = entries[l];
                let s = match u64::try_from(cents) {
                    Ok(c) => format!(",{shop},\"{}.{:02}\"", c / 100, c % 100),
                    Err(_) => format!(",{shop},null"),
                };
                let mut out = [0u8; 16];
                if s.len() < 16 {
                    out[..s.len()].copy_from_slice(s.as_bytes());
                    out[15] = s.len() as u8;
                } else {
                    out[15] = TOO_LONG;
                }
                out
            })
            .collect();

        prop_assert_eq!(&stock.stock_price_rank, &want_rank);
        prop_assert_eq!(&stock.priced_lines, &want_priced);
        prop_assert_eq!(&stock.stock_text, &want_text);
        for &(shop, cents) in entries.iter().take(16) {
            let expected = match u64::try_from(cents) {
                Ok(c) => format!(",{shop},\"{}.{:02}\"", c / 100, c % 100),
                Err(_) => format!(",{shop},null"),
            };
            let got = line_text(shop, cents);
            if expected.len() < 16 {
                prop_assert_eq!(got[15] as usize, expected.len());
                prop_assert_eq!(&got[..expected.len()], expected.as_bytes());
            } else {
                prop_assert_eq!(got[15], TOO_LONG);
            }
        }
    }
}

proptest! {
    #![proptest_config(runs(40))]

    #[test]
    fn disjoint_shop_union_and_pshop_match_reference(
        n_shops in 1usize..=80,
        n_lines in 0usize..=260,
        shop_choices in prop::collection::vec(0usize..80, 0..=260),
        inside_raw in prop::collection::vec(any::<bool>(), 1..=80),
        want in any::<bool>(),
    ) {
        let lines = n_lines.min(shop_choices.len());
        let inside: Vec<bool> = (0..n_shops).map(|k| inside_raw[k % inside_raw.len()]).collect();
        let (card, mut stock) = blank_sections(1);
        stock.shop_id = (0..n_shops as i32).collect();
        stock.fill_empty(
            |name| name.starts_with("shop.") && !name.contains(".bytes"),
            n_shops,
        );
        stock.shop_slug_off = vec![0; n_shops + 1];
        stock.shop_name_off = vec![0; n_shops + 1];
        stock.stock_langs_off = vec![0, 0];
        for &raw_shop in &shop_choices[..lines] {
            stock.stock_printing.push(0);
            let shop = if n_shops > 1 && lines % 2 == 0 {
                1 + (raw_shop % (n_shops - 1))
            } else {
                raw_shop % n_shops
            };
            stock.stock_shop.push(shop as u32);
            stock.stock_finish.push(FINISH_NONFOIL);
            stock.stock_lang.push(0);
            stock.stock_price_cents.push(100);
        }
        let (_dir, loaded) = open(card, stock);
        let (c, s) = (loaded.card_view(), loaded.stock());
        let area = Area {
            inside: inside.clone(),
            miles: vec![f64::NAN; n_shops],
        };
        let every = || Cow::Owned(ones_below(loaded.lines));
        let got_area = area.union_disjoint(s.stock_shop_bits, every);
        let want_area = area.union(s.stock_shop_bits, every);
        prop_assert_eq!(got_area.as_ref(), want_area.as_ref());

        let got_fn = shop_rows_disjoint(s.stock_shop_bits, loaded.line_words, &inside, every);
        let want_fn = shop_rows(s.stock_shop_bits, loaded.line_words, &inside);
        prop_assert_eq!(got_fn.as_ref(), want_fn.as_ref());

        let clock = Clock::new(Duration::from_secs(60));
        let mut q = Q::new(&loaded, &c, &s, &json!({ "today": 0 }), clock).unwrap();
        let chosen_ids: Vec<usize> = (0..n_shops).filter(|&k| inside[k]).collect();
        let op = Op::read(&q, &json!({ "op": "pShop", "shops": chosen_ids })).unwrap();
        let ldom = ones_below(loaded.lines);
        let got_op = eval_pair_op(&mut q, &op, &ldom, want).unwrap();
        let got_lines: Vec<usize> = ones(&bits::both(&got_op, &ldom)).collect();
        let exp_lines: Vec<usize> = (0..loaded.lines)
            .filter(|&l| inside[s.stock_shop[l] as usize] == want)
            .collect();
        prop_assert_eq!(got_lines, exp_lines);
    }

    #[test]
    fn area_read_is_bit_exact_with_bounds_prefilter(
        plat in arb_lat(),
        plng in arb_lng(),
        slat in arb_lat(),
        slng in arb_lng(),
        delta_m in prop_oneof![Just(-1.0), Just(-0.01), Just(0.0), Just(0.01), Just(1.0), -5000.0f64..5000.0f64],
    ) {
        let place = Place { lat: plat, lng: plng };
        let shop = Place { lat: slat, lng: slng };
        let exact = geo::metres(place, shop);
        let most = (exact + delta_m).max(0.0);
        let (card, mut stock) = blank_sections(1);
        stock.shop_id = vec![1];
        stock.shop_listed = vec![1];
        stock.shop_lat = vec![slat];
        stock.shop_lng = vec![slng];
        stock.shop_slug_rank = vec![0];
        stock.shop_slug_off = vec![0, 0];
        stock.shop_name_off = vec![0, 0];
        stock.stock_langs_off = vec![0, 0];
        let (_dir, loaded) = open(card, stock);
        let (c, s) = (loaded.card_view(), loaded.stock());
        let clock = Clock::new(Duration::from_secs(60));
        let q = Q::new(&loaded, &c, &s, &json!({ "today": 0 }), clock).unwrap();
        let miles = most / METRES_PER_MILE;
        let area = Area::read(
            &q,
            &json!({ "area": { "lat": plat, "lng": plng, "miles": miles } }),
        )
        .unwrap();
        let want_in = exact <= miles * METRES_PER_MILE;
        prop_assert_eq!(area.inside[0], want_in);
        if want_in {
            prop_assert_eq!(area.miles[0].to_bits(), geo::miles_of(exact).to_bits());
        } else {
            prop_assert!(area.miles[0].is_nan());
        }
    }

    #[test]
    fn tree_matching_lines_matches_three_valued_brute_force(
        tree in arb_node(6, 3),
        ldom_mask in prop::collection::vec(any::<bool>(), 1..=90),
        want in any::<bool>(),
    ) {
        let n_printings = 18usize;
        let (mut card, mut stock) = blank_sections(n_printings);
        for i in 0..n_printings {
            card.p_year[i] = 2000 + (i % 5) as i32;
            card.p_edhrec[i] = if i % 3 == 0 { -1 } else { (i * 5) as i32 };
        }
        stock.shop_id = vec![1, 2];
        stock.fill_empty(
            |name| name.starts_with("shop.") && !name.contains(".bytes"),
            2,
        );
        stock.shop_slug_off = vec![0; 3];
        stock.shop_name_off = vec![0; 3];
        stock.stock_langs_off = vec![0, 0];
        let finishes = [FINISH_NONFOIL, FINISH_FOIL, FINISH_ETCHED];
        for i in 0..n_printings {
            if i % 4 == 0 {
                continue;
            }
            for k in 0..4 {
                stock.stock_printing.push(i as u32);
                stock.stock_shop.push((k % 2) as u32);
                stock.stock_finish.push(finishes[(i + k) % 3]);
                stock.stock_lang.push(0);
                stock.stock_price_cents.push(((i * 13 + k * 40) % 400) as i64);
            }
        }
        let (_dir, loaded) = open(card, stock);
        let (c, s) = (loaded.card_view(), loaded.stock());
        let clock = Clock::new(Duration::from_secs(60));
        let mut q = Q::new(&loaded, &c, &s, &json!({ "today": 0 }), clock).unwrap();

        let leaves = vec![
            Leaf {
                p: Op::read(&q, &json!({ "op": "num", "col": "year", "cmp": "<=", "n": "2002" }))
                    .unwrap(),
                q: None,
            },
            Leaf {
                p: Op::read(&q, &json!({ "op": "num", "col": "year", "cmp": "=", "n": "1999" }))
                    .unwrap(),
                q: None,
            },
            Leaf {
                p: Op::read(&q, &json!({ "op": "num", "col": "edhrec", "cmp": "<", "n": "50" }))
                    .unwrap(),
                q: None,
            },
            Leaf {
                p: Op::Const(NUL),
                q: None,
            },
            Leaf {
                p: Op::Const(T),
                q: Some(Op::read(&q, &json!({ "op": "pFinish", "bit": 2 })).unwrap()),
            },
            Leaf {
                p: Op::Const(T),
                q: Some(Op::read(&q, &json!({ "op": "pShopPrice", "cmp": "<", "n": "2" })).unwrap()),
            },
        ];

        let all_p = q.all();
        let all_l = ones_below(loaded.lines);
        let mut leaf_val = vec![vec![NUL; loaded.lines]; leaves.len()];
        for (idx, leaf) in leaves.iter().enumerate() {
            match &leaf.q {
                Some(pair) => {
                    let t = eval_pair_op(&mut q, pair, &all_l, true).unwrap();
                    let f = eval_pair_op(&mut q, pair, &all_l, false).unwrap();
                    for (l, slot) in leaf_val[idx].iter_mut().enumerate().take(loaded.lines) {
                        *slot = if get(&t, l) {
                            T
                        } else if get(&f, l) {
                            F
                        } else {
                            NUL
                        };
                    }
                }
                None => {
                    let t = eval_op(&mut q, &leaf.p, &all_p, true).unwrap();
                    let f = eval_op(&mut q, &leaf.p, &all_p, false).unwrap();
                    for l in 0..loaded.lines {
                        let p = s.stock_printing[l] as usize;
                        leaf_val[idx][l] = if get(&t, p) {
                            T
                        } else if get(&f, p) {
                            F
                        } else {
                            NUL
                        };
                    }
                }
            }
        }

        let mut ldom = q.line_zeros();
        for l in 0..loaded.lines {
            if ldom_mask[l % ldom_mask.len()] {
                set(&mut ldom, l);
            }
        }
        q.memo = vec![None; leaves.len()];
        let got = matching_lines(&mut q, &tree, &leaves, &ldom, want).unwrap();
        let got_lines: Vec<usize> = ones(&bits::both(&got, &ldom)).collect();
        let target = if want { T } else { F };
        let exp_lines: Vec<usize> = ones(&ldom)
            .filter(|&l| {
                let vals: Vec<u8> = (0..leaves.len()).map(|k| leaf_val[k][l]).collect();
                eval_tree_3val(&tree, &vals) == target
            })
            .collect();
        prop_assert_eq!(got_lines, exp_lines);
    }

    #[test]
    fn price_vs_stat_matches_naive_exact_number(
        tuple_vals in prop::collection::vec(prop::collection::vec(arb_stat_f64(), 0..=3), 1..=8),
        prices in prop::collection::vec(prop_oneof![Just(-1i64), Just(0), Just(1), Just(i64::MAX), 0i64..=1200], 1..=20),
        cmp_idx in 0usize..6,
        want in any::<bool>(),
    ) {
        let cmps = [
            ("<", Cmp::Lt),
            ("<=", Cmp::Le),
            ("=", Cmp::Eq),
            ("!=", Cmp::Ne),
            (">=", Cmp::Ge),
            (">", Cmp::Gt),
        ];
        let (cmp_str, cmp) = cmps[cmp_idx];
        let n = prices.len();
        let (mut card, mut stock) = blank_sections(n);
        card.ntup_off = vec![0];
        for tup in &tuple_vals {
            card.ntup_items.extend_from_slice(tup);
            card.ntup_off.push(card.ntup_items.len() as u32);
        }
        for i in 0..n {
            card.p_f_mv[i] = if i % 5 == 0 {
                -1
            } else {
                (i % tuple_vals.len()) as i32
            };
            card.p_price[i] = prices[i];
            card.p_price_nonfoil[i] = prices[i];
            card.p_price_foil[i] = prices[(i + 1) % n];
            card.p_price_etched[i] = prices[(i + 2) % n];
        }
        stock.shop_id = vec![1];
        stock.fill_empty(
            |name| name.starts_with("shop.") && !name.contains(".bytes"),
            1,
        );
        stock.shop_slug_off = vec![0, 0];
        stock.shop_name_off = vec![0, 0];
        stock.stock_langs_off = vec![0, 0];
        for i in 0..n {
            for (k, &fin) in [FINISH_NONFOIL, FINISH_FOIL, FINISH_ETCHED, 0u8].iter().enumerate() {
                stock.stock_printing.push(i as u32);
                stock.stock_shop.push(0);
                stock.stock_finish.push(fin);
                stock.stock_lang.push(0);
                stock.stock_price_cents.push(prices[(i + k) % n]);
            }
        }
        let (_dir, loaded) = open(card, stock);
        let (c, s) = (loaded.card_view(), loaded.stock());
        let clock = Clock::new(Duration::from_secs(60));
        let mut q = Q::new(&loaded, &c, &s, &json!({ "today": 0 }), clock).unwrap();

        let naive = |i: usize, cents: i64| -> bool {
            let t = c.p_f_mv[i];
            cents >= 0
                && t >= 0
                && tuple_vals[t as usize].iter().any(|&o| {
                    ExactNumber::of_f64(o)
                        .cmp_cents(cents)
                        .is_some_and(|ord| cmp.test_ord(ord))
                })
        };

        let all_p = q.all();
        let op_p = Op::read(&q, &json!({ "op": "price", "col": "price", "cmp": cmp_str, "stat": "mv" })).unwrap();
        let got_p: Vec<usize> = ones(&bits::both(&eval_op(&mut q, &op_p, &all_p, want).unwrap(), &all_p)).collect();
        let exp_p: Vec<usize> = (0..n).filter(|&i| naive(i, c.p_price[i]) == want).collect();
        prop_assert_eq!(got_p, exp_p);

        let all_l = ones_below(loaded.lines);
        let op_sp = Op::read(&q, &json!({ "op": "pShopPrice", "cmp": cmp_str, "stat": "mv" })).unwrap();
        let got_sp: Vec<usize> = ones(&bits::both(&eval_pair_op(&mut q, &op_sp, &all_l, want).unwrap(), &all_l)).collect();
        let exp_sp: Vec<usize> = (0..loaded.lines)
            .filter(|&l| naive(s.stock_printing[l] as usize, s.stock_price_cents[l]) == want)
            .collect();
        prop_assert_eq!(got_sp, exp_sp);

        let op_usd = Op::read(&q, &json!({ "op": "pUsd", "cmp": cmp_str, "stat": "mv" })).unwrap();
        let got_usd: Vec<usize> = ones(&bits::both(&eval_pair_op(&mut q, &op_usd, &all_l, want).unwrap(), &all_l)).collect();
        let exp_usd: Vec<usize> = (0..loaded.lines)
            .filter(|&l| {
                let i = s.stock_printing[l] as usize;
                let cents = match s.stock_finish[l] {
                    FINISH_NONFOIL => c.p_price_nonfoil[i],
                    FINISH_FOIL => c.p_price_foil[i],
                    FINISH_ETCHED => c.p_price_etched[i],
                    _ => -1,
                };
                naive(i, cents) == want
            })
            .collect();
        prop_assert_eq!(got_usd, exp_usd);
    }

    #[test]
    fn lines_by_art_matches_brute_force_scan(
        art_keys in prop::collection::vec(-1i32..8, 1..=40),
        in_stock_flags in prop::collection::vec(any::<bool>(), 1..=40),
        has_fitting in any::<bool>(),
    ) {
        let n = art_keys.len();
        let art_keys: Vec<i32> = art_keys
            .into_iter()
            .map(|k| if k < 0 { -1 } else { k % n as i32 })
            .collect();
        let (mut card, mut stock) = blank_sections(n);
        card.p_art_key = art_keys.clone();
        stock.shop_id = vec![1, 2, 3];
        stock.fill_empty(
            |name| name.starts_with("shop.") && !name.contains(".bytes"),
            3,
        );
        stock.shop_slug_off = vec![0; 4];
        stock.shop_name_off = vec![0; 4];
        stock.stock_langs_off = vec![0, 0];
        for i in 0..n {
            for k in 0..2 {
                stock.stock_printing.push(i as u32);
                stock.stock_shop.push(((i + k) % 3) as u32);
                stock.stock_finish.push(FINISH_NONFOIL);
                stock.stock_lang.push(0);
                stock.stock_price_cents.push((i * 10 + k) as i64);
            }
        }
        let (_dir, loaded) = open(card, stock);
        let (c, s) = (loaded.card_view(), loaded.stock());
        let clock = Clock::new(Duration::from_secs(60));
        let q = Q::new(&loaded, &c, &s, &json!({ "today": 0 }), clock).unwrap();
        let area = Area {
            inside: vec![true, false, true],
            miles: vec![1.0, f64::NAN, 2.0],
        };
        let mut in_stock = vec![0u64; loaded.words];
        for i in 0..n {
            if in_stock_flags[i % in_stock_flags.len()] {
                set(&mut in_stock, i);
            }
        }
        let fitting = has_fitting.then(|| {
            let mut f = vec![0u64; loaded.line_words];
            for l in (0..loaded.lines).filter(|l| l % 3 != 0) {
                set(&mut f, l);
            }
            f
        });
        let found = Found {
            matching: ones_below(n),
            in_stock,
            fitting,
        };
        let mut seen = HashMap::new();
        let mut rows = Vec::new();
        for (i, &art) in art_keys.iter().enumerate() {
            if art < 0 || seen.insert(art, i).is_none() {
                rows.push(i);
            }
        }
        let got = lines_by_art(&q, &found, &area, &rows);
        let row_of: HashMap<i32, usize> = rows
            .iter()
            .enumerate()
            .filter_map(|(x, &i)| (c.p_art_key[i] >= 0).then_some((c.p_art_key[i], x)))
            .collect();
        let mut want = vec![Vec::new(); rows.len()];
        for i in ones(&found.in_stock) {
            if let Some(&x) = row_of.get(&c.p_art_key[i]) {
                want[x].extend(found.lines(&s, &area, lines_of(&s, i)));
            }
        }
        for (x, &i) in rows.iter().enumerate() {
            if c.p_art_key[i] < 0 {
                want[x].extend(found.lines(&s, &area, lines_of(&s, i)));
            }
        }
        prop_assert_eq!(got, want);
    }
}
