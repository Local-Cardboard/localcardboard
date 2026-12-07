//! Checks a snapshot before anything trusts it: every checksum, every section's length
//! against the counts, every offset table, and the orders lookups rely on.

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

fn ascending<T: Ord>(name: &str, items: &[T]) -> Result<()> {
    if items.windows(2).any(|w| w[0] >= w[1]) {
        bail!("{name} isn't strictly ascending");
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
    if card.str_off.len() != counts.strings as usize + 1
        || card.illus_print_off.len() != counts.illustrations as usize + 1
    {
        bail!("the string or illustration tables don't match the counts");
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
        card.name_name,
        card.name_face,
        card.name_folded,
        card.name_spaced,
        card.name_name_matched,
    ];
    if string_columns
        .iter()
        .flat_map(|c| c.iter())
        .any(|&id| id < -1 || id >= counts.strings as i32)
    {
        bail!("a string id is out of range");
    }
    if stock.stock_printing.windows(2).any(|w| w[0] > w[1])
        || stock.stock_printing.iter().any(|&i| i as usize >= n)
    {
        bail!("stock lines aren't in printing order");
    }
    let meta: Value = serde_json::from_slice(snapshot.raw(META_JSON)?)?;
    let keys = meta["closedKeys"].as_array().map_or(0, Vec::len);
    let shops = meta["shops"]["slug"].as_array().map_or(0, Vec::len);
    if keys as u64 != counts.closed_terms || shops as u64 != counts.shops {
        bail!("meta_json's {keys} closed keys and {shops} shops don't match the counts");
    }
    if meta["generation"].as_u64() != Some(snapshot.directory().generation) {
        bail!("meta_json's generation isn't the directory's");
    }
    Ok(())
}
