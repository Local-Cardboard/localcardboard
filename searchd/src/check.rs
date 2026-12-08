use serde_json::Value;

use crate::format::Snapshot;
use crate::layout::{CardView, META_JSON, StockView};
use crate::{Result, bail};

fn offsets(name: &str, off: &[u32], items: usize) -> Result<()> {
    if off.first() != Some(&0) || off.windows(2).any(|w| w[0] > w[1]) {
        bail!("{name} offsets don't start at 0 and rise");
    }
    if *off.last().unwrap() as usize != items {
        bail!(
            "{name} offsets end at {}, not at its {items} items",
            off.last().unwrap()
        );
    }
    Ok(())
}

fn below<T: Copy + Into<i64>>(name: &str, items: &[T], bound: u64, nullable: bool) -> Result<()> {
    let fits = |v: i64| v < bound as i64 && (v >= 0 || nullable && v == -1);
    if let Some(bad) = items.iter().map(|&v| v.into()).find(|&v| !fits(v)) {
        bail!("{name} holds {bad}, which indexes none of its {bound} rows");
    }
    Ok(())
}

fn ascending<T: Ord>(name: &str, items: &[T]) -> Result<()> {
    if items.windows(2).any(|w| w[0] >= w[1]) {
        bail!("{name} isn't strictly ascending");
    }
    Ok(())
}

fn zero_tail(name: &str, bits: &[u64], rows: usize, items: usize) -> Result<()> {
    let rem = items % 64;
    if rem == 0 || rows == 0 {
        return Ok(());
    }
    let words = items.div_ceil(64);
    let mask = !0u64 << rem;
    for row in 0..rows {
        if bits[(row + 1) * words - 1] & mask != 0 {
            bail!("{name} has stray bits past its {items} items");
        }
    }
    Ok(())
}

pub fn check(snapshot: &Snapshot) -> Result<()> {
    snapshot.verify_checksums()?;
    let counts = &snapshot.directory().counts;
    let card = CardView::load(snapshot)?;
    let stock = StockView::load(snapshot)?;
    let (n, words) = (counts.printings as usize, counts.words as usize);
    if words != n.div_ceil(64) {
        bail!("{words} words don't hold {n} printings");
    }
    let line_words = (counts.lines as usize).div_ceil(64);
    for (name, len) in card.lengths().into_iter().chain(stock.lengths()) {
        let want = match name {
            "p.illus_off" | "stock.line_start" => Some(n + 1),
            "p.illus_items" => None,
            _ if name.starts_with("p.") || name.starts_with("rank.") => Some(n),
            _ if name.starts_with("bits.") => Some(words),
            "card.key" | "card.rank" | "card.prints" | "card.paper_prints" | "card.sets"
            | "card.paper_sets" | "card.illustrations" => Some(counts.cards as usize),
            "tag.id" => Some(counts.tags as usize),
            "closed.true" => Some(counts.closed_terms as usize * words),
            "closed.null_index" => Some(counts.closed_terms as usize),
            "closed.null" => Some(counts.closed_with_nulls as usize * words),
            "str.flags" => Some(counts.strings as usize),
            "stock.shop_bits" => Some(line_words * counts.shops as usize),
            _ if name.starts_with("name.") && !name.starts_with("name.blob") => {
                Some(counts.names as usize)
            }
            _ if name.starts_with("shop.")
                && !name.contains(".off")
                && !name.contains(".bytes") =>
            {
                Some(counts.shops as usize)
            }
            _ if name.starts_with("stock.") && !name.starts_with("stock.langs") => {
                Some(counts.lines as usize)
            }
            _ => None,
        };
        if let Some(want) = want
            && want != len
        {
            bail!("section {name} holds {len} items, not {want}");
        }
    }
    for (name, off, items) in [
        ("str", card.str_off, card.str_bytes.len()),
        ("tup", card.tup_off, card.tup_items.len()),
        ("ntup", card.ntup_off, card.ntup_items.len()),
        ("p.illus", card.p_illus_off, card.p_illus_items.len()),
        (
            "illus.print",
            card.illus_print_off,
            card.illus_print_items.len(),
        ),
        ("cn", card.cn_off, card.cn_bytes.len()),
        ("tag.name", card.tag_name_off, card.tag_name_items.len()),
        ("tag.child", card.tag_child_off, card.tag_child_items.len()),
        ("tag.card", card.tag_card_off, card.tag_card_items.len()),
        ("tag.illus", card.tag_illus_off, card.tag_illus_items.len()),
        ("name.blob", card.name_blob_off, card.name_blob.len()),
        (
            "idx.folded_names",
            card.idx_folded_names_off,
            card.idx_folded_names_items.len(),
        ),
        (
            "idx.spaced_names",
            card.idx_spaced_names_off,
            card.idx_spaced_names_items.len(),
        ),
        (
            "shop.slug",
            stock.shop_slug_off,
            stock.shop_slug_bytes.len(),
        ),
        (
            "shop.name",
            stock.shop_name_off,
            stock.shop_name_bytes.len(),
        ),
        (
            "stock.langs",
            stock.stock_langs_off,
            stock.stock_langs_bytes.len(),
        ),
        (
            "stock.line_start",
            stock.stock_line_start,
            stock.stock_printing.len(),
        ),
    ] {
        offsets(name, off, items)?;
    }
    let langs = stock.stock_langs_off.len().saturating_sub(1);
    for (name, off, rows) in [
        ("str.off", card.str_off, counts.strings as usize),
        ("tup.off", card.tup_off, counts.tuples as usize),
        ("ntup.off", card.ntup_off, counts.number_tuples as usize),
        (
            "illus.print_off",
            card.illus_print_off,
            counts.illustrations as usize,
        ),
        ("cn.off", card.cn_off, card.cn_ids.len()),
        ("tag.name_off", card.tag_name_off, card.tag_name_keys.len()),
        ("tag.child_off", card.tag_child_off, counts.tags as usize),
        ("tag.card_off", card.tag_card_off, counts.tags as usize),
        ("tag.illus_off", card.tag_illus_off, counts.tags as usize),
        ("name.blob_off", card.name_blob_off, counts.names as usize),
        (
            "idx.folded_names.off",
            card.idx_folded_names_off,
            card.idx_folded_names_keys.len(),
        ),
        (
            "idx.spaced_names.off",
            card.idx_spaced_names_off,
            card.idx_spaced_names_keys.len(),
        ),
        ("shop.slug.off", stock.shop_slug_off, counts.shops as usize),
        ("shop.name.off", stock.shop_name_off, counts.shops as usize),
    ] {
        if off.len() != rows + 1 {
            bail!("{name} holds {} offsets for {rows} rows", off.len());
        }
    }
    let strings: Vec<&[u8]> = card
        .str_off
        .windows(2)
        .map(|w| &card.str_bytes[w[0] as usize..w[1] as usize])
        .collect();
    ascending("str", &strings)?;
    if let Some(bad) = strings.iter().find(|s| std::str::from_utf8(s).is_err()) {
        bail!("string {:?} isn't UTF-8", String::from_utf8_lossy(bad));
    }
    ascending("p.sid", card.p_sid)?;
    ascending("tag.id", card.tag_id)?;
    ascending("tag.name_keys", card.tag_name_keys)?;
    ascending("idx.folded_names.keys", card.idx_folded_names_keys)?;
    ascending("idx.spaced_names.keys", card.idx_spaced_names_keys)?;
    ascending("cn.ids", card.cn_ids)?;
    let string_columns = [
        card.p_name,
        card.p_set_code,
        card.p_collector_number,
        card.p_lang,
        card.p_rarity,
        card.p_type_line,
        card.p_front_flavor,
        card.p_layout,
        card.p_folded_keywords,
        card.p_folded_artist,
        card.p_border,
        card.p_flavor_folded,
        card.p_name_matched,
        card.p_flavor_whole_matched,
        card.p_name_phrase,
        card.p_flavor_front_phrase,
        card.p_folded_name,
        card.tup_items,
    ];
    for column in string_columns {
        below("a string column", column, counts.strings, true)?;
    }
    for (name, column) in [
        ("name.name", card.name_name),
        ("name.face", card.name_face),
        ("name.folded", card.name_folded),
        ("name.spaced", card.name_spaced),
        ("name.name_matched", card.name_name_matched),
    ] {
        below(name, column, counts.strings, false)?;
    }
    for column in [
        card.p_f_oracle,
        card.p_f_full,
        card.p_f_tilde,
        card.p_f_tilde_full,
        card.p_f_flavor,
        card.p_watermarks,
        card.p_f_cost,
        card.p_f_perm_cost,
        card.p_games,
        card.p_exact_names,
    ] {
        below("a tuple column", column, counts.tuples, true)?;
    }
    for column in [
        card.p_face_colors,
        card.p_f_mv,
        card.p_f_pow,
        card.p_f_tou,
        card.p_f_loy,
    ] {
        below("a number tuple column", column, counts.number_tuples, true)?;
    }
    let (printings, cards) = (counts.printings, counts.cards);
    let (illustrations, tags, names) = (counts.illustrations, counts.tags, counts.names);
    for (name, items, bound) in [
        ("cn.ids", card.cn_ids, counts.strings),
        ("tag.name_keys", card.tag_name_keys, counts.strings),
        (
            "idx.folded_name_ids",
            card.idx_folded_name_ids,
            counts.strings,
        ),
        ("p.card", card.p_card, cards),
        ("p.illus_items", card.p_illus_items, illustrations),
        ("illus.print_items", card.illus_print_items, printings),
        ("tag.name_items", card.tag_name_items, tags),
        ("tag.child_items", card.tag_child_items, tags),
        ("tag.card_items", card.tag_card_items, cards),
        ("tag.illus_items", card.tag_illus_items, illustrations),
        ("name.card", card.name_card, cards),
        ("name.by_folded", card.name_by_folded, names),
        (
            "idx.folded_names.items",
            card.idx_folded_names_items,
            card.idx_folded_name_ids.len() as u64,
        ),
        ("idx.spaced_names.items", card.idx_spaced_names_items, names),
        ("stock.printing", stock.stock_printing, printings),
        ("stock.shop", stock.stock_shop, counts.shops),
        ("stock.lang", stock.stock_lang, langs as u64),
    ] {
        below(name, items, bound, false)?;
    }
    below(
        "closed.null_index",
        card.closed_null_index,
        counts.closed_with_nulls,
        true,
    )?;
    below("p.art_key", card.p_art_key, printings, true)?;
    for (name, bits, rows, items) in [
        ("bits.shown", card.bits_shown, 1, n),
        ("bits.extra", card.bits_extra, 1, n),
        ("bits.also_a", card.bits_also_a, 1, n),
        ("bits.with_lines", stock.stock_with_lines, 1, n),
        (
            "closed.true",
            card.closed_true,
            counts.closed_terms as usize,
            n,
        ),
        (
            "closed.null",
            card.closed_null,
            counts.closed_with_nulls as usize,
            n,
        ),
        (
            "stock.shop_bits",
            stock.stock_shop_bits,
            counts.shops as usize,
            counts.lines as usize,
        ),
    ] {
        zero_tail(name, bits, rows, items)?;
    }
    if stock.stock_printing.windows(2).any(|w| w[0] > w[1]) {
        bail!("stock lines aren't in printing order");
    }
    let meta: Value = serde_json::from_slice(snapshot.raw(META_JSON)?)?;
    let sets = meta["sets"]["code"].as_array().map_or(0, Vec::len);
    below("p.own_set", card.p_own_set, sets as u64, true)?;
    let keys = meta["closedKeys"].as_array().map_or(0, Vec::len);
    let shops = meta["shops"]["slug"].as_array().map_or(0, Vec::len);
    if keys as u64 != counts.closed_terms || shops as u64 != counts.shops {
        bail!("meta_json's {keys} closed keys and {shops} shops don't match the counts");
    }
    if meta["generation"].as_str() != Some(snapshot.directory().generation.as_str()) {
        bail!("meta_json's generation isn't the directory's");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use serde_json::json;

    use super::*;
    use crate::format::{self, Counts, Generation};
    use crate::layout::{CardSections, StockSections};

    fn checked(name: &str, damage: impl FnOnce(&mut CardSections)) -> Result<()> {
        checked_with_meta(name, json!(Generation::named(1)), damage)
    }

    fn checked_with_meta(
        name: &str,
        meta_generation: Value,
        damage: impl FnOnce(&mut CardSections),
    ) -> Result<()> {
        let path = std::env::temp_dir().join(format!(
            "lcb-search-check-{name}-{}.bin",
            std::process::id()
        ));
        write(&path, meta_generation, damage);
        let checked = check(&Snapshot::open(&path).unwrap());
        let _ = std::fs::remove_file(&path);
        checked
    }

    fn write(path: &Path, meta_generation: Value, damage: impl FnOnce(&mut CardSections)) {
        let (none, one) = (vec![0u32], vec![0u32, 0]);
        let mut card = CardSections {
            str_off: none.clone(),
            tup_off: none.clone(),
            ntup_off: none.clone(),
            p_illus_off: none.clone(),
            illus_print_off: none.clone(),
            cn_off: none.clone(),
            tag_id: vec![[0; 16]],
            tag_name_off: none.clone(),
            tag_child_off: one.clone(),
            tag_card_off: one.clone(),
            tag_illus_off: one,
            closed_null_index: vec![-1],
            name_blob_off: none.clone(),
            idx_folded_names_off: none.clone(),
            idx_spaced_names_off: none.clone(),
            ..CardSections::default()
        };
        damage(&mut card);
        let stock = StockSections {
            shop_slug_off: none.clone(),
            shop_name_off: none.clone(),
            stock_langs_off: none.clone(),
            stock_line_start: none,
            ..StockSections::default()
        };
        let counts = Counts {
            closed_terms: 1,
            tags: 1,
            ..Counts::default()
        };
        format::write_atomically(path, |writer| {
            card.write(writer)?;
            writer.end_card_part()?;
            stock.write(writer)?;
            let meta = serde_json::to_vec(&json!({
                "generation": meta_generation,
                "closedKeys": ["k"],
                "shops": { "slug": [] },
            }))?;
            writer.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
            Ok((Generation::named(1), counts))
        })
        .unwrap();
    }

    #[test]
    fn passes_a_whole_snapshot() {
        if let Err(e) = checked("whole", |_| {}) {
            panic!("{e}");
        }
    }

    #[test]
    fn refuses_a_meta_generation_that_isnt_the_directorys() {
        for generation in [json!(Generation::named(2)), json!(1), json!("1")] {
            let refused = checked_with_meta("generation", generation.clone(), |_| {});
            assert_eq!(
                refused.unwrap_err().0,
                "meta_json's generation isn't the directory's",
                "{generation}"
            );
        }
    }

    #[test]
    fn refuses_an_index_into_nothing() {
        for (name, null_index) in [("past", 0), ("negative", -2)] {
            let refused = checked(name, |card| card.closed_null_index = vec![null_index]);
            assert_eq!(
                refused.unwrap_err().0,
                format!("closed.null_index holds {null_index}, which indexes none of its 0 rows")
            );
        }
        let short = checked("short", |card| card.tag_child_off = vec![0]);
        assert_eq!(
            short.unwrap_err().0,
            "tag.child_off holds 1 offsets for 1 rows"
        );
        let dangling = checked("dangling", |card| {
            card.tag_child_off = vec![0, 1];
            card.tag_child_items = vec![1];
        });
        assert_eq!(
            dangling.unwrap_err().0,
            "tag.child_items holds 1, which indexes none of its 1 rows"
        );
    }

    #[test]
    fn refuses_null_name_columns_bad_art_keys_and_stray_padding_bits() {
        assert_eq!(
            below("name.name", &[-1], 1, false).unwrap_err().0,
            "name.name holds -1, which indexes none of its 1 rows"
        );
        assert_eq!(
            below("p.art_key", &[i32::MAX], 10, true).unwrap_err().0,
            format!(
                "p.art_key holds {}, which indexes none of its 10 rows",
                i32::MAX
            )
        );
        assert!(zero_tail("bits.shown", &[1u64], 1, 1).is_ok());
        assert_eq!(
            zero_tail("bits.shown", &[1u64 << 1], 1, 1).unwrap_err().0,
            "bits.shown has stray bits past its 1 items"
        );
        assert!(zero_tail("bits.shown", &[u64::MAX], 1, 64).is_ok());
    }
}
