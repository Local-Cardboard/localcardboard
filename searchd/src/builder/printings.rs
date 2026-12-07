//! The printings pass: card_set, then every printing's columns through one cursor, with
//! strings, tuples, cards and illustrations interned as they come.

use std::collections::HashMap;

use postgres::Transaction;
use serde_json::{Value, json};

use super::{PRINTING_BATCH, set_bit, tri};
use crate::db::{self, Uuid};
use crate::intern::{Interner, Strings};
use crate::layout::CardSections;
use crate::plan::Plan;
use crate::{Result, bail};

/// card_set, as the printings' own sets and meta_json read it.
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
        let names = [
            "id",
            "code",
            "name",
            "squashed",
            "set_type",
            "released_day",
            "block_code",
            "parent",
            "current",
            "held_alone",
            "promo",
            "promo_like",
        ];
        let [
            id,
            code,
            name,
            squashed,
            kind,
            released,
            block,
            parent,
            current,
            held,
            promo,
            like,
        ] = db::columns(first, names)?;
        let column = |at: usize| rows.iter().map(move |r| (r, at));
        Ok(Sets {
            id: column(id)
                .map(|(r, at)| db::get(r, at))
                .collect::<Result<_>>()?,
            code: column(code)
                .map(|(r, at)| db::get(r, at))
                .collect::<Result<_>>()?,
            name: column(name)
                .map(|(r, at)| db::get(r, at))
                .collect::<Result<_>>()?,
            squashed: column(squashed)
                .map(|(r, at)| db::get(r, at))
                .collect::<Result<_>>()?,
            kind: column(kind)
                .map(|(r, at)| db::get(r, at))
                .collect::<Result<_>>()?,
            released: column(released)
                .map(|(r, at)| db::get(r, at))
                .collect::<Result<_>>()?,
            block_code: column(block)
                .map(|(r, at)| db::get(r, at))
                .collect::<Result<_>>()?,
            parent: column(parent)
                .map(|(r, at)| db::get(r, at))
                .collect::<Result<_>>()?,
            current: column(current)
                .map(|(r, at)| db::get(r, at))
                .collect::<Result<_>>()?,
            held_alone: column(held)
                .map(|(r, at)| db::get(r, at))
                .collect::<Result<_>>()?,
            promo: column(promo)
                .map(|(r, at)| db::get(r, at))
                .collect::<Result<_>>()?,
            promo_like: column(like)
                .map(|(r, at)| db::get(r, at))
                .collect::<Result<_>>()?,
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

/// What the printings pass makes: the per-printing columns and everything interned so far.
pub struct Printings {
    pub sections: CardSections,
    pub strings: Strings,
    pub tuples: Interner<i32>,
    pub numbers: Interner<u64>,
    pub cards: Vec<Uuid>,
    pub card_index: HashMap<Uuid, u32>,
    pub illustrations: HashMap<Uuid, u32>,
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

pub fn number_tuple(numbers: &mut Interner<u64>, items: Option<Vec<Option<&str>>>) -> Result<i32> {
    let Some(items) = items else { return Ok(-1) };
    let mut bits = Vec::with_capacity(items.len());
    for item in items {
        // One NaN and one zero, as JavaScript's join(",") keyed the prototype's tuples.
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

pub fn read_printings(
    transaction: &mut Transaction<'_>,
    plan: &Plan,
    sids: &[[u8; 16]],
    sets: &Sets,
) -> Result<Printings> {
    let n = sids.len();
    let words = n.div_ceil(64);
    let mut out = Printings {
        sections: CardSections::default(),
        strings: Strings::default(),
        tuples: Interner::default(),
        numbers: Interner::default(),
        cards: Vec::new(),
        card_index: HashMap::new(),
        illustrations: HashMap::new(),
    };
    let set_by_id: HashMap<Uuid, i32> = sets
        .id
        .iter()
        .enumerate()
        .map(|(i, &id)| (id, i as i32))
        .collect();
    let mut held_by_code: HashMap<&str, i32> = HashMap::new();
    for (i, code) in sets.code.iter().enumerate() {
        if sets.held_alone[i] {
            held_by_code.insert(code, i as i32);
        }
    }
    let mut art_keys = Strings::default();
    let c = &mut out.sections;
    c.bits_shown = vec![0; words];
    c.bits_extra = vec![0; words];
    c.bits_also_a = vec![0; words];
    c.p_illus_off.push(0);
    let mut at = None;
    db::stream(
        transaction,
        "printing_cur",
        &plan.queries.printings,
        PRINTING_BATCH,
        |row| {
            let [
                sid,
                oracle_null,
                card,
                shown,
                name,
                set_code,
                set_id,
                collector_number,
                released,
                spoiled,
                year,
                lang,
                promo,
                rarity,
                edhrec,
                penny,
                rarity_place,
                is_default,
                ub,
                price,
                price_nonfoil,
                price_foil,
                price_etched,
                mv1,
                power,
                toughness,
                colour_place,
                art_key,
                extra,
                type_line,
                f_oracle,
                f_full,
                f_tilde,
                f_tilde_full,
                f_flavor,
                front_flavor,
                layout,
                folded_keywords,
                folded_artist,
                artist_count,
                watermarks,
                border,
                face_colors,
                color_identity,
                produced_mana,
                f_mv,
                f_pow,
                f_tou,
                f_loy,
                f_cost,
                games,
                illus,
                exact_names,
                flavor_present,
                flavor_folded,
                name_matched,
                flavor_whole_matched,
                name_phrase,
                flavor_front_phrase,
                folded_name,
            ] = *at.get_or_insert(db::columns(
                row,
                [
                    "sid",
                    "oracle_null",
                    "card",
                    "shown",
                    "name",
                    "set_code",
                    "set_id",
                    "collector_number",
                    "released_day",
                    "spoiled_day",
                    "year",
                    "lang",
                    "promo",
                    "rarity",
                    "edhrec",
                    "penny",
                    "rarity_place",
                    "is_default",
                    "ub",
                    "price",
                    "price_nonfoil",
                    "price_foil",
                    "price_etched",
                    "mv1",
                    "power",
                    "toughness",
                    "colour_place",
                    "art_key",
                    "extra",
                    "type_line",
                    "f_oracle",
                    "f_full",
                    "f_tilde",
                    "f_tilde_full",
                    "f_flavor",
                    "front_flavor",
                    "layout",
                    "folded_keywords",
                    "folded_artist",
                    "artist_count",
                    "watermarks",
                    "border",
                    "face_colors",
                    "color_identity",
                    "produced_mana",
                    "f_mv",
                    "f_pow",
                    "f_tou",
                    "f_loy",
                    "f_cost",
                    "games",
                    "illus",
                    "exact_names",
                    "flavor_present",
                    "flavor_folded",
                    "name_matched",
                    "flavor_whole_matched",
                    "name_phrase",
                    "flavor_front_phrase",
                    "folded_name",
                ],
            )?);
            let i = c.p_sid.len();
            let id: Uuid = db::get(row, sid)?;
            if sids.get(i) != Some(&id.0) {
                bail!("printing {id} came out of scryfall_id order");
            }
            let strings = &mut out.strings;
            let tuples = &mut out.tuples;
            let numbers = &mut out.numbers;
            let price_of = |at: usize| -> Result<i64> {
                Ok(db::get::<Option<&str>>(row, at)?
                    .map(db::cents)
                    .transpose()?
                    .unwrap_or(-1))
            };
            let int_or_null =
                |at: usize| -> Result<i32> { Ok(db::get::<Option<i32>>(row, at)?.unwrap_or(-1)) };
            let text = |at: usize| db::get::<Option<&str>>(row, at);
            let texts = |at: usize| db::get::<Option<Vec<Option<&str>>>>(row, at);

            c.p_sid.push(id.0);
            c.p_oracle_null
                .push(u8::from(db::get::<bool>(row, oracle_null)?));
            let key: Uuid = db::get(row, card)?;
            let next = out.cards.len() as u32;
            let card_at = *out.card_index.entry(key).or_insert_with(|| {
                out.cards.push(key);
                next
            });
            c.p_card.push(card_at);
            if db::get::<bool>(row, shown)? {
                set_bit(&mut c.bits_shown, i);
            }
            c.p_name.push(strings.opt(text(name)?));
            let code = text(set_code)?;
            c.p_set_code.push(strings.opt(code));
            let own_set = match db::get::<Option<Uuid>>(row, set_id)? {
                Some(set) => set_by_id.get(&set).copied().unwrap_or(-1),
                None => code
                    .and_then(|code| held_by_code.get(code).copied())
                    .unwrap_or(-1),
            };
            c.p_own_set.push(own_set);
            let number = text(collector_number)?;
            c.p_collector_number.push(strings.opt(number));
            let digits: String = number
                .unwrap_or("")
                .chars()
                .filter(char::is_ascii_digit)
                .collect();
            c.p_collector_value.push(if digits.is_empty() {
                0.0
            } else {
                db::number(Some(&digits))?
            });
            c.p_released.push(db::get(row, released)?);
            c.p_spoiled.push(db::get(row, spoiled)?);
            c.p_year.push(db::get(row, year)?);
            c.p_lang.push(strings.opt(text(lang)?));
            c.p_promo.push(tri(db::get(row, promo)?));
            c.p_rarity.push(strings.opt(text(rarity)?));
            c.p_edhrec.push(int_or_null(edhrec)?);
            c.p_penny.push(int_or_null(penny)?);
            c.p_rarity_place.push(int_or_null(rarity_place)?);
            c.p_is_default
                .push(u8::from(db::get::<bool>(row, is_default)?));
            c.p_ub.push(tri(db::get(row, ub)?));
            c.p_price.push(price_of(price)?);
            c.p_price_nonfoil.push(price_of(price_nonfoil)?);
            c.p_price_foil.push(price_of(price_foil)?);
            c.p_price_etched.push(price_of(price_etched)?);
            c.p_mv1.push(db::number(text(mv1)?)?);
            c.p_power.push(db::number(text(power)?)?);
            c.p_toughness.push(db::number(text(toughness)?)?);
            c.p_colour_place.push(int_or_null(colour_place)?);
            c.p_art_key.push(art_keys.opt(text(art_key)?));
            if db::get::<bool>(row, extra)? {
                set_bit(&mut c.bits_extra, i);
            }
            c.p_type_line.push(strings.opt(text(type_line)?));
            c.p_f_oracle
                .push(string_tuple(strings, tuples, texts(f_oracle)?));
            c.p_f_full
                .push(string_tuple(strings, tuples, texts(f_full)?));
            let tilde = texts(f_tilde)?;
            if tilde
                .iter()
                .flatten()
                .flatten()
                .any(|face| face.contains("~ is also a"))
            {
                set_bit(&mut c.bits_also_a, i);
            }
            c.p_f_tilde.push(string_tuple(strings, tuples, tilde));
            c.p_f_tilde_full
                .push(string_tuple(strings, tuples, texts(f_tilde_full)?));
            c.p_f_flavor
                .push(string_tuple(strings, tuples, texts(f_flavor)?));
            c.p_front_flavor.push(strings.opt(text(front_flavor)?));
            c.p_layout.push(strings.opt(text(layout)?));
            c.p_folded_keywords
                .push(strings.opt(text(folded_keywords)?));
            c.p_folded_artist.push(strings.opt(text(folded_artist)?));
            c.p_artist_count.push(int_or_null(artist_count)?);
            c.p_watermarks
                .push(string_tuple(strings, tuples, texts(watermarks)?));
            c.p_border.push(strings.opt(text(border)?));
            c.p_face_colors
                .push(number_tuple(numbers, texts(face_colors)?)?);
            c.p_color_identity.push(int_or_null(color_identity)?);
            c.p_produced_mana.push(int_or_null(produced_mana)?);
            c.p_f_mv.push(number_tuple(numbers, texts(f_mv)?)?);
            c.p_f_pow.push(number_tuple(numbers, texts(f_pow)?)?);
            c.p_f_tou.push(number_tuple(numbers, texts(f_tou)?)?);
            c.p_f_loy.push(number_tuple(numbers, texts(f_loy)?)?);
            c.p_f_cost
                .push(string_tuple(strings, tuples, texts(f_cost)?));
            c.p_games.push(string_tuple(strings, tuples, texts(games)?));
            for picture in db::get::<Vec<Option<Uuid>>>(row, illus)?
                .into_iter()
                .flatten()
            {
                let next = out.illustrations.len() as u32;
                c.p_illus_items
                    .push(*out.illustrations.entry(picture).or_insert(next));
            }
            c.p_illus_off.push(c.p_illus_items.len() as u32);
            c.p_exact_names
                .push(string_tuple(strings, tuples, texts(exact_names)?));
            c.p_flavor_present.push(tri(db::get(row, flavor_present)?));
            c.p_flavor_folded.push(strings.opt(text(flavor_folded)?));
            c.p_name_matched.push(strings.opt(text(name_matched)?));
            c.p_flavor_whole_matched
                .push(strings.opt(text(flavor_whole_matched)?));
            c.p_name_phrase.push(strings.opt(text(name_phrase)?));
            c.p_flavor_front_phrase
                .push(strings.opt(text(flavor_front_phrase)?));
            c.p_folded_name.push(strings.opt(text(folded_name)?));
            Ok(())
        },
    )?;
    if out.sections.p_sid.len() != n {
        bail!("read {} printings of {n}", out.sections.p_sid.len());
    }
    Ok(out)
}
