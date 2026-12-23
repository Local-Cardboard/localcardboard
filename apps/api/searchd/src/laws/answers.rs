//! Answers from the snapshot's indexes against a plain reading of each printing: names,
//! types, oracle words, colours and stats.

use std::cmp::Ordering;

use serde_json::json;

use super::{asking, cases, characters, check, digits, joined, random};
use crate::intern::{Interner, Strings, remap};
use crate::query::ops::Op;
use crate::query::{F, NUL, T, and3, or3, tri};
use crate::regex_engine::{Engine, is_space, translate};
use crate::testing::{blank_sections, open, put_strings};

/// Every name of up to four of a, b and a space, or none, with every flavor name of up to
/// two, shown, not shown or unknown, against every word of up to four. That is over a
/// thousand printings, so a search on all of them reads the name index, and one on few of
/// them scans.
#[test]
fn a_name_word_is_found_by_the_index_as_by_a_scan() {
    let names: Vec<Option<String>> = joined(&["a", "b", " "], 4)
        .into_iter()
        .map(Some)
        .chain([None])
        .collect();
    let flavors: Vec<Option<String>> = joined(&["a", "b", " "], 2)
        .into_iter()
        .map(Some)
        .chain([None])
        .collect();
    let mut printings = Vec::new();
    for name in &names {
        for flavor in &flavors {
            printings.extend([F, T, NUL].map(|shown| (name, flavor, shown)));
        }
    }
    let n = printings.len();
    let (mut card, stock) = blank_sections(n);
    let mut strings = Strings::default();
    for (i, (name, flavor, shown)) in printings.iter().enumerate() {
        card.p_flavor_present[i] = *shown;
        card.p_folded_name[i] = strings.opt(name.as_deref());
        card.p_flavor_folded[i] = strings.opt(flavor.as_deref());
    }
    // The names as typed, for a quoted phrase, are the same texts in another order.
    card.p_name_phrase = (0..n).map(|i| card.p_folded_name[i * 7 % n]).collect();
    card.p_flavor_front_phrase = (0..n).map(|i| card.p_flavor_folded[i * 11 % n]).collect();
    let new_id = put_strings(&mut card, strings);
    for column in [
        &mut card.p_folded_name,
        &mut card.p_flavor_folded,
        &mut card.p_name_phrase,
        &mut card.p_flavor_front_phrase,
    ] {
        remap(column, &new_id);
    }
    let (_dir, loaded) = open(card, stock);
    let holds = |text: &Option<String>, word: &str| {
        text.as_ref().map_or(NUL, |text| tri(text.contains(word)))
    };
    // A flavor name that may show counts as not shown unless the search uses trigrams.
    let shown = |flavor: u8, trigram: bool| if !trigram && flavor == NUL { F } else { flavor };
    let words = joined(&["a", "b", " "], 4);
    let mut next = random(41);
    asking(&loaded, |q| {
        for case in cases(2 * words.len(), 60) {
            let (word, trigram) = (&words[case / 2], case % 2 == 1);
            let plain = json!({
                "op": "namePlain", "folded": word, "matched": word, "trigram": trigram,
            });
            let op = Op::read(q, &plain).unwrap();
            check(q, &op, &mut next, |i| {
                let (name, flavor, present) = &printings[i];
                or3(
                    holds(name, word),
                    shown(and3(*present, holds(flavor, word)), trigram),
                )
            });

            let typed = &words[case / 2 * 5 % words.len()];
            let quoted = json!({
                "op": "nameQuoted", "folded": word, "typed": typed, "trigram": trigram,
            });
            let op = Op::read(q, &quoted).unwrap();
            check(q, &op, &mut next, |i| {
                let (name, flavor, present) = &printings[i];
                let front = holds(printings[i * 11 % n].1, typed);
                let front = if front == NUL { F } else { front };
                let in_flavor = and3(and3(*present, holds(flavor, word)), front);
                or3(
                    and3(holds(name, word), holds(printings[i * 7 % n].0, typed)),
                    shown(in_flavor, trigram),
                )
            });
        }
    });
}

/// The words of a type line end exactly where the scan's `\s` matches, for every character.
#[test]
fn words_end_at_every_space_a_pattern_finds() {
    let space = Engine::compile(&translate(r"\s", false).unwrap()).unwrap();
    let mut utf8 = [0; 4];
    let mut spaces = 0;
    for c in characters() {
        let found = space.is_match(c.encode_utf8(&mut utf8).as_bytes()).unwrap();
        assert_eq!(is_space(c), found, "{c:?}");
        spaces += usize::from(found);
    }
    assert_eq!(spaces, 21);
}

/// Every type line of four of these pieces, or none, alone and with a rules text that gives
/// a type.
#[test]
fn a_type_is_found_by_the_index_as_by_a_scan() {
    const PIECES: [&str; 7] = ["Elf", "elf", "El", " ", "\u{a0}", "\u{2003}", "—"];
    let lines: Vec<String> = cases(7usize.pow(4), 700)
        .map(|case| digits::<4>(case, 7).map(|at| PIECES[at]).concat())
        .collect();
    let given = [
        "~ is also an Elf.",
        "~ is also a El, Elf, and Orc.",
        "Draw a card.\n~ is also a Orc",
        "If so, ~ is also a Elf.",
        "~ is also an Elf-Orc.",
        "Elf",
        "~ is also an El Elf.",
    ];
    let n = 4 * lines.len();
    let line_of = |i: usize| (i % 4 < 2).then(|| lines[i / 4].as_str());
    let text_of = |i: usize| {
        if i.is_multiple_of(2) {
            ""
        } else {
            given[i / 4 % given.len()]
        }
    };
    let (mut card, stock) = blank_sections(n);
    let (mut strings, mut tuples) = (Strings::default(), Interner::default());
    for i in 0..n {
        card.p_type_line[i] = strings.opt(line_of(i));
        let text = text_of(i);
        if text.contains("~ is also a") {
            crate::query::set(&mut card.bits_also_a, i);
        }
        card.p_f_tilde[i] = tuples.intern(&[strings.intern(text)]) as i32;
    }
    let new_id = put_strings(&mut card, strings);
    remap(&mut card.p_type_line, &new_id);
    (card.tup_items, card.tup_off) = tuples.into_parts();
    remap(&mut card.tup_items, &new_id);
    let (_dir, loaded) = open(card, stock);
    let mut next = random(43);
    asking(&loaded, |q| {
        // The index has no type of two words, so the last is found by a scan.
        for words in [
            "elf", "el", "orc", "elf-orc", "elf|orc", "elfelf", "none", "el elf",
        ] {
            let line = format!(r"(^|\s)({words})(\s|$)");
            let also = format!(r"(^|\n)~ is also an? ([^.\n]*[ ,])?({words})([ ,.\n]|$)");
            // The scan's own patterns, each run on every printing's texts.
            let engines = [&line, &also]
                .map(|source| Engine::compile(&translate(source, true).unwrap()).unwrap());
            let finds = |at: usize, text: &str| engines[at].is_match(text.as_bytes()).unwrap();
            let mut op = json!({
                "op": "typeKnown",
                "line": { "k": "re", "src": line, "icase": true, "minus": false },
                "given": { "k": "re", "src": also, "icase": true, "minus": false },
            });
            // The site sends one type as the text to look for first (typeCondition in
            // src/db/search/daemon-search.ts).
            if !words.contains('|') {
                op["line"]["lit"] = json!(words);
            }
            let op = Op::read(q, &op).unwrap();
            check(q, &op, &mut next, |i| {
                or3(
                    line_of(i).map_or(NUL, |line| tri(finds(0, line))),
                    tri(finds(1, text_of(i))),
                )
            });
        }
    });
}

/// Every rules text of up to four of these characters, against every part of a word of up
/// to four.
#[test]
fn part_of_an_oracle_word_is_found_by_the_index_as_by_a_scan() {
    let held = joined(&["a", "B", "k", "1", " ", "\u{212a}", "é"], 4);
    let kept: Vec<&String> = cases(held.len(), 900).map(|at| &held[at]).collect();
    let n = kept.len();
    let (mut card, stock) = blank_sections(n);
    let (mut strings, mut tuples) = (Strings::default(), Interner::default());
    for (i, text) in kept.iter().enumerate() {
        card.p_f_oracle[i] = tuples.intern(&[strings.intern(text)]) as i32;
    }
    let new_id = put_strings(&mut card, strings);
    (card.tup_items, card.tup_off) = tuples.into_parts();
    remap(&mut card.tup_items, &new_id);
    let (_dir, loaded) = open(card, stock);
    let mut next = random(47);
    asking(&loaded, |q| {
        for word in joined(&["a", "b", "K", "1"], 4)
            .iter()
            .filter(|word| !word.is_empty())
        {
            let m = json!({ "k": "ilike", "s": word, "minus": false });
            let op = Op::read(q, &json!({ "op": "faces", "col": "fOracle", "m": m })).unwrap();
            let word = word.to_lowercase();
            check(q, &op, &mut next, |i| {
                tri(kept[i].to_lowercase().contains(&word))
            });
        }
    });
}

/// Every colour value a printing can have, against every comparison with a colour set and
/// random tables of allowed values.
#[test]
fn colours_are_found_by_the_index_as_by_a_scan() {
    // Each printing: one identity, one group of mana, and up to two faces' colours.
    let n = 34 * 33;
    let faces = |i: usize| [i / 34, i % 34].map(|v| v.checked_sub(1));
    let (mut card, stock) = blank_sections(n);
    let mut tuples = Interner::<u64>::default();
    for i in 0..n {
        let values = faces(i).map(|v| v.map_or(f64::NAN, |v| (v % 32) as f64));
        card.p_face_colors[i] = tuples.intern(&values.map(f64::to_bits)) as i32;
        card.p_color_identity[i] = (i % 33) as i32 - 1;
        card.p_produced_mana[i] = (i % 65) as i32 - 1;
    }
    let (numbers, off) = tuples.into_parts();
    card.ntup_items = numbers.into_iter().map(f64::from_bits).collect();
    card.ntup_off = off;
    let (_dir, loaded) = open(card, stock);

    let mut tables: Vec<[bool; 256]> = Vec::new();
    for set in 0..64usize {
        tables.push(std::array::from_fn(|v| v == set));
        tables.push(std::array::from_fn(|v| v != set));
        tables.push(std::array::from_fn(|v| v & set == set));
        tables.push(std::array::from_fn(|v| v & set == set && v != set));
        tables.push(std::array::from_fn(|v| v & !set == 0));
        tables.push(std::array::from_fn(|v| v & !set == 0 && v != set));
        tables.push(std::array::from_fn(|v| v & set != 0));
    }
    for count in 0..6 {
        tables.push(std::array::from_fn(|v| (v & 31).count_ones() == count));
        tables.push(std::array::from_fn(|v| (v & 31).count_ones() >= count));
    }
    let mut next = random(53);
    for _ in 0..if super::full() { 5_000 } else { 50 } {
        let (some, more) = (next(), next());
        tables.push(std::array::from_fn(|v| {
            some >> (v % 64) & 1 == 1 || v == more as usize % 256
        }));
    }
    let every: Vec<usize> = cases(tables.len(), 200).collect();
    let mut borrowed = 0;
    asking(&loaded, |q| {
        for table in every.into_iter().map(|at| &tables[at]) {
            let typed: String = table
                .iter()
                .map(|&allowed| if allowed { '1' } else { '0' })
                .collect();
            let op =
                |q: &_, name: &str| Op::read(q, &json!({ "op": name, "table": typed })).unwrap();
            let one = |v: usize| v.checked_sub(1).map_or(NUL, |v| tri(table[v]));
            let identity = op(q, "colourId");
            borrowed += check(q, &identity, &mut next, |i| one(i % 33));
            let mana = op(q, "produced");
            borrowed += check(q, &mana, &mut next, |i| one(i % 65));
            let by_face = op(q, "colourFaces");
            borrowed += check(q, &by_face, &mut next, |i| {
                tri(faces(i).into_iter().flatten().any(|v| table[v % 32]))
            });
        }
    });
    assert!(borrowed > 0);
}

/// Every pair of faces with these stats, against every comparison with these numbers.
#[test]
fn stats_are_found_by_the_index_as_by_a_scan() {
    let values = [
        f64::NAN,
        -1.0,
        -0.0,
        0.0,
        0.5,
        1.0,
        3.0,
        1e300,
        f64::INFINITY,
    ];
    let n = values.len() * values.len();
    let faces = |i: usize| [values[i / values.len()], values[i % values.len()]];
    // Each stat gives a printing other faces, so reading another stat's would show.
    let of = |column: usize, i: usize| i * [1, 2, 4, 5][column] % n;
    let (mut card, stock) = blank_sections(n);
    let mut tuples = Interner::<u64>::default();
    let ids: Vec<i32> = (0..n)
        .map(|i| tuples.intern(&faces(i).map(f64::to_bits)) as i32)
        .collect();
    let stat = |column: usize| (0..n).map(|i| ids[of(column, i)]).collect();
    (card.p_f_mv, card.p_f_pow, card.p_f_tou, card.p_f_loy) = (stat(0), stat(1), stat(2), stat(3));
    let (numbers, off) = tuples.into_parts();
    card.ntup_items = numbers.into_iter().map(f64::from_bits).collect();
    card.ntup_off = off;
    let (_dir, loaded) = open(card, stock);
    let typed = [
        ("-1", -1.0, 0),
        ("0", 0.0, 0),
        ("0.5", 0.5, 0),
        ("0.75", 0.75, 0),
        ("3.00000000000000000001", 3.0, 1),
        ("2.99999999999999999999", 3.0, -1),
        ("Infinity", f64::INFINITY, 0),
        ("NaN", f64::NAN, 0),
    ];
    let mut next = random(59);
    let mut borrowed = 0;
    asking(&loaded, |q| {
        for (column, side) in ["mv", "pow", "tou", "loy"].into_iter().enumerate() {
            for (typed, near, past) in typed {
                for cmp in ["=", "!=", "<", "<=", ">", ">="] {
                    let op = json!({ "op": "side", "side": side, "cmp": cmp, "n": typed });
                    let op = Op::read(q, &op).unwrap();
                    borrowed += check(q, &op, &mut next, |i| {
                        tri(faces(of(column, i)).into_iter().any(|v| {
                            let by = v.partial_cmp(&near).map(|by| by.then(0.cmp(&past)));
                            by.is_some_and(|by| match cmp {
                                "=" => by == Ordering::Equal,
                                "!=" => by != Ordering::Equal,
                                "<" => by == Ordering::Less,
                                "<=" => by != Ordering::Greater,
                                ">" => by == Ordering::Greater,
                                _ => by != Ordering::Less,
                            })
                        }))
                    });
                }
            }
        }
    });
    assert!(borrowed > 0);
}
