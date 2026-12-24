//! Works out which printings hold each of the terms searches look up, once printings are
//! in name order.

use std::collections::{BTreeMap, HashMap};

use crate::intern::pool;
use crate::layout::{COLOUR_MASKS, CardIndex, CardSections, TRI_FALSE, TRI_NULL, TRI_TRUE};
use crate::postings::{Builder, push_once};
use crate::query::name_index::{character, plain_tri};
use crate::query::{get, set};
use crate::regex_engine::is_space;
use crate::{Result, bail, trigram};

pub fn fill(c: &mut CardSections) -> Result<()> {
    let mut terms = Builder::new(c.p_sid.len());
    types(c, &mut terms);
    colours(c, &mut terms)?;
    stats(c, &mut terms);
    names(c, &mut terms)?;
    oracle(c, &mut terms);
    (
        c.terms_first,
        c.terms_place,
        c.terms_bits,
        c.terms_off,
        c.terms_items,
    ) = terms.finish()?;
    Ok(())
}

fn text(c: &CardSections, id: i32) -> &str {
    let (from, to) = (c.str_off[id as usize], c.str_off[id as usize + 1]);
    std::str::from_utf8(&c.str_bytes[from as usize..to as usize]).unwrap_or_default()
}

fn texts(c: &CardSections, tuple: i32) -> impl Iterator<Item = i32> + '_ {
    let at = usize::try_from(tuple).ok();
    let ids = at.map_or(&[][..], |t| {
        &c.tup_items[c.tup_off[t] as usize..c.tup_off[t + 1] as usize]
    });
    ids.iter().copied().filter(|&id| id >= 0)
}

fn numbers(c: &CardSections, tuple: i32) -> impl Iterator<Item = f64> + '_ {
    let at = usize::try_from(tuple).ok();
    let numbers = at.map_or(&[][..], |t| {
        &c.ntup_items[c.ntup_off[t] as usize..c.ntup_off[t + 1] as usize]
    });
    numbers.iter().copied().filter(|v| !v.is_nan())
}

/// Lowercases ASCII letters, and the two other characters that match one when a pattern
/// ignores case: the Kelvin sign and the long s.
fn fold(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '\u{212a}' => 'k',
            '\u{17f}' => 's',
            _ => c.to_ascii_lowercase(),
        })
        .collect()
}

/// The words of a printing's type line, and of the types a face's text says it also has.
fn types(c: &mut CardSections, terms: &mut Builder) {
    let mut words: BTreeMap<String, Vec<u32>> = BTreeMap::new();
    let mut unknown = Vec::new();
    for i in 0..c.p_sid.len() {
        let (line, faces) = (c.p_type_line[i], c.p_f_tilde[i]);
        if line < 0 || faces < 0 {
            unknown.push(i as u32);
        }
        let mut add = |word: &str| {
            if !word.is_empty() && word.is_ascii() {
                push_once(words.entry(word.to_owned()).or_default(), i);
            }
        };
        if line >= 0 {
            fold(text(c, line)).split(is_space).for_each(&mut add);
        }
        if get(&c.bits_also_a, i) {
            for face in texts(c, faces) {
                for line in fold(text(c, face)).split('\n') {
                    let given = (line.strip_prefix("~ is also a "))
                        .or_else(|| line.strip_prefix("~ is also an "));
                    let clause = given.and_then(|given| given.split('.').next());
                    clause
                        .unwrap_or_default()
                        .split([' ', ','])
                        .for_each(&mut add);
                }
            }
        }
    }
    terms.start(CardIndex::Types as usize);
    terms.add(&unknown);
    words.values().for_each(|rows| terms.add(rows));
    (c.types_off, c.types_bytes) = pool(words.into_keys());
}

/// Adds an index of colours: the printings `values` gives None, those with each value
/// below `below`, and those with a value in each of `masks`.
fn by_value<V: Iterator<Item = usize>>(
    terms: &mut Builder,
    index: CardIndex,
    values: impl Iterator<Item = Option<V>>,
    below: usize,
    masks: &[u32],
) -> Result<()> {
    let mut unknown = Vec::new();
    let mut with = vec![Vec::new(); below];
    let mut printings = 0usize;
    for (i, values) in values.enumerate() {
        printings += 1;
        let Some(values) = values else {
            unknown.push(i as u32);
            continue;
        };
        for value in values {
            let Some(rows) = with.get_mut(value) else {
                bail!("{index:?} colours of {value} aren't below {below}");
            };
            push_once(rows, i);
        }
    }
    terms.start(index as usize);
    terms.add(&unknown);
    with.iter().for_each(|rows| terms.add(rows));
    for mask in masks {
        let mut any = vec![0; printings.div_ceil(64)];
        for (_, rows) in with.iter().enumerate().filter(|(v, _)| mask >> v & 1 == 1) {
            rows.iter().for_each(|&i| set(&mut any, i as usize));
        }
        terms.add_bitset(&any);
    }
    Ok(())
}

fn colours(c: &CardSections, terms: &mut Builder) -> Result<()> {
    let faces = (c.p_face_colors.iter()).map(|&t| Some(numbers(c, t).map(|v| v as usize)));
    by_value(terms, CardIndex::FaceColours, faces, 32, &COLOUR_MASKS)?;
    let one = |&value: &i32| usize::try_from(value).ok().map(std::iter::once);
    let identity = c.p_color_identity.iter().map(one);
    by_value(terms, CardIndex::Identity, identity, 32, &COLOUR_MASKS)?;
    let mana = c.p_produced_mana.iter().map(one);
    by_value(terms, CardIndex::Mana, mana, 64, &[])
}

fn stats(c: &mut CardSections, terms: &mut Builder) {
    let words = c.p_sid.len().div_ceil(64);
    let (mut off, mut values) = (vec![0], Vec::new());
    terms.start(CardIndex::Stats as usize);
    for column in [&c.p_f_mv, &c.p_f_pow, &c.p_f_tou, &c.p_f_loy] {
        let mut pairs: Vec<(f64, u32)> = Vec::new();
        for (i, &tuple) in column.iter().enumerate() {
            // Adding 0 makes -0 the same value as 0.
            pairs.extend(numbers(c, tuple).map(|v| (v + 0.0, i as u32)));
        }
        pairs.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        pairs.dedup();
        let by_value: Vec<&[(f64, u32)]> = pairs.chunk_by(|a, b| a.0 == b.0).collect();

        let mut at_least = vec![vec![0; words]; by_value.len() + 1];
        for (k, group) in by_value.iter().enumerate().rev() {
            let mut rows = at_least[k + 1].clone();
            group.iter().for_each(|&(_, i)| set(&mut rows, i as usize));
            at_least[k] = rows;
        }
        let mut at_most = vec![0; words];
        for (group, at_least) in by_value.iter().zip(&at_least) {
            let exactly: Vec<u32> = group.iter().map(|&(_, i)| i).collect();
            exactly.iter().for_each(|&i| set(&mut at_most, i as usize));
            terms.add_bitset(at_least);
            terms.add_bitset(&at_most);
            terms.add(&exactly);
            values.push(group[0].0);
        }
        off.push(values.len() as u32);
    }

    terms.start(CardIndex::Parity as usize);
    for (rest, is) in [(0.0, true), (1.0, true), (0.0, false), (1.0, false)] {
        let holds = |&&tuple: &&i32| numbers(c, tuple).any(|v| (v % 2.0 == rest) == is);
        let rows = c.p_f_mv.iter().enumerate().filter(|(_, t)| holds(t));
        terms.add(&rows.map(|(i, _)| i as u32).collect::<Vec<_>>());
    }
    (c.stats_off, c.stats_values) = (off, values);
}

fn names(c: &mut CardSections, terms: &mut Builder) -> Result<()> {
    let mut ids: Vec<u32> = (c.p_folded_name.iter())
        .filter_map(|&id| u32::try_from(id).ok())
        .collect();
    ids.sort_unstable();
    ids.dedup();

    let mut characters = vec![Vec::new(); 36];
    let mut others = [Vec::new(), Vec::new()];
    let mut names = vec![Vec::new(); ids.len()];
    let mut flavors: BTreeMap<i32, [Vec<u32>; 2]> = BTreeMap::new();
    for i in 0..c.p_sid.len() {
        let (name, flavor, shown) = (
            c.p_folded_name[i],
            c.p_flavor_folded[i],
            c.p_flavor_present[i],
        );
        if name >= 0 {
            names[ids.binary_search(&(name as u32)).unwrap()].push(i as u32);
        }
        if flavor >= 0 && shown != TRI_FALSE {
            let rows = flavors.entry(flavor).or_default();
            rows[usize::from(shown == TRI_NULL)].push(i as u32);
        }
        let shown_flavor = if shown == TRI_TRUE { flavor } else { -1 };
        for id in [name, shown_flavor].into_iter().filter(|&id| id >= 0) {
            for slot in text(c, id).bytes().filter_map(character) {
                push_once(&mut characters[slot], i);
            }
        }
        let missing = |id: i32| if id >= 0 { TRI_FALSE } else { TRI_NULL };
        let (name, flavor) = (missing(name), missing(flavor));
        for trigrams in [false, true] {
            if plain_tri(shown, trigrams, name, flavor, TRI_TRUE, TRI_TRUE) == TRI_FALSE {
                others[usize::from(trigrams)].push(i as u32);
            }
        }
    }
    terms.start(CardIndex::NameCharacters as usize);
    characters.iter().for_each(|rows| terms.add(rows));
    terms.start(CardIndex::OtherNames as usize);
    others.iter().for_each(|rows| terms.add(rows));
    terms.start(CardIndex::Names as usize);
    names.iter().for_each(|rows| terms.add(rows));
    terms.start(CardIndex::Flavors as usize);
    flavors.values().flatten().for_each(|rows| terms.add(rows));
    (c.flavors_off, c.flavors_bytes) =
        pool(flavors.into_keys().map(|id| format!("{}\0", text(c, id))));

    (c.names_off, c.names_bytes) = pool(ids.iter().map(|&id| format!("{}\0", text(c, id as i32))));
    let trigrams = trigram::index(ids.iter().map(|&id| text(c, id as i32).as_bytes()))?;
    c.idx_folded_name_ids = ids;
    (
        c.idx_folded_names_keys,
        c.idx_folded_names_off,
        c.idx_folded_names_items,
    ) = (trigrams.keys, trigrams.off, trigrams.items);
    Ok(())
}

/// The runs of ASCII letters and digits in oracle text.
fn oracle(c: &mut CardSections, terms: &mut Builder) {
    let mut words: HashMap<String, usize> = HashMap::new();
    let mut rows: Vec<Vec<u32>> = Vec::new();
    let mut words_of: HashMap<i32, Vec<usize>> = HashMap::new();
    for (i, &faces) in c.p_f_oracle.iter().enumerate() {
        for face in texts(c, faces) {
            let held = words_of.entry(face).or_insert_with(|| {
                fold(text(c, face))
                    .split(|c: char| !c.is_ascii_alphanumeric())
                    .filter(|word| !word.is_empty())
                    .map(|word| {
                        let next = words.len();
                        *words.entry(format!("{word}\0")).or_insert(next)
                    })
                    .collect()
            });
            rows.resize(words.len(), Vec::new());
            held.iter().for_each(|&word| push_once(&mut rows[word], i));
        }
    }
    let mut words: Vec<(String, usize)> = words.into_iter().collect();
    words.sort_unstable();
    terms.start(CardIndex::Oracle as usize);
    let mut pairs = Vec::new();
    for (k, (word, at)) in words.iter().enumerate() {
        terms.add(&rows[*at]);
        let letters = word.trim_end_matches('\0').as_bytes();
        pairs.extend(letters.windows(3).map(|run| (trigram::key(run), k as u32)));
    }
    pairs.sort_unstable();
    pairs.dedup();
    let trigrams = trigram::group(&pairs);
    (
        c.oracle_trigram_keys,
        c.oracle_trigram_off,
        c.oracle_trigram_items,
    ) = (trigrams.keys, trigrams.off, trigrams.items);
    (c.oracle_off, c.oracle_bytes) = pool(words.into_iter().map(|(word, _)| word));
}

#[cfg(test)]
mod exhaustive;

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use serde_json::{Value, json};

    use super::*;
    use crate::intern::{Interner, Strings, remap};
    use crate::loaded::LoadedSnapshot;
    use crate::query::eval::{eval_faces_scan, eval_op, eval_type_known_scan, name_plain_scan};
    use crate::query::ops::Op;
    use crate::query::{Bits, Clock, F, NUL, Q, T, bits, ones_below, tri};
    use crate::testing::{blank_sections, open, put_strings};

    /// Checks both answers to each op of a search against `want`, which gives an op's
    /// printings by whether they match.
    fn check(
        loaded: &LoadedSnapshot,
        ops: impl IntoIterator<Item = Value>,
        want: impl Fn(&mut Q, &Op, bool) -> Bits,
    ) {
        let (card, stock) = (loaded.card_view(), loaded.stock());
        let clock = Clock::new(Duration::from_secs(60));
        let mut q = Q::new(loaded, &card, &stock, &json!({ "today": 0 }), clock).unwrap();
        let every = q.all();
        for json in ops {
            let op = Op::read(&q, &json).unwrap();
            for matching in [true, false] {
                let found = eval_op(&mut q, &op, &every, matching).unwrap();
                let found = bits::both(&found, &every);
                assert_eq!(found, want(&mut q, &op, matching), "{json} {matching}");
            }
        }
    }

    /// The printings `value` gives T, or F if they're not to match.
    fn scan(q: &Q, matching: bool, value: impl Fn(usize) -> u8) -> Bits {
        let mut rows = q.zeros();
        for i in (0..q.n).filter(|&i| value(i) == if matching { T } else { F }) {
            set(&mut rows, i);
        }
        rows
    }

    #[test]
    fn finds_type_words() {
        let mut rows: Vec<(Option<&str>, Option<Vec<&str>>)> = vec![
            (Some("Creature — Elf Warrior"), Some(vec!["Flying"])),
            (
                Some("Creature — Elf"),
                Some(vec!["~ is also a Cleric, Rogue, Warrior, and Wizard."]),
            ),
            (
                Some("Legendary Artifact Creature — Golem"),
                Some(vec!["If the Mirrans won, ~ is also a Rebel with hexproof."]),
            ),
            (
                Some("Basic Land — Urza's Power-Plant"),
                Some(vec!["{T}: Add {C}."]),
            ),
            (Some("Artifact Creature — Urzan Automaton"), Some(vec![""])),
            (Some("Instant"), None),
            (
                Some("Creature\u{a0}— Elf\u{2003}Goblin"),
                Some(vec!["Haste"]),
            ),
            (None, Some(vec!["Haste", "Trample\n~ is also an Angel."])),
            (None, None),
            (
                Some("Creature — \u{212a}night \u{17f}oldier"),
                Some(vec!["~ is also a \u{212a}night."]),
            ),
        ];
        rows.resize(300, (Some("Creature — Goblin"), Some(vec!["Haste"])));
        let (mut card, stock) = blank_sections(rows.len());
        let (mut strings, mut tuples) = (Strings::default(), Interner::default());
        for (i, (line, faces)) in rows.iter().enumerate() {
            card.p_type_line[i] = strings.opt(*line);
            if let Some(faces) = faces {
                if faces.iter().any(|face| face.contains("~ is also a")) {
                    set(&mut card.bits_also_a, i);
                }
                let ids: Vec<i32> = faces.iter().map(|face| strings.intern(face)).collect();
                card.p_f_tilde[i] = tuples.intern(&ids) as i32;
            }
        }
        let new_id = put_strings(&mut card, strings);
        remap(&mut card.p_type_line, &new_id);
        (card.tup_items, card.tup_off) = tuples.into_parts();
        remap(&mut card.tup_items, &new_id);
        let (_dir, loaded) = open(card, stock);

        let ops = [
            "creature",
            "goblin",
            "elf",
            "cleric",
            "warrior",
            "rebel",
            "angel",
            "plant",
            "power-plant",
            "urza|urza's|urzan",
            "knight",
            "soldier",
            "instant",
            "notatype",
        ]
        .map(|words| {
            let line = format!(r"(^|\s)({words})(\s|$)");
            let given = format!(r"(^|\n)~ is also an? ([^.\n]*[ ,])?({words})([ ,.\n]|$)");
            json!({
                "op": "typeKnown",
                "line": { "k": "re", "src": line, "icase": true, "minus": false },
                "given": { "k": "re", "src": given, "icase": true, "minus": false },
            })
        });
        check(&loaded, ops, |q, op, matching| {
            let Op::TypeKnown { line, given } = op else {
                unreachable!()
            };
            let every = q.all();
            eval_type_known_scan(q, line, given, &every, matching).unwrap()
        });
    }

    #[test]
    fn finds_colours_and_stats() {
        let none = f64::NAN;
        // Each printing's face colours, identity, mana made and mana values.
        let rows: [(&[f64], i32, i32, &[f64]); 8] = [
            (&[0.0], 0, 32, &[0.0]),
            (&[8.0], 8, 8, &[1.0]),
            (&[8.0, 2.0], 10, 10, &[2.0, 4.0]),
            (&[24.0], 24, 24, &[3.0]),
            (&[1.0, 16.0, 31.0], 31, 63, &[0.5, 3.0]),
            (&[none], -1, -1, &[none]),
            (&[], 4, 0, &[]),
            (&[12.0], 12, 40, &[-0.0, 6.0, 7.0]),
        ];
        let (mut card, stock) = blank_sections(rows.len());
        let mut tuples = Interner::<u64>::default();
        let mut tuple = |numbers: &[f64]| {
            let numbers: Vec<u64> = numbers.iter().map(|v| v.to_bits()).collect();
            tuples.intern(&numbers) as i32
        };
        for (i, &(faces, identity, mana, values)) in rows.iter().enumerate() {
            card.p_face_colors[i] = tuple(faces);
            card.p_color_identity[i] = identity;
            card.p_produced_mana[i] = mana;
            card.p_f_mv[i] = tuple(values);
        }
        let (numbers, off) = tuples.into_parts();
        card.ntup_items = numbers.into_iter().map(f64::from_bits).collect();
        card.ntup_off = off;
        let (_dir, loaded) = open(card, stock);

        let allows: [fn(usize) -> bool; 11] = [
            |_| false,
            |v| v == 0,
            |v| v == 8,
            |v| v & 8 == 8,
            |v| v & !8 == 0,
            |v| v & !10 == 0,
            |v| (v & 31).count_ones() >= 2,
            |v| v != 8,
            |v| v == 32,
            |v| v & 40 != 0,
            |_| true,
        ];
        for allows in allows {
            let table: String = (0..256)
                .map(|v| if allows(v) { '1' } else { '0' })
                .collect();
            let ops = ["colourFaces", "colourId", "produced"]
                .map(|op| json!({ "op": op, "table": table }));
            check(&loaded, ops, |q, op, matching| {
                let Op::Colours(index, _) = op else {
                    unreachable!()
                };
                let c = q.c;
                let one = |v: i32| if v < 0 { NUL } else { tri(allows(v as usize)) };
                scan(q, matching, |i| match index {
                    CardIndex::Identity => one(c.p_color_identity[i]),
                    CardIndex::Mana => one(c.p_produced_mana[i]),
                    _ => tri(rows[i].0.iter().any(|&v| !v.is_nan() && allows(v as usize))),
                })
            });
        }

        let numbers = [
            "-Infinity",
            "-1",
            "0",
            "0.5",
            "2.5",
            "3",
            "3.00000000000000001",
            "7",
            "Infinity",
            "NaN",
        ];
        for number in numbers {
            let value: f64 = number.parse().unwrap();
            let ops = ["=", "!=", "<", "<=", ">", ">="]
                .map(|cmp| json!({ "op": "side", "side": "mv", "cmp": cmp, "n": number }));
            check(&loaded, ops, |q, op, matching| {
                let Op::Side { by, .. } = op else {
                    unreachable!()
                };
                // Just over 3, which a double can't tell from 3.
                let over = f64::from(u8::from(number.len() > 9 && value == 3.0)) / 4.0;
                let holds =
                    |&v: &f64| !v.is_nan() && !value.is_nan() && by.cmp.test(v, value + over);
                scan(q, matching, |i| tri(rows[i].3.iter().any(holds)))
            });
        }
        let ops = [(0, false), (1, false), (0, true), (1, true)]
            .map(|(rest, neg)| json!({ "op": "mvParity", "rem": rest, "neg": neg }));
        check(&loaded, ops, |q, op, matching| {
            let &Op::MvParity { odd, neg } = op else {
                unreachable!()
            };
            let rest = f64::from(u8::from(odd));
            let holds = |v: &f64| !v.is_nan() && (v % 2.0 == rest) != neg;
            scan(q, matching, |i| tri(rows[i].3.iter().any(holds)))
        });
    }

    #[test]
    fn finds_names() {
        let mut rows = vec![
            (Some("lightning bolt"), F, None),
            (Some("bolt bend"), F, None),
            (Some("bola colt"), F, None),
            (Some("aaa"), F, None),
            (Some("aaaa"), F, None),
            (Some("goblin guide"), T, Some("bolt of doom")),
            (Some("godzilla king"), T, Some("godzilla king")),
            (Some("hidden flavor"), F, Some("bolt hidden")),
            (Some("unsure"), NUL, Some("bolt maybe")),
            (Some("unsure"), NUL, None),
            (Some("a flavor name with no text"), T, None),
            (None, T, Some("bolt only flavor")),
            (None, NUL, Some("bolt unsure of both")),
            (None, F, None),
            (Some("12345"), F, None),
        ];
        rows.resize(1100, (Some("grizzly bears"), F, None));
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

        for name in [
            "a", "b", "z", "1", "bo", "bol", "bolt", "aaa", "aaaa", "godzilla", "missing",
        ] {
            let ops = [false, true].map(|trigram| {
                json!({
                    "op": "namePlain",
                    "folded": name,
                    "matched": name,
                    "more": false,
                    "trigram": trigram,
                })
            });
            check(&loaded, ops, |q, op, matching| {
                let &Op::NamePlain { trigram, .. } = op else {
                    unreachable!()
                };
                let (name, every) = (name.as_bytes(), q.all());
                name_plain_scan(q, name, name, trigram, false, &every, matching).unwrap()
            });
        }
    }

    #[test]
    fn finds_parts_of_oracle_words() {
        let mut rows = vec![
            Some(vec!["Draw a card."]),
            Some(vec!["Whenever a player draws a card, you gain 1 life."]),
            Some(vec!["Target player puts the drawn card on top."]),
            Some(vec!["You may withdraw from combat."]),
            Some(vec!["{T}: Add {G}.", "Transform: Flying, trample."]),
            Some(vec![
                "Target creature gets \u{2212}1/\u{2212}1 until end of turn.",
            ]),
            Some(vec!["\u{212a}night with \u{17f}torm."]),
            Some(vec!["aaa aaaa abcd"]),
            Some(vec!["dr aw"]),
            Some(vec![""]),
            Some(vec![]),
            None,
        ];
        rows.resize(300, Some(vec!["Draw two cards, then discard a card."]));
        let (mut card, stock) = blank_sections(rows.len());
        let (mut strings, mut tuples) = (Strings::default(), Interner::default());
        for (i, faces) in rows.iter().enumerate() {
            if let Some(faces) = faces {
                let ids: Vec<i32> = faces.iter().map(|face| strings.intern(face)).collect();
                card.p_f_oracle[i] = tuples.intern(&ids) as i32;
            }
        }
        let new_id = put_strings(&mut card, strings);
        (card.tup_items, card.tup_off) = tuples.into_parts();
        remap(&mut card.tup_items, &new_id);
        let (_dir, loaded) = open(card, stock);

        let ops = [
            "draw", "DRAW", "dra", "dr", "d", "1", "knight", "storm", "k", "s", "flying", "aaa",
            "aaaa", "missing", "draw a", "-1/-1", "",
        ]
        .into_iter()
        .flat_map(|part| {
            [false, true].map(|minus| {
                let m = json!({ "k": "ilike", "s": part, "minus": minus });
                json!({ "op": "faces", "col": "fOracle", "m": m })
            })
        });
        check(&loaded, ops, |q, op, matching| {
            let Op::Faces { col, at, m } = op else {
                unreachable!()
            };
            let every = ones_below(q.n);
            eval_faces_scan(q, col, *at, m, &every, matching).unwrap()
        });
    }
}
