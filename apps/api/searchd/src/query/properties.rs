use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap};
use std::time::{Duration, Instant};

use proptest::prelude::*;
use serde_json::json;

use super::decimal::ExactNumber;
use super::eval::{devotion_count, eval_faces_scan, eval_op, eval_pair_op};
use super::matcher::{Matcher, matches};
use super::ops::{Against, By, Cmp, LangFilter, NumCol, Op};
use super::results::{
    Area, Found, Pick, Prefer, count_arts, lines_by_art, lines_of, lowest_by_art, one_of_each_art,
    shop_rows, shop_rows_disjoint,
};
use super::rows::{Page, TOO_LONG, line_text};
use super::search::{Unique, did_you_mean, shop_price_page};
use super::similarity::{Sim, least_of, rows_with, trigram_set};
use super::sort::{Order, Sort, SortedOrder};
use super::tree::{Leaf, Node, matching_lines};
use super::{
    Bits, Clock, F, NUL, Q, T, and3, bits, first_in, get, ones, ones_below, or3, set, tri,
};
use crate::geo::{self, Bounds, METRES_PER_MILE, Place};
use crate::intern::{Interner, Strings, remap};
use crate::layout::{CardSections, FINISH_ETCHED, FINISH_FOIL, FINISH_NONFOIL};
use crate::property_helpers::runs;
use crate::regex_engine::{self, Engine, translate};
use crate::stock::index_lines;
use crate::testing::{blank_sections, empty_sections, open, put_strings};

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

fn rand_dom(w: usize, n: usize, seed: u64, mode: u8) -> Bits {
    match mode % 4 {
        0 => {
            let mut all = vec![!0u64; w];
            if !n.is_multiple_of(64) {
                all[n / 64] = (1u64 << (n % 64)) - 1;
            }
            all
        }
        1 => vec![0u64; w],
        _ => {
            let mut s = seed.wrapping_add(0x9e37_79b9_7f4a_7c15);
            let mut out = vec![0u64; w];
            for word in &mut out {
                s ^= s << 13;
                s ^= s >> 7;
                s ^= s << 17;
                *word = if mode % 4 == 2 {
                    s
                } else {
                    s & (s >> 1) & (s >> 2)
                };
            }
            if !n.is_multiple_of(64) {
                out[n / 64] &= (1u64 << (n % 64)) - 1;
            }
            out
        }
    }
}

fn brute_re(src: &str, icase: bool, text: &str) -> bool {
    // Compare against the unexpanded, unprefiltered `Engine::compile(&raw)` baseline.
    let t = translate(src, icase).unwrap();
    Engine::compile(&t)
        .unwrap()
        .is_match(text.as_bytes())
        .unwrap()
}

fn oracle_text_strat() -> impl Strategy<Value = String> {
    let chunks = prop_oneof![
        Just("Draw a card."),
        Just("Add {G} or {R}."),
        Just("{W}{W}{W}"),
        Just("{U}{U}{U}"),
        Just("{R/G}{R}{R}"),
        Just("Destroy target creature."),
        Just("Exile target permanent."),
        Just("Sacrifice a creature."),
        Just("Flying, trample, haste"),
        Just("foo_add bar_draw"),
        Just("add_bar draw_foo"),
        Just("éadd drawé"),
        Just("Knight with İce and ſpell"),
        Just("gets −1/−1 until end of turn"),
        Just("1/1 white Soldier token, becomes 1/1"),
        Just("2/2 bear and 3/3 beast"),
        Just("whenever a player draws, draw"),
        Just("two cards are drawn"),
        Just("e\u{301}add x\u{200d}draw"),
        Just("abracadabra aaa bbb zzz"),
        Just(""),
    ];
    prop::collection::vec(chunks, 1..=3).prop_map(|parts| parts.join(" "))
}

fn fold_ascii(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

const ALL_STATIC_ORDERS: [Order; 12] = [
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
];

const ALL_PREFERS: [Prefer; 10] = [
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

const ALL_CMPS: [Cmp; 6] = [Cmp::Eq, Cmp::Ne, Cmp::Lt, Cmp::Le, Cmp::Gt, Cmp::Ge];

fn xorshift(seed: &mut u64) -> u64 {
    let mut s = *seed;
    if s == 0 {
        s = 0x9e37_79b9_7f4a_7c15;
    }
    s ^= s << 13;
    s ^= s >> 7;
    s ^= s << 17;
    *seed = s;
    s
}

fn rand_range(seed: &mut u64, bound: usize) -> usize {
    (xorshift(seed) as usize) % bound
}

fn rand_f64_stat(seed: &mut u64, allow_inf: bool) -> f64 {
    match rand_range(seed, 12) {
        0 | 1 => f64::NAN,
        2 => -0.0,
        3 => 0.0,
        4 if allow_inf => f64::INFINITY,
        5 if allow_inf => f64::NEG_INFINITY,
        _ => (rand_range(seed, 9) as i32 - 2) as f64 * 0.5,
    }
}

fn build_sort_snapshot(seed: &mut u64) -> (crate::testing::TempDir, crate::loaded::LoadedSnapshot) {
    let n_cards = 8 + rand_range(seed, 25);
    let mut card_counts = Vec::with_capacity(n_cards);
    let mut n = 0usize;
    for _ in 0..n_cards {
        let count = 1 + rand_range(seed, 5);
        card_counts.push(count);
        n += count;
    }
    let (mut card, mut stock) = blank_sections(n);
    card.card_key = (0..n_cards)
        .map(|k| {
            let mut u = [0u8; 16];
            u[12..16].copy_from_slice(&(k as u32).to_be_bytes());
            u
        })
        .collect();
    // Card ranks in name order so check_order passes cleanly.
    card.card_rank = (0..n_cards as u32).collect();
    card.card_prints = vec![0; n_cards];
    card.card_paper_prints = vec![0; n_cards];
    card.card_sets = vec![0; n_cards];
    card.card_paper_sets = vec![0; n_cards];
    card.card_illustrations = vec![0; n_cards];

    let bijective_setnum = rand_range(seed, 2) == 0;
    let mut setnums: Vec<u32> = if bijective_setnum {
        let mut perm: Vec<u32> = (0..n as u32).collect();
        for i in (1..n).rev() {
            let j = rand_range(seed, i + 1);
            perm.swap(i, j);
        }
        perm
    } else {
        (0..n).map(|_| rand_range(seed, 8) as u32).collect()
    };
    let allow_inf = rand_range(seed, 5) == 0;
    let art_pool = 3 + rand_range(seed, 10);
    let mut p_idx = 0usize;
    let mut cur_name_rank = 0u32;
    for (c_id, &count) in card_counts.iter().enumerate() {
        cur_name_rank += rand_range(seed, 3) as u32;
        for k in 0..count {
            let i = p_idx;
            p_idx += 1;
            card.p_card[i] = c_id as u32;
            // Occasionally rename a non-first printing to a higher name_rank (matching check_order).
            card.p_name_rank[i] = if k > 0 && rand_range(seed, 6) == 0 {
                cur_name_rank + 1 + rand_range(seed, 5) as u32
            } else {
                cur_name_rank
            };
            card.rank_tail[i] = i as u32;
            card.rank_oldest[i] = rand_range(seed, n) as u32;
            card.rank_newest[i] = rand_range(seed, n) as u32;
            card.rank_promo[i] = rand_range(seed, n) as u32;
            card.rank_atypical[i] = rand_range(seed, n) as u32;
            card.p_is_default[i] = (rand_range(seed, 2)) as u8;
            card.p_ub[i] = [F, T, NUL][rand_range(seed, 3)];
            card.p_setnum_rank[i] = setnums[i];
            card.p_released[i] = 18_000 + rand_range(seed, 8) as i32;
            card.p_spoiled[i] = 18_000 + rand_range(seed, 6) as i32;
            card.p_rarity_place[i] = if rand_range(seed, 5) == 0 {
                -1
            } else {
                rand_range(seed, 6) as i32
            };
            card.p_colour_place[i] = if rand_range(seed, 5) == 0 {
                -1
            } else {
                rand_range(seed, 16) as i32
            };
            card.p_artist_rank[i] = if rand_range(seed, 5) == 0 {
                -1
            } else {
                rand_range(seed, 10) as i32
            };
            card.p_edhrec[i] = if rand_range(seed, 4) == 0 {
                -1
            } else {
                rand_range(seed, 12) as i32
            };
            card.p_penny[i] = if rand_range(seed, 4) == 0 {
                -1
            } else {
                rand_range(seed, 12) as i32
            };
            card.p_price[i] = if rand_range(seed, 4) == 0 {
                -1
            } else {
                (rand_range(seed, 10) as i64) * 50
            };
            card.p_mv1[i] = rand_f64_stat(seed, allow_inf);
            card.p_power[i] = rand_f64_stat(seed, allow_inf);
            card.p_toughness[i] = rand_f64_stat(seed, allow_inf);
            card.p_art_key[i] = if rand_range(seed, 3) == 0 {
                -1
            } else {
                rand_range(seed, art_pool) as i32
            };
        }
    }
    let _ = &mut setnums;

    // Populate randomized stock lines across 3 shops (with priced + unpriced + ties).
    let shops = 3usize;
    stock.shop_id = (0..shops as i32).collect();
    stock.shop_listed = vec![1; shops];
    stock.shop_lat = vec![0.0; shops];
    stock.shop_lng = vec![0.0; shops];
    stock.shop_slug_rank = (0..shops as u32).collect();
    stock.shop_slug_off = vec![0; shops + 1];
    stock.shop_name_off = vec![0; shops + 1];
    for i in 0..n {
        let lines = rand_range(seed, 4);
        for _ in 0..lines {
            stock.stock_printing.push(i as u32);
            stock.stock_shop.push(rand_range(seed, shops) as u32);
            stock.stock_finish.push(1);
            stock.stock_lang.push(0);
            let price = if rand_range(seed, 4) == 0 {
                -1
            } else {
                (rand_range(seed, 8) as i64) * 100
            };
            stock.stock_price_cents.push(price);
        }
    }
    stock.stock_langs_off = vec![0, 2];
    stock.stock_langs_bytes = b"en".to_vec();
    index_lines(&mut stock, n).unwrap();

    open(card, stock)
}

fn rand_subset(seed: &mut u64, n: usize, keep_num: usize, keep_den: usize) -> Vec<u64> {
    let mut out = vec![0u64; n.div_ceil(64)];
    for i in 0..n {
        if rand_range(seed, keep_den) < keep_num {
            set(&mut out, i);
        }
    }
    out
}

proptest! {
    #![proptest_config(runs(30))]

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
    fn sort_orders_and_shop_price_match_brute_force_sort_page(mut seed in any::<u64>()) {
        let (_dir, loaded) = build_sort_snapshot(&mut seed);
        let (c, s) = (loaded.card_view(), loaded.stock());
        let n = loaded.printings;
        let today = 18_000 + rand_range(&mut seed, 8) as i32;
        let req = json!({ "today": today });
        let q = Q::new(&loaded, &c, &s, &req, Clock::new(Duration::from_secs(30))).unwrap();

        let listed = rand_subset(&mut seed, n, 3, 4);
        let stock_mask = rand_subset(&mut seed, n, 2, 3);
        let in_stock = bits::both(&listed, &stock_mask);
        let fitting = (rand_range(&mut seed, 2) == 0)
            .then(|| rand_subset(&mut seed, s.stock_printing.len(), 2, 3));
        let found = Found {
            matching: listed.clone(),
            in_stock: in_stock.clone(),
            fitting,
        };
        let area = Area {
            inside: (0..s.shop_id.len())
                .map(|_| rand_range(&mut seed, 4) != 0)
                .collect(),
            miles: vec![f64::NAN; s.shop_id.len()],
        };
        let prefer = ALL_PREFERS[rand_range(&mut seed, ALL_PREFERS.len())];
        let pick = Pick { c: &c, prefer, today };
        let cards = &loaded.card_part.cards;
        let (firsts, total_cards) = cards.runs.firsts(&listed);
        let total_prints = bits::count(&listed);
        let arts = one_of_each_art(&q, &pick, &listed, &in_stock);
        prop_assert_eq!(count_arts(&q, &listed), arts.len());

        let shown_for = |first: usize| pick.card(cards, &listed, &in_stock, first);

        // Check ALL 12 static orders across asc/desc and all 3 Unique modes.
        for order in ALL_STATIC_ORDERS {
            let so = loaded.card_part.sort_orders[order.static_index().unwrap()]
                .get_or_init(|| SortedOrder::build(&c, order));
            for desc in [false, true] {
                let sort = Sort {
                    c: &c,
                    today,
                    order,
                    desc,
                    in_stock: &in_stock,
                };
                for unique in [Unique::Cards, Unique::Prints, Unique::Art] {
                    let total = match unique {
                        Unique::Cards => total_cards,
                        Unique::Prints => total_prints,
                        Unique::Art => arts.len(),
                    };
                    if total == 0 {
                        continue;
                    }
                    let start = rand_range(&mut seed, total);
                    let len = 1 + rand_range(&mut seed, 7);
                    let page = start..(start + len).min(total);
                    let expected = match unique {
                        Unique::Cards => sort.page(ones(&firsts).map(shown_for), page.clone(), |_| None),
                        Unique::Prints => sort.page(ones(&listed), page.clone(), |_| None),
                        Unique::Art => sort.page(arts.iter().copied(), page.clone(), |_| None),
                    };
                    if so.fallback {
                        continue;
                    }
                    let got = match unique {
                        Unique::Prints => sort.page_ordered(so, page.clone(), |i| get(&listed, i)),
                        Unique::Cards => {
                            let mut cache: HashMap<u32, u32> = HashMap::new();
                            sort.page_ordered(so, page.clone(), |i| {
                                if !get(&listed, i) {
                                    return false;
                                }
                                let card = c.p_card[i];
                                if (i == 0 || c.p_card[i - 1] != card)
                                    && (i + 1 == n || c.p_card[i + 1] != card)
                                {
                                    return true;
                                }
                                if pick.prefer == Prefer::Best
                                    && get(&firsts, i)
                                    && get(&in_stock, i)
                                    && c.p_released[i] <= today
                                {
                                    return true;
                                }
                                let shown = *cache.entry(card).or_insert_with(|| {
                                    let st = cards.runs.start(i);
                                    let en = cards.runs.end(i);
                                    let first = first_in(&listed, st..en + 1).unwrap();
                                    pick.card(cards, &listed, &in_stock, first) as u32
                                });
                                shown == i as u32
                            })
                        }
                        Unique::Art => {
                            let mut cache: HashMap<u32, u32> = HashMap::new();
                            sort.page_ordered(so, page.clone(), |i| {
                                if !get(&listed, i) {
                                    return false;
                                }
                                let Some((art, members)) = loaded.card_part.arts.sharing(i) else {
                                    return true;
                                };
                                let shown = *cache.entry(art).or_insert_with(|| {
                                    members
                                        .iter()
                                        .copied()
                                        .map(|p| p as usize)
                                        .filter(|&p| get(&listed, p))
                                        .min_by_key(|&p| (!get(&in_stock, p), pick.rank(p)))
                                        .unwrap() as u32
                                });
                                shown == i as u32
                            })
                        }
                    };
                    prop_assert_eq!(got, expected, "order={:?} desc={} unique={:?} page={:?}", order, desc, unique, page);
                }
            }
        }

        // Check Order::ShopPrice (asc & desc, all 3 Unique modes, including deep unpriced tail).
        for desc in [false, true] {
            let sort = Sort {
                c: &c,
                today,
                order: Order::ShopPrice,
                desc,
                in_stock: &in_stock,
            };
            for unique in [Unique::Cards, Unique::Prints, Unique::Art] {
                let total = match unique {
                    Unique::Cards => total_cards,
                    Unique::Prints => total_prints,
                    Unique::Art => arts.len(),
                };
                if total == 0 {
                    continue;
                }
                // Check both page 1 and a random deeper page (to exercise unpriced-tail fallback).
                let deep_start = rand_range(&mut seed, total);
                for page in [0..total.min(5), deep_start..(deep_start + 5).min(total)] {
                    let expected = match unique {
                        Unique::Cards => sort.page(ones(&firsts).map(shown_for), page.clone(), |i| {
                            found
                                .lines(&s, &area, loaded.lines_by_printing.of_card(c.p_card[i]))
                                .map(|l| s.stock_price_cents[l])
                                .filter(|&p| p >= 0)
                                .min()
                        }),
                        Unique::Prints => sort.page(ones(&listed), page.clone(), |i| {
                            found
                                .lines(&s, &area, lines_of(&s, i))
                                .map(|l| s.stock_price_cents[l])
                                .filter(|&p| p >= 0)
                                .min()
                        }),
                        Unique::Art => {
                            sort.page(arts.iter().copied(), page.clone(), lowest_by_art(&q, &found, &area))
                        }
                    };
                    let got = shop_price_page(
                        &q,
                        &sort,
                        unique,
                        &found,
                        &area,
                        &listed,
                        &in_stock,
                        &firsts,
                        &pick,
                        page.clone(),
                    );
                    prop_assert_eq!(got, expected, "shopprice desc={} unique={:?} page={:?}", desc, unique, page);
                }
            }
        }
    }

    #[test]
    fn negative_lookaround_bypass_matches_fancy_regex_reference(mut seed in any::<u64>()) {
        let negs = [
            "non",
            "artifact",
            "never",
            "token",
            "\\w",
            "\\s+",
            "non|un",
            "^foo",
            "bar$",
            "a*",
            "é",
            "ß",
            "~",
            "\\bnon",
        ];
        let body = [
            "creature",
            "land",
            "die",
            "draw",
            "creature|artifact",
            "\\bcreature\\b",
            "foo.*bar",
            "~ deals",
            "^line",
            "end$",
            "éclair",
            "straße",
            "a?",
            "",
        ];
        let texts: [&[u8]; 16] = [
            b"Destroy target creature.",
            b"Destroy target noncreature permanent.",
            b"Destroy target noncreature or creature.",
            b"Artifact creature \xe2\x80\x94 Golem",
            b"Creature \xe2\x80\x94 Elf",
            b"Never die alone.\ndie anyway",
            b"Line one\nline two end",
            b"foo mid bar",
            b"~ deals 3 damage to target creature",
            "Straße und \u{0130}stanbul \u{212a}night éclair −1/−1".as_bytes(),
            b"uncreature",
            b"noncreature",
            b"token creature",
            b"",
            b"draw two cards",
            b"draw a card",
        ];

        for _ in 0..8 {
            let icase = rand_range(&mut seed, 2) == 0;
            let multiline = rand_range(&mut seed, 3) == 0;
            let n1 = negs[rand_range(&mut seed, negs.len())];
            let n2 = negs[rand_range(&mut seed, negs.len())];
            let b1 = body[rand_range(&mut seed, body.len())];
            let b2 = body[rand_range(&mut seed, body.len())];
            let prefix = if multiline { "(?m)" } else { "" };
            let pattern = match rand_range(&mut seed, 5) {
                0 => format!("{prefix}(?<!{n1}){b1}"),
                1 => format!("{prefix}(?!{n1}){b1}"),
                2 => format!("{prefix}(?<!{n1}){b1}(?!{n2})"),
                3 => format!("{prefix}{b2}|(?<!{n1}){b1}"),
                _ => format!("{prefix}(?:(?!{n1}){b1}|(?!{n2}){b2})"),
            };
            let Ok(translated) = regex_engine::translate(&pattern, icase) else {
                continue;
            };
            // Compile brute-force backtracking reference directly from `translated.source`
            // (with neg_bypass disabled).
            let mut ref_t = translated.clone();
            ref_t.neg_bypass = None;
            let Ok(ref_engine) = Engine::compile(&ref_t) else {
                continue;
            };

            let (card, stock) = blank_sections(1);
            let (_dir, loaded) = open(card, stock);
            let (cv, sv) = (loaded.card_view(), loaded.stock());
            let q = Q::new(&loaded, &cv, &sv, &json!({ "today": 0 }), Clock::new(Duration::from_secs(30))).unwrap();
            let matcher = Matcher::read(
                &q,
                &json!({ "k": "re", "src": pattern, "icase": icase, "minus": false }),
            )
            .unwrap();
            let mut clock = Clock::new(Duration::from_secs(30));

            for &text in &texts {
                let Ok(expected) = ref_engine.is_match(text) else {
                    continue;
                };
                let got = super::matcher::matches_raw(&mut clock, &matcher, text).unwrap();
                prop_assert_eq!(
                    got,
                    expected,
                    "pattern={:?} icase={} text={:?}",
                    pattern,
                    icase,
                    String::from_utf8_lossy(text)
                );
            }
        }
    }

    #[test]
    fn regex_prefilters_match_unprefiltered_scan(mut seed in any::<u64>()) {
        // Need >= FEWEST_FOR_INDEX (1024) printings so prefiltering always activates.
        type RegexRow = (&'static str, Option<&'static str>, Option<&'static str>, Option<&'static str>, Option<&'static str>, &'static str);
        let special: [RegexRow; 12] = [
            ("Lightning Bolt", Some("lightning bolt"), Some("Instant"), Some("The spark mage shrieked."), None, "normal"),
            ("Dragon Whelp", Some("dragon whelp"), Some("Creature — Dragon"), Some("Fire and doom\nin the dark."), None, "normal"),
            ("Serra Angel", Some("serra angel"), Some("Creature — Angel"), Some("Follow the light."), None, "normal"),
            ("Séance", Some("seance"), Some("Enchantment"), Some("“Death calls.” —Jace"), Some("Front doom"), "transform"),
            ("Ætherize", Some("aetherize"), Some("Instant"), Some("Dandân’s dark tide"), None, "normal"),
            ("Urza's Saga", Some("urzas saga"), Some("Enchantment Land — Urza's Saga"), Some("Straße −1/−1"), None, "normal"),
            ("Straße", None, Some("Creature\u{00a0}— Elf\u{2003}Goblin"), Some("\u{0130}stanbul \u{212a}night"), None, "normal"),
            ("\u{0130}stanbul", Some("istanbul"), Some("Creature — \u{212a}night"), Some("Never die\ndie"), Some("Never die"), "transform"),
            ("\u{212a}night of Dawn", Some("knight of dawn"), Some("Creature — Elf Warrior"), Some("Deals 1 damage to ~."), None, "normal"),
            ("Goblin Guide", Some("goblin guide"), Some("Creature — Goblin Scout"), None, None, "normal"),
            ("−1/−1 Counter", Some("1 1 counter"), None, Some(""), None, "normal"),
            ("", Some(""), Some("Artifact Creature — Construct"), Some("Back only"), None, "transform"),
        ];
        let n = 1100usize;
        let (mut card, stock) = blank_sections(n);
        let (mut strings, mut tuples) = (Strings::default(), Interner::default());
        for i in 0..n {
            if i < special.len() {
                let (name, folded, ty, fl, front, layout) = special[i];
                card.p_name[i] = strings.intern(name);
                card.p_folded_name[i] = strings.opt(folded);
                card.p_type_line[i] = strings.opt(ty);
                if let Some(f) = fl {
                    let fid = strings.intern(f);
                    card.p_f_flavor[i] = tuples.intern(&[fid]) as i32;
                    card.p_f_oracle[i] = tuples.intern(&[fid]) as i32;
                }
                card.p_front_flavor[i] = strings.opt(front);
                card.p_layout[i] = strings.intern(layout);
            } else if i == special.len() {
                // Explicit null p_name row.
                card.p_name[i] = -1;
                card.p_folded_name[i] = -1;
                card.p_type_line[i] = -1;
                card.p_layout[i] = strings.intern("normal");
            } else {
                card.p_name[i] = strings.intern("Grizzly Bears");
                card.p_folded_name[i] = strings.intern("grizzly bears");
                card.p_type_line[i] = strings.intern("Creature — Bear");
                let fid = strings.intern("Bears are big.");
                card.p_f_flavor[i] = tuples.intern(&[fid]) as i32;
                card.p_f_oracle[i] = tuples.intern(&[fid]) as i32;
                card.p_layout[i] = strings.intern("normal");
            }
        }
        let new_id = put_strings(&mut card, strings);
        for col in [
            &mut card.p_name,
            &mut card.p_folded_name,
            &mut card.p_type_line,
            &mut card.p_front_flavor,
            &mut card.p_layout,
        ] {
            remap(col, &new_id);
        }
        (card.tup_items, card.tup_off) = tuples.into_parts();
        remap(&mut card.tup_items, &new_id);

        let (_dir, loaded) = open(card, stock);
        let (cv, sv) = (loaded.card_view(), loaded.stock());
        let mut q = Q::new(&loaded, &cv, &sv, &json!({ "today": 0 }), Clock::new(Duration::from_secs(30))).unwrap();
        let patterns = [
            "bolt",
            "dragon|angel",
            "death|doom|dark",
            "elf|goblin",
            "creature.*warrior",
            "(bolt|dragon)s?",
            "(bolt|)",
            "^lightning",
            "urza's",
            "(?m)^in the dark",
            "(?q)urza's",
            "knight|istanbul",
            "straß|seance|séance",
            "aether|æther",
            "-1/-1",
            "(?<!never)die",
            "(?!artifact)creature",
            "~",
            "jace",
            "zzznotfound",
        ];
        let pat = patterns[rand_range(&mut seed, patterns.len())];
        let icase = rand_range(&mut seed, 2) == 0;
        let minus = rand_range(&mut seed, 2) == 0;
        let dom = if rand_range(&mut seed, 2) == 0 {
            q.all()
        } else {
            // Still >= 1024 printings so prefilter runs.
            let mut d = q.all();
            for i in (0..n).step_by(37) {
                d[i >> 6] &= !(1u64 << (i & 63));
            }
            d
        };

        // 1. name:/regex/ and t:/regex/
        for col_name in ["name", "typeLine"] {
            let req = json!({
                "op": "strcol",
                "col": col_name,
                "m": { "k": "re", "src": pat, "icase": icase, "minus": minus },
            });
            let op = Op::read(&q, &req).unwrap();
            let Op::StrCol { col, m, .. } = &op else { unreachable!() };
            for want in [true, false] {
                let got = eval_op(&mut q, &op, &dom, want).unwrap();
                let mut expected = q.zeros();
                let target = if want { T } else { F };
                for i in ones(&dom) {
                    let id = col[i];
                    let v = if id < 0 {
                        NUL
                    } else {
                        tri(matches(&cv, &mut q.clock, &mut q.scratch, m, id as usize).unwrap())
                    };
                    if v == target {
                        set(&mut expected, i);
                    }
                }
                prop_assert_eq!(bits::both(&got, &dom), expected, "strcol={} pat={:?} icase={} minus={} want={}", col_name, pat, icase, minus, want);
            }
        }

        // 2. ft:/regex/ (Op::FlavorRe)
        {
            let req = json!({
                "op": "flavorRegex",
                "m": { "k": "re", "src": pat, "icase": icase, "minus": minus },
            });
            let op = Op::read(&q, &req).unwrap();
            let Op::FlavorRe(m) = &op else { unreachable!() };
            for want in [true, false] {
                let got = eval_op(&mut q, &op, &dom, want).unwrap();
                let mut expected = q.zeros();
                let target = if want { T } else { F };
                for i in ones(&dom) {
                    let first = if cv.p_f_flavor[i] < 0 {
                        -1
                    } else {
                        q.tuple(cv.p_f_flavor[i] as usize).first().copied().unwrap_or(-1)
                    };
                    let v = if first < 0
                        || !matches(&cv, &mut q.clock, &mut q.scratch, m, first as usize).unwrap()
                    {
                        F
                    } else if Some(cv.p_layout[i]) == loaded.card_part.normal {
                        T
                    } else {
                        let front = cv.p_front_flavor[i];
                        tri(front >= 0
                            && matches(&cv, &mut q.clock, &mut q.scratch, m, front as usize)
                                .unwrap())
                    };
                    if v == target {
                        set(&mut expected, i);
                    }
                }
                prop_assert_eq!(bits::both(&got, &dom), expected, "flavorRegex pat={:?} icase={} minus={} want={}", pat, icase, minus, want);
            }
        }

        // 3. o:/regex/ (Op::Faces fOracle)
        {
            let req = json!({
                "op": "faces",
                "col": "fOracle",
                "m": { "k": "re", "src": pat, "icase": icase, "minus": minus },
            });
            let op = Op::read(&q, &req).unwrap();
            let Op::Faces { col, at, m } = &op else { unreachable!() };
            for want in [true, false] {
                let got = eval_op(&mut q, &op, &dom, want).unwrap();
                let expected = eval_faces_scan(&mut q, col, *at, m, &dom, want).unwrap();
                prop_assert_eq!(bits::both(&got, &dom), expected, "fOracle pat={:?} icase={} minus={} want={}", pat, icase, minus, want);
            }
        }
    }

    #[test]
    fn vectorized_num_cn_kw_setin_eq_lang_and_dym_match_brute_force(mut seed in any::<u64>()) {
        // Test run counts including exact multiples of 64 (e.g., 64 cards) to stress Runs::fill!
        let n_cards = match rand_range(&mut seed, 4) {
            0 => 64,
            1 => 128,
            _ => 10 + rand_range(&mut seed, 80),
        };
        let mut perm_cards: Vec<u32> = (0..n_cards as u32).collect();
        for i in (1..n_cards).rev() {
            let j = rand_range(&mut seed, i + 1);
            perm_cards.swap(i, j);
        }
        let mut p_card = Vec::new();
        let mut p_name_rank = Vec::new();
        let mut card_rank = vec![0u32; n_cards];
        for (pos, &c_id) in perm_cards.iter().enumerate() {
            card_rank[c_id as usize] = pos as u32;
            let count = 1 + rand_range(&mut seed, 4);
            for _ in 0..count {
                p_card.push(c_id);
                p_name_rank.push(pos as u32);
            }
        }
        let n = p_card.len();
        let (mut card, stock): (CardSections, _) = blank_sections(n);
        card.p_card = p_card;
        card.p_name_rank = p_name_rank;
        card.card_key = (0..n_cards)
            .map(|k| {
                let mut u = [0u8; 16];
                u[12..16].copy_from_slice(&(k as u32).to_be_bytes());
                u
            })
            .collect();
        card.card_rank = card_rank;
        card.card_prints = (0..n_cards).map(|_| rand_range(&mut seed, 10) as i32).collect();
        card.card_paper_prints = (0..n_cards).map(|_| rand_range(&mut seed, 10) as i32).collect();
        card.card_sets = (0..n_cards).map(|_| rand_range(&mut seed, 8) as i32).collect();
        card.card_paper_sets = (0..n_cards).map(|_| rand_range(&mut seed, 8) as i32).collect();
        card.card_illustrations = (0..n_cards).map(|_| rand_range(&mut seed, 6) as i32).collect();

        let mut strings = Strings::default();
        let cn_pool = [None, Some("100"), Some("100a"), Some("100A"), Some("100★"), Some("1"), Some("SCT")];
        let kw_pool = [
            None,
            Some(""),
            Some("||"),
            Some("|flying|"),
            Some("|flying|trample|"),
            Some("|firststrike|deathtouch|flying|"),
            Some("a|flying|b"),
        ];
        let set_pool = [None, Some("isd"), Some("dka"), Some("avr"), Some("mh3"), Some("lea")];
        let border_pool = [None, Some("black"), Some("white"), Some("borderless")];
        let lang_pool = [None, Some("en"), Some("ja"), Some("fr")];
        let name_pool = [
            (Some("Brainstorm"), Some("brainstorm")),
            (Some("Lightning Bolt"), Some("lightning bolt")),
            (Some("Chain Lightning"), Some("chain lightning")),
            (Some("Dark Ritual"), Some("dark ritual")),
            (Some("Sol Ring"), Some("sol ring")),
            (None, Some("orphan folded")),
            (Some("Unfolded"), None),
        ];

        for i in 0..n {
            card.rank_tail[i] = i as u32;
            card.p_artist_count[i] = if rand_range(&mut seed, 5) == 0 {
                -1
            } else {
                rand_range(&mut seed, 5) as i32
            };
            card.p_year[i] = 1993 + rand_range(&mut seed, 34) as i32;
            card.p_edhrec[i] = if rand_range(&mut seed, 5) == 0 {
                -1
            } else {
                rand_range(&mut seed, 50) as i32
            };
            card.p_collector_value[i] = match rand_range(&mut seed, 10) {
                0 => f64::NAN,
                1 => -0.0,
                2 => 0.0,
                3 => f64::INFINITY,
                4 => f64::NEG_INFINITY,
                _ => rand_range(&mut seed, 200) as f64 * 0.5,
            };
            card.p_collector_number[i] = strings.opt(cn_pool[rand_range(&mut seed, cn_pool.len())]);
            card.p_folded_keywords[i] = strings.opt(kw_pool[rand_range(&mut seed, kw_pool.len())]);
            card.p_set_code[i] = strings.opt(set_pool[rand_range(&mut seed, set_pool.len())]);
            card.p_border[i] = strings.opt(border_pool[rand_range(&mut seed, border_pool.len())]);
            card.p_lang[i] = strings.opt(lang_pool[rand_range(&mut seed, lang_pool.len())]);
            let (nm, fld) = name_pool[rand_range(&mut seed, name_pool.len())];
            card.p_name[i] = strings.opt(nm);
            card.p_folded_name[i] = strings.opt(fld);
            // Randomize p_sid so DYM's lowest-sid ordering is non-trivial.
            let s_val = xorshift(&mut seed);
            card.p_sid[i][0..8].copy_from_slice(&s_val.to_be_bytes());
            card.p_sid[i][8..16].copy_from_slice(&(i as u64).to_be_bytes());
        }
        let new_id = put_strings(&mut card, strings);
        for col in [
            &mut card.p_collector_number,
            &mut card.p_folded_keywords,
            &mut card.p_set_code,
            &mut card.p_border,
            &mut card.p_lang,
            &mut card.p_name,
            &mut card.p_folded_name,
        ] {
            remap(col, &new_id);
        }
        // Populate cn_ids / cn_off / cn_bytes as builder::assemble does.
        let mut cn_ids: Vec<u32> = card
            .p_collector_number
            .iter()
            .filter(|&&id| id >= 0)
            .map(|&id| id as u32)
            .collect();
        cn_ids.sort_unstable();
        cn_ids.dedup();
        card.cn_off = vec![0];
        card.cn_bytes.clear();
        for &id in &cn_ids {
            let bytes = &card.str_bytes
                [card.str_off[id as usize] as usize..card.str_off[id as usize + 1] as usize];
            let lower = String::from_utf8_lossy(bytes).to_lowercase();
            card.cn_bytes.extend_from_slice(lower.as_bytes());
            card.cn_off.push(card.cn_bytes.len() as u32);
        }
        card.cn_ids = cn_ids;

        let (_dir, loaded) = open(card, stock);
        let (cv, sv) = (loaded.card_view(), loaded.stock());
        let mut q = Q::new(&loaded, &cv, &sv, &json!({ "today": 0 }), Clock::new(Duration::from_secs(30))).unwrap();
        let dom = rand_subset(&mut seed, n, 3, 4);

        // 1. All 9 Op::Num columns against tricky ExactNumbers.
        let num_strs = [
            "0",
            "-0.0",
            "1",
            "2",
            "2.5",
            "2.00000000000000001",
            "1.99999999999999999",
            "100",
            "Infinity",
            "-Infinity",
            "NaN",
        ];
        let num_cols = [
            ("artistCount", NumCol::Artists),
            ("year", NumCol::Year),
            ("collectorValue", NumCol::CollectorValue),
            ("printCount", NumCol::Prints),
            ("paperPrintCount", NumCol::PaperPrints),
            ("setCount", NumCol::Sets),
            ("paperSetCount", NumCol::PaperSets),
            ("illustrationCount", NumCol::Illustrations),
            ("edhrec", NumCol::Edhrec),
        ];
        let n_str = num_strs[rand_range(&mut seed, num_strs.len())];
        for (col_name, col_kind) in num_cols {
            for cmp in ALL_CMPS {
                let cmp_str = match cmp {
                    Cmp::Eq => "=",
                    Cmp::Ne => "!=",
                    Cmp::Lt => "<",
                    Cmp::Le => "<=",
                    Cmp::Gt => ">",
                    Cmp::Ge => ">=",
                };
                let op = Op::read(&q, &json!({ "op": "num", "col": col_name, "cmp": cmp_str, "n": n_str })).unwrap();
                let Op::Num { by: By { against: Against::Number(num), .. }, .. } = op else { unreachable!() };
                for want in [true, false] {
                    let got = eval_op(&mut q, &op, &dom, want).unwrap();
                    let target = if want { T } else { F };
                    let mut expected = q.zeros();
                    for i in ones(&dom) {
                        let card_i = cv.p_card[i] as usize;
                        let val = match col_kind {
                            NumCol::Artists => (cv.p_artist_count[i] >= 0).then(|| f64::from(cv.p_artist_count[i])),
                            NumCol::Year => Some(f64::from(cv.p_year[i])),
                            NumCol::CollectorValue => Some(cv.p_collector_value[i]),
                            NumCol::Prints => Some(f64::from(cv.card_prints[card_i])),
                            NumCol::PaperPrints => Some(f64::from(cv.card_paper_prints[card_i])),
                            NumCol::Sets => Some(f64::from(cv.card_sets[card_i])),
                            NumCol::PaperSets => Some(f64::from(cv.card_paper_sets[card_i])),
                            NumCol::Illustrations => Some(f64::from(cv.card_illustrations[card_i])),
                            NumCol::Edhrec => (cv.p_edhrec[i] >= 0).then(|| f64::from(cv.p_edhrec[i])),
                        };
                        let res = match val {
                            None if col_kind == NumCol::Edhrec => F,
                            None => NUL,
                            Some(v) => tri(num.cmp_f64(v).is_some_and(|o| cmp.test_ord(o))),
                        };
                        if res == target {
                            set(&mut expected, i);
                        }
                    }
                    prop_assert_eq!(bits::both(&got, &dom), expected, "num={} cmp={} n={} want={}", col_name, cmp_str, n_str, want);
                }
            }
        }

        // 2. Matcher::Cn
        for cn in ["100", "100a", "100★", "sct", "missing"] {
            let op = Op::read(&q, &json!({ "op": "strcol", "col": "collectorNumber", "m": { "k": "cn", "s": cn } })).unwrap();
            for want in [true, false] {
                let got = eval_op(&mut q, &op, &dom, want).unwrap();
                let target = if want { T } else { F };
                let mut expected = q.zeros();
                for i in ones(&dom) {
                    let id = cv.p_collector_number[i];
                    let res = if id < 0 {
                        NUL
                    } else {
                        let txt = String::from_utf8_lossy(q.text(id as usize)).to_lowercase();
                        tri(txt == cn)
                    };
                    if res == target {
                        set(&mut expected, i);
                    }
                }
                prop_assert_eq!(bits::both(&got, &dom), expected, "cn={} want={}", cn, want);
            }
        }

        // 3. kw: (foldedKeywords inc)
        for kw in ["|flying|", "|trample|", "|firststrike|", "|a|", "|b|", "|missing|", "||"] {
            let op = Op::read(&q, &json!({ "op": "strcol", "col": "foldedKeywords", "m": { "k": "inc", "s": kw } })).unwrap();
            for want in [true, false] {
                let got = eval_op(&mut q, &op, &dom, want).unwrap();
                let target = if want { T } else { F };
                let mut expected = q.zeros();
                for i in ones(&dom) {
                    let id = cv.p_folded_keywords[i];
                    let res = if id < 0 {
                        NUL
                    } else {
                        tri(std::str::from_utf8(q.text(id as usize)).unwrap().contains(kw))
                    };
                    if res == target {
                        set(&mut expected, i);
                    }
                }
                prop_assert_eq!(bits::both(&got, &dom), expected, "kw={} want={}", kw, want);
            }
        }

        // 4. Op::SetIn (0, 1, multi codes)
        for codes in [&[][..], &["isd"][..], &["isd", "dka", "avr"][..], &["missing", "mh3"][..]] {
            let op = Op::read(&q, &json!({ "op": "setIn", "codes": codes })).unwrap();
            for want in [true, false] {
                let got = eval_op(&mut q, &op, &dom, want).unwrap();
                let target = if want { T } else { F };
                let mut expected = q.zeros();
                for i in ones(&dom) {
                    let id = cv.p_set_code[i];
                    let hit = id >= 0
                        && codes
                            .iter()
                            .any(|code| q.text(id as usize) == code.as_bytes());
                    if tri(hit) == target {
                        set(&mut expected, i);
                    }
                }
                prop_assert_eq!(bits::both(&got, &dom), expected, "setIn={:?} want={}", codes, want);
            }
        }

        // 5. border: (StrCol Eq) and lang: (Op::Lang)
        for border in ["black", "borderless", "missing"] {
            let op = Op::read(&q, &json!({ "op": "strcol", "col": "border", "m": { "k": "eq", "s": border } })).unwrap();
            for want in [true, false] {
                let got = eval_op(&mut q, &op, &dom, want).unwrap();
                let target = if want { T } else { F };
                let mut expected = q.zeros();
                for i in ones(&dom) {
                    let id = cv.p_border[i];
                    let res = if id < 0 { NUL } else { tri(q.text(id as usize) == border.as_bytes()) };
                    if res == target {
                        set(&mut expected, i);
                    }
                }
                prop_assert_eq!(bits::both(&got, &dom), expected, "border={} want={}", border, want);
            }
        }
        for lang in [None, Some("en"), Some("ja"), Some("missing")] {
            let op = match lang {
                None => Op::Lang(LangFilter::Any),
                Some(code) => Op::read(&q, &json!({ "op": "lang", "code": code })).unwrap(),
            };
            for want in [true, false] {
                let got = eval_op(&mut q, &op, &dom, want).unwrap();
                let target = if want { T } else { F };
                let mut expected = q.zeros();
                for i in ones(&dom) {
                    let res = match lang {
                        None => T,
                        Some(code) => {
                            let id = cv.p_lang[i];
                            if id < 0 { NUL } else { tri(q.text(id as usize) == code.as_bytes()) }
                        }
                    };
                    if res == target {
                        set(&mut expected, i);
                    }
                }
                prop_assert_eq!(bits::both(&got, &dom), expected, "lang={:?} want={}", lang, want);
            }
        }

        // 6. DidYouMean vs brute-force scan over `ones(allowed)`
        for typed in ["brnstrm", "lightening bolt", "drk ritul", "zzzzz"] {
            let mut got_out = Vec::new();
            let dym = json!({ "words": [0], "folded": typed });
            let leaves = [super::tree::Leaf { p: Op::Const(F), q: None }];
            q.memo = vec![None];
            did_you_mean(&mut q, &dym, &leaves, &dom, &mut got_out).unwrap();

            // Brute-force reference:
            let tris = trigram_set(typed);
            let rows = rows_with(
                cv.idx_folded_names_keys,
                cv.idx_folded_names_off,
                cv.idx_folded_names_items,
                &tris,
                least_of(0.3, tris.len()),
                cv.idx_folded_name_ids.len(),
            );
            let mut sim = Sim::default();
            let mut passing_ids = std::collections::HashSet::new();
            for row in rows {
                let id = cv.idx_folded_name_ids[row as usize] as usize;
                if f64::from(sim.word_similarity(&tris, q.text(id))) >= 0.3 {
                    passing_ids.insert(id as i32);
                }
            }
            let mut first_id: BTreeMap<i32, &[u8; 16]> = BTreeMap::new();
            for i in ones(&dom) {
                let (folded, name) = (cv.p_folded_name[i], cv.p_name[i]);
                if folded >= 0 && name >= 0 && passing_ids.contains(&folded) {
                    let first = first_id.entry(name).or_insert(&cv.p_sid[i]);
                    *first = (*first).min(&cv.p_sid[i]);
                }
            }
            let mut names: Vec<_> = first_id.into_iter().map(|(name, id)| (id, name)).collect();
            names.sort_unstable();
            let mut exp_out = b",\"dym\":[".to_vec();
            for (x, &(_, name)) in names.iter().enumerate() {
                if x > 0 {
                    exp_out.push(b',');
                }
                crate::json_out::str(&mut exp_out, q.text(name as usize));
            }
            exp_out.push(b']');
            prop_assert_eq!(got_out, exp_out, "dym typed={:?}", typed);
        }
    }
}

proptest! {
    #![proptest_config(runs(20))]

    #[test]
    fn alternation_and_backref_regex_fast_paths_match_brute_force(
        texts in prop::collection::vec(oracle_text_strat(), 20..40),
        seed in any::<u64>(),
        dom_mode in 0u8..8,
        want in any::<bool>(),
    ) {
        // Replicate above FEWEST_FOR_INDEX so name_index and broad paths both trigger.
        let rows = 1100usize;
        let (mut card, stock) = blank_sections(rows);
        let (mut strings, mut tuples) = (Strings::default(), Interner::default());
        let normal = strings.intern("normal");
        let transform = strings.intern("transform");
        for i in 0..rows {
            let t1 = &texts[i % texts.len()];
            let t2 = &texts[(i * 7 + 3) % texts.len()];
            card.p_name[i] = strings.intern(t1);
            card.p_folded_name[i] = if i % 29 == 0 { -1 } else { strings.intern(&fold_ascii(t1)) };
            let f1 = strings.intern(t1);
            let f2 = strings.intern(t2);
            card.p_f_oracle[i] = if i % 37 == 0 {
                -1
            } else if i % 5 == 0 {
                tuples.intern(&[f1, f2]) as i32
            } else {
                tuples.intern(&[f1]) as i32
            };
            card.p_f_flavor[i] = if i % 13 == 0 {
                -1
            } else {
                tuples.intern(&[f1]) as i32
            };
            card.p_layout[i] = if i % 4 == 0 { transform } else { normal };
            card.p_front_flavor[i] = if i % 11 == 0 { -1 } else { f2 };
        }
        let new_id = put_strings(&mut card, strings);
        remap(&mut card.p_name, &new_id);
        remap(&mut card.p_folded_name, &new_id);
        remap(&mut card.p_layout, &new_id);
        remap(&mut card.p_front_flavor, &new_id);
        (card.tup_items, card.tup_off) = tuples.into_parts();
        remap(&mut card.tup_items, &new_id);
        let (_dir, loaded) = open(card, stock);
        let (cv, sv) = (loaded.card_view(), loaded.stock());
        let mut q = Q::new(
            &loaded,
            &cv,
            &sv,
            &json!({ "today": 0 }),
            Clock::new(Duration::from_secs(60)),
        )
        .unwrap();
        let dom = rand_dom(q.w, q.n, seed, dom_mode);

        let patterns = [
            r"(?in)\m(add|draw)\M",
            r"(?in)\y(flying|trample|haste)\y",
            r"(?in)destroy|exile|sacrifice",
            r"(?in)knight|ice|spell",
            r"(?in)(add|draw) .*card",
            r"(?in)(destroy|exile) target",
            r"(?in)(?:\madd\M|\mdraw\M)",
            r"(?in)add|",
            r"(?n)Destroy|Exile",
            r"(?in)(\{[WUBRG]\})\1\1",
            r"(?in)([a-z])\1\1",
            r"(?in)([0-9])/([0-9]).*\1/\2",
            r"(?in)\m([a-z]{4,})\M.*\m\1\M",
            r"(?in)([a-z])\1{2}",
            r"(?n)([a-z])\1\1",
            r"(?in)(add|draw).*\1",
            r"(?in)\ydraw\y|draw",
            r"(?in)\ydraw\y|draw.",
        ];

        for pat in patterns {
            // Each pattern is an independent search with its own pattern compilation budget.
            q.clock = Clock::new(Duration::from_secs(60));
            // 1. Oracle text (`Op::Faces { col: fOracle }`)
            let op_oracle = Op::read(
                &q,
                &json!({
                    "op": "faces",
                    "col": "fOracle",
                    "m": { "k": "re", "src": pat, "icase": false, "minus": true }
                }),
            )
            .unwrap();
            let got = bits::both(&eval_op(&mut q, &op_oracle, &dom, want).unwrap(), &dom);
            let Op::Faces { col, at, m } = &op_oracle else {
                unreachable!();
            };
            let scan = eval_faces_scan(&mut q, col, *at, m, &dom, want).unwrap();
            prop_assert_eq!(got.clone(), scan, "fOracle fast vs scan pat={} want={}", pat, want);

            // Also verify against unexpanded raw `Engine::compile` on texts without Kelvin/dotted-I
            // (where fancy_regex's backref_fold intentionally differs from PostgreSQL's own rule).
            let raw_t = translate(pat, false).unwrap();
            let raw_eng = Engine::compile(&raw_t).unwrap();
            let target = if want { T } else { F };
            for i in ones(&dom) {
                let t = cv.p_f_oracle[i];
                let mut any_kelvin = false;
                let mut hit = false;
                if t >= 0 {
                    for &sid in q.tuple(t as usize) {
                        if sid >= 0 {
                            let s = String::from_utf8_lossy(q.text(sid as usize)).replace('−', "-");
                            if s.contains('\u{212a}') || s.contains('\u{0130}') {
                                any_kelvin = true;
                            }
                            if raw_eng.is_match(s.as_bytes()).unwrap() {
                                hit = true;
                            }
                        }
                    }
                }
                if !any_kelvin {
                    prop_assert_eq!(
                        get(&got, i),
                        tri(hit) == target,
                        "fOracle raw engine mismatch pat={} i={} want={}",
                        pat,
                        i,
                        want
                    );
                }
            }

            // 2. Card name (`Op::StrCol { col: name }`)
            q.clock = Clock::new(Duration::from_secs(60));
            let op_name = Op::read(
                &q,
                &json!({
                    "op": "strcol",
                    "col": "name",
                    "m": { "k": "re", "src": pat, "icase": false, "minus": false }
                }),
            )
            .unwrap();
            let got_name = bits::both(&eval_op(&mut q, &op_name, &dom, want).unwrap(), &dom);
            let Op::StrCol { m: nm, .. } = &op_name else {
                unreachable!();
            };
            for i in ones(&dom) {
                let sid = cv.p_name[i];
                let expected = if sid < 0 {
                    NUL
                } else {
                    tri(matches(&cv, &mut q.clock, &mut q.scratch, nm, sid as usize).unwrap())
                };
                prop_assert_eq!(
                    get(&got_name, i),
                    expected == target,
                    "name mismatch pat={} i={} want={}",
                    pat,
                    i,
                    want
                );
            }

            // 3. Flavor regex (`Op::FlavorRe`)
            q.clock = Clock::new(Duration::from_secs(60));
            let op_fl = Op::read(
                &q,
                &json!({
                    "op": "flavorRegex",
                    "m": { "k": "re", "src": pat, "icase": false, "minus": true }
                }),
            )
            .unwrap();
            let got_fl = bits::both(&eval_op(&mut q, &op_fl, &dom, want).unwrap(), &dom);
            let Op::FlavorRe(fm) = &op_fl else {
                unreachable!();
            };
            for i in ones(&dom) {
                let first = if cv.p_f_flavor[i] < 0 {
                    -1
                } else {
                    q.tuple(cv.p_f_flavor[i] as usize).first().copied().unwrap_or(-1)
                };
                let ok_first = first >= 0
                    && matches(&cv, &mut q.clock, &mut q.scratch, fm, first as usize).unwrap();
                let res = if !ok_first {
                    F
                } else if Some(cv.p_layout[i]) == loaded.card_part.normal {
                    T
                } else {
                    let front = cv.p_front_flavor[i];
                    tri(front >= 0
                        && matches(&cv, &mut q.clock, &mut q.scratch, fm, front as usize).unwrap())
                };
                prop_assert_eq!(
                    get(&got_fl, i),
                    res == target,
                    "flavorRegex mismatch pat={} i={} want={}",
                    pat,
                    i,
                    want
                );
            }
        }
    }
}

proptest! {
    #![proptest_config(runs(40))]

    #[test]
    fn lazy_indexes_and_fast_ops_match_brute_force(
        seed in any::<u64>(),
        dom_mode in 0u8..8,
        want in any::<bool>(),
    ) {
        let mut s = seed.wrapping_add(0x517c_c1b7_2722_0a95);
        let mut next = || {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            s
        };

        let cards = 45usize;
        let mut p_card = Vec::new();
        for c_id in 0..cards as u32 {
            let copies = 1 + (next() as usize % 5);
            for _ in 0..copies {
                p_card.push(c_id);
            }
        }
        let n = p_card.len();
        let (mut card, stock) = blank_sections(n);
        card.p_card = p_card;
        card.card_key = (0..cards)
            .map(|c| {
                let mut k = [0u8; 16];
                // Deliberately allow occasional duplicate card_key in synthetic test.
                let v = if c % 17 == 16 { c - 1 } else { c };
                k[15] = v as u8;
                k[0] = 0xab;
                k
            })
            .collect();
        card.card_rank = (0..cards as u32).collect();
        card.card_prints = vec![1; cards];
        card.card_paper_prints = vec![1; cards];
        card.card_sets = vec![1; cards];
        card.card_paper_sets = vec![1; cards];
        card.card_illustrations = vec![1; cards];

        let (mut strings, mut tuples) = (Strings::default(), Interner::default());
        let wms = ["phyrexian", "mirran", "izzet", "boros", "golgari"];
        let games = ["paper", "mtgo", "arena"];
        let rarities = ["common", "uncommon", "rare", "mythic"];
        let set_codes = ["mh3", "sld", "uma", "m11", "blb", "cma"];
        let artists = [
            "seb mckinnon",
            "rebecca guay",
            "john avon",
            "kaja foglio",
            "terese nielsen",
            "has\0nul",
        ];
        let costs = [
            "{1}{W}{W}",
            "{U}{U}{U}",
            "{W/U}{B/R}{2/G}",
            "{R/P}{R}",
            "{3}",
            "",
            "{X}{G}{G}",
            "{{R}",
            "{2}{R",
        ];

        for i in 0..n {
            card.p_oracle_null[i] = u8::from(next() % 7 == 0);
            if next() % 4 != 0 {
                set(&mut card.bits_shown, i);
            }
            card.p_watermarks[i] = match next() % 6 {
                0 => -1,
                1 => tuples.intern(&[]) as i32,
                2 => tuples.intern(&[strings.intern(wms[next() as usize % wms.len()])]) as i32,
                _ => {
                    let a = strings.intern(wms[next() as usize % wms.len()]);
                    let b = strings.intern(wms[next() as usize % wms.len()]);
                    tuples.intern(&[a, b]) as i32
                }
            };
            card.p_games[i] = match next() % 6 {
                0 => -1,
                _ => {
                    let mut gs = Vec::new();
                    for &g in &games {
                        if next() % 2 == 0 {
                            gs.push(strings.intern(g));
                        }
                    }
                    tuples.intern(&gs) as i32
                }
            };
            card.p_folded_artist[i] = if next() % 8 == 0 {
                -1
            } else {
                strings.intern(artists[next() as usize % artists.len()])
            };
            card.p_f_perm_cost[i] = match next() % 6 {
                0 => -1,
                1 => tuples.intern(&[]) as i32,
                2 => {
                    let c1 = strings.intern(costs[next() as usize % costs.len()]);
                    tuples.intern(&[c1]) as i32
                }
                _ => {
                    let c1 = strings.intern(costs[next() as usize % costs.len()]);
                    let c2 = if next() % 4 == 0 {
                        -1
                    } else {
                        strings.intern(costs[next() as usize % costs.len()])
                    };
                    tuples.intern(&[c1, c2]) as i32
                }
            };
            card.p_set_code[i] = if next() % 9 == 0 {
                -1
            } else {
                strings.intern(set_codes[next() as usize % set_codes.len()])
            };
            card.p_own_set[i] = if next() % 7 == 0 {
                -1
            } else {
                (next() % 12) as i32
            };
            card.p_rarity[i] = if next() % 8 == 0 {
                -1
            } else {
                strings.intern(rarities[next() as usize % rarities.len()])
            };
        }
        let new_id = put_strings(&mut card, strings);
        for col in [
            &mut card.p_folded_artist,
            &mut card.p_set_code,
            &mut card.p_rarity,
        ] {
            remap(col, &new_id);
        }
        (card.tup_items, card.tup_off) = tuples.into_parts();
        remap(&mut card.tup_items, &new_id);
        let (_dir, loaded) = open(card, stock);
        let (cv, sv) = (loaded.card_view(), loaded.stock());
        let mut q = Q::new(
            &loaded,
            &cv,
            &sv,
            &json!({ "today": 0 }),
            Clock::new(Duration::from_secs(60)),
        )
        .unwrap();
        let dom = rand_dom(q.w, q.n, seed, dom_mode);
        let target = if want { T } else { F };

        // 1. OracleId
        for uuid in [
            "ab000000-0000-0000-0000-000000000000",
            "ab000000-0000-0000-0000-00000000000f",
            "ab000000-0000-0000-0000-0000000000ff",
            "not-a-uuid",
        ] {
            let op = Op::read(&q, &json!({ "op": "oracleId", "want": uuid })).unwrap();
            let got = bits::both(&eval_op(&mut q, &op, &dom, want).unwrap(), &dom);
            let Op::OracleId(want_id) = op else { unreachable!() };
            for i in ones(&dom) {
                let v = tri(
                    cv.p_oracle_null[i] == 0
                        && want_id.is_some_and(|u| cv.card_key[cv.p_card[i] as usize] == u),
                );
                prop_assert_eq!(get(&got, i), v == target, "oracleId {} i={}", uuid, i);
            }
        }

        // 2. Watermarks (`TupleHas`)
        for wm in ["phyrexian", "izzet", "missing"] {
            let op = Op::read(&q, &json!({ "op": "tupleHas", "col": "watermarks", "s": wm })).unwrap();
            let got = bits::both(&eval_op(&mut q, &op, &dom, want).unwrap(), &dom);
            let want_sid = q.str_id(wm.as_bytes());
            for i in ones(&dom) {
                let t = cv.p_watermarks[i];
                let v = if t < 0 {
                    NUL
                } else {
                    tri(want_sid.is_some_and(|sid| q.tuple(t as usize).contains(&sid)))
                };
                prop_assert_eq!(get(&got, i), v == target, "wm {} i={}", wm, i);
            }
        }

        // 3. FoldedArtist (`Inc` including empty and NUL, and `Re`)
        for m in [
            json!({ "k": "inc", "s": "seb" }),
            json!({ "k": "inc", "s": "guay" }),
            json!({ "k": "inc", "s": "" }),
            json!({ "k": "inc", "s": "missing" }),
            json!({ "k": "inc", "s": "has\0nul" }),
            json!({ "k": "re", "src": "(?in)seb|rebecca", "icase": false }),
        ] {
            let op = Op::read(&q, &json!({ "op": "strcol", "col": "foldedArtist", "m": m })).unwrap();
            let got = bits::both(&eval_op(&mut q, &op, &dom, want).unwrap(), &dom);
            let Op::StrCol { m: matcher, .. } = &op else { unreachable!() };
            for i in ones(&dom) {
                let sid = cv.p_folded_artist[i];
                let v = if sid < 0 {
                    NUL
                } else {
                    tri(matches(&cv, &mut q.clock, &mut q.scratch, matcher, sid as usize).unwrap())
                };
                prop_assert_eq!(get(&got, i), v == target, "artist {} i={}", m, i);
            }
        }

        // 4. Devotion
        for (colours, cmp_str, count) in [
            ("W", ">=", 2),
            ("U", "=", 0),
            ("WU", "<=", 1),
            ("R", ">", 0),
            ("BRG", "!=", 2),
            ("WUBRG", "<", 0),
        ] {
            let op = Op::read(
                &q,
                &json!({ "op": "devotion", "cmp": cmp_str, "colours": colours, "count": count }),
            )
            .unwrap();
            let got = bits::both(&eval_op(&mut q, &op, &dom, want).unwrap(), &dom);
            let Op::Devotion { cmp, mask, count } = op else { unreachable!() };
            for i in ones(&dom) {
                let t = cv.p_f_perm_cost[i];
                let v = if t < 0 {
                    F
                } else {
                    tri(q.tuple(t as usize).iter().any(|&sid| {
                        sid >= 0
                            && cmp.test_ord(devotion_count(q.text(sid as usize), mask).cmp(&count))
                    }))
                };
                prop_assert_eq!(get(&got, i), v == target, "devotion {} {} {} i={}", colours, cmp_str, count, i);
            }
        }

        // 5. CardsWhose + games / ownSetIn / rarityIn / setIn
        let in_ops = [
            json!({ "op": "cardsWhose", "sub": { "op": "tupleHas", "col": "games", "s": "arena" } }),
            json!({ "op": "cardsWhose", "sub": { "op": "tupleHas", "col": "games", "s": "missing" } }),
            json!({ "op": "cardsWhose", "sub": { "op": "ownSetIn", "sets": [0, 3, 7, 99] } }),
            json!({ "op": "cardsWhose", "sub": { "op": "rarityIn", "rarity": "common", "leftOut": [1, 4] } }),
            json!({ "op": "cardsWhose", "sub": { "op": "rarityIn", "rarity": "missing", "leftOut": [] } }),
            json!({ "op": "cardsWhose", "sub": { "op": "setIn", "codes": ["mh3", "uma", "zzz"] } }),
            json!({ "op": "rarityIn", "rarity": "mythic", "leftOut": [2, 5] }),
            json!({ "op": "ownSetIn", "sets": [1, 2, 5] }),
            json!({ "op": "setIn", "codes": ["sld", "blb"] }),
            json!({ "op": "tupleHas", "col": "games", "s": "mtgo" }),
        ];
        for j in in_ops {
            let op = Op::read(&q, &j).unwrap();
            let got = bits::both(&eval_op(&mut q, &op, &dom, want).unwrap(), &dom);
            let eval_sub_brute = |sub: &Op<'_>, i: usize| -> u8 {
                match sub {
                    Op::TupleHas { col, id, .. } => {
                        let t = col[i];
                        if t < 0 {
                            NUL
                        } else {
                            tri(id.is_some_and(|sid| q.tuple(t as usize).contains(&sid)))
                        }
                    }
                    Op::OwnSetIn(sets) => {
                        let s_id = cv.p_own_set[i];
                        tri(s_id >= 0 && sets.contains(&(s_id as u32)))
                    }
                    Op::SetIn(codes) => tri(codes.contains(&cv.p_set_code[i])),
                    Op::RarityIn { rarity, sld, left_out } => {
                        let r = cv.p_rarity[i];
                        if *rarity != Some(r) {
                            if r < 0 { NUL } else { F }
                        } else {
                            let s_id = cv.p_own_set[i];
                            let out = *sld == Some(cv.p_set_code[i])
                                || (s_id >= 0 && left_out.contains(&(s_id as u32)));
                            tri(!out)
                        }
                    }
                    _ => unreachable!(),
                }
            };
            for i in ones(&dom) {
                let v = match &op {
                    Op::CardsWhose(sub) => {
                        let card_id = cv.p_card[i];
                        let pass = (0..n).any(|j_idx| {
                            cv.p_card[j_idx] == card_id
                                && get(cv.bits_shown, j_idx)
                                && eval_sub_brute(sub, j_idx) == T
                        });
                        tri(pass)
                    }
                    other => eval_sub_brute(other, i),
                };
                prop_assert_eq!(get(&got, i), v == target, "in_op {} i={} want={}", j, i, want);
            }
        }
    }

    #[test]
    fn name_exact_want_false_matches_brute_force_with_3vl(
        seed in any::<u64>(),
        dom_mode in 0u8..8,
        want in any::<bool>(),
    ) {
        let mut s = seed.wrapping_add(0x1234_5678_9abc_def0);
        let mut next = || {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            s
        };

        let rows = 1150usize;
        let (mut card, stock) = blank_sections(rows);
        let (mut strings, mut tuples) = (Strings::default(), Interner::default());
        type NameRow = (&'static [&'static str], &'static str, Option<(&'static str, &'static str)>);
        let catalog: [NameRow; 8] = [
            (&["forest"], "forest", None),
            (&["lightningbolt"], "lightningbolt", None),
            (&["fire", "ice", "fireice"], "fireice", None),
            (&["+2mace"], "2mace", None),
            (&["æther"], "ther", None),
            (&["zilortha"], "zilortha", Some(("godzilla", "godzilla"))),
            (&["dirgebat"], "dirgebat", Some(("forest", "forest"))),
            (&["solring"], "solring", Some(("fire", "+fire"))),
        ];
        for i in 0..rows {
            let (exact, folded, flavor) = catalog[next() as usize % catalog.len()];
            let null_name = next() % 23 == 0;
            card.p_exact_names[i] = if null_name {
                -1
            } else {
                let ids: Vec<i32> = exact.iter().map(|e| strings.intern(e)).collect();
                tuples.intern(&ids) as i32
            };
            // In real snapshots, p_folded_name is present whenever p_exact_names is present.
            card.p_folded_name[i] = if null_name && next() % 2 == 0 {
                -1
            } else {
                strings.intern(folded)
            };
            let present = match next() % 10 {
                0 => T,
                1 => NUL,
                _ => F,
            };
            card.p_flavor_present[i] = present;
            if let Some((ff, fm)) = flavor {
                card.p_flavor_folded[i] = if next() % 5 == 0 { -1 } else { strings.intern(ff) };
                card.p_flavor_whole_matched[i] = if next() % 5 == 0 { -1 } else { strings.intern(fm) };
            }
        }
        let new_id = put_strings(&mut card, strings);
        for col in [
            &mut card.p_folded_name,
            &mut card.p_flavor_folded,
            &mut card.p_flavor_whole_matched,
        ] {
            remap(col, &new_id);
        }
        (card.tup_items, card.tup_off) = tuples.into_parts();
        remap(&mut card.tup_items, &new_id);
        let (_dir, loaded) = open(card, stock);
        let (cv, sv) = (loaded.card_view(), loaded.stock());
        let mut q = Q::new(
            &loaded,
            &cv,
            &sv,
            &json!({ "today": 0 }),
            Clock::new(Duration::from_secs(60)),
        )
        .unwrap();
        let dom = rand_dom(q.w, q.n, seed, dom_mode);
        let target = if want { T } else { F };

        for (matched, folded) in [
            ("forest", "forest"),
            ("lightningbolt", "lightningbolt"),
            ("ice", "ice"),
            ("+2mace", "2mace"),
            ("æther", "aether"),
            ("godzilla", "godzilla"),
            ("+fire", "fire"),
            ("missing", "missing"),
        ] {
            let op = Op::read(
                &q,
                &json!({ "op": "nameExact", "matched": matched, "folded": folded }),
            )
            .unwrap();
            let got = bits::both(&eval_op(&mut q, &op, &dom, want).unwrap(), &dom);
            let Op::NameExact {
                matched: m_id,
                folded: f_id,
            } = op
            else {
                unreachable!();
            };
            for i in ones(&dom) {
                let is_name = if cv.p_exact_names[i] < 0 {
                    NUL
                } else {
                    tri(q
                        .tuple(cv.p_exact_names[i] as usize)
                        .iter()
                        .any(|&id| Some(id) == m_id))
                };
                let in_flavor = if cv.p_flavor_present[i] == F {
                    F
                } else {
                    let ff = if cv.p_flavor_folded[i] < 0 {
                        NUL
                    } else {
                        tri(f_id == Some(cv.p_flavor_folded[i]))
                    };
                    let fm = if cv.p_flavor_whole_matched[i] < 0 {
                        NUL
                    } else {
                        tri(m_id == Some(cv.p_flavor_whole_matched[i]))
                    };
                    and3(and3(cv.p_flavor_present[i], ff), fm)
                };
                let v = or3(is_name, in_flavor);
                prop_assert_eq!(get(&got, i), v == target, "nameExact {} i={} want={}", matched, i, want);
            }
        }
    }
}

#[test]
fn backref_catastrophic_pattern_still_hits_backtrack_limit() {
    let t = translate(r"(?in)(.|.)+\1xx?z", false).unwrap();
    assert!(t.expanded.is_none());
    assert!(t.backref_prefilter.is_none());
    let (mut card, stock) = blank_sections(1);
    let mut strings = Strings::default();
    let sid = strings.intern("Whenever this creature attacks, exile a card at random");
    card.p_name[0] = sid;
    let new_id = put_strings(&mut card, strings);
    remap(&mut card.p_name, &new_id);
    let (_dir, loaded) = open(card, stock);
    let (cv, sv) = (loaded.card_view(), loaded.stock());
    let mut q = Q::new(
        &loaded,
        &cv,
        &sv,
        &json!({ "today": 0 }),
        Clock::new(Duration::from_secs(10)),
    )
    .unwrap();
    let m = Matcher::read(
        &q,
        &json!({ "k": "re", "src": r"(?in)(.|.)+\1xx?z", "icase": false }),
    )
    .unwrap();
    assert_eq!(
        matches(&cv, &mut q.clock, &mut q.scratch, &m, cv.p_name[0] as usize),
        Err(super::Stop::TimedOut)
    );
    // Sanity check helper function `brute_re` is exercised on finite expansion and normal patterns.
    assert!(brute_re(r"(?in)(\{[WUBRG]\})\1\1", false, "{W}{W}{W}"));
    assert!(!brute_re(r"(?in)(\{[WUBRG]\})\1\1", false, "{W}{U}{W}"));
}

/// A literal read from inside a group may rule a text out only from three bytes up. A shorter
/// one would answer where the pattern alone runs out of backtracking steps.
#[test]
fn literals_from_groups_reject_only_from_three_bytes_up() {
    let (mut card, stock) = blank_sections(1);
    let mut strings = Strings::default();
    let sid = strings.intern("Whenever this creature attacks, exile a card at random");
    card.p_name[0] = sid;
    let new_id = put_strings(&mut card, strings);
    remap(&mut card.p_name, &new_id);
    let (_dir, loaded) = open(card, stock);
    let (cv, sv) = (loaded.card_view(), loaded.stock());
    let mut q = Q::new(
        &loaded,
        &cv,
        &sv,
        &json!({ "today": 0 }),
        Clock::new(Duration::from_secs(10)),
    )
    .unwrap();
    let read = |q: &Q, src: &str| {
        Matcher::read(q, &json!({ "k": "re", "src": src, "icase": false })).unwrap()
    };
    // The text holds no `zz`, and the pattern must still run and time out.
    let short = read(&q, r"(?in)((.|.)+\2xx?zz)");
    assert_eq!(
        matches(
            &cv,
            &mut q.clock,
            &mut q.scratch,
            &short,
            cv.p_name[0] as usize
        ),
        Err(super::Stop::TimedOut)
    );
    q.clock = Clock::new(Duration::from_secs(10));
    let long = read(&q, r"(?in)((.|.)+\2xx?zzz)");
    assert_eq!(
        matches(
            &cv,
            &mut q.clock,
            &mut q.scratch,
            &long,
            cv.p_name[0] as usize
        ),
        Ok(false)
    );
    // Written out, `([a-z])\1\1` is `aaa|bbb|…`, which narrows candidates. `([a-z])\1` is not.
    let triple = read(&q, r"(?in)([a-z])\1\1");
    let clauses = triple.re_required().unwrap().expect("a clause of triples");
    assert_eq!(clauses.len(), 1);
    assert_eq!(clauses[0].len(), 26);
    assert!(clauses[0].contains(&b"qqq".to_vec()));
    let double = read(&q, r"(?in)([a-z])\1");
    assert!(
        double
            .re_required()
            .unwrap()
            .is_none_or(|clauses| clauses.iter().all(|c| c.iter().any(|l| l.len() < 2)))
    );
}

proptest! {
    #![proptest_config(runs(500))]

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
