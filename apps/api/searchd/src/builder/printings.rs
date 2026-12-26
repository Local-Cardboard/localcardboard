use std::collections::HashMap;

use postgres::types::FromSqlOwned;
use postgres::{Row, Transaction};
use serde_json::{Value, json};

use super::closed::ExtraPrintingData;
use super::{PRINTING_BATCH, set_bit, tri};
use crate::db::{self, Uuid};
use crate::intern::{Interner, Strings};
use crate::json_out;
use crate::layout::CardSections;
use crate::plan::Plan;
use crate::{Result, bail};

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
    pub art_keys: Strings,
    pub tuples: Interner<i32>,
    pub numbers: Interner<u64>,
    pub cards: Vec<Uuid>,
    pub card_index: HashMap<Uuid, u32>,
    pub illustrations: HashMap<Uuid, u32>,
    pub illus_uuids: Vec<Uuid>,
    pub extra: ExtraPrintingData,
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
    read_printings_sql(transaction, &plan.queries.printings, sids, sets)
}

pub fn read_printings_shard(
    transaction: &mut Transaction<'_>,
    range_sql: &str,
    sids: &[[u8; 16]],
    sets: &Sets,
) -> Result<Printings> {
    let lo = Uuid(*sids.first().unwrap()).to_string();
    let hi = Uuid(*sids.last().unwrap()).to_string();
    let sql = range_sql.replace("__LO__", &lo).replace("__HI__", &hi);
    read_printings_sql(transaction, &sql, sids, sets)
}

fn read_printings_sql(
    transaction: &mut Transaction<'_>,
    sql: &str,
    sids: &[[u8; 16]],
    sets: &Sets,
) -> Result<Printings> {
    let n = sids.len();
    let words = n.div_ceil(64);
    let mut out = Printings {
        sections: CardSections::default(),
        strings: Strings::default(),
        art_keys: Strings::default(),
        tuples: Interner::default(),
        numbers: Interner::default(),
        cards: Vec::new(),
        card_index: HashMap::new(),
        illustrations: HashMap::new(),
        illus_uuids: Vec::new(),
        extra: ExtraPrintingData::default(),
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
    let c = &mut out.sections;
    c.bits_shown = vec![0; words];
    c.bits_extra = vec![0; words];
    c.bits_also_a = vec![0; words];
    c.p_illus_off.push(0);
    c.image_off.push(0);
    let mut at = None;
    let mut extra_cols: Option<Option<[usize; 9]>> = None;
    db::stream(transaction, "printing_cur", sql, PRINTING_BATCH, |row| {
        db::named_columns! { at in row =>
            sid oracle_null card shown name printing_images set_code set_id collector_number released_day
            spoiled_day year lang promo rarity edhrec penny rarity_place is_default ub price
            price_nonfoil price_foil price_etched mv1 power toughness colour_place art_key
            extra type_line f_oracle f_full f_tilde f_tilde_full f_flavor front_flavor layout
            folded_keywords folded_artist artist_count watermarks border face_colors
            color_identity produced_mana f_mv f_pow f_tou f_loy f_cost f_perm_cost games illus
            exact_names flavor_present flavor_folded name_matched flavor_whole_matched
            name_phrase flavor_front_phrase folded_name
        }
        let extra_at = *extra_cols.get_or_insert_with(|| {
            let cols = db::columns(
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
            if cols.is_some() {
                out.extra = ExtraPrintingData::with_capacity(n);
            }
            cols
        });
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
        let images = text(printing_images)?.map(str::as_bytes);
        json_out::str_or_null(&mut c.image_json, images.filter(|i| !i.is_empty()));
        let Ok(end) = u32::try_from(c.image_json.len()) else {
            bail!("printing images exceed the 32-bit snapshot offset");
        };
        c.image_off.push(end);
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
        c.p_released.push(db::get(row, released_day)?);
        c.p_spoiled.push(db::get(row, spoiled_day)?);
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
        c.p_art_key.push(out.art_keys.opt(text(art_key)?));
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
        c.p_f_perm_cost
            .push(string_tuple(strings, tuples, texts(f_perm_cost)?));
        c.p_games.push(string_tuple(strings, tuples, texts(games)?));
        for picture in db::get::<Vec<Option<Uuid>>>(row, illus)?
            .into_iter()
            .flatten()
        {
            let next = out.illustrations.len() as u32;
            let id = *out.illustrations.entry(picture).or_insert_with(|| {
                out.illus_uuids.push(picture);
                next
            });
            c.p_illus_items.push(id);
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
        if let Some(
            [
                col_frame,
                col_stamp,
                col_meld,
                col_face_layouts,
                col_frame_effects,
                col_promo_types,
                col_present_fields,
                col_legalities,
                col_flags,
            ],
        ) = extra_at
        {
            out.extra.push_row(
                i,
                row,
                col_frame,
                col_stamp,
                col_meld,
                col_face_layouts,
                col_frame_effects,
                col_promo_types,
                col_present_fields,
                col_legalities,
                col_flags,
            )?;
        }
        Ok(())
    })?;
    if out.sections.p_sid.len() != n {
        bail!("read {} printings of {n}", out.sections.p_sid.len());
    }
    Ok(out)
}

/// Merges contiguous `scryfall_id`-ordered shards into one `Printings` in exact single-stream
/// order so every interned ID, bitset, and section matches `--jobs 1` bit-for-bit.
pub fn merge_printings(shards: Vec<Printings>, total_n: usize) -> Result<Printings> {
    if shards.len() == 1 {
        return Ok(shards.into_iter().next().unwrap());
    }
    let words = total_n.div_ceil(64);
    let has_extra = shards.iter().all(|s| s.extra.present);
    let mut out = Printings {
        sections: CardSections::default(),
        strings: Strings::default(),
        art_keys: Strings::default(),
        tuples: Interner::default(),
        numbers: Interner::default(),
        cards: Vec::new(),
        card_index: HashMap::new(),
        illustrations: HashMap::new(),
        illus_uuids: Vec::new(),
        extra: if has_extra {
            ExtraPrintingData::with_capacity(total_n)
        } else {
            ExtraPrintingData::default()
        },
    };
    let c = &mut out.sections;
    c.bits_shown = vec![0; words];
    c.bits_extra = vec![0; words];
    c.bits_also_a = vec![0; words];
    c.p_illus_off.push(0);
    c.image_off.push(0);

    let mut base_i = 0usize;
    let mut tmp_ids: Vec<i32> = Vec::new();
    for shard in shards {
        let sc = &shard.sections;
        let sn = sc.p_sid.len();
        let str_map: Vec<i32> = (0..shard.strings.len() as u32)
            .map(|id| out.strings.intern_bytes(shard.strings.get(id)))
            .collect();
        let map_str = |id: i32| if id < 0 { -1 } else { str_map[id as usize] };

        let mut tup_map = vec![-2i32; shard.tuples.len()];
        let mut ntup_map = vec![-2i32; shard.numbers.len()];
        let mut art_map = vec![-2i32; shard.art_keys.len()];
        let mut card_map = vec![u32::MAX; shard.cards.len()];
        let mut illus_map = vec![u32::MAX; shard.illus_uuids.len()];

        let map_tup = |id: i32,
                       tup_map: &mut [i32],
                       tuples: &mut Interner<i32>,
                       tmp_ids: &mut Vec<i32>|
         -> i32 {
            if id < 0 {
                return -1;
            }
            let slot = &mut tup_map[id as usize];
            if *slot == -2 {
                tmp_ids.clear();
                tmp_ids.extend(shard.tuples.get(id as u32).iter().map(|&s| map_str(s)));
                *slot = tuples.intern(tmp_ids) as i32;
            }
            *slot
        };
        let map_ntup = |id: i32, ntup_map: &mut [i32], numbers: &mut Interner<u64>| -> i32 {
            if id < 0 {
                return -1;
            }
            let slot = &mut ntup_map[id as usize];
            if *slot == -2 {
                *slot = numbers.intern(shard.numbers.get(id as u32)) as i32;
            }
            *slot
        };

        c.p_sid.extend_from_slice(&sc.p_sid);
        c.p_oracle_null.extend_from_slice(&sc.p_oracle_null);
        c.p_own_set.extend_from_slice(&sc.p_own_set);
        c.p_collector_value.extend_from_slice(&sc.p_collector_value);
        c.p_released.extend_from_slice(&sc.p_released);
        c.p_spoiled.extend_from_slice(&sc.p_spoiled);
        c.p_year.extend_from_slice(&sc.p_year);
        c.p_promo.extend_from_slice(&sc.p_promo);
        c.p_edhrec.extend_from_slice(&sc.p_edhrec);
        c.p_penny.extend_from_slice(&sc.p_penny);
        c.p_rarity_place.extend_from_slice(&sc.p_rarity_place);
        c.p_is_default.extend_from_slice(&sc.p_is_default);
        c.p_ub.extend_from_slice(&sc.p_ub);
        c.p_price.extend_from_slice(&sc.p_price);
        c.p_price_nonfoil.extend_from_slice(&sc.p_price_nonfoil);
        c.p_price_foil.extend_from_slice(&sc.p_price_foil);
        c.p_price_etched.extend_from_slice(&sc.p_price_etched);
        c.p_mv1.extend_from_slice(&sc.p_mv1);
        c.p_power.extend_from_slice(&sc.p_power);
        c.p_toughness.extend_from_slice(&sc.p_toughness);
        c.p_colour_place.extend_from_slice(&sc.p_colour_place);
        c.p_artist_count.extend_from_slice(&sc.p_artist_count);
        c.p_color_identity.extend_from_slice(&sc.p_color_identity);
        c.p_produced_mana.extend_from_slice(&sc.p_produced_mana);
        c.p_flavor_present.extend_from_slice(&sc.p_flavor_present);

        let img_base = c.image_json.len();
        c.image_json.extend_from_slice(&sc.image_json);
        for &end in &sc.image_off[1..] {
            let Ok(new_end) = u32::try_from(img_base + end as usize) else {
                bail!("printing images exceed the 32-bit snapshot offset");
            };
            c.image_off.push(new_end);
        }

        for i in 0..sn {
            let old_card = sc.p_card[i] as usize;
            let new_card = if card_map[old_card] != u32::MAX {
                card_map[old_card]
            } else {
                let key = shard.cards[old_card];
                let next = out.cards.len() as u32;
                let id = *out.card_index.entry(key).or_insert_with(|| {
                    out.cards.push(key);
                    next
                });
                card_map[old_card] = id;
                id
            };
            c.p_card.push(new_card);

            if crate::query::get(&sc.bits_shown, i) {
                set_bit(&mut c.bits_shown, base_i + i);
            }
            if crate::query::get(&sc.bits_extra, i) {
                set_bit(&mut c.bits_extra, base_i + i);
            }
            if crate::query::get(&sc.bits_also_a, i) {
                set_bit(&mut c.bits_also_a, base_i + i);
            }

            c.p_name.push(map_str(sc.p_name[i]));
            c.p_set_code.push(map_str(sc.p_set_code[i]));
            c.p_collector_number.push(map_str(sc.p_collector_number[i]));
            c.p_lang.push(map_str(sc.p_lang[i]));
            c.p_rarity.push(map_str(sc.p_rarity[i]));

            let old_art = sc.p_art_key[i];
            let new_art = if old_art < 0 {
                -1
            } else {
                let slot = &mut art_map[old_art as usize];
                if *slot == -2 {
                    *slot = out
                        .art_keys
                        .intern_bytes(shard.art_keys.get(old_art as u32));
                }
                *slot
            };
            c.p_art_key.push(new_art);

            c.p_type_line.push(map_str(sc.p_type_line[i]));
            c.p_f_oracle.push(map_tup(
                sc.p_f_oracle[i],
                &mut tup_map,
                &mut out.tuples,
                &mut tmp_ids,
            ));
            c.p_f_full.push(map_tup(
                sc.p_f_full[i],
                &mut tup_map,
                &mut out.tuples,
                &mut tmp_ids,
            ));
            c.p_f_tilde.push(map_tup(
                sc.p_f_tilde[i],
                &mut tup_map,
                &mut out.tuples,
                &mut tmp_ids,
            ));
            c.p_f_tilde_full.push(map_tup(
                sc.p_f_tilde_full[i],
                &mut tup_map,
                &mut out.tuples,
                &mut tmp_ids,
            ));
            c.p_f_flavor.push(map_tup(
                sc.p_f_flavor[i],
                &mut tup_map,
                &mut out.tuples,
                &mut tmp_ids,
            ));
            c.p_front_flavor.push(map_str(sc.p_front_flavor[i]));
            c.p_layout.push(map_str(sc.p_layout[i]));
            c.p_folded_keywords.push(map_str(sc.p_folded_keywords[i]));
            c.p_folded_artist.push(map_str(sc.p_folded_artist[i]));
            c.p_watermarks.push(map_tup(
                sc.p_watermarks[i],
                &mut tup_map,
                &mut out.tuples,
                &mut tmp_ids,
            ));
            c.p_border.push(map_str(sc.p_border[i]));
            c.p_face_colors.push(map_ntup(
                sc.p_face_colors[i],
                &mut ntup_map,
                &mut out.numbers,
            ));
            c.p_f_mv
                .push(map_ntup(sc.p_f_mv[i], &mut ntup_map, &mut out.numbers));
            c.p_f_pow
                .push(map_ntup(sc.p_f_pow[i], &mut ntup_map, &mut out.numbers));
            c.p_f_tou
                .push(map_ntup(sc.p_f_tou[i], &mut ntup_map, &mut out.numbers));
            c.p_f_loy
                .push(map_ntup(sc.p_f_loy[i], &mut ntup_map, &mut out.numbers));
            c.p_f_cost.push(map_tup(
                sc.p_f_cost[i],
                &mut tup_map,
                &mut out.tuples,
                &mut tmp_ids,
            ));
            c.p_f_perm_cost.push(map_tup(
                sc.p_f_perm_cost[i],
                &mut tup_map,
                &mut out.tuples,
                &mut tmp_ids,
            ));
            c.p_games.push(map_tup(
                sc.p_games[i],
                &mut tup_map,
                &mut out.tuples,
                &mut tmp_ids,
            ));
            for k in sc.p_illus_off[i]..sc.p_illus_off[i + 1] {
                let old_illus = sc.p_illus_items[k as usize] as usize;
                let new_illus = if illus_map[old_illus] != u32::MAX {
                    illus_map[old_illus]
                } else {
                    let pic = shard.illus_uuids[old_illus];
                    let next = out.illustrations.len() as u32;
                    let id = *out.illustrations.entry(pic).or_insert_with(|| {
                        out.illus_uuids.push(pic);
                        next
                    });
                    illus_map[old_illus] = id;
                    id
                };
                c.p_illus_items.push(new_illus);
            }
            c.p_illus_off.push(c.p_illus_items.len() as u32);
            c.p_exact_names.push(map_tup(
                sc.p_exact_names[i],
                &mut tup_map,
                &mut out.tuples,
                &mut tmp_ids,
            ));
            c.p_flavor_folded.push(map_str(sc.p_flavor_folded[i]));
            c.p_name_matched.push(map_str(sc.p_name_matched[i]));
            c.p_flavor_whole_matched
                .push(map_str(sc.p_flavor_whole_matched[i]));
            c.p_name_phrase.push(map_str(sc.p_name_phrase[i]));
            c.p_flavor_front_phrase
                .push(map_str(sc.p_flavor_front_phrase[i]));
            c.p_folded_name.push(map_str(sc.p_folded_name[i]));
        }

        if has_extra {
            out.extra.merge_from(&shard.extra, base_i);
        }
        base_i += sn;
    }
    Ok(out)
}
