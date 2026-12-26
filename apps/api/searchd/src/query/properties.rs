use std::collections::{BTreeMap, HashMap};
use std::time::{Duration, Instant};

use proptest::prelude::*;
use serde_json::json;

use super::eval::{eval_faces_scan, eval_op};
use super::matcher::{Matcher, matches};
use super::ops::{Against, By, Cmp, LangFilter, NumCol, Op};
use super::results::{
    Area, Found, Pick, Prefer, count_arts, lines_of, lowest_by_art, one_of_each_art,
};
use super::search::{Unique, did_you_mean, shop_price_page};
use super::similarity::{Sim, least_of, rows_with, trigram_set};
use super::sort::{Order, Sort, SortedOrder};
use super::{Clock, F, NUL, Q, T, bits, first_in, get, ones, set, tri};
use crate::intern::{Interner, Strings, remap};
use crate::layout::CardSections;
use crate::property_helpers::runs;
use crate::regex_engine::{self, Engine};
use crate::stock::index_lines;
use crate::testing::{blank_sections, open, put_strings};

/// Up to six seconds, often next to none or next to the second a lookup gets.
fn spans() -> impl Strategy<Value = Duration> {
    prop_oneof![0..3_000u64, 999_000..1_001_000u64, 0..6_000_000u64].prop_map(Duration::from_micros)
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
        let cards = &loaded.cards;
        let (firsts, total_cards) = cards.runs.firsts(&listed);
        let total_prints = bits::count(&listed);
        let arts = one_of_each_art(&q, &pick, &listed, &in_stock);
        prop_assert_eq!(count_arts(&q, &listed), arts.len());

        let shown_for = |first: usize| pick.card(cards, &listed, &in_stock, first);
        let art_idx = loaded.art_index();

        // Check ALL 12 static orders across asc/desc and all 3 Unique modes.
        for order in ALL_STATIC_ORDERS {
            let so = loaded.sort_orders[order.static_index().unwrap()]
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
                                if get(&art_idx.solo_art, i) {
                                    return true;
                                }
                                let art = c.p_art_key[i] as u32;
                                let shown = *cache.entry(art).or_insert_with(|| {
                                    art_idx
                                        .members(art as usize)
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
                    } else if Some(cv.p_layout[i]) == loaded.normal {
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
