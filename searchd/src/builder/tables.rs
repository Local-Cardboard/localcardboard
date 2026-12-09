use std::collections::HashSet;

use postgres::Transaction;

use super::ROW_BATCH;
use super::printings::Printings;
use super::queue::TagRow;
use crate::db::{self, Uuid};
use crate::layout::CardSections;
use crate::plan::Plan;
use crate::suggest::index::{self, NAME_KEY_BITS, WORD_KEY_BITS};
use crate::{Error, Result, bail};

pub struct Tags {
    pub ids: Vec<[u8; 16]>,
    pub names: Vec<(i32, u32)>,
    pub child_off: Vec<u32>,
    pub child_items: Vec<u32>,
    pub card_off: Vec<u32>,
    pub card_items: Vec<u32>,
    pub illus_off: Vec<u32>,
    pub illus_items: Vec<u32>,
}

pub fn csr(groups: usize, mut pairs: Vec<(u32, u32)>) -> (Vec<u32>, Vec<u32>) {
    pairs.sort_unstable();
    pairs.dedup();
    let mut off = vec![0u32; groups + 1];
    for &(group, _) in &pairs {
        off[group as usize + 1] += 1;
    }
    for g in 0..groups {
        off[g + 1] += off[g];
    }
    (off, pairs.into_iter().map(|(_, item)| item).collect())
}

pub fn tag_tables(
    transaction: &mut Transaction<'_>,
    plan: &Plan,
    printings: &mut Printings,
    rows: &[TagRow],
) -> Result<Tags> {
    let ids: Vec<[u8; 16]> = rows.iter().map(|t| t.id.0).collect();
    if ids.windows(2).any(|w| w[0] >= w[1]) {
        bail!("tags aren't in ID order");
    }
    let find = |id: &Uuid| ids.binary_search(&id.0).ok().map(|t| t as u32);
    let mut child_off = vec![0u32];
    let mut child_items = Vec::new();
    let mut names = Vec::new();
    for (t, row) in rows.iter().enumerate() {
        child_items.extend(row.children.iter().filter_map(&find));
        child_off.push(child_items.len() as u32);
        let mut seen = HashSet::new();
        for name in row.names.iter().flatten() {
            if seen.insert(name) {
                names.push((
                    printings.strings.intern(&format!("{}|{name}", row.kind)),
                    t as u32,
                ));
            }
        }
    }
    let mut cards = Vec::new();
    let mut pictures = Vec::new();
    let mut at = None;
    db::stream(
        transaction,
        "tagging_cur",
        &plan.queries.taggings,
        ROW_BATCH,
        |row| {
            db::named_columns! { at in row => tag oracle illustration }
            let Some(t) = find(&db::get(row, tag)?) else {
                return Ok(());
            };
            if let Some(card) =
                db::get::<Option<Uuid>>(row, oracle)?.and_then(|o| printings.card_index.get(&o))
            {
                cards.push((t, *card));
            }
            let illustration = db::get::<Option<Uuid>>(row, illustration)?;
            if let Some(number) = illustration.and_then(|i| printings.illustrations.get(&i)) {
                pictures.push((t, *number));
            }
            Ok(())
        },
    )?;
    let (card_off, card_items) = csr(rows.len(), cards);
    let (illus_off, illus_items) = csr(rows.len(), pictures);
    Ok(Tags {
        ids,
        names,
        child_off,
        child_items,
        card_off,
        card_items,
        illus_off,
        illus_items,
    })
}

/// A number from the card name index in a narrower type, or an error naming it.
fn narrow<T: TryFrom<i64>>(what: &str, value: impl Into<i64>) -> Result<T> {
    let value = value.into();
    T::try_from(value).map_err(|_| {
        Error(format!(
            "card name index {what} {value} doesn't fit in {}",
            std::any::type_name::<T>()
        ))
    })
}

/// Reads each row of the card name index into the `name.*` sections, and each name's
/// stripped text and acronyms into `sug.*`.
pub fn card_names(
    transaction: &mut Transaction<'_>,
    plan: &Plan,
    printings: &mut Printings,
) -> Result<()> {
    let c = &mut printings.sections;
    let mut at = None;
    db::stream(
        transaction,
        "name_cur",
        &plan.queries.card_names,
        ROW_BATCH,
        |row| {
            db::named_columns! { at in row =>
                row_id card name face folded spaced name_matched prior named_rank row_kind
                face_place face_length is_front sets game_changer word_count the_stripped acronyms
            }
            let r = c.name_card.len();
            if db::get::<i32>(row, row_id)? as i64 != r as i64 {
                bail!("card_name_index rows aren't numbered from 0 in order at row {r}");
            }
            let key: Uuid = db::get(row, card)?;
            let Some(&card) = printings.card_index.get(&key) else {
                bail!("card_name_index's card {key} has no printing");
            };
            let strings = &mut printings.strings;
            let rank: u16 = narrow("named_rank", db::get::<i32>(row, named_rank)?)?;
            c.name_card.push(card);
            c.name_name.push(strings.intern(db::get(row, name)?));
            c.name_face.push(strings.intern(db::get(row, face)?));
            c.name_folded.push(strings.intern(db::get(row, folded)?));
            c.name_spaced.push(strings.intern(db::get(row, spaced)?));
            c.name_name_matched
                .push(strings.intern(db::get(row, name_matched)?));
            c.name_prior
                .push(db::get::<Option<i32>>(row, prior)?.unwrap_or(-1));
            c.name_face_place
                .push(db::get::<Option<i32>>(row, face_place)?.unwrap_or(-1));
            c.name_face_length.push(db::get(row, face_length)?);
            c.name_front.push(u8::from(db::get::<bool>(row, is_front)?));
            c.name_kind
                .push(narrow("row_kind", db::get::<i32>(row, row_kind)?)?);
            c.name_sets
                .push(narrow("sets", db::get::<i32>(row, sets)?)?);
            c.name_game_changer
                .push(u8::from(db::get::<bool>(row, game_changer)?));
            c.name_word_count
                .push(narrow("word_count", db::get::<i32>(row, word_count)?)?);
            c.name_rank.push(rank);
            if let Some(text) = db::get::<Option<&str>>(row, the_stripped)? {
                c.sug_stripped_text.push(strings.intern(text));
                c.sug_stripped_rank.push(rank);
            }
            let acronyms: Vec<&str> = db::get(row, acronyms)?;
            for (k, &acronym) in acronyms.iter().enumerate() {
                if acronyms[..k].contains(&acronym) {
                    continue;
                }
                c.sug_acronym_text.push(strings.intern(acronym));
                c.sug_acronym_rank.push(rank);
                c.sug_acronym_spoken.push(u8::from(k > 0));
            }
            Ok(())
        },
    )?;
    let names = c.name_rank.len();
    let mut by_rank = vec![u16::MAX; names];
    for (r, &rank) in c.name_rank.iter().enumerate() {
        match by_rank.get_mut(rank as usize) {
            Some(slot) if *slot == u16::MAX => *slot = narrow("row", r as i64)?,
            _ => bail!("card_name_index named_rank {rank} isn't one place of 0 to {names}"),
        }
    }
    c.name_by_rank = by_rank;
    Ok(())
}

/// The places of the rows a list of row ids names, checked to be best first.
fn places(c: &CardSections, what: &str, rows: &[i32]) -> Result<Vec<u16>> {
    let ranks = rows
        .iter()
        .map(|&row| match c.name_rank.get(row as usize) {
            Some(&rank) if row >= 0 => Ok(rank),
            _ => bail!("{what} names row {row}, which the card name index lacks"),
        })
        .collect::<Result<Vec<u16>>>()?;
    if ranks.windows(2).any(|w| w[0] >= w[1]) {
        bail!("{what} rows aren't in popularity order");
    }
    Ok(ranks)
}

/// Reads the name words and the hashed word and name keys into the `sug.*` sections.
/// Runs after card_names, as keys name rows by their place.
pub fn name_keys(
    transaction: &mut Transaction<'_>,
    plan: &Plan,
    printings: &mut Printings,
) -> Result<()> {
    let c = &mut printings.sections;
    let mut at = None;
    c.sug_word_off = vec![0];
    db::stream(
        transaction,
        "word_cur",
        &plan.queries.name_words,
        ROW_BATCH,
        |row| {
            db::named_columns! { at in row =>
                word_id word first_count first_min_prior row_ids rarity
            }
            let w = c.sug_word.len();
            if db::get::<i32>(row, word_id)? as i64 != w as i64 {
                bail!("card_name_vocab words aren't numbered from 0 in order at word {w}");
            }
            c.sug_word
                .push(printings.strings.intern(db::get(row, word)?));
            c.sug_word_rarity
                .push(narrow("rarity", db::get::<i64>(row, rarity)?)?);
            c.sug_word_first_count
                .push(narrow("first_count", db::get::<i32>(row, first_count)?)?);
            c.sug_word_first_min_prior.push(narrow(
                "first_min_prior",
                db::get::<i32>(row, first_min_prior)?,
            )?);
            let ranks = places(c, "card_name_vocab", &db::get::<Vec<i32>>(row, row_ids)?)?;
            c.sug_word_ranks.extend_from_slice(&ranks);
            c.sug_word_off
                .push(narrow("posting", c.sug_word_ranks.len() as i64)?);
            Ok(())
        },
    )?;
    let words = c.sug_word.len();
    let mut word_items = Vec::new();
    let mut at = None;
    db::stream(
        transaction,
        "word_key_cur",
        &plan.queries.name_word_keys,
        ROW_BATCH,
        |row| {
            db::named_columns! { at in row => k word_ids }
            let key = db::get::<i64>(row, k)? as u64;
            let Some((bucket, fragment)) = index::slot(&WORD_KEY_BITS, key) else {
                bail!("card_name_vkey key {key} isn't a word key");
            };
            for id in db::get::<Vec<i32>>(row, word_ids)? {
                if id < 0 || id as usize >= words {
                    bail!("card_name_vkey key {key} names word {id} of {words}");
                }
                word_items.push((bucket as u32, index::item(fragment, narrow("word_id", id)?)));
            }
            Ok(())
        },
    )?;
    (c.sug_word_key_off, c.sug_word_key_items) = csr(index::buckets(&WORD_KEY_BITS), word_items);
    let mut name_items = Vec::new();
    let mut at = None;
    c.sug_run_off = vec![0];
    db::stream(
        transaction,
        "name_key_cur",
        &plan.queries.name_keys,
        ROW_BATCH,
        |row| {
            db::named_columns! { at in row => k row_ids }
            let key = db::get::<i64>(row, k)? as u64;
            let ranks = places(c, "card_name_mwkey", &db::get::<Vec<i32>>(row, row_ids)?)?;
            if key >> index::HASH_BITS == u64::from(index::RUN_KIND) {
                c.sug_run_keys.push(key);
                c.sug_run_ranks.extend_from_slice(&ranks);
                c.sug_run_off
                    .push(narrow("posting", c.sug_run_ranks.len() as i64)?);
                return Ok(());
            }
            let Some((bucket, fragment)) = index::slot(&NAME_KEY_BITS, key) else {
                bail!("card_name_mwkey key {key} isn't a name key");
            };
            for rank in ranks {
                name_items.push((bucket as u32, index::item(fragment, rank)));
            }
            Ok(())
        },
    )?;
    (c.sug_name_key_off, c.sug_name_key_items) = csr(index::buckets(&NAME_KEY_BITS), name_items);
    Ok(())
}
