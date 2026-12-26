//! Randomized brute-force equivalence fuzz tests for PR 15 fast paths:
//! 1. `unique:art` (`Arts::by_name`, `count`, `one_of_each`, `lines_for_rows`, `lowest_by_art`)
//!    vs brute-force `Sort::page` / full scans across singletons, mono-art cards, same-card
//!    multi-art, cross-card shared arts, renamed cards, stock ties, future releases, all
//!    `Prefer` modes, and deep pages.
//! 2. `pow`/`tou` cross-stat bitsets and `pt` index vs scalar face evaluation across DFCs,
//!    `*` power, negative/half/infinite/NaN stats, and all `ExactNumber` / `Cmp` modes.
//! 3. `Op::Mana` and `Op::Devotion` `CostIndex` vs brute-force scan across Devoid cards,
//!    hybrid, Phyrexian, two-brid, `{C}`, `{S}`, `{X}`, `{0}`, empty/malformed costs, DFCs,
//!    and narrow/broad domains.
//! 4. `fFlavor`, `fFull` delta, `o:~` / `fo:~`, and multi-word phrase prefiltering vs
//!    brute-force `eval_faces_scan` across reminder text, adversarial delta removals,
//!    accents, Kelvin/dotted-I/long-S case folding, Unicode minus, punctuation, and negations.

use std::collections::HashMap;
use std::time::Duration;

use serde_json::json;

use super::arts::Arts;
use super::eval::{eval_faces_scan, eval_op};
use super::ops::Op;
use super::results::{Area, Found, Pick, Prefer, lines_of};
use super::runs::Cards;
use super::sort::{Order, Sort};
use super::{Clock, F, NUL, Q, T, bits, get, ones, set, tri};
use crate::builder::order;
use crate::intern::{Interner, Strings, remap};
use crate::laws::random;
use crate::layout::is_printing_column;
use crate::stock::index_lines;
use crate::testing::{blank_sections, open, put_strings};

fn brute_count_arts(p_art_key: &[i32], printings: &[u64]) -> usize {
    let max_art = p_art_key
        .iter()
        .filter_map(|&k| usize::try_from(k).ok()?.checked_add(1))
        .max()
        .unwrap_or(0);
    let mut seen = vec![false; max_art];
    ones(printings)
        .filter(|&i| {
            usize::try_from(p_art_key[i])
                .ok()
                .is_none_or(|art| !std::mem::replace(&mut seen[art], true))
        })
        .count()
}

fn brute_one_of_each_art(
    p_art_key: &[i32],
    pick: &Pick,
    listed: &[u64],
    in_stock: &[u64],
) -> Vec<usize> {
    let max_art = p_art_key
        .iter()
        .filter_map(|&k| usize::try_from(k).ok()?.checked_add(1))
        .max()
        .unwrap_or(0);
    let mut shown: Vec<Option<usize>> = vec![None; max_art];
    let mut own = Vec::new();
    let key = |i: usize| (!get(in_stock, i), pick.rank(i));
    for i in ones(listed) {
        let Ok(art) = usize::try_from(p_art_key[i]) else {
            own.push(i);
            continue;
        };
        if shown[art].is_none_or(|now| key(i) < key(now)) {
            shown[art] = Some(i);
        }
    }
    own.extend(shown.into_iter().flatten());
    own
}

#[test]
fn fuzz_unique_art_matches_brute_force_sort_page() {
    let mut next = random(0xA17_F022);
    let mut below = |n: usize| next() as usize % n;
    let prefers = [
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

    for trial in 0..80 {
        let num_cards = 5 + below(35);
        let mut p_card = Vec::new();
        let mut p_name_rank = Vec::new();
        let mut p_art_key = Vec::new();
        let mut p_released = Vec::new();
        let mut p_price = Vec::new();
        let mut p_is_default = Vec::new();
        let mut p_ub = Vec::new();
        let mut next_art_id = 0i32;

        // Allocate a few shared cross-card art keys too.
        let cross_pool: Vec<i32> = (0..4)
            .map(|_| {
                let id = next_art_id;
                next_art_id += 1;
                id
            })
            .collect();

        for card in 0..num_cards as u32 {
            let copies = 1 + below(7);
            let base_name = (below(num_cards + 5) * 2) as u32;
            let mono = below(3) == 0;
            let card_art = next_art_id;
            next_art_id += 1;
            let alt_art = next_art_id;
            next_art_id += 1;

            for _ in 0..copies {
                p_card.push(card);
                // Occasionally rename a printing to a higher name rank.
                let name_rank = if below(10) == 0 {
                    base_name + 1 + below(12) as u32
                } else {
                    base_name
                };
                p_name_rank.push(name_rank);
                let art = if mono && below(8) != 0 {
                    card_art
                } else {
                    match below(6) {
                        0 => -1, // no art key
                        1 => {
                            let id = next_art_id;
                            next_art_id += 1;
                            id
                        }
                        2 => card_art,
                        3 => alt_art,
                        4 => cross_pool[below(cross_pool.len())],
                        _ => {
                            let id = next_art_id;
                            next_art_id += 1;
                            id
                        }
                    }
                };
                p_art_key.push(art);
                p_released.push(below(5) as i32);
                p_price.push(if below(4) == 0 {
                    -1
                } else {
                    below(2000) as i64
                });
                p_is_default.push(u8::from(below(3) == 0));
                p_ub.push([F, T, NUL][below(3)]);
            }
        }
        let n = p_card.len();
        let (mut card, mut stock) = blank_sections(n);
        card.card_key = (0..num_cards as u128).map(u128::to_be_bytes).collect();
        card.card_rank = (0..num_cards as u32).collect();
        // Shuffle card_rank so card order isn't trivially 0..num_cards.
        for k in (1..num_cards).rev() {
            let j = below(k + 1);
            card.card_rank.swap(k, j);
        }
        card.card_prints = vec![1; num_cards];
        card.card_paper_prints = vec![1; num_cards];
        card.card_sets = vec![1; num_cards];
        card.card_paper_sets = vec![1; num_cards];
        card.card_illustrations = vec![1; num_cards];
        card.p_card = p_card;
        card.p_name_rank = p_name_rank;
        card.p_art_key = p_art_key;
        card.p_released = p_released;
        card.p_price = p_price;
        card.p_is_default = p_is_default;
        card.p_ub = p_ub;
        card.rank_tail = (0..n as u32).collect();
        card.rank_oldest = (0..n as u32).map(|_| below(n * 2) as u32).collect();
        card.rank_newest = (0..n as u32).map(|_| below(n * 2) as u32).collect();
        card.rank_promo = (0..n as u32).map(|_| below(n * 2) as u32).collect();
        card.rank_atypical = (0..n as u32).map(|_| below(n * 2) as u32).collect();
        card.fill_empty(is_printing_column, n);

        // Reorder into canonical snapshot name order, exactly as builder does.
        order::by_name(&mut card);
        // Reassign unique rank_tail in printing order within each card (as builder does).
        card.rank_tail = (0..n as u32).collect();

        // Populate random shop listings for lines_for_rows / lowest_by_art checks.
        let shops = 3;
        stock.shop_id = vec![1, 2, 3];
        stock.shop_listed = vec![1, 1, 1];
        stock.shop_slug_rank = vec![0, 1, 2];
        stock.shop_lat = vec![0.0; shops];
        stock.shop_lng = vec![0.0; shops];
        stock.stock_langs_off = vec![0, 2];
        stock.stock_langs_bytes = b"en".to_vec();
        for i in 0..n {
            let count = below(3);
            for _ in 0..count {
                stock.stock_printing.push(i as u32);
                stock.stock_shop.push(below(shops) as u32);
                stock.stock_finish.push(1);
                stock.stock_lang.push(0);
                stock.stock_price_cents.push(if below(5) == 0 {
                    -1
                } else {
                    10 + below(500) as i64
                });
            }
        }
        index_lines(&mut stock, n).unwrap();

        let c = card.view();
        let s = stock.view();
        let cards = Cards::of(&c);
        let arts = Arts::of(&c, &cards);
        let words = n.div_ceil(64);

        for _ in 0..6 {
            let mut matching = vec![0u64; words];
            let mut in_stock = vec![0u64; words];
            let density = 1 + below(4);
            for i in 0..n {
                if below(density) == 0 {
                    set(&mut matching, i);
                    if below(2) == 0 {
                        set(&mut in_stock, i);
                    }
                }
            }
            let listed = if below(2) == 0 { &matching } else { &in_stock };
            let today = below(5) as i32;
            let prefer = prefers[below(prefers.len())];
            let pick = Pick {
                c: &c,
                prefer,
                today,
            };

            // 1. Check `count` vs brute force.
            assert_eq!(
                arts.count(&cards, listed),
                brute_count_arts(c.p_art_key, listed),
                "trial {trial}: count mismatch"
            );

            // 2. Check `one_of_each` set equality vs brute force.
            let mut got_set = arts.one_of_each(&cards, &pick, listed, &in_stock);
            let mut want_set = brute_one_of_each_art(c.p_art_key, &pick, listed, &in_stock);
            got_set.sort_unstable();
            want_set.sort_unstable();
            assert_eq!(got_set, want_set, "trial {trial}: one_of_each mismatch");

            // 3. Check `by_name` vs `Sort::page` across multiple pages (start, middle, end, past-end).
            let sort = Sort {
                c: &c,
                today,
                order: Order::Name,
                desc: false,
                in_stock: &in_stock,
            };
            let full_expected = sort.page(want_set.iter().copied(), 0..want_set.len(), |_| None);
            let total = full_expected.len();
            let pages = [
                0..total,
                0..total.min(5),
                total.min(3)..total.min(11),
                total.saturating_sub(4)..total,
                total..total + 5,
                0..0,
            ];
            for page in pages {
                let (got_rows, got_total) =
                    arts.by_name(&c, &cards, &pick, listed, &in_stock, page.clone());
                assert_eq!(got_total, total, "trial {trial}: total mismatch");
                let want_slice = if page.start >= total || page.is_empty() {
                    &[][..]
                } else {
                    &full_expected[page.start..page.end.min(total)]
                };
                assert_eq!(
                    got_rows, want_slice,
                    "trial {trial}: by_name page {page:?} mismatch"
                );
            }

            // 4. Check `lines_for_rows` and `lowest_by_art` vs brute force.
            let area = Area {
                inside: vec![true, below(2) == 0, true],
                miles: vec![f64::NAN; shops],
            };
            let found = Found {
                matching: matching.clone(),
                in_stock: in_stock.clone(),
                fitting: None,
            };
            let sample_rows = &full_expected[..full_expected.len().min(10)];
            let got_lines = arts.lines_for_rows(&found, &s, &area, sample_rows);
            for (x, &row) in sample_rows.iter().enumerate() {
                let mut want_lines: Vec<usize> = Vec::new();
                let row_art = usize::try_from(c.p_art_key[row]).ok();
                for i in ones(&in_stock) {
                    let same = match row_art {
                        Some(a) => usize::try_from(c.p_art_key[i]).ok() == Some(a),
                        None => i == row,
                    };
                    if same {
                        want_lines.extend(found.lines(&s, &area, lines_of(&s, i)));
                    }
                }
                let mut got = got_lines[x].clone();
                got.sort_unstable();
                want_lines.sort_unstable();
                assert_eq!(got, want_lines, "trial {trial}: lines_for_rows mismatch");
            }

            let got_low = arts.lowest_by_art(&found, &s, &area);
            let mut brute_low_art: HashMap<usize, i64> = HashMap::new();
            let mut brute_low_own: HashMap<usize, i64> = HashMap::new();
            for l in found.lines(&s, &area, 0..s.stock_printing.len()) {
                let (i, cents) = (s.stock_printing[l] as usize, s.stock_price_cents[l]);
                if cents < 0 {
                    continue;
                }
                match usize::try_from(c.p_art_key[i]).ok() {
                    Some(a) => {
                        brute_low_art
                            .entry(a)
                            .and_modify(|v| *v = (*v).min(cents))
                            .or_insert(cents);
                    }
                    None => {
                        brute_low_own
                            .entry(i)
                            .and_modify(|v| *v = (*v).min(cents))
                            .or_insert(cents);
                    }
                }
            }
            for &row in sample_rows {
                let want = match usize::try_from(c.p_art_key[row]).ok() {
                    Some(a) => brute_low_art.get(&a).copied(),
                    None => brute_low_own.get(&row).copied(),
                };
                assert_eq!(got_low(row), want, "trial {trial}: lowest_by_art mismatch");
            }
        }
    }
}

#[test]
fn fuzz_pow_tou_and_pt_match_scalar_evaluation() {
    let mut next = random(0x57A7_F022);
    let mut below = |n: usize| next() as usize % n;
    let pool_vals = [
        f64::NAN,
        -2.0,
        -1.0,
        -0.0,
        0.0,
        0.5,
        1.0,
        1.5,
        2.0,
        3.0,
        5.0,
        10.0,
        f64::INFINITY,
        f64::NEG_INFINITY,
    ];

    let n = 400;
    let (mut card, stock) = blank_sections(n);
    let mut tuples = Interner::<u64>::default();
    let mut pow_rows: Vec<Option<Vec<f64>>> = Vec::with_capacity(n);
    let mut tou_rows: Vec<Option<Vec<f64>>> = Vec::with_capacity(n);
    let mut mv_rows: Vec<Option<Vec<f64>>> = Vec::with_capacity(n);

    let mut mk_tuple = || -> (i32, Option<Vec<f64>>) {
        let len_opt = match below(5) {
            0 => None,
            1 => Some(0),
            2 => Some(1),
            3 => Some(2),
            _ => Some(3),
        };
        match len_opt {
            None => (-1, None),
            Some(len) => {
                let vals: Vec<f64> = (0..len)
                    .map(|_| pool_vals[below(pool_vals.len())])
                    .collect();
                let bits: Vec<u64> = vals.iter().map(|v| v.to_bits()).collect();
                (tuples.intern(&bits) as i32, Some(vals))
            }
        }
    };

    for i in 0..n {
        let (pid, pv) = mk_tuple();
        let (tid, tv) = mk_tuple();
        let (mid, mv) = mk_tuple();
        card.p_f_pow[i] = pid;
        card.p_f_tou[i] = tid;
        card.p_f_mv[i] = mid;
        pow_rows.push(pv);
        tou_rows.push(tv);
        mv_rows.push(mv);
    }
    let (items, off) = tuples.into_parts();
    card.ntup_items = items.into_iter().map(f64::from_bits).collect();
    card.ntup_off = off;

    let (_dir, loaded) = open(card, stock);
    let (c, s) = (loaded.card_view(), loaded.stock());
    let mut q = Q::new(
        &loaded,
        &c,
        &s,
        &json!({ "today": 0 }),
        Clock::new(Duration::from_secs(60)),
    )
    .unwrap();

    let mut half_dom = q.zeros();
    for i in (0..n).filter(|_| below(2) == 0) {
        set(&mut half_dom, i);
    }
    let doms = [q.all(), half_dom];
    let cmps = ["=", "!=", "<", "<=", ">", ">="];

    // 1. pow <cmp> tou and tou <cmp> pow
    for (side, stat) in [("pow", "tou"), ("tou", "pow"), ("pt", "mv"), ("pow", "mv")] {
        for cmp in cmps {
            let op_json = json!({ "op": "side", "side": side, "cmp": cmp, "stat": stat });
            let op = Op::read(&q, &op_json).unwrap();
            let Op::Side { by, .. } = &op else {
                unreachable!()
            };
            let vals_for = |which: &str, i: usize| -> Vec<f64> {
                match which {
                    "pow" => pow_rows[i].clone().unwrap_or_default(),
                    "tou" => tou_rows[i].clone().unwrap_or_default(),
                    "mv" => mv_rows[i].clone().unwrap_or_default(),
                    "pt" => {
                        let pw = pow_rows[i].as_deref().unwrap_or(&[]);
                        let tu = tou_rows[i].as_deref().unwrap_or(&[]);
                        let at = |v: &[f64], k: usize| v.get(k).copied().unwrap_or(f64::NAN);
                        let own = at(pw, 0) + at(tu, 0);
                        let first = at(pw, 1) + at(tu, 1);
                        vec![if own.is_nan() { first } else { own }]
                    }
                    _ => unreachable!(),
                }
            };
            for dom in &doms {
                for want in [true, false] {
                    let got = bits::both(&eval_op(&mut q, &op, dom, want).unwrap(), dom);
                    let mut expected = q.zeros();
                    for i in ones(dom) {
                        let lhs = vals_for(side, i);
                        let rhs = vals_for(stat, i);
                        let hit = lhs.iter().any(|&a| {
                            !a.is_nan() && rhs.iter().any(|&b| !b.is_nan() && by.cmp.test(a, b))
                        });
                        if tri(hit) == if want { T } else { F } {
                            set(&mut expected, i);
                        }
                    }
                    assert_eq!(got, expected, "{side} {cmp} {stat} want={want}");
                }
            }
        }
    }

    // 2. pt <cmp> <number>
    let numbers = [
        "-Infinity",
        "-5",
        "-1",
        "0",
        "0.5",
        "1.5",
        "3",
        "3.00000000000000001",
        "10",
        "20",
        "Infinity",
        "NaN",
    ];
    for num in numbers {
        for cmp in cmps {
            let op_json = json!({ "op": "side", "side": "pt", "cmp": cmp, "n": num });
            let op = Op::read(&q, &op_json).unwrap();
            let Op::Side { by, .. } = &op else {
                unreachable!()
            };
            let super::ops::Against::Number(exact) = by.against else {
                unreachable!()
            };
            for dom in &doms {
                for want in [true, false] {
                    let got = bits::both(&eval_op(&mut q, &op, dom, want).unwrap(), dom);
                    let mut expected = q.zeros();
                    for i in ones(dom) {
                        let pw = pow_rows[i].as_deref().unwrap_or(&[]);
                        let tu = tou_rows[i].as_deref().unwrap_or(&[]);
                        let at = |v: &[f64], k: usize| v.get(k).copied().unwrap_or(f64::NAN);
                        let own = at(pw, 0) + at(tu, 0);
                        let first = at(pw, 1) + at(tu, 1);
                        let v = if own.is_nan() { first } else { own };
                        let hit =
                            !v.is_nan() && exact.cmp_f64(v).is_some_and(|o| by.cmp.test_ord(o));
                        if tri(hit) == if want { T } else { F } {
                            set(&mut expected, i);
                        }
                    }
                    assert_eq!(got, expected, "pt {cmp} {num} want={want}");
                }
            }
        }
    }
}

#[test]
fn fuzz_mana_and_devotion_match_brute_force() {
    let mut next = random(0xC057_F022);
    let mut below = |n: usize| next() as usize % n;
    let cost_pool = [
        "",
        "{0}",
        "{1}",
        "{2}",
        "{X}",
        "{C}",
        "{S}",
        "{R}",
        "{R}{R}",
        "{2}{R}{R}",
        "{5}{R}{R}", // Devoid-style cost with colorless face_colors = 0
        "{W/U}",
        "{W/U}{W/U}",
        "{R/P}",
        "{2/W}",
        "{2/W}{U/P}{G}",
        "{X}{R}{G}",
        "{B}{B}{B}",
        "{2}{C}{C}{2}",
        "{{R}",
        "{2}{R",
        "{X}{r}",
    ];

    // 400 printings exceeds the 256 threshold so both narrow and CostIndex paths are exercised.
    let n = 400;
    let (mut card, stock) = blank_sections(n);
    let mut strings = Strings::default();
    let mut tuples = Interner::<i32>::default();
    let mut ntuples = Interner::<u64>::default();
    let mut cost_faces: Vec<Option<Vec<Option<&str>>>> = Vec::with_capacity(n);
    let mut perm_faces: Vec<Option<Vec<Option<&str>>>> = Vec::with_capacity(n);

    for i in 0..n {
        // Deliberately set face_colors = 0 on half the cards (like Devoid!) to prove
        // zero dependence on face_colors.
        let fc = if i % 2 == 0 {
            vec![0.0_f64.to_bits()]
        } else {
            vec![(below(32) as f64).to_bits()]
        };
        card.p_face_colors[i] = ntuples.intern(&fc) as i32;

        let mut build_cost = |store: &mut Vec<Option<Vec<Option<&str>>>>| -> i32 {
            match below(8) {
                0 => {
                    store.push(None);
                    -1
                }
                1 => {
                    store.push(Some(vec![]));
                    tuples.intern(&[]) as i32
                }
                k => {
                    let faces = if k < 6 { 1 } else { 2 };
                    let mut raw = Vec::with_capacity(faces);
                    let mut ids = Vec::with_capacity(faces);
                    for _ in 0..faces {
                        if below(10) == 0 {
                            raw.push(None);
                            ids.push(-1);
                        } else {
                            let s = cost_pool[below(cost_pool.len())];
                            raw.push(Some(s));
                            ids.push(strings.intern(s));
                        }
                    }
                    store.push(Some(raw));
                    tuples.intern(&ids) as i32
                }
            }
        };
        card.p_f_cost[i] = build_cost(&mut cost_faces);
        card.p_f_perm_cost[i] = build_cost(&mut perm_faces);
    }

    let new_id = put_strings(&mut card, strings);
    (card.tup_items, card.tup_off) = tuples.into_parts();
    remap(&mut card.tup_items, &new_id);
    let (nums, noff) = ntuples.into_parts();
    card.ntup_items = nums.into_iter().map(f64::from_bits).collect();
    card.ntup_off = noff;

    let (_dir, loaded) = open(card, stock);
    let (c, s) = (loaded.card_view(), loaded.stock());
    let mut q = Q::new(
        &loaded,
        &c,
        &s,
        &json!({ "today": 0 }),
        Clock::new(Duration::from_secs(60)),
    )
    .unwrap();

    let mut narrow_dom = q.zeros();
    for i in 0..80 {
        set(&mut narrow_dom, i);
    }
    let doms = [narrow_dom, q.all()];
    let cmps = ["=", "!=", "<", "<=", ">", ">="];

    // Mana ops: compare broad CostIndex path against narrow brute-force scan bit-for-bit.
    let mana_queries: &[(&str, &[(&str, i64)])] = &[
        ("0", &[]),
        ("2", &[]),
        ("0", &[("{R}", 1)]),
        ("0", &[("{R}", 2)]),
        ("2", &[("{R}", 2)]),
        ("0", &[("{W/U}", 1)]),
        ("0", &[("{R/P}", 1)]),
        ("0", &[("{2/W}", 1)]),
        ("0", &[("{C}", 1)]),
        ("0", &[("{S}", 1)]),
        ("0", &[("{X}", 1), ("{R}", 1)]),
        ("4", &[("{C}", 2)]),
    ];
    for &(generic, syms) in mana_queries {
        for cmp in cmps {
            let sym_json: Vec<_> = syms.iter().map(|(sym, cnt)| json!([sym, cnt])).collect();
            let op_json =
                json!({ "op": "mana", "cmp": cmp, "generic": generic, "symbols": sym_json });
            let op = Op::read(&q, &op_json).unwrap();
            for want in [true, false] {
                // Compute brute-force oracle by evaluating each printing one-at-a-time in a
                // 1-bit domain (which always takes the direct scan path, never CostIndex).
                let mut expected = q.zeros();
                for i in 0..n {
                    let mut one = q.zeros();
                    set(&mut one, i);
                    let got_one = eval_op(&mut q, &op, &one, want).unwrap();
                    if get(&got_one, i) {
                        set(&mut expected, i);
                    }
                }
                for dom in &doms {
                    let got = bits::both(&eval_op(&mut q, &op, dom, want).unwrap(), dom);
                    assert_eq!(
                        got,
                        bits::both(&expected, dom),
                        "mana {cmp} {generic} {syms:?} want={want}"
                    );
                }
            }
        }
    }

    // Devotion ops: compare broad CostIndex path against 1-printing brute-force scan.
    for colours in ["W", "U", "B", "R", "G", "WU", "RG", "WUBRG"] {
        for count in [0, 1, 2, 3] {
            for cmp in cmps {
                let op_json =
                    json!({ "op": "devotion", "cmp": cmp, "colours": colours, "count": count });
                let op = Op::read(&q, &op_json).unwrap();
                for want in [true, false] {
                    let mut expected = q.zeros();
                    for i in 0..n {
                        let mut one = q.zeros();
                        set(&mut one, i);
                        let got_one = eval_op(&mut q, &op, &one, want).unwrap();
                        if get(&got_one, i) {
                            set(&mut expected, i);
                        }
                    }
                    for dom in &doms {
                        let got = bits::both(&eval_op(&mut q, &op, dom, want).unwrap(), dom);
                        assert_eq!(
                            got,
                            bits::both(&expected, dom),
                            "devotion {colours} {cmp} {count} want={want}"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn fuzz_flavor_full_oracle_and_tilde_match_scan() {
    let mut next = random(0x7E87_F022);
    let mut below = |n: usize| next() as usize % n;

    // Include reminder text, accents, Kelvin sign, dotted I, long S, Unicode minus,
    // tilde replacements, and adversarial oracle/full & oracle/tilde divergences.
    type TextRow<'a> = (
        &'a [&'a str],
        &'a [&'a str],
        &'a [&'a str],
        &'a [&'a str],
        &'a [&'a str],
    );
    let templates: &[TextRow<'_>] = &[
        (
            &["Trample"],
            &[
                "Trample (This creature can deal excess combat damage to the player or planeswalker it's attacking.)",
            ],
            &["Trample"],
            &[
                "Trample (~ can deal excess combat damage to the player or planeswalker it's attacking.)",
            ],
            &["\"The dragon roars across the canyon.\""],
        ),
        (
            &["When Goblin Guide attacks, draw a card."],
            &[
                "When Goblin Guide attacks, draw a card. (To draw, put the top card into your hand.)",
            ],
            &["When ~ attacks, draw a card."],
            &["When ~ attacks, draw a card. (To draw, put the top card into your hand.)"],
            &[
                "\"Jace smiled at the café.\"",
                "Second face flavor — \u{212a}night.",
            ],
        ),
        (
            &["Target creature gets \u{2212}1/\u{2212}1 until end of turn."],
            &["Target creature gets \u{2212}1/\u{2212}1 until end of turn."],
            &["Target creature gets \u{2212}1/\u{2212}1 until end of turn."],
            &["Target creature gets \u{2212}1/\u{2212}1 until end of turn."],
            &["\u{130}stanbul \u{17f}torm and \u{2212}2/\u{2212}2"],
        ),
        // Adversarial: word in fOracle ("foobaz") NOT in fFull ("foo bar baz") and word in
        // fTilde ("surprise") NOT in fOracle.
        (
            &["foobaz flying"],
            &["foo(bar)baz flying"],
            &["~ surprise flying"],
            &["~ surprise fullonly"],
            &[""],
        ),
        (
            &[
                "Whenever this creature enters, scry 1.",
                "Transform: Flying",
            ],
            &[
                "Whenever this creature enters, scry 1. (Look at the top card.)",
                "Transform: Flying (Can't be blocked except by flyers.)",
            ],
            &["Whenever ~ enters, scry 1.", "Transform: Flying"],
            &[
                "Whenever ~ enters, scry 1. (Look at the top card.)",
                "Transform: Flying (Can't be blocked except by flyers.)",
            ],
            &["No punctuation here"],
        ),
        (&[], &[], &[], &[], &[]),
    ];

    let n = 400;
    let (mut card, stock) = blank_sections(n);
    let mut strings = Strings::default();
    let mut tuples = Interner::<i32>::default();

    let mut intern_faces = |faces: &[&str]| -> i32 {
        let ids: Vec<i32> = faces.iter().map(|s| strings.intern(s)).collect();
        tuples.intern(&ids) as i32
    };

    for i in 0..n {
        if i % 37 == 0 {
            // Exercise null tuples (-1).
            continue;
        }
        let (o, fo, t, ft_full, fl) = templates[below(templates.len())];
        card.p_f_oracle[i] = intern_faces(o);
        card.p_f_full[i] = intern_faces(fo);
        card.p_f_tilde[i] = intern_faces(t);
        card.p_f_tilde_full[i] = intern_faces(ft_full);
        card.p_f_flavor[i] = intern_faces(fl);
    }
    let new_id = put_strings(&mut card, strings);
    (card.tup_items, card.tup_off) = tuples.into_parts();
    remap(&mut card.tup_items, &new_id);

    let (_dir, loaded) = open(card, stock);
    let (c, s) = (loaded.card_view(), loaded.stock());
    let mut q = Q::new(
        &loaded,
        &c,
        &s,
        &json!({ "today": 0 }),
        Clock::new(Duration::from_secs(60)),
    )
    .unwrap();

    let mut narrow_dom = q.zeros();
    for i in 0..90 {
        set(&mut narrow_dom, i);
    }
    let doms = [narrow_dom, q.all()];
    let needles = [
        "trample",
        "excess",
        "EXCESS",
        "excess combat damage",
        "draw",
        "draw a card",
        "~",
        "~ enters",
        "when ~ attacks",
        "~ surprise",
        "surprise",
        "fullonly",
        "foobaz",
        "foo",
        "dragon",
        "jace",
        "café",
        "knight",
        "istanbul",
        "storm",
        "-1/-1",
        "-2/-2",
        "gets -1/-1",
        "scry 1",
        "fl",
        "a",
        "missingword",
        "",
    ];

    for col_name in ["fOracle", "fFull", "fTilde", "fTildeFull", "fFlavor"] {
        for needle in needles {
            for minus in [false, true] {
                let op_json = json!({
                    "op": "faces",
                    "col": col_name,
                    "m": { "k": "ilike", "s": needle, "minus": minus }
                });
                let op = Op::read(&q, &op_json).unwrap();
                let Op::Faces { col, at, m } = &op else {
                    unreachable!()
                };
                for dom in &doms {
                    for want in [true, false] {
                        let got = bits::both(&eval_op(&mut q, &op, dom, want).unwrap(), dom);
                        let expected = eval_faces_scan(&mut q, col, *at, m, dom, want).unwrap();
                        assert_eq!(
                            got, expected,
                            "col={col_name} needle={needle:?} minus={minus} want={want}"
                        );
                    }
                }
            }
        }
    }
}
