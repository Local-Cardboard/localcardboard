use serde_json::Value;

use crate::format::Snapshot;
use crate::layout::{CardView, META_JSON, StockView, is_printing_column};
use crate::suggest::index;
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

/// Checks that each run of items between two offsets strictly rises.
fn rising_runs<T: Ord>(name: &str, off: &[u32], items: &[T]) -> Result<()> {
    if off.windows(2).any(|w| {
        items[w[0] as usize..w[1] as usize]
            .windows(2)
            .any(|p| p[0] >= p[1])
    }) {
        bail!("{name} has a run that doesn't strictly rise");
    }
    Ok(())
}

/// Checks the suggest index: places and the names at them agree, tables are in the order
/// lookups search them, and every item indexes something.
fn check_suggest(card: &CardView) -> Result<()> {
    let names = card.name_rank.len();
    for (name, items) in [
        ("name.rank", card.name_rank),
        ("name.by_rank", card.name_by_rank),
        ("name.by_folded", card.name_by_folded),
        ("sug.stripped.rank", card.sug_stripped_rank),
        ("sug.acronym.rank", card.sug_acronym_rank),
        ("sug.word.ranks", card.sug_word_ranks),
        ("sug.run.ranks", card.sug_run_ranks),
    ] {
        below(name, items, names as u64, false)?;
    }
    if (0..names).any(|r| card.name_by_rank.get(card.name_rank[r] as usize) != Some(&(r as u16))) {
        bail!("name.rank and name.by_rank don't match");
    }
    below("name.kind", card.name_kind, 4, false)?;
    let folded_at = |rank: u16| {
        (
            card.name_folded[card.name_by_rank[rank as usize] as usize],
            rank,
        )
    };
    if card
        .name_by_folded
        .windows(2)
        .any(|w| folded_at(w[0]) >= folded_at(w[1]))
    {
        bail!("name.by_folded isn't in folded name order");
    }
    for (name, off, items) in [
        ("sug.word", card.sug_word_off, card.sug_word_ranks.len()),
        (
            "sug.word_key",
            card.sug_word_key_off,
            card.sug_word_key_items.len(),
        ),
        (
            "sug.name_key",
            card.sug_name_key_off,
            card.sug_name_key_items.len(),
        ),
        ("sug.run", card.sug_run_off, card.sug_run_ranks.len()),
    ] {
        offsets(name, off, items)?;
    }
    let words = card.sug_word.len();
    for (name, len) in [
        ("sug.stripped.rank", card.sug_stripped_rank.len()),
        ("sug.acronym.rank", card.sug_acronym_rank.len()),
        ("sug.acronym.spoken", card.sug_acronym_spoken.len()),
        ("sug.word.rarity", card.sug_word_rarity.len()),
        ("sug.word.first_count", card.sug_word_first_count.len()),
        (
            "sug.word.first_min_prior",
            card.sug_word_first_min_prior.len(),
        ),
        ("sug.word.off", card.sug_word_off.len() - 1),
        ("sug.word_key.off", card.sug_word_key_off.len() - 1),
        ("sug.name_key.off", card.sug_name_key_off.len() - 1),
        ("sug.run.off", card.sug_run_off.len() - 1),
    ] {
        let want = match name {
            "sug.stripped.rank" => card.sug_stripped_text.len(),
            "sug.acronym.rank" | "sug.acronym.spoken" => card.sug_acronym_text.len(),
            "sug.word_key.off" => index::buckets(&index::WORD_KEY_BITS),
            "sug.name_key.off" => index::buckets(&index::NAME_KEY_BITS),
            "sug.run.off" => card.sug_run_keys.len(),
            _ => words,
        };
        if len != want {
            bail!("section {name} holds {len} rows, not {want}");
        }
    }
    ascending("sug.word", card.sug_word)?;
    ascending("sug.run.keys", card.sug_run_keys)?;
    let stripped: Vec<_> = card
        .sug_stripped_text
        .iter()
        .zip(card.sug_stripped_rank)
        .collect();
    ascending("sug.stripped", &stripped)?;
    let acronyms: Vec<_> = card
        .sug_acronym_text
        .iter()
        .zip(card.sug_acronym_rank)
        .collect();
    ascending("sug.acronym", &acronyms)?;
    below("sug.acronym.spoken", card.sug_acronym_spoken, 2, false)?;
    rising_runs("sug.word.ranks", card.sug_word_off, card.sug_word_ranks)?;
    rising_runs("sug.run.ranks", card.sug_run_off, card.sug_run_ranks)?;
    rising_runs(
        "sug.word_key.items",
        card.sug_word_key_off,
        card.sug_word_key_items,
    )?;
    rising_runs(
        "sug.name_key.items",
        card.sug_name_key_off,
        card.sug_name_key_items,
    )?;
    let low = |items: &[u32]| {
        items
            .iter()
            .map(|&i| (i & 0xFFFF) as u16)
            .collect::<Vec<_>>()
    };
    below(
        "sug.word_key.items",
        &low(card.sug_word_key_items),
        words as u64,
        false,
    )?;
    below(
        "sug.name_key.items",
        &low(card.sug_name_key_items),
        names as u64,
        false,
    )?;
    Ok(())
}

/// Checks that each printing is listed once and lies where builder::order puts it.
fn check_order(card: &CardView) -> Result<()> {
    let mut sids = card.p_sid.to_vec();
    sids.sort_unstable();
    ascending("p.sid, once sorted,", &sids)?;
    let mut before = None;
    for run in card.p_card.chunk_by(|a, b| a == b).scan(0, |at, run| {
        *at += run.len();
        Some(*at - run.len()..*at)
    }) {
        let name = card.p_name_rank[run.clone()].iter().min();
        let key = (name, card.card_rank[card.p_card[run.start] as usize]);
        if before.is_some_and(|before| before >= key) {
            bail!("printing {} isn't in name order", run.start);
        }
        before = Some(key);
        ascending("a card's rank.tail", &card.rank_tail[run])?;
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
            _ if is_printing_column(name) => Some(n),
            _ if name.starts_with("bits.") => Some(words),
            "card.key" | "card.rank" | "card.prints" | "card.paper_prints" | "card.sets"
            | "card.paper_sets" | "card.illustrations" => Some(counts.cards as usize),
            "tag.id" => Some(counts.tags as usize),
            "closed.true" => Some(counts.closed_terms as usize * words),
            "closed.null_index" => Some(counts.closed_terms as usize),
            "closed.null" => Some(counts.closed_with_nulls as usize * words),
            "str.flags" => Some(counts.strings as usize),
            "stock.shop_bits" => Some(line_words * counts.shops as usize),
            "stock.shop_printings" => Some(words * counts.shops as usize),
            _ if name.starts_with("name.") => Some(counts.names as usize),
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
        ("row", card.row_off, card.row_json.len()),
        ("image", card.image_off, card.image_json.len()),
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
        (
            "idx.folded_names",
            card.idx_folded_names_off,
            card.idx_folded_names_items.len(),
        ),
        (
            "idx.type.word",
            card.idx_type_word_off,
            card.idx_type_word_bytes.len(),
        ),
        (
            "idx.type.post",
            card.idx_type_post_off,
            card.idx_type_post_items.len(),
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
        ("row.off", card.row_off, n),
        ("image.off", card.image_off, n),
        ("tag.name_off", card.tag_name_off, card.tag_name_keys.len()),
        ("tag.child_off", card.tag_child_off, counts.tags as usize),
        ("tag.card_off", card.tag_card_off, counts.tags as usize),
        ("tag.illus_off", card.tag_illus_off, counts.tags as usize),
        (
            "idx.folded_names.off",
            card.idx_folded_names_off,
            card.idx_folded_names_keys.len(),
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
    ascending("tag.id", card.tag_id)?;
    ascending("tag.name_keys", card.tag_name_keys)?;
    ascending("idx.folded_names.keys", card.idx_folded_names_keys)?;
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
        ("sug.stripped.text", card.sug_stripped_text),
        ("sug.acronym.text", card.sug_acronym_text),
        ("sug.word", card.sug_word),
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
    let (illustrations, tags) = (counts.illustrations, counts.tags);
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
        (
            "idx.folded_names.items",
            card.idx_folded_names_items,
            card.idx_folded_name_ids.len() as u64,
        ),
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
        (
            "stock.shop_printings",
            stock.stock_shop_printings,
            counts.shops as usize,
            n,
        ),
    ] {
        zero_tail(name, bits, rows, items)?;
    }
    check_order(&card)?;
    check_leaf_indexes(&card, n, words)?;
    check_line_indexes(&stock, counts.lines as usize, line_words)?;
    check_suggest(&card)?;
    below(
        "stock.price_rank",
        stock.stock_price_rank,
        counts.lines,
        false,
    )?;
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
    if !has_arrival_flags(&meta, shops) {
        bail!("meta_json's shops don't each have a stock arrival flag");
    }
    if meta["generation"].as_str() != Some(snapshot.directory().generation.as_str()) {
        bail!("meta_json's generation isn't the directory's");
    }
    Ok(())
}

fn check_leaf_indexes(card: &CardView, n: usize, words: usize) -> Result<()> {
    let type_words = card.idx_type_word_off.len() - 1;
    if card.idx_type_dense.len() != type_words {
        bail!(
            "section idx.type.dense holds {} items, not {type_words}",
            card.idx_type_dense.len()
        );
    }
    let word_slices: Vec<&[u8]> = card
        .idx_type_word_off
        .windows(2)
        .map(|w| &card.idx_type_word_bytes[w[0] as usize..w[1] as usize])
        .collect();
    ascending("idx.type.word", &word_slices)?;
    let dense_rows = if words == 0 {
        if !card.idx_type_bits.is_empty() {
            bail!("idx.type.bits is non-empty for 0 printings");
        }
        0
    } else {
        if !card.idx_type_bits.len().is_multiple_of(words) {
            bail!("idx.type.bits length isn't a multiple of {words}");
        }
        card.idx_type_bits.len() / words
    };
    let sparse_rows = card.idx_type_post_off.len() - 1;
    for &slot in card.idx_type_dense {
        if slot >= 0 {
            if slot as usize >= dense_rows {
                bail!("idx.type.dense slot {slot} exceeds {dense_rows} rows");
            }
        } else {
            let s = (!slot) as usize;
            if s >= sparse_rows {
                bail!("idx.type.dense sparse slot {s} exceeds {sparse_rows} rows");
            }
        }
    }
    below(
        "idx.type.post_items",
        card.idx_type_post_items,
        n as u64,
        false,
    )?;
    rising_runs(
        "idx.type.post_items",
        card.idx_type_post_off,
        card.idx_type_post_items,
    )?;
    zero_tail("idx.type.bits", card.idx_type_bits, dense_rows, n)?;
    if !card.idx_type_null.is_empty() {
        if card.idx_type_null.len() != words {
            bail!(
                "section idx.type.null holds {} items, not {words}",
                card.idx_type_null.len()
            );
        }
        zero_tail("idx.type.null", card.idx_type_null, 1, n)?;
    }
    let check_bitset_rows = |name: &str, bits: &[u64], rows: usize| -> Result<()> {
        if bits.len() != rows * words {
            bail!(
                "section {name} holds {} items, not {}",
                bits.len(),
                rows * words
            );
        }
        zero_tail(name, bits, rows, n)
    };
    let check_opt_null = |name: &str, bits: &[u64]| -> Result<()> {
        if !bits.is_empty() {
            check_bitset_rows(name, bits, 1)?;
        }
        Ok(())
    };
    if !card.idx_fc_val_bits.is_empty() {
        check_bitset_rows("idx.fc.val_bits", card.idx_fc_val_bits, 32)?;
    }
    ascending("idx.fc.mask_keys", card.idx_fc_mask_keys)?;
    check_bitset_rows(
        "idx.fc.mask_bits",
        card.idx_fc_mask_bits,
        card.idx_fc_mask_keys.len(),
    )?;
    if !card.idx_ci_val_bits.is_empty() {
        check_bitset_rows("idx.ci.val_bits", card.idx_ci_val_bits, 32)?;
    }
    ascending("idx.ci.mask_keys", card.idx_ci_mask_keys)?;
    check_bitset_rows(
        "idx.ci.mask_bits",
        card.idx_ci_mask_bits,
        card.idx_ci_mask_keys.len(),
    )?;
    check_opt_null("idx.ci.null", card.idx_ci_null)?;
    let check_hybrid = |prefix: &str,
                        dense: &[i32],
                        bits: &[u64],
                        post_off: &[u32],
                        post_items: &[u32],
                        expected_slots: Option<usize>|
     -> Result<()> {
        offsets(&format!("{prefix}.post"), post_off, post_items.len())?;
        if let Some(want) = expected_slots
            && dense.len() != want
        {
            bail!(
                "section {prefix}.dense holds {} items, not {want}",
                dense.len()
            );
        }
        let sparse_runs = post_off.len() - 1;
        let dense_rows = if words == 0 {
            if !bits.is_empty() {
                bail!("{prefix}.bits is non-empty for 0 printings");
            }
            0
        } else {
            if !bits.len().is_multiple_of(words) {
                bail!(
                    "{prefix}.bits length {} isn't a multiple of {words}",
                    bits.len()
                );
            }
            bits.len() / words
        };
        for &slot in dense {
            if slot >= 0 {
                if slot as usize >= dense_rows {
                    bail!("{prefix}.dense slot {slot} >= {dense_rows}");
                }
            } else if (!slot) as usize >= sparse_runs {
                bail!("{prefix}.dense sparse slot {} >= {sparse_runs}", !slot);
            }
        }
        below(&format!("{prefix}.post_items"), post_items, n as u64, false)?;
        rising_runs(&format!("{prefix}.post_items"), post_off, post_items)?;
        zero_tail(&format!("{prefix}.bits"), bits, dense_rows, n)?;
        Ok(())
    };
    check_hybrid(
        "idx.pm",
        card.idx_pm_dense,
        card.idx_pm_bits,
        card.idx_pm_post_off,
        card.idx_pm_post_items,
        (!card.idx_pm_dense.is_empty()).then_some(64),
    )?;
    check_opt_null("idx.pm.null", card.idx_pm_null)?;

    if card.idx_stat_off.len() != 5 {
        bail!(
            "section idx.stat.off holds {} items, not 5",
            card.idx_stat_off.len()
        );
    }
    offsets("idx.stat", card.idx_stat_off, card.idx_stat_vals.len())?;
    for w_off in card.idx_stat_off.windows(2) {
        let vals = &card.idx_stat_vals[w_off[0] as usize..w_off[1] as usize];
        if vals.iter().any(|v| v.is_nan()) || vals.windows(2).any(|p| p[0] >= p[1]) {
            bail!("idx.stat.vals run isn't strictly ascending non-NaN");
        }
    }
    let stat_rows = card.idx_stat_vals.len();
    check_hybrid(
        "idx.stat",
        card.idx_stat_dense,
        card.idx_stat_bits,
        card.idx_stat_post_off,
        card.idx_stat_post_items,
        Some(stat_rows * 3),
    )?;
    if !card.idx_mv_parity.is_empty() {
        check_bitset_rows("idx.mv.parity", card.idx_mv_parity, 4)?;
    }
    if !card.idx_name_char_bits.is_empty() {
        check_bitset_rows("idx.name.char_bits", card.idx_name_char_bits, 36)?;
    }
    if !card.idx_name_base_f.is_empty() {
        check_bitset_rows("idx.name.base_f", card.idx_name_base_f, 2)?;
    }
    offsets(
        "idx.name.post",
        card.idx_name_post_off,
        card.idx_name_post_items.len(),
    )?;
    if card.idx_name_post_off.len() > 1
        && card.idx_name_post_off.len() != card.idx_folded_name_ids.len() + 1
    {
        bail!(
            "section idx.name.post_off holds {} offsets for {} folded names",
            card.idx_name_post_off.len(),
            card.idx_folded_name_ids.len()
        );
    }
    below(
        "idx.name.post_items",
        card.idx_name_post_items,
        n as u64,
        false,
    )?;
    offsets(
        "idx.name.flavor_starts",
        card.idx_name_flavor_starts,
        card.idx_name_flavor_hay.len(),
    )?;
    offsets(
        "idx.name.flavor_post",
        card.idx_name_flavor_post_off,
        card.idx_name_flavor_post_items.len(),
    )?;
    if card.idx_name_flavor_starts.len() != card.idx_name_flavor_post_off.len() {
        bail!(
            "idx.name.flavor_starts ({}) and idx.name.flavor_post_off ({}) differ",
            card.idx_name_flavor_starts.len(),
            card.idx_name_flavor_post_off.len()
        );
    }
    below(
        "idx.name.flavor_post_items",
        card.idx_name_flavor_post_items,
        n as u64,
        false,
    )?;

    offsets(
        "idx.oracle.word",
        card.idx_oracle_word_off,
        card.idx_oracle_word_bytes.len(),
    )?;
    let oracle_words = card.idx_oracle_word_off.len() - 1;
    let mut prev_oracle: Option<&[u8]> = None;
    for w_off in card.idx_oracle_word_off.windows(2) {
        let raw = &card.idx_oracle_word_bytes[w_off[0] as usize..w_off[1] as usize];
        let Some((&0, word)) = raw.split_last() else {
            bail!("idx.oracle.word_bytes entry missing NUL terminator");
        };
        if word.is_empty()
            || !word
                .iter()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        {
            bail!("idx.oracle.word_bytes entry isn't lowercase ASCII alphanumeric");
        }
        if prev_oracle.is_some_and(|p| p >= word) {
            bail!("idx.oracle.word_bytes isn't strictly ascending");
        }
        prev_oracle = Some(word);
    }
    ascending("idx.oracle.tri_keys", card.idx_oracle_tri_keys)?;
    offsets(
        "idx.oracle.tri",
        card.idx_oracle_tri_off,
        card.idx_oracle_tri_items.len(),
    )?;
    if card.idx_oracle_tri_off.len() != card.idx_oracle_tri_keys.len() + 1 {
        bail!(
            "section idx.oracle.tri_off holds {} offsets for {} keys",
            card.idx_oracle_tri_off.len(),
            card.idx_oracle_tri_keys.len()
        );
    }
    below(
        "idx.oracle.tri_items",
        card.idx_oracle_tri_items,
        oracle_words as u64,
        false,
    )?;
    rising_runs(
        "idx.oracle.tri_items",
        card.idx_oracle_tri_off,
        card.idx_oracle_tri_items,
    )?;
    if card.idx_oracle_dense.len() != oracle_words {
        bail!(
            "section idx.oracle.dense holds {} items, not {oracle_words}",
            card.idx_oracle_dense.len()
        );
    }
    offsets(
        "idx.oracle.post",
        card.idx_oracle_post_off,
        card.idx_oracle_post_items.len(),
    )?;
    let o_sparse_runs = card.idx_oracle_post_off.len() - 1;
    let o_dense_rows = if words == 0 {
        0
    } else {
        if !card.idx_oracle_bits.len().is_multiple_of(words) {
            bail!(
                "section idx.oracle.bits length {} isn't a multiple of {words}",
                card.idx_oracle_bits.len()
            );
        }
        card.idx_oracle_bits.len() / words
    };
    for &slot in card.idx_oracle_dense {
        if slot >= 0 {
            if slot as usize >= o_dense_rows {
                bail!("idx.oracle.dense slot {slot} >= {o_dense_rows}");
            }
        } else if (!slot) as usize >= o_sparse_runs {
            bail!("idx.oracle.dense sparse slot {} >= {o_sparse_runs}", !slot);
        }
    }
    below(
        "idx.oracle.post_items",
        card.idx_oracle_post_items,
        n as u64,
        false,
    )?;
    rising_runs(
        "idx.oracle.post_items",
        card.idx_oracle_post_off,
        card.idx_oracle_post_items,
    )?;
    zero_tail("idx.oracle.bits", card.idx_oracle_bits, o_dense_rows, n)?;
    Ok(())
}

fn check_line_indexes(stock: &StockView, lines: usize, line_words: usize) -> Result<()> {
    let priced = stock.idx_line_price_cents.len();
    if stock.idx_line_price_lines.len() != priced {
        bail!(
            "idx.line.price_lines holds {} items, not {priced}",
            stock.idx_line_price_lines.len()
        );
    }
    if priced > lines {
        bail!("idx.line.price_cents holds {priced} items, more than {lines} lines");
    }
    if stock.idx_line_price_cents.iter().any(|&c| c < 0)
        || stock.idx_line_price_cents.windows(2).any(|w| w[0] > w[1])
    {
        bail!("idx.line.price_cents isn't ascending non-negative");
    }
    below(
        "idx.line.price_lines",
        stock.idx_line_price_lines,
        lines as u64,
        false,
    )?;
    if priced == 0 {
        if !stock.idx_line_price_cp.is_empty() || !stock.idx_line_price_prefix.is_empty() {
            bail!("idx.line.price checkpoints present with 0 priced lines");
        }
    } else if !stock.idx_line_price_cp.is_empty() {
        ascending("idx.line.price_cp", stock.idx_line_price_cp)?;
        if stock.idx_line_price_cp[0] == 0
            || *stock.idx_line_price_cp.last().unwrap() != priced as u32
        {
            bail!("idx.line.price_cp endpoints don't match {priced} priced lines");
        }
        let rows = stock.idx_line_price_cp.len();
        if stock.idx_line_price_prefix.len() != rows * line_words {
            bail!(
                "section idx.line.price_prefix holds {} items, not {}",
                stock.idx_line_price_prefix.len(),
                rows * line_words
            );
        }
        zero_tail(
            "idx.line.price_prefix",
            stock.idx_line_price_prefix,
            rows,
            lines,
        )?;
    }

    if !stock.idx_line_finish.is_empty() {
        if stock.idx_line_finish.len() != 3 * line_words {
            bail!(
                "section idx.line.finish holds {} items, not {}",
                stock.idx_line_finish.len(),
                3 * line_words
            );
        }
        zero_tail("idx.line.finish", stock.idx_line_finish, 3, lines)?;
    }

    let langs = stock.stock_langs_off.len().saturating_sub(1);
    offsets(
        "idx.line.lang_post",
        stock.idx_line_lang_post_off,
        stock.idx_line_lang_post_items.len(),
    )?;
    if !stock.idx_line_lang_dense.is_empty() {
        if stock.idx_line_lang_dense.len() != langs {
            bail!(
                "section idx.line.lang_dense holds {} items, not {langs}",
                stock.idx_line_lang_dense.len()
            );
        }
        let sparse_runs = stock.idx_line_lang_post_off.len() - 1;
        let dense_rows = if line_words == 0 {
            0
        } else {
            if !stock.idx_line_lang_bits.len().is_multiple_of(line_words) {
                bail!("idx.line.lang_bits length isn't a multiple of {line_words}");
            }
            stock.idx_line_lang_bits.len() / line_words
        };
        for &slot in stock.idx_line_lang_dense {
            if slot >= 0 {
                if slot as usize >= dense_rows {
                    bail!("idx.line.lang_dense slot {slot} >= {dense_rows}");
                }
            } else if (!slot) as usize >= sparse_runs {
                bail!("idx.line.lang_dense sparse slot {} >= {sparse_runs}", !slot);
            }
        }
        below(
            "idx.line.lang_post_items",
            stock.idx_line_lang_post_items,
            lines as u64,
            false,
        )?;
        rising_runs(
            "idx.line.lang_post_items",
            stock.idx_line_lang_post_off,
            stock.idx_line_lang_post_items,
        )?;
        zero_tail(
            "idx.line.lang_bits",
            stock.idx_line_lang_bits,
            dense_rows,
            lines,
        )?;
    }
    Ok(())
}

fn has_arrival_flags(meta: &Value, shops: usize) -> bool {
    meta["shops"]["arrived"]
        .as_array()
        .is_some_and(|flags| flags.len() == shops && flags.iter().all(Value::is_boolean))
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use serde_json::json;

    use super::*;
    use crate::format::{self, Counts, Generation};
    use crate::layout::CardSections;
    use crate::testing::{TempDir, empty_sections};

    fn checked(damage: impl FnOnce(&mut CardSections)) -> Result<()> {
        checked_with_meta(json!(Generation::named(1)), damage)
    }

    fn checked_with_meta(
        meta_generation: Value,
        damage: impl FnOnce(&mut CardSections),
    ) -> Result<()> {
        let shops = json!({ "slug": [], "arrived": [] });
        checked_snapshot(meta_generation, shops, damage)
    }

    fn checked_snapshot(
        meta_generation: Value,
        shops: Value,
        damage: impl FnOnce(&mut CardSections),
    ) -> Result<()> {
        let dir = TempDir::new();
        let path = dir.join("s.bin");
        write(&path, meta_generation, shops, damage);
        check(&Snapshot::open(&path).unwrap())
    }

    fn write(
        path: &Path,
        meta_generation: Value,
        shops: Value,
        damage: impl FnOnce(&mut CardSections),
    ) {
        let (mut card, stock) = empty_sections();
        card.tag_id = vec![[0; 16]];
        card.tag_child_off = vec![0, 0];
        card.tag_card_off = vec![0, 0];
        card.tag_illus_off = vec![0, 0];
        card.closed_null_index = vec![-1];
        damage(&mut card);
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
                "shops": shops,
            }))?;
            writer.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
            Ok((Generation::named(1), counts))
        })
        .unwrap();
    }

    #[test]
    fn requires_one_true_or_false_arrival_flag_for_each_shop() {
        let flags = |arrived: Value| json!({ "shops": { "arrived": arrived } });
        assert!(has_arrival_flags(&flags(json!([true, false])), 2));
        assert!(has_arrival_flags(&flags(json!([])), 0));
        assert!(!has_arrival_flags(&json!({ "shops": {} }), 0));
        assert!(!has_arrival_flags(&flags(json!([true])), 2));
        assert!(!has_arrival_flags(&flags(json!([1, 0])), 2));
        assert!(!has_arrival_flags(&flags(json!(null)), 0));
    }

    #[test]
    fn refuses_a_snapshot_whose_shops_have_no_arrival_flags() {
        for shops in [
            json!({ "slug": [] }),
            json!({ "slug": [], "arrived": [true] }),
        ] {
            let refused = checked_snapshot(json!(Generation::named(1)), shops.clone(), |_| {});
            assert_eq!(
                refused.unwrap_err().0,
                "meta_json's shops don't each have a stock arrival flag",
                "{shops}"
            );
        }
    }

    #[test]
    fn passes_a_whole_snapshot() {
        if let Err(e) = checked(|_| {}) {
            panic!("{e}");
        }
    }

    #[test]
    fn refuses_a_meta_generation_that_isnt_the_directorys() {
        for generation in [json!(Generation::named(2)), json!(1), json!("1")] {
            let refused = checked_with_meta(generation.clone(), |_| {});
            assert_eq!(
                refused.unwrap_err().0,
                "meta_json's generation isn't the directory's",
                "{generation}"
            );
        }
    }

    #[test]
    fn refuses_an_index_into_nothing() {
        for null_index in [0, -2] {
            let refused = checked(|card| card.closed_null_index = vec![null_index]);
            assert_eq!(
                refused.unwrap_err().0,
                format!("closed.null_index holds {null_index}, which indexes none of its 0 rows")
            );
        }
        let short = checked(|card| card.tag_child_off = vec![0]);
        assert_eq!(
            short.unwrap_err().0,
            "tag.child_off holds 1 offsets for 1 rows"
        );
        let dangling = checked(|card| {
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
