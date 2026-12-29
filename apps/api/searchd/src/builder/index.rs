//! Works out which printings hold each of the terms searches look up, once printings are
//! in name order.

use std::collections::{BTreeMap, HashMap};

use crate::intern::pool;
use crate::layout::{COLOUR_MASKS, CardIndex, CardSections, TRI_FALSE, TRI_NULL, TRI_TRUE};
use crate::postings::{Builder, LISTED, push_once};
use crate::query::name_index::{character, plain_tri};
use crate::query::{get, set};
use crate::regex_engine::{is_space, lower};
use crate::{Result, bail, trigram};

pub(crate) type PostingsPart = (Vec<u32>, Vec<u32>, Vec<u64>, Vec<u32>, Vec<u32>);

pub(crate) struct TypesPart {
    pub postings: PostingsPart,
    pub types_off: Vec<u32>,
    pub types_bytes: Vec<u8>,
}

pub(crate) struct StatsPart {
    pub postings: PostingsPart,
    pub stats_off: Vec<u32>,
    pub stats_values: Vec<f64>,
}

pub(crate) struct NamesPart {
    pub postings: PostingsPart,
    pub flavors_off: Vec<u32>,
    pub flavors_bytes: Vec<u8>,
    pub names_off: Vec<u32>,
    pub names_bytes: Vec<u8>,
    pub ids: Vec<u32>,
    pub trigrams: trigram::Index,
}

pub(crate) struct OraclePart {
    pub postings: PostingsPart,
    pub trigrams: trigram::Index,
    pub oracle_off: Vec<u32>,
    pub oracle_bytes: Vec<u8>,
}

pub fn fill(c: &mut CardSections) -> Result<()> {
    let types_part = build_types(c)?;
    let colours_part = build_colours(c)?;
    let stats_part = build_stats(c)?;
    let names_part = build_names(c)?;
    let oracle_part = build_oracle(c)?;
    apply_parts(
        c,
        types_part,
        colours_part,
        stats_part,
        names_part,
        oracle_part,
    )
}

pub(crate) fn apply_parts(
    c: &mut CardSections,
    types_part: TypesPart,
    colours_part: PostingsPart,
    stats_part: StatsPart,
    names_part: NamesPart,
    oracle_part: OraclePart,
) -> Result<()> {
    (
        c.terms_first,
        c.terms_place,
        c.terms_bits,
        c.terms_off,
        c.terms_items,
    ) = merge_postings(
        c.p_sid.len(),
        [
            types_part.postings,
            colours_part,
            stats_part.postings,
            names_part.postings,
            oracle_part.postings,
        ],
    )?;
    (c.types_off, c.types_bytes) = (types_part.types_off, types_part.types_bytes);
    (c.stats_off, c.stats_values) = (stats_part.stats_off, stats_part.stats_values);
    (c.flavors_off, c.flavors_bytes) = (names_part.flavors_off, names_part.flavors_bytes);
    (c.names_off, c.names_bytes) = (names_part.names_off, names_part.names_bytes);
    c.idx_folded_name_ids = names_part.ids;
    (
        c.idx_folded_names_keys,
        c.idx_folded_names_off,
        c.idx_folded_names_items,
    ) = (
        names_part.trigrams.keys,
        names_part.trigrams.off,
        names_part.trigrams.items,
    );
    (
        c.oracle_trigram_keys,
        c.oracle_trigram_off,
        c.oracle_trigram_items,
    ) = (
        oracle_part.trigrams.keys,
        oracle_part.trigrams.off,
        oracle_part.trigrams.items,
    );
    (c.oracle_off, c.oracle_bytes) = (oracle_part.oracle_off, oracle_part.oracle_bytes);
    Ok(())
}

fn merge_postings(n: usize, parts: [PostingsPart; 5]) -> Result<PostingsPart> {
    let words = n.div_ceil(64);
    let total_indexes: usize = parts.iter().map(|p| p.0.len() - 1).sum();
    let total_terms: usize = parts.iter().map(|p| p.1.len()).sum();
    let total_bits: usize = parts.iter().map(|p| p.2.len()).sum();
    let total_items: usize = parts.iter().map(|p| p.4.len()).sum();
    if u32::try_from(total_items).is_err() {
        bail!("{total_items} posting items don't fit in 32 bits");
    }
    let mut first = Vec::with_capacity(total_indexes + 1);
    let mut place = Vec::with_capacity(total_terms);
    let mut bits = Vec::with_capacity(total_bits);
    let mut off = Vec::with_capacity(total_terms + 1);
    off.push(0);
    let mut items = Vec::with_capacity(total_items);
    let mut term_base = 0u32;
    let mut bitset_base = 0u32;
    let mut item_base = 0u32;
    for (p_first, p_place, p_bits, p_off, p_items) in parts {
        for &f in &p_first[..p_first.len() - 1] {
            first.push(term_base + f);
        }
        for pl in p_place {
            place.push(if pl == LISTED {
                LISTED
            } else {
                bitset_base + pl
            });
        }
        bits.extend_from_slice(&p_bits);
        for &o in &p_off[1..] {
            off.push(item_base + o);
        }
        items.extend_from_slice(&p_items);
        term_base = place.len() as u32;
        if let Some(bitsets) = p_bits.len().checked_div(words) {
            bitset_base += bitsets as u32;
        }
        item_base = items.len() as u32;
    }
    first.push(term_base);
    Ok((first, place, bits, off, items))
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

/// The words of a printing's type line, and of the types a face's text says it also has.
pub(crate) fn build_types(c: &CardSections) -> Result<TypesPart> {
    let mut words: BTreeMap<String, Vec<u32>> = BTreeMap::new();
    let mut unknown = Vec::new();
    let mut lowered = String::new();
    for i in 0..c.p_sid.len() {
        let (line, faces) = (c.p_type_line[i], c.p_f_tilde[i]);
        if line < 0 || faces < 0 {
            unknown.push(i as u32);
        }
        let mut add = |word: &str| {
            if !word.is_empty() && word.is_ascii() {
                if let Some(rows) = words.get_mut(word) {
                    push_once(rows, i);
                } else {
                    words.insert(word.to_owned(), vec![i as u32]);
                }
            }
        };
        if line >= 0 {
            lowered.clear();
            lowered.push_str(text(c, line));
            lowered.make_ascii_lowercase();
            lowered.split(is_space).for_each(&mut add);
        }
        if get(&c.bits_also_a, i) {
            for face in texts(c, faces) {
                lowered.clear();
                lowered.push_str(text(c, face));
                lowered.make_ascii_lowercase();
                for line in lowered.split('\n') {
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
    let mut terms = Builder::new(c.p_sid.len());
    terms.start(0);
    terms.add(&unknown);
    words.values().for_each(|rows| terms.add(rows));
    let (types_off, types_bytes) = pool(words.into_keys());
    Ok(TypesPart {
        postings: terms.finish()?,
        types_off,
        types_bytes,
    })
}

/// Adds an index of colours: the printings `values` gives None, those with each value
/// below `below`, and those with a value in each of `masks`.
fn by_value<V: Iterator<Item = usize>>(
    terms: &mut Builder,
    local_index: usize,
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
    terms.start(local_index);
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

pub(crate) fn build_colours(c: &CardSections) -> Result<PostingsPart> {
    let mut terms = Builder::new(c.p_sid.len());
    let faces = (c.p_face_colors.iter()).map(|&t| Some(numbers(c, t).map(|v| v as usize)));
    by_value(
        &mut terms,
        0,
        CardIndex::FaceColours,
        faces,
        32,
        &COLOUR_MASKS,
    )?;
    let one = |&value: &i32| usize::try_from(value).ok().map(std::iter::once);
    let identity = c.p_color_identity.iter().map(one);
    by_value(
        &mut terms,
        1,
        CardIndex::Identity,
        identity,
        32,
        &COLOUR_MASKS,
    )?;
    let mana = c.p_produced_mana.iter().map(one);
    by_value(&mut terms, 2, CardIndex::Mana, mana, 64, &[])?;
    terms.finish()
}

pub(crate) fn build_stats(c: &CardSections) -> Result<StatsPart> {
    let mut terms = Builder::new(c.p_sid.len());
    let words = c.p_sid.len().div_ceil(64);
    let (mut off, mut values) = (vec![0], Vec::new());
    terms.start(0);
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

    terms.start(1);
    for (rest, is) in [(0.0, true), (1.0, true), (0.0, false), (1.0, false)] {
        let holds = |&&tuple: &&i32| numbers(c, tuple).any(|v| (v % 2.0 == rest) == is);
        let rows = c.p_f_mv.iter().enumerate().filter(|(_, t)| holds(t));
        terms.add(&rows.map(|(i, _)| i as u32).collect::<Vec<_>>());
    }
    Ok(StatsPart {
        postings: terms.finish()?,
        stats_off: off,
        stats_values: values,
    })
}

fn nul_pool<'a>(texts: impl IntoIterator<Item = &'a [u8]>) -> (Vec<u32>, Vec<u8>) {
    let mut off = vec![0];
    let mut bytes = Vec::new();
    for item in texts {
        bytes.extend_from_slice(item);
        bytes.push(0);
        off.push(bytes.len() as u32);
    }
    (off, bytes)
}

pub(crate) fn build_names(c: &CardSections) -> Result<NamesPart> {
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
    let mut terms = Builder::new(c.p_sid.len());
    terms.start(0);
    characters.iter().for_each(|rows| terms.add(rows));
    terms.start(1);
    others.iter().for_each(|rows| terms.add(rows));
    terms.start(2);
    names.iter().for_each(|rows| terms.add(rows));
    terms.start(3);
    flavors.values().flatten().for_each(|rows| terms.add(rows));
    let (flavors_off, flavors_bytes) =
        nul_pool(flavors.into_keys().map(|id| text(c, id).as_bytes()));
    let (names_off, names_bytes) = nul_pool(ids.iter().map(|&id| text(c, id as i32).as_bytes()));
    let trigrams = trigram::index(ids.iter().map(|&id| text(c, id as i32).as_bytes()))?;
    Ok(NamesPart {
        postings: terms.finish()?,
        flavors_off,
        flavors_bytes,
        names_off,
        names_bytes,
        ids,
        trigrams,
    })
}

/// The runs of ASCII letters and digits in oracle text, in lowercase.
pub(crate) fn build_oracle(c: &CardSections) -> Result<OraclePart> {
    let mut words: HashMap<String, usize> = HashMap::new();
    let mut rows: Vec<Vec<u32>> = Vec::new();
    let str_count = c.str_off.len().saturating_sub(1);
    // Flat cache of deduplicated word IDs per unique face string ID (avoids hashing per printing).
    let mut face_cache: Vec<Option<(u32, u32)>> = vec![None; str_count];
    let mut face_words: Vec<u32> = Vec::new();
    let mut lowered = String::new();
    let mut scratch: Vec<u32> = Vec::new();
    for (i, &faces) in c.p_f_oracle.iter().enumerate() {
        for face in texts(c, faces) {
            let range = match face_cache[face as usize] {
                Some(range) => range,
                None => {
                    lowered.clear();
                    lowered.extend(text(c, face).chars().map(lower));
                    scratch.clear();
                    for word in lowered
                        .split(|c: char| !c.is_ascii_alphanumeric())
                        .filter(|word| !word.is_empty())
                    {
                        let id = if let Some(&id) = words.get(word) {
                            id
                        } else {
                            let next = words.len();
                            words.insert(word.to_owned(), next);
                            next
                        };
                        scratch.push(id as u32);
                    }
                    scratch.sort_unstable();
                    scratch.dedup();
                    let start = face_words.len() as u32;
                    face_words.extend_from_slice(&scratch);
                    let end = face_words.len() as u32;
                    face_cache[face as usize] = Some((start, end));
                    (start, end)
                }
            };
            rows.resize(words.len(), Vec::new());
            for &word in &face_words[range.0 as usize..range.1 as usize] {
                push_once(&mut rows[word as usize], i);
            }
        }
    }
    let mut words: Vec<(String, usize)> = words.into_iter().collect();
    // Every word holds only ASCII letters and digits (bytes >= '0' > '\0'), so ordering
    // without a trailing NUL matches ordering with one.
    words.sort_unstable();
    let mut terms = Builder::new(c.p_sid.len());
    terms.start(0);
    let mut pairs = Vec::new();
    for (k, (word, at)) in words.iter().enumerate() {
        terms.add(&rows[*at]);
        let letters = word.as_bytes();
        pairs.extend(letters.windows(3).map(|run| (trigram::key(run), k as u32)));
    }
    pairs.sort_unstable();
    pairs.dedup();
    let trigrams = trigram::group(&pairs);
    let (oracle_off, oracle_bytes) = nul_pool(words.iter().map(|(word, _)| word.as_bytes()));
    Ok(OraclePart {
        postings: terms.finish()?,
        trigrams,
        oracle_off,
        oracle_bytes,
    })
}

#[cfg(test)]
mod exhaustive;

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::exhaustive::{found, same};
    use super::*;
    use crate::intern::{Interner, Strings, remap};
    use crate::query::eval::eval_type_known_scan;
    use crate::query::ops::Op;
    use crate::query::tri;
    use crate::testing::{blank_sections, open, put_strings, type_op};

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
        .map(type_op);
        same(&loaded, ops, |q, op, every, matching| {
            let Op::TypeKnown { line, given } = op else {
                unreachable!()
            };
            eval_type_known_scan(q, line, given, every, matching).unwrap()
        });
    }

    #[test]
    fn finds_odd_and_even_mana_values() {
        // The mana values of each printing's faces.
        let rows: [&[f64]; 8] = [
            &[0.0],
            &[1.0],
            &[2.0, 4.0],
            &[3.0],
            &[0.5, 3.0],
            &[f64::NAN],
            &[],
            &[-0.0, 6.0, 7.0],
        ];
        let (mut card, stock) = blank_sections(rows.len());
        let mut tuples = Interner::<u64>::default();
        for (i, values) in rows.iter().enumerate() {
            let values: Vec<u64> = values.iter().map(|v| v.to_bits()).collect();
            card.p_f_mv[i] = tuples.intern(&values) as i32;
        }
        let (numbers, off) = tuples.into_parts();
        card.ntup_items = numbers.into_iter().map(f64::from_bits).collect();
        card.ntup_off = off;
        let (_dir, loaded) = open(card, stock);

        let ops = [(0, false), (1, false), (0, true), (1, true)]
            .map(|(rest, neg)| json!({ "op": "mvParity", "rem": rest, "neg": neg }));
        same(&loaded, ops, |q, op, _, matching| {
            let &Op::MvParity { odd, neg } = op else {
                unreachable!()
            };
            let rest = f64::from(u8::from(odd));
            let holds = |v: &f64| !v.is_nan() && (v % 2.0 == rest) != neg;
            found(q, matching, |i| tri(rows[i].iter().any(holds)))
        });
    }
}
