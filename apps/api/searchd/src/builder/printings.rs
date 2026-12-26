use std::collections::HashMap;

use postgres::types::FromSqlOwned;
use postgres::{Row, Transaction};
use serde_json::{Value, json};

use super::closed::{ExtraMaps, ExtraPrintingData};
use super::fold::{
    colour_place, exact_names, flavor_fields, format_art_key, name_as_matched, parse_finishes_mask,
    phrase_case_folded, rarity_place, render_printing_images, visit_json_text_array,
};
use super::{PRINTING_BATCH, ROW_BATCH, set_bit, tri};
use crate::db::{self, Uuid};
use crate::intern::{Interner, Strings};
use crate::json_out;
use crate::layout::{CardSections, FINISH_ETCHED, FINISH_FOIL, FINISH_NONFOIL};
use crate::{Error, Result, bail};

pub struct Sets {
    pub id: Vec<Uuid>,
    pub code: Vec<String>,
    pub name: Vec<String>,
    pub squashed: Vec<Option<String>>,
    pub kind: Vec<Option<String>>,
    pub released: Vec<Option<i32>>,
    pub block_code: Vec<Option<String>>,
    pub parent: Vec<Option<String>>,
    pub current: Vec<bool>,
    pub held_alone: Vec<bool>,
    pub promo: Vec<bool>,
    pub promo_like: Vec<bool>,
}

impl Sets {
    pub fn read(transaction: &mut Transaction<'_>, sql: &str) -> Result<Sets> {
        let rows = transaction.query(sql, &[])?;
        let Some(first) = rows.first() else {
            bail!("card_set is empty")
        };
        fn col<T: FromSqlOwned>(rows: &[Row], at: usize) -> Result<Vec<T>> {
            rows.iter().map(|r| db::get(r, at)).collect()
        }
        let mut at = None;
        db::named_columns! { at in first =>
            id code name squashed set_type released_day block_code parent current held_alone
            promo promo_like
        }
        Ok(Sets {
            id: col(&rows, id)?,
            code: col(&rows, code)?,
            name: col(&rows, name)?,
            squashed: col(&rows, squashed)?,
            kind: col(&rows, set_type)?,
            released: col(&rows, released_day)?,
            block_code: col(&rows, block_code)?,
            parent: col(&rows, parent)?,
            current: col(&rows, current)?,
            held_alone: col(&rows, held_alone)?,
            promo: col(&rows, promo)?,
            promo_like: col(&rows, promo_like)?,
        })
    }

    pub fn json(&self) -> Value {
        let flags = |v: &[bool]| v.iter().map(|&b| u8::from(b)).collect::<Vec<_>>();
        json!({
            "id": self.id.iter().map(Uuid::to_string).collect::<Vec<_>>(),
            "code": self.code, "name": self.name, "squashed": self.squashed, "type": self.kind,
            "released": self.released, "blockCode": self.block_code, "parent": self.parent,
            "current": flags(&self.current), "heldAlone": flags(&self.held_alone),
            "promo": flags(&self.promo), "promoLike": flags(&self.promo_like),
        })
    }
}

pub struct Printings {
    pub sections: CardSections,
    pub strings: Strings,
    pub tuples: Interner<i32>,
    pub numbers: Interner<u64>,
    pub cards: Vec<Uuid>,
    pub card_index: HashMap<Uuid, u32>,
    pub illustrations: HashMap<Uuid, u32>,
    /// What `closed.rs` reads beyond the sections, in snapshot order like them. Absent when
    /// the plan's printings query doesn't select those columns.
    pub extra: ExtraPrintingData,
}

/// TCGplayer market prices in cents, indexed by printing Scryfall ID:
/// `[nonfoil, foil, etched]`, with `-1` for a missing price.
pub type CardPrices = HashMap<Uuid, [i64; 3]>;

pub fn read_card_prices(transaction: &mut Transaction<'_>, sql: &str) -> Result<CardPrices> {
    let mut prices: CardPrices = HashMap::new();
    let mut at = None;
    db::stream(transaction, "price_cur", sql, ROW_BATCH, |row| {
        db::named_columns! { at in row => sid finish price }
        let id: Uuid = db::get(row, sid)?;
        let finish: &str = db::get(row, finish)?;
        let slot = match finish {
            "nonfoil" => 0,
            "foil" => 1,
            "etched" => 2,
            _ => return Ok(()),
        };
        let cents = db::cents(db::get::<&str>(row, price)?)?;
        prices.entry(id).or_insert([-1, -1, -1])[slot] = cents;
        Ok(())
    })?;
    Ok(prices)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PrintingRange {
    pub start_page: u64,
    pub end_page: Option<u64>,
}

impl PrintingRange {
    pub fn sql(&self, base: &str) -> String {
        match (self.start_page, self.end_page) {
            (0, Some(end)) => {
                format!("{base} WHERE \"card_printing\".\"ctid\" < '({end},0)'::tid")
            }
            (start, Some(end)) => format!(
                "{base} WHERE \"card_printing\".\"ctid\" >= '({start},0)'::tid \
                 AND \"card_printing\".\"ctid\" < '({end},0)'::tid"
            ),
            (start, None) => {
                format!("{base} WHERE \"card_printing\".\"ctid\" >= '({start},0)'::tid")
            }
        }
    }
}

/// One heap-range slice of `card_printing`, with per-chunk deduplicated strings, tuples,
/// numbers, and pre-rendered image JSON ready to merge in `scryfall_id` order.
pub struct PrintingChunk {
    slots: Vec<u32>,
    strings: Strings,
    tuples: Interner<i32>,
    numbers: Interner<u64>,
    art_keys: Strings,
    image_off: Vec<u32>,
    image_json: Vec<u8>,
    illus_off: Vec<u32>,
    illus_items: Vec<Uuid>,
    closed_extra: ExtraPrintingData,

    sid: Vec<[u8; 16]>,
    oracle_null: Vec<u8>,
    card: Vec<Uuid>,
    shown: Vec<bool>,
    name: Vec<i32>,
    set_code: Vec<i32>,
    own_set: Vec<i32>,
    collector_number: Vec<i32>,
    collector_value: Vec<f64>,
    released: Vec<i32>,
    spoiled: Vec<i32>,
    year: Vec<i32>,
    lang: Vec<i32>,
    promo: Vec<u8>,
    rarity: Vec<i32>,
    edhrec: Vec<i32>,
    penny: Vec<i32>,
    rarity_place: Vec<i32>,
    is_default: Vec<u8>,
    ub: Vec<u8>,
    finishes_mask: Vec<u8>,
    mv1: Vec<f64>,
    power: Vec<f64>,
    toughness: Vec<f64>,
    colour_place: Vec<i32>,
    art_key: Vec<i32>,
    extra: Vec<bool>,
    also_a: Vec<bool>,
    type_line: Vec<i32>,
    f_oracle: Vec<i32>,
    f_full: Vec<i32>,
    f_tilde: Vec<i32>,
    f_tilde_full: Vec<i32>,
    f_flavor: Vec<i32>,
    front_flavor: Vec<i32>,
    layout: Vec<i32>,
    folded_keywords: Vec<i32>,
    folded_artist: Vec<i32>,
    artist_count: Vec<i32>,
    watermarks: Vec<i32>,
    border: Vec<i32>,
    face_colors: Vec<i32>,
    color_identity: Vec<i32>,
    produced_mana: Vec<i32>,
    f_mv: Vec<i32>,
    f_pow: Vec<i32>,
    f_tou: Vec<i32>,
    f_loy: Vec<i32>,
    f_cost: Vec<i32>,
    f_perm_cost: Vec<i32>,
    games: Vec<i32>,
    exact_names: Vec<i32>,
    flavor_present: Vec<u8>,
    flavor_folded: Vec<i32>,
    name_matched: Vec<i32>,
    flavor_whole_matched: Vec<i32>,
    name_phrase: Vec<i32>,
    flavor_front_phrase: Vec<i32>,
    folded_name: Vec<i32>,
}

impl Default for PrintingChunk {
    fn default() -> Self {
        Self {
            slots: Vec::new(),
            strings: Strings::default(),
            tuples: Interner::default(),
            numbers: Interner::default(),
            art_keys: Strings::default(),
            image_off: vec![0],
            image_json: Vec::new(),
            illus_off: vec![0],
            illus_items: Vec::new(),
            closed_extra: ExtraPrintingData::default(),
            sid: Vec::new(),
            oracle_null: Vec::new(),
            card: Vec::new(),
            shown: Vec::new(),
            name: Vec::new(),
            set_code: Vec::new(),
            own_set: Vec::new(),
            collector_number: Vec::new(),
            collector_value: Vec::new(),
            released: Vec::new(),
            spoiled: Vec::new(),
            year: Vec::new(),
            lang: Vec::new(),
            promo: Vec::new(),
            rarity: Vec::new(),
            edhrec: Vec::new(),
            penny: Vec::new(),
            rarity_place: Vec::new(),
            is_default: Vec::new(),
            ub: Vec::new(),
            finishes_mask: Vec::new(),
            mv1: Vec::new(),
            power: Vec::new(),
            toughness: Vec::new(),
            colour_place: Vec::new(),
            art_key: Vec::new(),
            extra: Vec::new(),
            also_a: Vec::new(),
            type_line: Vec::new(),
            f_oracle: Vec::new(),
            f_full: Vec::new(),
            f_tilde: Vec::new(),
            f_tilde_full: Vec::new(),
            f_flavor: Vec::new(),
            front_flavor: Vec::new(),
            layout: Vec::new(),
            folded_keywords: Vec::new(),
            folded_artist: Vec::new(),
            artist_count: Vec::new(),
            watermarks: Vec::new(),
            border: Vec::new(),
            face_colors: Vec::new(),
            color_identity: Vec::new(),
            produced_mana: Vec::new(),
            f_mv: Vec::new(),
            f_pow: Vec::new(),
            f_tou: Vec::new(),
            f_loy: Vec::new(),
            f_cost: Vec::new(),
            f_perm_cost: Vec::new(),
            games: Vec::new(),
            exact_names: Vec::new(),
            flavor_present: Vec::new(),
            flavor_folded: Vec::new(),
            name_matched: Vec::new(),
            flavor_whole_matched: Vec::new(),
            name_phrase: Vec::new(),
            flavor_front_phrase: Vec::new(),
            folded_name: Vec::new(),
        }
    }
}

pub fn string_tuple(
    strings: &mut Strings,
    tuples: &mut Interner<i32>,
    items: Option<Vec<Option<&str>>>,
) -> i32 {
    match items {
        None => -1,
        Some(items) => {
            let ids: Vec<i32> = items.into_iter().map(|s| strings.opt(s)).collect();
            tuples.intern(&ids) as i32
        }
    }
}

fn json_string_tuple(
    strings: &mut Strings,
    tuples: &mut Interner<i32>,
    raw: Option<&str>,
    ids: &mut Vec<i32>,
) -> Result<i32> {
    ids.clear();
    if !visit_json_text_array(raw, |item| ids.push(strings.opt(item)))? {
        return Ok(-1);
    }
    Ok(tuples.intern(ids) as i32)
}

pub fn number_tuple(numbers: &mut Interner<u64>, items: Option<Vec<Option<&str>>>) -> Result<i32> {
    let Some(items) = items else { return Ok(-1) };
    let mut bits = Vec::with_capacity(items.len());
    for item in items {
        let value = db::number(item)?;
        let value = if value.is_nan() {
            f64::NAN
        } else if value == 0.0 {
            0.0
        } else {
            value
        };
        bits.push(value.to_bits());
    }
    Ok(numbers.intern(&bits) as i32)
}

fn i16_number_tuple(numbers: &mut Interner<u64>, items: Option<&[Option<i16>]>) -> i32 {
    let Some(items) = items else { return -1 };
    let mut bits = Vec::with_capacity(items.len());
    for &item in items {
        let value = match item {
            None => f64::NAN,
            Some(v) => f64::from(v),
        };
        bits.push(value.to_bits());
    }
    numbers.intern(&bits) as i32
}

pub fn read_printing_chunk(
    transaction: &mut Transaction<'_>,
    base_sql: &str,
    range: Option<PrintingRange>,
    sids: &[[u8; 16]],
    set_by_id: &HashMap<Uuid, i32>,
    held_by_code: &HashMap<&str, i32>,
) -> Result<PrintingChunk> {
    let sql = match range {
        Some(range) => range.sql(base_sql),
        None => base_sql.to_owned(),
    };
    let mut out = PrintingChunk::default();
    let mut img_buf = Vec::with_capacity(512);
    let mut id_buf = Vec::with_capacity(8);
    let mut art_buf = String::with_capacity(64);
    let mut at = None;
    let mut extra_at: Option<Option<[usize; 9]>> = None;
    db::stream(transaction, "printing_cur", &sql, PRINTING_BATCH, |row| {
        db::named_columns! { at in row =>
            sid oracle_null card shown name img_is_card img_or_faces set_code set_id
            collector_number released_day spoiled_day year lang promo rarity edhrec penny
            is_default ub finishes_json mv1 power toughness same_face_illus
            extra type_line f_oracle f_full f_tilde f_tilde_full f_flavor front_flavor layout
            folded_keywords folded_artist artist_count watermarks border face_colors
            color_identity produced_mana f_mv f_pow f_tou f_loy f_cost_json f_perm_cost_json
            games_json illus flavor_present own_flavor_name face_flavor_names face_names
            folded_name
        }
        let extra_at = *extra_at.get_or_insert_with(|| {
            let found = db::columns(
                row,
                [
                    "frame",
                    "security_stamp",
                    "meld_role",
                    "face_layouts",
                    "frame_effects",
                    "promo_types",
                    "present_fields",
                    "legalities",
                    "flags",
                ],
            )
            .ok();
            if found.is_some() {
                out.closed_extra = ExtraPrintingData::with_capacity(0);
            }
            found
        });
        let id: Uuid = db::get(row, sid)?;
        let slot = sids
            .binary_search(&id.0)
            .map_err(|_| Error(format!("printing {id} isn't in the snapshot")))?;
        let chunk_row = out.slots.len();

        let strings = &mut out.strings;
        let tuples = &mut out.tuples;
        let numbers = &mut out.numbers;
        let int_or_null =
            |at: usize| -> Result<i32> { Ok(db::get::<Option<i32>>(row, at)?.unwrap_or(-1)) };
        let text = |at: usize| db::get::<Option<&str>>(row, at);
        let texts = |at: usize| db::get::<Option<Vec<Option<&str>>>>(row, at);

        out.slots.push(slot as u32);
        out.sid.push(id.0);
        out.oracle_null
            .push(u8::from(db::get::<bool>(row, oracle_null)?));
        out.card.push(db::get(row, card)?);
        out.shown.push(db::get(row, shown)?);

        let name_opt = text(name)?;
        out.name.push(strings.opt(name_opt));
        let has_images = render_printing_images(
            &mut img_buf,
            name_opt.unwrap_or(""),
            db::get::<bool>(row, img_is_card)?,
            text(img_or_faces)?,
        )?;
        json_out::str_or_null(
            &mut out.image_json,
            has_images.then_some(img_buf.as_slice()),
        );
        let Ok(end) = u32::try_from(out.image_json.len()) else {
            bail!("printing images exceed the 32-bit snapshot offset");
        };
        out.image_off.push(end);

        let code = text(set_code)?;
        out.set_code.push(strings.opt(code));
        let own_set = match db::get::<Option<Uuid>>(row, set_id)? {
            Some(set) => set_by_id.get(&set).copied().unwrap_or(-1),
            None => code
                .and_then(|code| held_by_code.get(code).copied())
                .unwrap_or(-1),
        };
        out.own_set.push(own_set);

        let number = text(collector_number)?;
        out.collector_number.push(strings.opt(number));
        let digits: String = number
            .unwrap_or("")
            .chars()
            .filter(char::is_ascii_digit)
            .collect();
        out.collector_value.push(if digits.is_empty() {
            0.0
        } else {
            db::number(Some(&digits))?
        });
        out.released.push(db::get(row, released_day)?);
        out.spoiled.push(db::get(row, spoiled_day)?);
        out.year.push(db::get(row, year)?);
        out.lang.push(strings.opt(text(lang)?));
        out.promo.push(tri(db::get(row, promo)?));
        let rarity_opt = text(rarity)?;
        out.rarity.push(strings.opt(rarity_opt));
        out.edhrec.push(int_or_null(edhrec)?);
        out.penny.push(int_or_null(penny)?);
        out.rarity_place.push(rarity_place(rarity_opt));
        out.is_default
            .push(u8::from(db::get::<bool>(row, is_default)?));
        out.ub.push(tri(db::get(row, ub)?));
        out.finishes_mask
            .push(parse_finishes_mask(text(finishes_json)?.unwrap_or("[]"))?);
        out.mv1.push(db::number(text(mv1)?)?);
        out.power.push(db::number(text(power)?)?);
        out.toughness.push(db::number(text(toughness)?)?);
        let type_line_opt = text(type_line)?;
        let face_colors_opt = db::get::<Option<Vec<Option<i16>>>>(row, face_colors)?;
        let color_id_opt = db::get::<Option<i32>>(row, color_identity)?;
        let front_color = face_colors_opt
            .as_deref()
            .and_then(|fc| fc.first().copied().flatten());
        out.colour_place
            .push(colour_place(type_line_opt, front_color, color_id_opt));
        let illus_vec = db::get::<Vec<Option<Uuid>>>(row, illus)?;
        format_art_key(
            &mut art_buf,
            &illus_vec,
            db::get::<bool>(row, same_face_illus)?,
        );
        out.art_key.push(out.art_keys.intern(&art_buf));
        out.extra.push(db::get(row, extra)?);
        out.type_line.push(strings.opt(type_line_opt));
        out.f_oracle
            .push(string_tuple(strings, tuples, texts(f_oracle)?));
        out.f_full
            .push(string_tuple(strings, tuples, texts(f_full)?));
        let tilde = texts(f_tilde)?;
        out.also_a.push(
            tilde
                .iter()
                .flatten()
                .flatten()
                .any(|face| face.contains("~ is also a")),
        );
        out.f_tilde.push(string_tuple(strings, tuples, tilde));
        out.f_tilde_full
            .push(string_tuple(strings, tuples, texts(f_tilde_full)?));
        out.f_flavor
            .push(string_tuple(strings, tuples, texts(f_flavor)?));
        out.front_flavor.push(strings.opt(text(front_flavor)?));
        out.layout.push(strings.opt(text(layout)?));
        out.folded_keywords
            .push(strings.opt(text(folded_keywords)?));
        out.folded_artist.push(strings.opt(text(folded_artist)?));
        out.artist_count.push(int_or_null(artist_count)?);
        out.watermarks
            .push(string_tuple(strings, tuples, texts(watermarks)?));
        out.border.push(strings.opt(text(border)?));
        out.face_colors
            .push(i16_number_tuple(numbers, face_colors_opt.as_deref()));
        out.color_identity.push(color_id_opt.unwrap_or(-1));
        out.produced_mana.push(int_or_null(produced_mana)?);
        out.f_mv.push(number_tuple(numbers, texts(f_mv)?)?);
        out.f_pow.push(number_tuple(numbers, texts(f_pow)?)?);
        out.f_tou.push(number_tuple(numbers, texts(f_tou)?)?);
        out.f_loy.push(number_tuple(numbers, texts(f_loy)?)?);
        out.f_cost.push(json_string_tuple(
            strings,
            tuples,
            text(f_cost_json)?,
            &mut id_buf,
        )?);
        out.f_perm_cost.push(json_string_tuple(
            strings,
            tuples,
            text(f_perm_cost_json)?,
            &mut id_buf,
        )?);
        out.games.push(json_string_tuple(
            strings,
            tuples,
            text(games_json)?,
            &mut id_buf,
        )?);
        for picture in illus_vec.into_iter().flatten() {
            out.illus_items.push(picture);
        }
        out.illus_off.push(out.illus_items.len() as u32);

        let face_names_opt = texts(face_names)?;
        let (exact_id, name_matched_id, name_phrase_id) = match name_opt {
            Some(n) => {
                let matched = name_as_matched(n);
                let exact = exact_names(n, &matched, face_names_opt.as_deref());
                id_buf.clear();
                for item in &exact {
                    id_buf.push(strings.intern(item));
                }
                let exact_tid = tuples.intern(&id_buf) as i32;
                let matched_id = strings.intern(&matched);
                let phrase_id = strings.intern(&phrase_case_folded(n));
                (exact_tid, matched_id, phrase_id)
            }
            None => (-1, -1, -1),
        };
        out.exact_names.push(exact_id);
        out.name_matched.push(name_matched_id);
        out.name_phrase.push(name_phrase_id);

        let fp = db::get::<Option<bool>>(row, flavor_present)?;
        out.flavor_present.push(tri(fp));
        let own_fn = text(own_flavor_name)?;
        let face_fns = texts(face_flavor_names)?;
        let (f_folded, f_whole, f_front) =
            flavor_fields(fp == Some(true), own_fn, face_fns.as_deref());
        out.flavor_folded.push(strings.opt(f_folded.as_deref()));
        out.flavor_whole_matched
            .push(strings.opt(f_whole.as_deref()));
        out.flavor_front_phrase
            .push(strings.opt(f_front.as_deref()));
        out.folded_name.push(strings.opt(text(folded_name)?));
        if let Some(
            [
                frame,
                security_stamp,
                meld_role,
                face_layouts,
                frame_effects,
                promo_types,
                present_fields,
                legalities,
                flags,
            ],
        ) = extra_at
        {
            out.closed_extra.push_row(
                chunk_row,
                row,
                frame,
                security_stamp,
                meld_role,
                face_layouts,
                frame_effects,
                promo_types,
                present_fields,
                legalities,
                flags,
            )?;
        }
        Ok(())
    })?;
    Ok(out)
}

/// Merges parallel `PrintingChunk`s into `Printings` in exact `sids` order so every
/// interned tuple, number tuple, card ID, illustration ID, art key, and image JSON byte is
/// identical regardless of chunking or `--jobs`.
pub fn merge_printings(
    chunks: Vec<PrintingChunk>,
    card_prices: &CardPrices,
    sids: &[[u8; 16]],
) -> Result<Printings> {
    let n = sids.len();
    let words = n.div_ceil(64);
    if chunks.len() >= usize::from(u16::MAX) {
        bail!("too many printing chunks ({})", chunks.len());
    }
    let mut slot_loc = vec![(u16::MAX, 0u32); n];
    let mut seen = 0usize;
    for (ci, chunk) in chunks.iter().enumerate() {
        for (ri, &slot) in chunk.slots.iter().enumerate() {
            let entry = &mut slot_loc[slot as usize];
            if entry.0 != u16::MAX {
                bail!(
                    "printing {} appeared twice across chunks",
                    Uuid(sids[slot as usize])
                );
            }
            *entry = (ci as u16, ri as u32);
            seen += 1;
        }
    }
    if seen != n {
        bail!("read {seen} printings of {n}");
    }

    let mut out = Printings {
        sections: CardSections::default(),
        strings: Strings::default(),
        tuples: Interner::default(),
        numbers: Interner::default(),
        cards: Vec::new(),
        card_index: HashMap::new(),
        illustrations: HashMap::new(),
        extra: ExtraPrintingData::default(),
    };

    // Every chunk ran the same query, so either all of them read the columns `closed.rs`
    // needs or none did. A chunk whose page range held no rows never saw the columns.
    let has_extra = chunks
        .iter()
        .all(|chunk| chunk.slots.is_empty() || chunk.closed_extra.present);
    let mut extra = if has_extra {
        ExtraPrintingData::with_capacity(n)
    } else {
        ExtraPrintingData::default()
    };
    let extra_maps: Vec<Option<ExtraMaps>> = chunks
        .iter()
        .map(|chunk| {
            (has_extra && chunk.closed_extra.present).then(|| extra.maps_from(&chunk.closed_extra))
        })
        .collect();

    // Remap every chunk's deduplicated strings once into `out.strings`. String IDs are
    // sorted alphabetically during `assemble`, so insertion order into `out.strings` does
    // not affect the final snapshot.
    let mut str_maps: Vec<Vec<i32>> = Vec::with_capacity(chunks.len());
    for chunk in &chunks {
        let mut map = Vec::with_capacity(chunk.strings.len());
        for id in 0..chunk.strings.len() as u32 {
            map.push(out.strings.intern_bytes(chunk.strings.get(id)));
        }
        str_maps.push(map);
    }

    // Lazily intern tuples, number tuples, and art keys on first visit in `0..n` order so
    // their assigned IDs match single-threaded `scryfall_id`-ordered streaming bit-for-bit.
    const UNSEEN: i32 = -2;
    let mut tuple_maps: Vec<Vec<i32>> = chunks
        .iter()
        .map(|ch| vec![UNSEEN; ch.tuples.len()])
        .collect();
    let mut num_maps: Vec<Vec<i32>> = chunks
        .iter()
        .map(|ch| vec![UNSEEN; ch.numbers.len()])
        .collect();
    let mut art_maps: Vec<Vec<i32>> = chunks
        .iter()
        .map(|ch| vec![UNSEEN; ch.art_keys.len()])
        .collect();
    let mut art_keys = Strings::default();
    let mut tmp_ids = Vec::with_capacity(8);

    let total_image_bytes: usize = chunks.iter().map(|ch| ch.image_json.len()).sum();
    let total_illus: usize = chunks.iter().map(|ch| ch.illus_items.len()).sum();

    let c = &mut out.sections;
    c.bits_shown = vec![0; words];
    c.bits_extra = vec![0; words];
    c.bits_also_a = vec![0; words];
    c.p_sid.reserve(n);
    c.p_oracle_null.reserve(n);
    c.p_card.reserve(n);
    c.p_name.reserve(n);
    c.image_off.reserve(n + 1);
    c.image_off.push(0);
    c.image_json.reserve(total_image_bytes);
    c.p_set_code.reserve(n);
    c.p_own_set.reserve(n);
    c.p_collector_number.reserve(n);
    c.p_collector_value.reserve(n);
    c.p_released.reserve(n);
    c.p_spoiled.reserve(n);
    c.p_year.reserve(n);
    c.p_lang.reserve(n);
    c.p_promo.reserve(n);
    c.p_rarity.reserve(n);
    c.p_edhrec.reserve(n);
    c.p_penny.reserve(n);
    c.p_rarity_place.reserve(n);
    c.p_is_default.reserve(n);
    c.p_ub.reserve(n);
    c.p_price.reserve(n);
    c.p_price_nonfoil.reserve(n);
    c.p_price_foil.reserve(n);
    c.p_price_etched.reserve(n);
    c.p_mv1.reserve(n);
    c.p_power.reserve(n);
    c.p_toughness.reserve(n);
    c.p_colour_place.reserve(n);
    c.p_art_key.reserve(n);
    c.p_type_line.reserve(n);
    c.p_f_oracle.reserve(n);
    c.p_f_full.reserve(n);
    c.p_f_tilde.reserve(n);
    c.p_f_tilde_full.reserve(n);
    c.p_f_flavor.reserve(n);
    c.p_front_flavor.reserve(n);
    c.p_layout.reserve(n);
    c.p_folded_keywords.reserve(n);
    c.p_folded_artist.reserve(n);
    c.p_artist_count.reserve(n);
    c.p_watermarks.reserve(n);
    c.p_border.reserve(n);
    c.p_face_colors.reserve(n);
    c.p_color_identity.reserve(n);
    c.p_produced_mana.reserve(n);
    c.p_f_mv.reserve(n);
    c.p_f_pow.reserve(n);
    c.p_f_tou.reserve(n);
    c.p_f_loy.reserve(n);
    c.p_f_cost.reserve(n);
    c.p_f_perm_cost.reserve(n);
    c.p_games.reserve(n);
    c.p_illus_off.reserve(n + 1);
    c.p_illus_off.push(0);
    c.p_illus_items.reserve(total_illus);
    c.p_exact_names.reserve(n);
    c.p_flavor_present.reserve(n);
    c.p_flavor_folded.reserve(n);
    c.p_name_matched.reserve(n);
    c.p_flavor_whole_matched.reserve(n);
    c.p_name_phrase.reserve(n);
    c.p_flavor_front_phrase.reserve(n);
    c.p_folded_name.reserve(n);

    let map_str = |smap: &[i32], id: i32| if id < 0 { -1 } else { smap[id as usize] };

    for (i, &(ci, ri)) in slot_loc.iter().enumerate() {
        let ci = ci as usize;
        let ri = ri as usize;
        let ch = &chunks[ci];
        let smap = &str_maps[ci];
        let tmap = &mut tuple_maps[ci];
        let nmap = &mut num_maps[ci];
        let amap = &mut art_maps[ci];

        let mut map_tuple = |tid: i32| -> i32 {
            if tid < 0 {
                return -1;
            }
            let cached = tmap[tid as usize];
            if cached != UNSEEN {
                return cached;
            }
            tmp_ids.clear();
            for &sid in ch.tuples.get(tid as u32) {
                tmp_ids.push(map_str(smap, sid));
            }
            let gid = out.tuples.intern(&tmp_ids) as i32;
            tmap[tid as usize] = gid;
            gid
        };
        let mut map_num = |ntid: i32| -> i32 {
            if ntid < 0 {
                return -1;
            }
            let cached = nmap[ntid as usize];
            if cached != UNSEEN {
                return cached;
            }
            let gid = out.numbers.intern(ch.numbers.get(ntid as u32)) as i32;
            nmap[ntid as usize] = gid;
            gid
        };
        let mut map_art = |aid: i32| -> i32 {
            if aid < 0 {
                return -1;
            }
            let cached = amap[aid as usize];
            if cached != UNSEEN {
                return cached;
            }
            let gid = art_keys.intern_bytes(ch.art_keys.get(aid as u32));
            amap[aid as usize] = gid;
            gid
        };

        let sid = ch.sid[ri];
        c.p_sid.push(sid);
        c.p_oracle_null.push(ch.oracle_null[ri]);
        let key = ch.card[ri];
        let next = out.cards.len() as u32;
        let card_at = *out.card_index.entry(key).or_insert_with(|| {
            out.cards.push(key);
            next
        });
        c.p_card.push(card_at);
        if ch.shown[ri] {
            set_bit(&mut c.bits_shown, i);
        }
        c.p_name.push(map_str(smap, ch.name[ri]));

        let img_start = ch.image_off[ri] as usize;
        let img_end = ch.image_off[ri + 1] as usize;
        c.image_json
            .extend_from_slice(&ch.image_json[img_start..img_end]);
        let Ok(end) = u32::try_from(c.image_json.len()) else {
            bail!("printing images exceed the 32-bit snapshot offset");
        };
        c.image_off.push(end);

        c.p_set_code.push(map_str(smap, ch.set_code[ri]));
        c.p_own_set.push(ch.own_set[ri]);
        c.p_collector_number
            .push(map_str(smap, ch.collector_number[ri]));
        c.p_collector_value.push(ch.collector_value[ri]);
        c.p_released.push(ch.released[ri]);
        c.p_spoiled.push(ch.spoiled[ri]);
        c.p_year.push(ch.year[ri]);
        c.p_lang.push(map_str(smap, ch.lang[ri]));
        c.p_promo.push(ch.promo[ri]);
        c.p_rarity.push(map_str(smap, ch.rarity[ri]));
        c.p_edhrec.push(ch.edhrec[ri]);
        c.p_penny.push(ch.penny[ri]);
        c.p_rarity_place.push(ch.rarity_place[ri]);
        c.p_is_default.push(ch.is_default[ri]);
        c.p_ub.push(ch.ub[ri]);

        let mask = ch.finishes_mask[ri];
        let [raw_nf, raw_f, raw_e] = card_prices.get(&Uuid(sid)).copied().unwrap_or([-1, -1, -1]);
        let price_nonfoil = if mask & FINISH_NONFOIL != 0 {
            raw_nf
        } else {
            -1
        };
        let price_foil = if mask & FINISH_FOIL != 0 { raw_f } else { -1 };
        let price_etched = if mask & FINISH_ETCHED != 0 { raw_e } else { -1 };
        let price = if price_nonfoil >= 0 {
            price_nonfoil
        } else if price_foil >= 0 {
            price_foil
        } else {
            price_etched
        };
        c.p_price.push(price);
        c.p_price_nonfoil.push(price_nonfoil);
        c.p_price_foil.push(price_foil);
        c.p_price_etched.push(price_etched);

        c.p_mv1.push(ch.mv1[ri]);
        c.p_power.push(ch.power[ri]);
        c.p_toughness.push(ch.toughness[ri]);
        c.p_colour_place.push(ch.colour_place[ri]);
        c.p_art_key.push(map_art(ch.art_key[ri]));
        if ch.extra[ri] {
            set_bit(&mut c.bits_extra, i);
        }
        c.p_type_line.push(map_str(smap, ch.type_line[ri]));
        c.p_f_oracle.push(map_tuple(ch.f_oracle[ri]));
        c.p_f_full.push(map_tuple(ch.f_full[ri]));
        if ch.also_a[ri] {
            set_bit(&mut c.bits_also_a, i);
        }
        c.p_f_tilde.push(map_tuple(ch.f_tilde[ri]));
        c.p_f_tilde_full.push(map_tuple(ch.f_tilde_full[ri]));
        c.p_f_flavor.push(map_tuple(ch.f_flavor[ri]));
        c.p_front_flavor.push(map_str(smap, ch.front_flavor[ri]));
        c.p_layout.push(map_str(smap, ch.layout[ri]));
        c.p_folded_keywords
            .push(map_str(smap, ch.folded_keywords[ri]));
        c.p_folded_artist.push(map_str(smap, ch.folded_artist[ri]));
        c.p_artist_count.push(ch.artist_count[ri]);
        c.p_watermarks.push(map_tuple(ch.watermarks[ri]));
        c.p_border.push(map_str(smap, ch.border[ri]));
        c.p_face_colors.push(map_num(ch.face_colors[ri]));
        c.p_color_identity.push(ch.color_identity[ri]);
        c.p_produced_mana.push(ch.produced_mana[ri]);
        c.p_f_mv.push(map_num(ch.f_mv[ri]));
        c.p_f_pow.push(map_num(ch.f_pow[ri]));
        c.p_f_tou.push(map_num(ch.f_tou[ri]));
        c.p_f_loy.push(map_num(ch.f_loy[ri]));
        c.p_f_cost.push(map_tuple(ch.f_cost[ri]));
        c.p_f_perm_cost.push(map_tuple(ch.f_perm_cost[ri]));
        c.p_games.push(map_tuple(ch.games[ri]));

        let illus_start = ch.illus_off[ri] as usize;
        let illus_end = ch.illus_off[ri + 1] as usize;
        for &picture in &ch.illus_items[illus_start..illus_end] {
            let next = out.illustrations.len() as u32;
            c.p_illus_items
                .push(*out.illustrations.entry(picture).or_insert(next));
        }
        c.p_illus_off.push(c.p_illus_items.len() as u32);

        c.p_exact_names.push(map_tuple(ch.exact_names[ri]));
        c.p_flavor_present.push(ch.flavor_present[ri]);
        c.p_flavor_folded.push(map_str(smap, ch.flavor_folded[ri]));
        c.p_name_matched.push(map_str(smap, ch.name_matched[ri]));
        c.p_flavor_whole_matched
            .push(map_str(smap, ch.flavor_whole_matched[ri]));
        c.p_name_phrase.push(map_str(smap, ch.name_phrase[ri]));
        c.p_flavor_front_phrase
            .push(map_str(smap, ch.flavor_front_phrase[ri]));
        c.p_folded_name.push(map_str(smap, ch.folded_name[ri]));
        if let Some(maps) = &extra_maps[ci] {
            extra.push_from(&ch.closed_extra, maps, ri, i);
        }
    }
    out.extra = extra;
    Ok(out)
}
