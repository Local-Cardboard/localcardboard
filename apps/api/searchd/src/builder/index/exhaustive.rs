//! Searches answered from an index find the printings a scan of every printing's text
//! does. The two could differ on where a search word ends and which characters match a
//! letter in any case, so `LCB_PROOFS=full` tries every character there. A normal run tries
//! spaces, those that match an ASCII letter in another case and those below U+0250.

use std::time::Duration;

use serde_json::{Value, json};

use crate::intern::{Interner, Strings, remap};
use crate::layout::CardSections;
use crate::loaded::LoadedSnapshot;
use crate::query::eval::{eval_faces_scan, eval_op, eval_type_known_scan, name_plain_scan};
use crate::query::ops::Op;
use crate::query::{Bits, Clock, F, NUL, Q, T, bits, set, tri};
use crate::testing::{blank_sections, open, put_strings};

fn full() -> bool {
    std::env::var("LCB_PROOFS").as_deref() == Ok("full")
}

fn characters() -> Vec<char> {
    let letter = |c: char| {
        c.to_lowercase()
            .chain(c.to_uppercase())
            .any(|c| c.is_ascii())
    };
    // No character past U+FFFF is a space or has an ASCII letter for its other case.
    (1..=if full() { 0x10ffff } else { 0xffff })
        .filter_map(char::from_u32)
        .filter(|&c| full() || c.is_whitespace() || (c as u32) < 0x250 || letter(c))
        .collect()
}

/// Checks both answers to each op against `want`'s scan, which gives an op's printings by
/// whether they match.
fn same(
    loaded: &LoadedSnapshot,
    ops: impl IntoIterator<Item = Value>,
    want: impl Fn(&mut Q, &Op, &[u64], bool) -> Bits,
) -> usize {
    let (card, stock) = (loaded.card_view(), loaded.stock());
    let clock = Clock::new(Duration::from_secs(600));
    let mut q = Q::new(loaded, &card, &stock, &json!({ "today": 0 }), clock).unwrap();
    let every = q.all();
    let mut found_some = 0;
    for json in ops {
        let op = Op::read(&q, &json).unwrap();
        for matching in [true, false] {
            let found = eval_op(&mut q, &op, &every, matching).unwrap();
            let found = bits::both(&found, &every);
            let want = want(&mut q, &op, &every, matching);
            if let Some(i) = (0..q.n).find(|&i| (found[i / 64] ^ want[i / 64]) >> (i % 64) & 1 == 1)
            {
                panic!("printing {i} differs for {json}, matching: {matching}");
            }
            found_some += usize::from(found.iter().any(|&word| word != 0));
        }
    }
    found_some
}

/// Gives each printing its faces' texts in the column `of` picks.
fn faces(
    card: &mut CardSections,
    texts: &[Vec<String>],
    strings: &mut Strings,
    of: impl Fn(&mut CardSections) -> &mut Vec<i32>,
) {
    let mut tuples = Interner::default();
    let ids: Vec<i32> = texts
        .iter()
        .map(|faces| {
            let ids: Vec<i32> = faces.iter().map(|face| strings.intern(face)).collect();
            tuples.intern(&ids) as i32
        })
        .collect();
    *of(card) = ids;
    (card.tup_items, card.tup_off) = tuples.into_parts();
}

#[test]
fn a_type_word_ends_at_the_same_characters_as_in_a_scan() {
    let lines = |c: char| {
        [
            (format!("Goblin{c}Elf"), "Haste".to_owned()),
            (
                format!("Creature \u{2014} {c}"),
                format!("{c}~ is also a Rogue."),
            ),
            (
                "Instant".to_owned(),
                format!("Haste\n~ is also a Cleric{c}Elf."),
            ),
            ("Instant".to_owned(), format!("~ is also an{c}Elf{c}")),
        ]
    };
    let rows: Vec<(String, String)> = characters().into_iter().flat_map(lines).collect();
    let words = [
        "elf",
        "goblin",
        "cleric",
        "rogue",
        "k",
        "s",
        "i",
        "a",
        "goblin|elf",
        "a-b",
    ];
    let mut found = 0;
    for rows in rows.chunks(200_000) {
        let (mut card, stock) = blank_sections(rows.len());
        let mut strings = Strings::default();
        for (i, (line, text)) in rows.iter().enumerate() {
            card.p_type_line[i] = strings.intern(line);
            if text.contains("~ is also a") {
                set(&mut card.bits_also_a, i);
            }
        }
        let texts: Vec<_> = rows.iter().map(|(_, text)| vec![text.clone()]).collect();
        faces(&mut card, &texts, &mut strings, |card| &mut card.p_f_tilde);
        let new_id = put_strings(&mut card, strings);
        remap(&mut card.p_type_line, &new_id);
        remap(&mut card.tup_items, &new_id);
        let (_dir, loaded) = open(card, stock);
        // As the site asks for t: with a type Scryfall knows.
        let ops = words.map(|words| {
            let line = format!(r"(^|\s)({words})(\s|$)");
            let given = format!(r"(^|\n)~ is also an? ([^.\n]*[ ,])?({words})([ ,.\n]|$)");
            json!({
                "op": "typeKnown",
                "line": { "k": "re", "src": line, "icase": true, "minus": false },
                "given": { "k": "re", "src": given, "icase": true, "minus": false },
            })
        });
        found += same(&loaded, ops, |q, op, every, matching| {
            let Op::TypeKnown { line, given } = op else {
                unreachable!()
            };
            eval_type_known_scan(q, line, given, every, matching).unwrap()
        });
    }
    assert!(found >= 10);
}

#[test]
fn a_part_of_an_oracle_word_is_found_beside_every_character() {
    let texts = |c: char| [format!("Draw{c}er"), format!("{c}"), format!("{c}bcd{c}")];
    let rows: Vec<Vec<String>> = characters()
        .into_iter()
        .flat_map(texts)
        .enumerate()
        // Some have the text on their second face.
        .map(|(n, text)| {
            if n % 5 == 0 {
                vec!["Flying".to_owned(), text]
            } else {
                vec![text]
            }
        })
        .collect();
    for rows in rows.chunks(200_000) {
        let (mut card, stock) = blank_sections(rows.len());
        let mut strings = Strings::default();
        faces(&mut card, rows, &mut strings, |card| &mut card.p_f_oracle);
        let new_id = put_strings(&mut card, strings);
        remap(&mut card.tup_items, &new_id);
        let (_dir, loaded) = open(card, stock);
        let parts = [
            "draw", "er", "r", "k", "s", "i", "a", "1", "wk", "ws", "rawk", "raws", "sbc", "kbcd",
            "bcdk", "BCD", "wi", "ss", "fi",
        ];
        let ops = parts.into_iter().flat_map(|part| {
            [false, true].map(|minus| {
                let m = json!({ "k": "ilike", "s": part, "minus": minus });
                json!({ "op": "faces", "col": "fOracle", "m": m })
            })
        });
        same(&loaded, ops, |q, op, every, matching| {
            let Op::Faces { col, at, m } = op else {
                unreachable!()
            };
            eval_faces_scan(q, col, *at, m, every, matching).unwrap()
        });
    }
}

/// Every text of up to `most` of these letters.
fn short(letters: &[char], most: usize) -> Vec<String> {
    let mut texts = vec![String::new()];
    let mut from = 0;
    for _ in 0..most {
        let to = texts.len();
        for at in from..to {
            for c in letters {
                texts.push(format!("{}{c}", texts[at]));
            }
        }
        from = to;
    }
    texts
}

/// Every name of up to 4 of three letters (5 with `LCB_PROOFS=full`), with every such
/// search, whether the printing shows a flavor name, doesn't or can't say.
#[test]
fn a_part_of_a_name_is_found_as_a_scan_finds_it() {
    let names = short(&['a', 'b', '1'], if full() { 5 } else { 4 });
    let flavors = [None, Some(""), Some("ab"), Some("ba1b")];
    let rows: Vec<(Option<&str>, u8, Option<&str>)> = names
        .iter()
        .map(|name| Some(name.as_str()))
        .chain([None])
        .flat_map(|name| [F, T, NUL].map(|shown| (name, shown)))
        .flat_map(|(name, shown)| flavors.map(|flavor| (name, shown, flavor)))
        .collect();
    let (mut card, stock) = blank_sections(rows.len());
    let mut strings = Strings::default();
    for (i, &(name, shown, flavor)) in rows.iter().enumerate() {
        card.p_folded_name[i] = strings.opt(name);
        card.p_flavor_present[i] = shown;
        card.p_flavor_folded[i] = strings.opt(flavor);
    }
    let new_id = put_strings(&mut card, strings);
    remap(&mut card.p_folded_name, &new_id);
    remap(&mut card.p_flavor_folded, &new_id);
    let (_dir, loaded) = open(card, stock);
    let ops = names
        .iter()
        .filter(|name| !name.is_empty())
        .flat_map(|name| {
            [false, true].map(|trigram| {
                json!({
                    "op": "namePlain", "folded": name, "matched": name, "more": false,
                    "trigram": trigram,
                })
            })
        });
    same(&loaded, ops, |q, op, every, matching| {
        let Op::NamePlain {
            folded, trigram, ..
        } = op
        else {
            unreachable!()
        };
        name_plain_scan(q, folded, folded, *trigram, false, every, matching).unwrap()
    });
}

fn found(q: &Q, matching: bool, value: impl Fn(usize) -> u8) -> Bits {
    let mut rows = q.zeros();
    for i in (0..q.n).filter(|&i| value(i) == if matching { T } else { F }) {
        set(&mut rows, i);
    }
    rows
}

/// Every value, every pair of face colours, and tables that allow one value, all but one,
/// each group of colours the indexes answer at once, all but it, and others at random.
#[test]
fn colours_are_found_as_each_printings_values_say() {
    use crate::layout::{COLOUR_MASKS, CardIndex};
    let mut faces: Vec<Vec<u32>> = vec![vec![]];
    faces.extend((0..32).flat_map(|a| (a..32).map(move |b| vec![a, b])));
    let (mut card, stock) = blank_sections(faces.len());
    let mut tuples = Interner::<u64>::default();
    let value = |i: usize, below: usize| (i % (below + 1)) as i32 - 1;
    for (i, faces) in faces.iter().enumerate() {
        let bits: Vec<u64> = faces.iter().map(|&v| f64::from(v).to_bits()).collect();
        card.p_face_colors[i] = tuples.intern(&bits) as i32;
        card.p_color_identity[i] = value(i, 32);
        card.p_produced_mana[i] = value(i, 64);
    }
    let (numbers, off) = tuples.into_parts();
    card.ntup_items = numbers.into_iter().map(f64::from_bits).collect();
    card.ntup_off = off;
    let (_dir, loaded) = open(card, stock);

    let masks = COLOUR_MASKS.iter().map(|&mask| u64::from(mask));
    let one = (0..64).map(|v| 1u64 << v);
    let mut some = 0x9e37_79b9_7f4a_7c15u64;
    let others = (0..if full() { 400 } else { 40 }).map(move |_| {
        some ^= some << 13;
        some ^= some >> 7;
        some ^= some << 17;
        some
    });
    for mask in masks
        .chain(one)
        .flat_map(|mask| [mask, !mask])
        .chain(others)
    {
        let allows = |v: usize| v < 64 && mask >> v & 1 == 1;
        let table: String = (0..256)
            .map(|v| if allows(v) { '1' } else { '0' })
            .collect();
        let ops =
            ["colourFaces", "colourId", "produced"].map(|op| json!({ "op": op, "table": table }));
        same(&loaded, ops, |q, op, _, matching| {
            let Op::Colours(index, _) = op else {
                unreachable!()
            };
            let c = q.c;
            let one = |v: i32| if v < 0 { NUL } else { tri(allows(v as usize)) };
            found(q, matching, |i| match index {
                CardIndex::Identity => one(c.p_color_identity[i]),
                CardIndex::Mana => one(c.p_produced_mana[i]),
                _ => tri(faces[i].iter().any(|&v| allows(v as usize))),
            })
        });
    }
}

/// Every pair of these stats against every number around them, in every comparison, and
/// whether each is even or odd.
#[test]
fn stats_are_found_as_each_printings_values_say() {
    let values = [
        -1.0,
        -0.0,
        0.0,
        0.5,
        1.0,
        1.5,
        2.0,
        15.0,
        f64::INFINITY,
        f64::NAN,
    ];
    let rows: Vec<Vec<f64>> = [vec![]]
        .into_iter()
        .chain(
            values
                .iter()
                .flat_map(|&a| values.iter().map(move |&b| vec![a, b])),
        )
        .collect();
    let (mut card, stock) = blank_sections(rows.len());
    let mut tuples = Interner::<u64>::default();
    let ids: Vec<i32> = rows
        .iter()
        .map(|row| {
            let bits: Vec<u64> = row.iter().map(|v| v.to_bits()).collect();
            tuples.intern(&bits) as i32
        })
        .collect();
    for column in [
        &mut card.p_f_mv,
        &mut card.p_f_pow,
        &mut card.p_f_tou,
        &mut card.p_f_loy,
    ] {
        column.clone_from(&ids);
    }
    let (numbers, off) = tuples.into_parts();
    card.ntup_items = numbers.into_iter().map(f64::from_bits).collect();
    card.ntup_off = off;
    let (_dir, loaded) = open(card, stock);
    for number in [
        "-Infinity",
        "-2",
        "-1",
        "-0.5",
        "0",
        "0.25",
        "0.5",
        "1",
        "1.25",
        "2",
        "3",
        "15",
        "Infinity",
    ] {
        let value: f64 = number.parse().unwrap();
        for side in ["mv", "pow", "tou", "loy"] {
            let ops = ["=", "!=", "<", "<=", ">", ">="]
                .map(|cmp| json!({ "op": "side", "side": side, "cmp": cmp, "n": number }));
            same(&loaded, ops, |q, op, _, matching| {
                let Op::Side { by, .. } = op else {
                    unreachable!()
                };
                let holds = |&v: &f64| !v.is_nan() && by.cmp.test(v, value);
                found(q, matching, |i| tri(rows[i].iter().any(holds)))
            });
        }
    }
    let parities = [(0, false), (1, false), (0, true), (1, true)];
    let ops = parities.map(|(rest, neg)| json!({ "op": "mvParity", "rem": rest, "neg": neg }));
    same(&loaded, ops, |q, op, _, matching| {
        let &Op::MvParity { odd, neg } = op else {
            unreachable!()
        };
        let holds = |v: &f64| !v.is_nan() && (v % 2.0 == f64::from(u8::from(odd))) != neg;
        found(q, matching, |i| tri(rows[i].iter().any(holds)))
    });
}
