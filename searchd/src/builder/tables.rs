use std::collections::HashSet;

use postgres::Transaction;

use super::ROW_BATCH;
use super::printings::Printings;
use super::queue::TagRow;
use crate::db::{self, Uuid};
use crate::plan::Plan;
use crate::{Result, bail};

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

/// Reads each card name into the `name.*` sections.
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
                card name face folded spaced prior name_matched face_place name_rank name_length
                face_length front
            }
            let key: Uuid = db::get(row, card)?;
            let Some(&card) = printings.card_index.get(&key) else {
                bail!("card_name's card {key} has no printing");
            };
            let strings = &mut printings.strings;
            c.name_card.push(card);
            c.name_name.push(strings.intern(db::get(row, name)?));
            c.name_face.push(strings.intern(db::get(row, face)?));
            c.name_folded.push(strings.intern(db::get(row, folded)?));
            c.name_spaced.push(strings.intern(db::get(row, spaced)?));
            c.name_name_matched
                .push(strings.opt(db::get(row, name_matched)?));
            c.name_prior
                .push(db::get::<Option<i32>>(row, prior)?.unwrap_or(-1));
            c.name_face_place
                .push(db::get::<Option<i32>>(row, face_place)?.unwrap_or(-1));
            c.name_name_rank
                .push(db::get::<i64>(row, name_rank)? as u32);
            c.name_name_length.push(db::get(row, name_length)?);
            c.name_face_length.push(db::get(row, face_length)?);
            c.name_front.push(u8::from(db::get::<bool>(row, front)?));
            Ok(())
        },
    )?;
    Ok(())
}
