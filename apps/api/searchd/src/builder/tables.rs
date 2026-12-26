use std::collections::{HashMap, HashSet};
use std::error::Error as StdError;
use std::fmt::Write as _;

use postgres::Transaction;
use postgres::types::{FromSql, Type};

use super::TABLE_BATCH;
use super::printings::Printings;
use super::queue::TagRow;
use crate::db::{self, Uuid};
use crate::intern::{Interner, remap};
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

pub struct RawTaggings {
    pub cards: Vec<(Uuid, Uuid)>,
    pub illus: Vec<(Uuid, Uuid)>,
}

pub struct RawCardNames {
    pub strings: Interner<u8>,
    pub card_keys: Vec<Uuid>,
    pub name_name: Vec<i32>,
    pub name_face: Vec<i32>,
    pub name_folded: Vec<i32>,
    pub name_spaced: Vec<i32>,
    pub name_name_matched: Vec<i32>,
    pub name_prior: Vec<i32>,
    pub name_face_place: Vec<i32>,
    pub name_face_length: Vec<i32>,
    pub name_front: Vec<u8>,
    pub name_kind: Vec<u8>,
    pub name_sets: Vec<u16>,
    pub name_game_changer: Vec<u8>,
    pub name_word_count: Vec<u8>,
    pub name_rank: Vec<u16>,
    pub name_by_rank: Vec<u16>,
    pub sug_stripped_text: Vec<i32>,
    pub sug_stripped_rank: Vec<u16>,
    pub sug_acronym_text: Vec<i32>,
    pub sug_acronym_rank: Vec<u16>,
    pub sug_acronym_spoken: Vec<u8>,
}

pub struct RawNameWords {
    pub word_bytes: Vec<u8>,
    pub word_off: Vec<u32>,
    pub rarity: Vec<u32>,
    pub first_count: Vec<u16>,
    pub first_min_prior: Vec<u16>,
    pub row_off: Vec<u32>,
    pub row_ids: Vec<i32>,
}

pub struct RawNameWordKeys {
    pub off: Vec<u32>,
    pub items: Vec<u32>,
    pub first_neg: Option<(i32, u64)>,
    pub max_word: Option<(i32, u64)>,
}

pub struct RawNameKeys {
    pub run_keys: Vec<u64>,
    pub run_off: Vec<u32>,
    pub run_row_ids: Vec<i32>,
    pub key_meta: Vec<(u32, u32)>,
    pub key_off: Vec<u32>,
    pub key_row_ids: Vec<i32>,
}

/// Zero-copy view of a non-null 1-D PostgreSQL `int4[]` binary wire value.
struct Int4Array<'a>(&'a [u8]);

impl<'a> Int4Array<'a> {
    fn iter(&self) -> impl Iterator<Item = i32> + 'a {
        self.0
            .as_chunks::<8>()
            .0
            .iter()
            .map(|chunk| i32::from_be_bytes(chunk[4..8].try_into().unwrap()))
    }
}

impl<'a> FromSql<'a> for Int4Array<'a> {
    fn from_sql(
        _: &Type,
        raw: &'a [u8],
    ) -> std::result::Result<Self, Box<dyn StdError + Sync + Send>> {
        if raw.len() < 12 {
            return Err("int4[] header truncated".into());
        }
        let ndim = i32::from_be_bytes(raw[0..4].try_into().unwrap());
        let has_null = i32::from_be_bytes(raw[4..8].try_into().unwrap());
        let elem_oid = u32::from_be_bytes(raw[8..12].try_into().unwrap());
        if elem_oid != Type::INT4.oid() {
            return Err(format!("unexpected int4[] element oid {elem_oid}").into());
        }
        if ndim == 0 {
            if raw.len() != 12 {
                return Err("empty int4[] has trailing bytes".into());
            }
            return Ok(Int4Array(&[]));
        }
        if ndim != 1 || has_null != 0 {
            return Err(format!("unsupported int4[] shape ndim={ndim} has_null={has_null}").into());
        }
        if raw.len() < 20 {
            return Err("int4[] dimension header truncated".into());
        }
        let len = i32::from_be_bytes(raw[12..16].try_into().unwrap());
        if len < 0 {
            return Err(format!("negative int4[] length {len}").into());
        }
        let body = &raw[20..];
        let expected = (len as usize)
            .checked_mul(8)
            .ok_or("int4[] byte length overflow")?;
        if body.len() != expected {
            return Err("int4[] body length mismatch".into());
        }
        for chunk in body.as_chunks::<8>().0 {
            if chunk[0..4] != [0, 0, 0, 4] {
                return Err("int4[] element has unexpected length or NULL".into());
            }
        }
        Ok(Int4Array(body))
    }

    fn accepts(ty: &Type) -> bool {
        *ty == Type::INT4_ARRAY
    }
}

/// Zero-copy view of a non-null 1-D PostgreSQL `text[]` binary wire value.
struct TextArray<'a> {
    body: &'a [u8],
    len: usize,
}

impl<'a> TextArray<'a> {
    fn iter(&self) -> TextArrayIter<'a> {
        TextArrayIter {
            rest: self.body,
            remaining: self.len,
        }
    }
}

struct TextArrayIter<'a> {
    rest: &'a [u8],
    remaining: usize,
}

impl<'a> Iterator for TextArrayIter<'a> {
    type Item = &'a str;

    fn next(&mut self) -> Option<Self::Item> {
        if self.remaining == 0 {
            return None;
        }
        self.remaining -= 1;
        let len = i32::from_be_bytes(self.rest[0..4].try_into().unwrap()) as usize;
        let text = std::str::from_utf8(&self.rest[4..4 + len]).unwrap();
        self.rest = &self.rest[4 + len..];
        Some(text)
    }
}

impl<'a> FromSql<'a> for TextArray<'a> {
    fn from_sql(
        _: &Type,
        raw: &'a [u8],
    ) -> std::result::Result<Self, Box<dyn StdError + Sync + Send>> {
        if raw.len() < 12 {
            return Err("text[] header truncated".into());
        }
        let ndim = i32::from_be_bytes(raw[0..4].try_into().unwrap());
        let has_null = i32::from_be_bytes(raw[4..8].try_into().unwrap());
        let elem_oid = u32::from_be_bytes(raw[8..12].try_into().unwrap());
        if elem_oid != Type::TEXT.oid() {
            return Err(format!("unexpected text[] element oid {elem_oid}").into());
        }
        if ndim == 0 {
            if raw.len() != 12 {
                return Err("empty text[] has trailing bytes".into());
            }
            return Ok(TextArray { body: &[], len: 0 });
        }
        if ndim != 1 || has_null != 0 {
            return Err(format!("unsupported text[] shape ndim={ndim} has_null={has_null}").into());
        }
        if raw.len() < 20 {
            return Err("text[] dimension header truncated".into());
        }
        let len = i32::from_be_bytes(raw[12..16].try_into().unwrap());
        if len < 0 {
            return Err(format!("negative text[] length {len}").into());
        }
        let len = len as usize;
        let body = &raw[20..];
        let mut cursor = body;
        for _ in 0..len {
            if cursor.len() < 4 {
                return Err("text[] element length truncated".into());
            }
            let item_len = i32::from_be_bytes(cursor[0..4].try_into().unwrap());
            if item_len < 0 {
                return Err("text[] contains NULL element".into());
            }
            let item_len = item_len as usize;
            let rest = &cursor[4..];
            if rest.len() < item_len {
                return Err("text[] element bytes truncated".into());
            }
            std::str::from_utf8(&rest[..item_len])?;
            cursor = &rest[item_len..];
        }
        if !cursor.is_empty() {
            return Err("text[] has trailing bytes".into());
        }
        Ok(TextArray { body, len })
    }

    fn accepts(ty: &Type) -> bool {
        *ty == Type::TEXT_ARRAY
    }
}

pub fn csr(groups: usize, pairs: Vec<(u32, u32)>) -> (Vec<u32>, Vec<u32>) {
    if pairs.is_empty() {
        return (vec![0u32; groups + 1], Vec::new());
    }
    let mut counts = vec![0u32; groups + 1];
    for &(group, _) in &pairs {
        counts[group as usize + 1] += 1;
    }
    for g in 0..groups {
        counts[g + 1] += counts[g];
    }
    let mut buckets = vec![0u32; pairs.len()];
    let mut pos = counts[..groups].to_vec();
    for (group, item) in pairs {
        let at = pos[group as usize] as usize;
        buckets[at] = item;
        pos[group as usize] += 1;
    }
    let mut off = Vec::with_capacity(groups + 1);
    off.push(0u32);
    let mut write = 0usize;
    for g in 0..groups {
        let start = counts[g] as usize;
        let end = counts[g + 1] as usize;
        if start < end {
            buckets[start..end].sort_unstable();
            let mut prev = buckets[start];
            buckets[write] = prev;
            write += 1;
            for idx in (start + 1)..end {
                let item = buckets[idx];
                if item != prev {
                    buckets[write] = item;
                    write += 1;
                    prev = item;
                }
            }
        }
        off.push(write as u32);
    }
    buckets.truncate(write);
    (off, buckets)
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

pub fn read_taggings(transaction: &mut Transaction<'_>, plan: &Plan) -> Result<RawTaggings> {
    let mut cards = Vec::new();
    let mut illus = Vec::new();
    let mut at = None;
    db::stream(
        transaction,
        "tagging_cur",
        &plan.queries.taggings,
        TABLE_BATCH,
        |row| {
            db::named_columns! { at in row => tag oracle illustration }
            let tag_id: Uuid = db::get(row, tag)?;
            if let Some(o) = db::get::<Option<Uuid>>(row, oracle)? {
                cards.push((tag_id, o));
            }
            if let Some(i) = db::get::<Option<Uuid>>(row, illustration)? {
                illus.push((tag_id, i));
            }
            Ok(())
        },
    )?;
    Ok(RawTaggings { cards, illus })
}

pub fn read_card_names(transaction: &mut Transaction<'_>, plan: &Plan) -> Result<RawCardNames> {
    let mut out = RawCardNames {
        strings: Interner::default(),
        card_keys: Vec::new(),
        name_name: Vec::new(),
        name_face: Vec::new(),
        name_folded: Vec::new(),
        name_spaced: Vec::new(),
        name_name_matched: Vec::new(),
        name_prior: Vec::new(),
        name_face_place: Vec::new(),
        name_face_length: Vec::new(),
        name_front: Vec::new(),
        name_kind: Vec::new(),
        name_sets: Vec::new(),
        name_game_changer: Vec::new(),
        name_word_count: Vec::new(),
        name_rank: Vec::new(),
        name_by_rank: Vec::new(),
        sug_stripped_text: Vec::new(),
        sug_stripped_rank: Vec::new(),
        sug_acronym_text: Vec::new(),
        sug_acronym_rank: Vec::new(),
        sug_acronym_spoken: Vec::new(),
    };
    let mut seen_acronyms: Vec<i32> = Vec::new();
    let mut at = None;
    db::stream(
        transaction,
        "name_cur",
        &plan.queries.card_names,
        TABLE_BATCH,
        |row| {
            db::named_columns! { at in row =>
                row_id card name face folded spaced name_matched prior named_rank row_kind
                face_place face_length is_front sets game_changer word_count the_stripped acronyms
            }
            let r = out.card_keys.len();
            if db::get::<i32>(row, row_id)? as i64 != r as i64 {
                bail!("card_name_index rows aren't numbered from 0 in order at row {r}");
            }
            let intern = |strings: &mut Interner<u8>, s: &str| strings.intern(s.as_bytes()) as i32;
            let rank: u16 = narrow("named_rank", db::get::<i32>(row, named_rank)?)?;
            out.card_keys.push(db::get(row, card)?);
            out.name_name
                .push(intern(&mut out.strings, db::get(row, name)?));
            out.name_face
                .push(intern(&mut out.strings, db::get(row, face)?));
            out.name_folded
                .push(intern(&mut out.strings, db::get(row, folded)?));
            out.name_spaced
                .push(intern(&mut out.strings, db::get(row, spaced)?));
            out.name_name_matched
                .push(intern(&mut out.strings, db::get(row, name_matched)?));
            out.name_prior
                .push(db::get::<Option<i32>>(row, prior)?.unwrap_or(-1));
            out.name_face_place
                .push(db::get::<Option<i32>>(row, face_place)?.unwrap_or(-1));
            out.name_face_length.push(db::get(row, face_length)?);
            out.name_front
                .push(u8::from(db::get::<bool>(row, is_front)?));
            out.name_kind
                .push(narrow("row_kind", db::get::<i32>(row, row_kind)?)?);
            out.name_sets
                .push(narrow("sets", db::get::<i32>(row, sets)?)?);
            out.name_game_changer
                .push(u8::from(db::get::<bool>(row, game_changer)?));
            out.name_word_count
                .push(narrow("word_count", db::get::<i32>(row, word_count)?)?);
            out.name_rank.push(rank);
            if let Some(text) = db::get::<Option<&str>>(row, the_stripped)? {
                out.sug_stripped_text.push(intern(&mut out.strings, text));
                out.sug_stripped_rank.push(rank);
            }
            seen_acronyms.clear();
            let acronyms: TextArray<'_> = db::get(row, acronyms)?;
            for (k, acronym) in acronyms.iter().enumerate() {
                let id = intern(&mut out.strings, acronym);
                if seen_acronyms.contains(&id) {
                    continue;
                }
                seen_acronyms.push(id);
                out.sug_acronym_text.push(id);
                out.sug_acronym_rank.push(rank);
                out.sug_acronym_spoken.push(u8::from(k > 0));
            }
            Ok(())
        },
    )?;
    let names = out.name_rank.len();
    let mut by_rank = vec![u16::MAX; names];
    for (r, &rank) in out.name_rank.iter().enumerate() {
        match by_rank.get_mut(rank as usize) {
            Some(slot) if *slot == u16::MAX => *slot = narrow("row", r as i64)?,
            _ => bail!("card_name_index named_rank {rank} isn't one place of 0 to {names}"),
        }
    }
    out.name_by_rank = by_rank;
    Ok(out)
}

pub fn read_name_words(transaction: &mut Transaction<'_>, plan: &Plan) -> Result<RawNameWords> {
    let mut out = RawNameWords {
        word_bytes: Vec::new(),
        word_off: vec![0],
        rarity: Vec::new(),
        first_count: Vec::new(),
        first_min_prior: Vec::new(),
        row_off: vec![0],
        row_ids: Vec::new(),
    };
    let mut at = None;
    db::stream(
        transaction,
        "word_cur",
        &plan.queries.name_words,
        TABLE_BATCH,
        |row| {
            db::named_columns! { at in row =>
                word_id word first_count first_min_prior row_ids rarity
            }
            let w = out.rarity.len();
            if db::get::<i32>(row, word_id)? as i64 != w as i64 {
                bail!("card_name_vocab words aren't numbered from 0 in order at word {w}");
            }
            let word: &str = db::get(row, word)?;
            out.word_bytes.extend_from_slice(word.as_bytes());
            out.word_off.push(
                u32::try_from(out.word_bytes.len())
                    .map_err(|_| Error("card_name_vocab words exceed 32-bit offset".into()))?,
            );
            out.rarity
                .push(narrow("rarity", db::get::<i64>(row, rarity)?)?);
            out.first_count
                .push(narrow("first_count", db::get::<i32>(row, first_count)?)?);
            out.first_min_prior.push(narrow(
                "first_min_prior",
                db::get::<i32>(row, first_min_prior)?,
            )?);
            let rows: Int4Array<'_> = db::get(row, row_ids)?;
            out.row_ids.extend(rows.iter());
            out.row_off
                .push(narrow("posting", out.row_ids.len() as i64)?);
            Ok(())
        },
    )?;
    Ok(out)
}

pub fn read_name_word_keys(
    transaction: &mut Transaction<'_>,
    plan: &Plan,
) -> Result<RawNameWordKeys> {
    let mut word_items = Vec::new();
    let mut first_neg: Option<(i32, u64)> = None;
    let mut max_word: Option<(i32, u64)> = None;
    let mut at = None;
    db::stream(
        transaction,
        "word_key_cur",
        &plan.queries.name_word_keys,
        TABLE_BATCH,
        |row| {
            db::named_columns! { at in row => k word_ids }
            let key = db::get::<i64>(row, k)? as u64;
            let Some((bucket, fragment)) = index::slot(&WORD_KEY_BITS, key) else {
                bail!("card_name_vkey key {key} isn't a word key");
            };
            let ids: Int4Array<'_> = db::get(row, word_ids)?;
            for id in ids.iter() {
                if id < 0 {
                    first_neg.get_or_insert((id, key));
                    continue;
                }
                if max_word.is_none_or(|(max, _)| id > max) {
                    max_word = Some((id, key));
                }
                if let Ok(word_id) = u16::try_from(id) {
                    word_items.push((bucket as u32, index::item(fragment, word_id)));
                }
            }
            Ok(())
        },
    )?;
    let (off, items) = csr(index::buckets(&WORD_KEY_BITS), word_items);
    Ok(RawNameWordKeys {
        off,
        items,
        first_neg,
        max_word,
    })
}

pub fn read_name_keys(transaction: &mut Transaction<'_>, plan: &Plan) -> Result<RawNameKeys> {
    let mut out = RawNameKeys {
        run_keys: Vec::new(),
        run_off: vec![0],
        run_row_ids: Vec::new(),
        key_meta: Vec::new(),
        key_off: vec![0],
        key_row_ids: Vec::new(),
    };
    let mut at = None;
    db::stream(
        transaction,
        "name_key_cur",
        &plan.queries.name_keys,
        TABLE_BATCH,
        |row| {
            db::named_columns! { at in row => k row_ids }
            let key = db::get::<i64>(row, k)? as u64;
            let rows: Int4Array<'_> = db::get(row, row_ids)?;
            if key >> index::HASH_BITS == u64::from(index::RUN_KIND) {
                out.run_keys.push(key);
                out.run_row_ids.extend(rows.iter());
                out.run_off
                    .push(narrow("posting", out.run_row_ids.len() as i64)?);
                return Ok(());
            }
            let Some((bucket, fragment)) = index::slot(&NAME_KEY_BITS, key) else {
                bail!("card_name_mwkey key {key} isn't a name key");
            };
            out.key_meta.push((bucket as u32, fragment));
            out.key_row_ids.extend(rows.iter());
            out.key_off.push(
                u32::try_from(out.key_row_ids.len())
                    .map_err(|_| Error("card_name_mwkey rows exceed 32-bit offset".into()))?,
            );
            Ok(())
        },
    )?;
    Ok(out)
}

/// Validates that `rows` name valid card name rows in ascending popularity order,
/// appending each row's rank to `out`.
fn push_places(name_rank: &[u16], what: &str, rows: &[i32], out: &mut Vec<u16>) -> Result<()> {
    let mut prev: Option<u16> = None;
    for &row in rows {
        let Some(&rank) = usize::try_from(row).ok().and_then(|r| name_rank.get(r)) else {
            bail!("{what} names row {row}, which the card name index lacks");
        };
        if prev.is_some_and(|p| p >= rank) {
            bail!("{what} rows aren't in popularity order");
        }
        prev = Some(rank);
        out.push(rank);
    }
    Ok(())
}

struct InternedNames {
    child_off: Vec<u32>,
    child_items: Vec<u32>,
    names: Vec<(i32, u32)>,
    name_card: Vec<u32>,
    cn_map: Vec<u32>,
    sug_word: Vec<i32>,
}

#[allow(clippy::too_many_arguments)]
pub fn build_tags_and_names(
    printings: &mut Printings,
    tag_rows: &[TagRow],
    raw_taggings: RawTaggings,
    raw_card_names: RawCardNames,
    raw_name_words: RawNameWords,
    raw_name_word_keys: RawNameWordKeys,
    raw_name_keys: RawNameKeys,
    jobs: usize,
) -> Result<Tags> {
    let ids: Vec<[u8; 16]> = tag_rows.iter().map(|t| t.id.0).collect();
    if ids.windows(2).any(|w| w[0] >= w[1]) {
        bail!("tags aren't in ID order");
    }
    let mut tag_index = HashMap::with_capacity(ids.len());
    for (t, &id) in ids.iter().enumerate() {
        tag_index.insert(id, t as u32);
    }

    let tag_count = tag_rows.len();
    let RawCardNames {
        strings: cn_strings,
        card_keys,
        name_name,
        name_face,
        name_folded,
        name_spaced,
        name_name_matched,
        name_prior,
        name_face_place,
        name_face_length,
        name_front,
        name_kind,
        name_sets,
        name_game_changer,
        name_word_count,
        name_rank,
        name_by_rank,
        sug_stripped_text,
        sug_stripped_rank,
        sug_acronym_text,
        sug_acronym_rank,
        sug_acronym_spoken,
    } = raw_card_names;
    let RawNameWords {
        word_bytes,
        word_off,
        rarity: word_rarity,
        first_count: word_first_count,
        first_min_prior: word_first_min_prior,
        row_off: word_row_off,
        row_ids: word_row_ids,
    } = raw_name_words;
    let RawNameKeys {
        run_keys,
        run_off,
        run_row_ids,
        key_meta,
        key_off,
        key_row_ids,
    } = raw_name_keys;

    // Validate word keys right away (independent of string interning).
    let word_count = word_rarity.len();
    if let Some((id, key)) = raw_name_word_keys.first_neg {
        bail!("card_name_vkey key {key} names word {id} of {word_count}");
    }
    if let Some((id, key)) = raw_name_word_keys.max_word {
        if id as usize >= word_count {
            bail!("card_name_vkey key {key} names word {id} of {word_count}");
        }
        let _: u16 = narrow("word_id", id)?;
    }

    let c = &mut printings.sections;
    c.name_name = name_name;
    c.name_face = name_face;
    c.name_folded = name_folded;
    c.name_spaced = name_spaced;
    c.name_name_matched = name_name_matched;
    c.name_prior = name_prior;
    c.name_face_place = name_face_place;
    c.name_face_length = name_face_length;
    c.name_front = name_front;
    c.name_kind = name_kind;
    c.name_sets = name_sets;
    c.name_game_changer = name_game_changer;
    c.name_word_count = name_word_count;
    c.name_rank = name_rank;
    c.name_by_rank = name_by_rank;
    c.sug_stripped_text = sug_stripped_text;
    c.sug_stripped_rank = sug_stripped_rank;
    c.sug_acronym_text = sug_acronym_text;
    c.sug_acronym_rank = sug_acronym_rank;
    c.sug_acronym_spoken = sug_acronym_spoken;
    c.sug_word_rarity = word_rarity;
    c.sug_word_first_count = word_first_count;
    c.sug_word_first_min_prior = word_first_min_prior;
    c.sug_word_off = word_row_off;
    c.sug_word_key_off = raw_name_word_keys.off;
    c.sug_word_key_items = raw_name_word_keys.items;
    c.sug_run_keys = run_keys;
    c.sug_run_off = run_off;

    // Split borrows of `printings` so string interning runs IN PARALLEL with the
    // read-only tagging CSRs, word rank resolution, and name-key CSR resolution.
    let strings = &mut printings.strings;
    let card_index = &printings.card_index;
    let illustrations = &printings.illustrations;
    let name_rank_ref = &c.name_rank;
    let word_off_ref = &c.sug_word_off;
    let run_off_ref = &c.sug_run_off;

    let intern_all = || -> Result<InternedNames> {
        let find = |id: &Uuid| tag_index.get(&id.0).copied();
        let mut child_off = Vec::with_capacity(tag_rows.len() + 1);
        child_off.push(0u32);
        let mut child_items = Vec::new();
        let mut names = Vec::new();
        let mut tag_name_buf = String::new();
        let mut seen_names = HashSet::new();
        for (t, row) in tag_rows.iter().enumerate() {
            child_items.extend(row.children.iter().filter_map(find));
            child_off.push(child_items.len() as u32);
            seen_names.clear();
            for name in row.names.iter().flatten() {
                if seen_names.insert(name.as_str()) {
                    tag_name_buf.clear();
                    let _ = write!(tag_name_buf, "{}|{name}", row.kind);
                    names.push((strings.intern(&tag_name_buf), t as u32));
                }
            }
        }
        let mut name_card = Vec::with_capacity(card_keys.len());
        for key in &card_keys {
            let Some(&card) = card_index.get(key) else {
                bail!("card_name_index's card {key} has no printing");
            };
            name_card.push(card);
        }
        let (cn_bytes, cn_off) = cn_strings.into_parts();
        let mut cn_map = Vec::with_capacity(cn_off.len().saturating_sub(1));
        for w in cn_off.windows(2) {
            let text = std::str::from_utf8(&cn_bytes[w[0] as usize..w[1] as usize]).unwrap();
            cn_map.push(strings.intern(text) as u32);
        }
        let mut sug_word = Vec::with_capacity(word_count);
        for w in word_off.windows(2) {
            let word = std::str::from_utf8(&word_bytes[w[0] as usize..w[1] as usize]).unwrap();
            sug_word.push(strings.intern(word));
        }
        Ok(InternedNames {
            child_off,
            child_items,
            names,
            name_card,
            cn_map,
            sug_word,
        })
    };

    let resolve_cards = || -> (Vec<u32>, Vec<u32>) {
        let mut pairs = Vec::with_capacity(raw_taggings.cards.len());
        for (tag_id, oracle_id) in raw_taggings.cards {
            if let Some(&t) = tag_index.get(&tag_id.0)
                && let Some(&card) = card_index.get(&oracle_id)
            {
                pairs.push((t, card));
            }
        }
        csr(tag_count, pairs)
    };
    let resolve_illus = || -> (Vec<u32>, Vec<u32>) {
        let mut pairs = Vec::with_capacity(raw_taggings.illus.len());
        for (tag_id, illus_id) in raw_taggings.illus {
            if let Some(&t) = tag_index.get(&tag_id.0)
                && let Some(&number) = illustrations.get(&illus_id)
            {
                pairs.push((t, number));
            }
        }
        csr(tag_count, pairs)
    };
    let resolve_word_ranks = || -> Result<Vec<u16>> {
        let mut out = Vec::with_capacity(word_row_ids.len());
        for w in word_off_ref.windows(2) {
            push_places(
                name_rank_ref,
                "card_name_vocab",
                &word_row_ids[w[0] as usize..w[1] as usize],
                &mut out,
            )?;
        }
        Ok(out)
    };
    let resolve_name_keys = || -> Result<(Vec<u16>, Vec<u32>, Vec<u32>)> {
        let mut run_ranks = Vec::with_capacity(run_row_ids.len());
        for w in run_off_ref.windows(2) {
            push_places(
                name_rank_ref,
                "card_name_mwkey",
                &run_row_ids[w[0] as usize..w[1] as usize],
                &mut run_ranks,
            )?;
        }
        let mut name_items = Vec::with_capacity(key_row_ids.len());
        let mut scratch = Vec::new();
        for (&(bucket, fragment), w) in key_meta.iter().zip(key_off.windows(2)) {
            scratch.clear();
            push_places(
                name_rank_ref,
                "card_name_mwkey",
                &key_row_ids[w[0] as usize..w[1] as usize],
                &mut scratch,
            )?;
            for &rank in &scratch {
                name_items.push((bucket, index::item(fragment, rank)));
            }
        }
        let (off, items) = csr(index::buckets(&NAME_KEY_BITS), name_items);
        Ok((run_ranks, off, items))
    };

    let (
        InternedNames {
            child_off,
            child_items,
            names,
            name_card,
            cn_map,
            sug_word,
        },
        (card_off, card_items),
        (illus_off, illus_items),
        word_ranks,
        name_keys_out,
    ) = if jobs <= 1 {
        (
            intern_all()?,
            resolve_cards(),
            resolve_illus(),
            resolve_word_ranks()?,
            resolve_name_keys()?,
        )
    } else if jobs == 2 {
        std::thread::scope(|scope| -> Result<_> {
            let h_rest = scope.spawn(|| -> Result<_> {
                let cards = resolve_cards();
                let illus = resolve_illus();
                let words = resolve_word_ranks()?;
                let keys = resolve_name_keys()?;
                Ok((cards, illus, words, keys))
            });
            let interned = intern_all()?;
            let (cards, illus, words, keys) = h_rest
                .join()
                .map_err(|_| Error("taggings worker panicked".into()))??;
            Ok((interned, cards, illus, words, keys))
        })?
    } else if jobs == 3 {
        std::thread::scope(|scope| -> Result<_> {
            let h_taggings = scope.spawn(|| (resolve_cards(), resolve_illus()));
            let h_keys = scope.spawn(|| -> Result<_> {
                let keys = resolve_name_keys()?;
                let words = resolve_word_ranks()?;
                Ok((words, keys))
            });
            let interned = intern_all()?;
            let (cards, illus) = h_taggings
                .join()
                .map_err(|_| Error("taggings worker panicked".into()))?;
            let (words, keys) = h_keys
                .join()
                .map_err(|_| Error("name keys worker panicked".into()))??;
            Ok((interned, cards, illus, words, keys))
        })?
    } else {
        std::thread::scope(|scope| -> Result<_> {
            let h_cards = scope.spawn(resolve_cards);
            let h_illus = scope.spawn(resolve_illus);
            let h_keys = scope.spawn(|| -> Result<_> {
                let keys = resolve_name_keys()?;
                let words = resolve_word_ranks()?;
                Ok((words, keys))
            });
            let interned = intern_all()?;
            let cards = h_cards
                .join()
                .map_err(|_| Error("card taggings worker panicked".into()))?;
            let illus = h_illus
                .join()
                .map_err(|_| Error("illustration taggings worker panicked".into()))?;
            let (words, keys) = h_keys
                .join()
                .map_err(|_| Error("name keys worker panicked".into()))??;
            Ok((interned, cards, illus, words, keys))
        })?
    };

    c.name_card = name_card;
    c.sug_word = sug_word;
    for col in [
        &mut c.name_name,
        &mut c.name_face,
        &mut c.name_folded,
        &mut c.name_spaced,
        &mut c.name_name_matched,
        &mut c.sug_stripped_text,
        &mut c.sug_acronym_text,
    ] {
        remap(col, &cn_map);
    }
    c.sug_word_ranks = word_ranks;
    (c.sug_run_ranks, c.sug_name_key_off, c.sug_name_key_items) = name_keys_out;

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

#[cfg(test)]
mod tests {
    use super::*;

    fn pg_int4_array(items: &[i32]) -> Vec<u8> {
        if items.is_empty() {
            let mut buf = Vec::with_capacity(12);
            buf.extend_from_slice(&0i32.to_be_bytes());
            buf.extend_from_slice(&0i32.to_be_bytes());
            buf.extend_from_slice(&Type::INT4.oid().to_be_bytes());
            return buf;
        }
        let mut buf = Vec::with_capacity(20 + items.len() * 8);
        buf.extend_from_slice(&1i32.to_be_bytes());
        buf.extend_from_slice(&0i32.to_be_bytes());
        buf.extend_from_slice(&Type::INT4.oid().to_be_bytes());
        buf.extend_from_slice(&(items.len() as i32).to_be_bytes());
        buf.extend_from_slice(&1i32.to_be_bytes());
        for &v in items {
            buf.extend_from_slice(&4i32.to_be_bytes());
            buf.extend_from_slice(&v.to_be_bytes());
        }
        buf
    }

    fn pg_text_array(items: &[&str]) -> Vec<u8> {
        if items.is_empty() {
            let mut buf = Vec::with_capacity(12);
            buf.extend_from_slice(&0i32.to_be_bytes());
            buf.extend_from_slice(&0i32.to_be_bytes());
            buf.extend_from_slice(&Type::TEXT.oid().to_be_bytes());
            return buf;
        }
        let mut buf = Vec::new();
        buf.extend_from_slice(&1i32.to_be_bytes());
        buf.extend_from_slice(&0i32.to_be_bytes());
        buf.extend_from_slice(&Type::TEXT.oid().to_be_bytes());
        buf.extend_from_slice(&(items.len() as i32).to_be_bytes());
        buf.extend_from_slice(&1i32.to_be_bytes());
        for &s in items {
            buf.extend_from_slice(&(s.len() as i32).to_be_bytes());
            buf.extend_from_slice(s.as_bytes());
        }
        buf
    }

    #[test]
    fn decodes_int4_and_text_arrays_without_allocation() {
        for input in [&[][..], &[0], &[-1, 42, i32::MAX, i32::MIN]] {
            let raw = pg_int4_array(input);
            let decoded = Int4Array::from_sql(&Type::INT4_ARRAY, &raw).unwrap();
            assert_eq!(decoded.iter().collect::<Vec<_>>(), input);
        }
        let mut with_null = pg_int4_array(&[1]);
        with_null[7] = 1; // has_null = 1
        assert!(Int4Array::from_sql(&Type::INT4_ARRAY, &with_null).is_err());

        for input in [&[][..], &[""], &["ltb", "lightning bolt", "éclair"]] {
            let raw = pg_text_array(input);
            let decoded = TextArray::from_sql(&Type::TEXT_ARRAY, &raw).unwrap();
            assert_eq!(decoded.iter().collect::<Vec<_>>(), input);
        }
    }

    #[test]
    fn bucket_csr_sorts_and_dedups_each_group() {
        let pairs = vec![(2, 5), (0, 3), (2, 1), (0, 3), (2, 5), (4, 0), (0, 1)];
        let (off, items) = csr(5, pairs);
        assert_eq!(off, [0, 2, 2, 4, 4, 5]);
        assert_eq!(items, [1, 3, 1, 5, 0]);
        assert_eq!(csr(3, Vec::new()), (vec![0, 0, 0, 0], vec![]));
    }
}
