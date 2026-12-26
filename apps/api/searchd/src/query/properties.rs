use std::time::{Duration, Instant};

use proptest::prelude::*;
use proptest::test_runner::Config;
use serde_json::json;

use super::eval::{devotion_count, eval_faces_scan, eval_op};
use super::matcher::{Matcher, matches};
use super::ops::Op;
use super::{Bits, Clock, F, NUL, Q, T, and3, bits, get, ones, or3, set, tri};
use crate::intern::{Interner, Strings, remap};
use crate::property_helpers::runs;
use crate::regex_engine::{Engine, translate};
use crate::testing::{blank_sections, open, put_strings};

/// Up to six seconds, often next to none or next to the second a lookup gets.
fn spans() -> impl Strategy<Value = Duration> {
    prop_oneof![0..3_000u64, 999_000..1_001_000u64, 0..6_000_000u64].prop_map(Duration::from_micros)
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

proptest! {
    #![proptest_config(Config { cases: 500, failure_persistence: None, ..Config::default() })]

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
                } else if Some(cv.p_layout[i]) == loaded.normal {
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
