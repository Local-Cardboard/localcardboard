//! Tag tables and card_name, read on the main connection once the printings are in.

use std::collections::HashSet;

use postgres::Transaction;

use super::ROW_BATCH;
use super::printings::Printings;
use super::queue::TagRow;
use crate::db::{self, Uuid};
use crate::plan::Plan;
use crate::{Result, bail};

/// Tag tables, with name keys interned as strings (remapped with the rest later).
pub struct Tags {
    pub ids: Vec<[u8; 16]>,
    /// (string id of "kind|name", tag)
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
    // Children keep their listed order, as the walk down the tags reads them.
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
            let [tag, oracle, illustration] =
                *at.get_or_insert(db::columns(row, ["tag", "oracle", "illustration"])?);
            let Some(t) = find(&db::get(row, tag)?) else {
                return Ok(());
            };
            if let Some(card) =
                db::get::<Option<Uuid>>(row, oracle)?.and_then(|o| printings.card_index.get(&o))
            {
                cards.push((t, *card));
            }
            // An illustration no printing shows can't match one, so it is left out.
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

/// card_name rows, strings interned (remapped with the rest later).
#[derive(Default)]
pub struct Names {
    pub card: Vec<u32>,
    pub name: Vec<i32>,
    pub face: Vec<i32>,
    pub folded: Vec<i32>,
    pub spaced: Vec<i32>,
    pub name_matched: Vec<i32>,
    pub prior: Vec<i32>,
    pub face_place: Vec<i32>,
    pub name_rank: Vec<u32>,
    pub name_length: Vec<i32>,
    pub face_length: Vec<i32>,
    pub front: Vec<u8>,
}

pub fn card_names(
    transaction: &mut Transaction<'_>,
    plan: &Plan,
    printings: &mut Printings,
) -> Result<Names> {
    let mut names = Names::default();
    let mut at = None;
    db::stream(
        transaction,
        "name_cur",
        &plan.queries.card_names,
        ROW_BATCH,
        |row| {
            let [
                card,
                name,
                face,
                folded,
                spaced,
                prior,
                matched,
                place,
                rank,
                name_len,
                face_len,
                front,
            ] = *at.get_or_insert(db::columns(
                row,
                [
                    "card",
                    "name",
                    "face",
                    "folded",
                    "spaced",
                    "prior",
                    "name_matched",
                    "face_place",
                    "name_rank",
                    "name_length",
                    "face_length",
                    "front",
                ],
            )?);
            let key: Uuid = db::get(row, card)?;
            let Some(&card) = printings.card_index.get(&key) else {
                bail!("card_name's card {key} has no printing");
            };
            let strings = &mut printings.strings;
            names.card.push(card);
            names.name.push(strings.intern(db::get(row, name)?));
            names.face.push(strings.intern(db::get(row, face)?));
            names.folded.push(strings.intern(db::get(row, folded)?));
            names.spaced.push(strings.intern(db::get(row, spaced)?));
            names.name_matched.push(strings.opt(db::get(row, matched)?));
            names
                .prior
                .push(db::get::<Option<i32>>(row, prior)?.unwrap_or(-1));
            names
                .face_place
                .push(db::get::<Option<i32>>(row, place)?.unwrap_or(-1));
            names.name_rank.push(db::get::<i64>(row, rank)? as u32);
            names.name_length.push(db::get(row, name_len)?);
            names.face_length.push(db::get(row, face_len)?);
            names.front.push(u8::from(db::get::<bool>(row, front)?));
            Ok(())
        },
    )?;
    Ok(names)
}
