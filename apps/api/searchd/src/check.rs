use std::sync::OnceLock;
use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};

use serde::de::{self, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde_json::Value;

#[cfg(test)]
use crate::format::VERSION;
use crate::format::{Counts, Directory, LEGACY_VERSION, Snapshot};
use crate::layout::{
    COLOUR_MASKS, CardView, FINISH_ETCHED, IMAGE_MAX_TEMPLATE_TS, IMAGE_PAYLOAD_MASK,
    IMAGE_TAG_DFC, IMAGE_TAG_EXTRA, IMAGE_TAG_NONE, IMAGE_TAG_SHIFT, IMAGE_TAG_SINGLE, META_JSON,
    PRICE_STEPS, StockView, is_printing_column,
};
use crate::postings::{LISTED, Postings};
use crate::query::{get, rows::TOO_LONG};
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

/// Checks that a string pool's entries are strictly ascending in byte order without
/// allocating a `Vec<&[u8]>`.
fn ascending_pool(name: &str, off: &[u32], bytes: &[u8]) -> Result<()> {
    let mut windows = off.windows(2);
    let Some(first) = windows.next() else {
        return Ok(());
    };
    let mut prev = &bytes[first[0] as usize..first[1] as usize];
    for w in windows {
        let cur = &bytes[w[0] as usize..w[1] as usize];
        if prev >= cur {
            bail!("{name} isn't strictly ascending");
        }
        prev = cur;
    }
    Ok(())
}

/// Checks one chunk `[start..end)` of the `str` pool for strict ascending byte order
/// (including the boundary pair `(end - 1, end)` when `end < total`) and valid UTF-8.
/// Returns `(not_ascending, first_bad_utf8_index)`.
fn check_str_chunk(
    off: &[u32],
    bytes: &[u8],
    start: usize,
    end: usize,
    total: usize,
) -> (bool, Option<usize>) {
    let mut first_bad_utf8 = None;
    let mut windows = off[start..=end].windows(2);
    let Some(first_w) = windows.next() else {
        return (false, None);
    };
    let mut prev = &bytes[first_w[0] as usize..first_w[1] as usize];
    if std::str::from_utf8(prev).is_err() {
        first_bad_utf8 = Some(start);
    }
    for (offset, w) in windows.enumerate() {
        let cur = &bytes[w[0] as usize..w[1] as usize];
        if prev >= cur {
            return (true, None);
        }
        if first_bad_utf8.is_none() && std::str::from_utf8(cur).is_err() {
            first_bad_utf8 = Some(start + 1 + offset);
        }
        prev = cur;
    }
    if end < total {
        let next = &bytes[off[end] as usize..off[end + 1] as usize];
        if prev >= next {
            return (true, None);
        }
    }
    (false, first_bad_utf8)
}

fn finish_str_checks(off: &[u32], bytes: &[u8], chunks: &[(bool, Option<usize>)]) -> Result<()> {
    if chunks.iter().any(|&(not_asc, _)| not_asc) {
        bail!("str isn't strictly ascending");
    }
    if let Some(bad_idx) = chunks.iter().find_map(|&(_, bad)| bad) {
        let bad = &bytes[off[bad_idx] as usize..off[bad_idx + 1] as usize];
        bail!("string {:?} isn't UTF-8", String::from_utf8_lossy(bad));
    }
    Ok(())
}

fn check_jobs() -> usize {
    std::thread::available_parallelism().map_or(1, |n| n.get().min(4))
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
    if card
        .sug_stripped_text
        .windows(2)
        .zip(card.sug_stripped_rank.windows(2))
        .any(|(t, r)| (t[0], r[0]) >= (t[1], r[1]))
    {
        bail!("sug.stripped isn't strictly ascending");
    }
    if card
        .sug_acronym_text
        .windows(2)
        .zip(card.sug_acronym_rank.windows(2))
        .any(|(t, r)| (t[0], r[0]) >= (t[1], r[1]))
    {
        bail!("sug.acronym isn't strictly ascending");
    }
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
    if let Some(bad) = card
        .sug_word_key_items
        .iter()
        .map(|&i| (i & 0xFFFF) as u16)
        .find(|&v| usize::from(v) >= words)
    {
        bail!("sug.word_key.items holds {bad}, which indexes none of its {words} rows");
    }
    if let Some(bad) = card
        .sug_name_key_items
        .iter()
        .map(|&i| (i & 0xFFFF) as u16)
        .find(|&v| usize::from(v) >= names)
    {
        bail!("sug.name_key.items holds {bad}, which indexes none of its {names} rows");
    }
    Ok(())
}

/// Checks that every `p.sid` UUID is unique. Uses 256-way first-byte radix bucketing
/// on large tables so each bucket fits in L1 cache.
fn check_unique_sids(sids: &[[u8; 16]]) -> Result<()> {
    if sids.len() < 4096 {
        let mut sorted = sids.to_vec();
        sorted.sort_unstable();
        return ascending("p.sid, once sorted,", &sorted);
    }
    let mut counts = [0usize; 256];
    for sid in sids {
        counts[sid[0] as usize] += 1;
    }
    let mut buckets: Vec<Vec<[u8; 16]>> = counts.iter().map(|&n| Vec::with_capacity(n)).collect();
    for &sid in sids {
        buckets[sid[0] as usize].push(sid);
    }
    for mut bucket in buckets {
        if bucket.len() > 1 {
            bucket.sort_unstable();
            if bucket.windows(2).any(|w| w[0] == w[1]) {
                bail!("p.sid, once sorted, isn't strictly ascending");
            }
        }
    }
    Ok(())
}

/// Checks that each printing is listed once and lies where builder::order puts it.
fn check_order(card: &CardView) -> Result<()> {
    check_unique_sids(card.p_sid)?;
    let cards = card.card_rank.len();
    let (mut before, mut seen) = (None, vec![false; cards]);
    for run in card.p_card.chunk_by(|a, b| a == b).scan(0, |at, run| {
        *at += run.len();
        Some(*at - run.len()..*at)
    }) {
        let id = card.p_card[run.start] as usize;
        if id >= cards {
            bail!("p.card holds {id}, which indexes none of its {cards} rows");
        }
        if std::mem::replace(&mut seen[id], true) {
            bail!("card {id}'s printings aren't together");
        }
        let name = card.p_name_rank[run.clone()].iter().min();
        let key = (name, card.card_rank[id]);
        if before.is_some_and(|before| before >= key) {
            bail!("printing {} isn't in name order", run.start);
        }
        before = Some(key);
        ascending("a card's rank.tail", &card.rank_tail[run])?;
    }
    Ok(())
}

/// The small subset of `meta_json` that `LoadedSnapshot` needs after checking.
pub struct MetaSummary {
    pub built_at_ms: Option<i64>,
    pub stock_at_ms: Option<i64>,
    pub hidden_tags: Vec<Value>,
}

pub fn check(snapshot: &Snapshot) -> Result<()> {
    check_and_parse_meta(snapshot).map(|_| ())
}

pub fn check_and_parse_meta(snapshot: &Snapshot) -> Result<MetaSummary> {
    snapshot.verify_checksums()?;
    let directory = snapshot.directory();
    let counts = &directory.counts;
    let card = CardView::load(snapshot)?;
    let stock = StockView::load(snapshot)?;
    check_card_part(directory.version, counts, &card)?;
    check_stock_part(counts, &stock)?;
    check_meta(directory, snapshot.raw(META_JSON)?, |sets| {
        below("p.own_set", card.p_own_set, sets as u64, true)
    })
}

/// Checks the stock sections and metadata of a stock-updated snapshot whose card part was
/// already verified and is being reused.
pub fn check_stock_tail(
    directory: &Directory,
    stock: &StockView,
    meta_bytes: &[u8],
    min_sets: usize,
) -> Result<MetaSummary> {
    check_stock_part(&directory.counts, stock)?;
    check_meta(directory, meta_bytes, |sets| {
        if min_sets > sets {
            bail!(
                "p.own_set holds {}, which indexes none of its {sets} rows",
                min_sets - 1
            );
        }
        Ok(())
    })
}

fn check_card_columns(version: u32, counts: &Counts, card: &CardView, n: usize) -> Result<()> {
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
    if version != LEGACY_VERSION {
        let image_extras = (card.image_off.len() - 1) as u64;
        for &code in card.image_code {
            let tag = code >> IMAGE_TAG_SHIFT;
            let payload = code & IMAGE_PAYLOAD_MASK;
            match tag {
                IMAGE_TAG_NONE if payload == 0 => {}
                IMAGE_TAG_SINGLE | IMAGE_TAG_DFC if payload <= IMAGE_MAX_TEMPLATE_TS => {}
                IMAGE_TAG_EXTRA if payload < image_extras => {}
                _ => bail!("image.code holds {code:#x}, which isn't a valid image code"),
            }
        }
    }
    for (name, bits, rows, items) in [
        ("bits.shown", card.bits_shown, 1, n),
        ("bits.extra", card.bits_extra, 1, n),
        ("bits.also_a", card.bits_also_a, 1, n),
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
    ] {
        zero_tail(name, bits, rows, items)?;
    }
    Ok(())
}

fn check_card_part(version: u32, counts: &Counts, card: &CardView) -> Result<()> {
    check_card_part_with_jobs(version, counts, card, check_jobs())
}

fn check_card_part_with_jobs(
    version: u32,
    counts: &Counts,
    card: &CardView,
    jobs: usize,
) -> Result<()> {
    let (n, words) = (counts.printings as usize, counts.words as usize);
    if words != n.div_ceil(64) {
        bail!("{words} words don't hold {n} printings");
    }
    let is_legacy = version == LEGACY_VERSION;
    for (name, len) in card.lengths() {
        let want = match name {
            "p.illus_off" => Some(n + 1),
            "image.code" => Some(if is_legacy { 0 } else { n }),
            _ if is_printing_column(name) => Some(n),
            _ if name.starts_with("bits.") => Some(words),
            "card.key" | "card.rank" | "card.prints" | "card.paper_prints" | "card.sets"
            | "card.paper_sets" | "card.illustrations" => Some(counts.cards as usize),
            "tag.id" => Some(counts.tags as usize),
            "closed.true" => Some(counts.closed_terms as usize * words),
            "closed.null_index" => Some(counts.closed_terms as usize),
            "closed.null" => Some(counts.closed_with_nulls as usize * words),
            "str.flags" => Some(counts.strings as usize),
            _ if name.starts_with("name.") => Some(counts.names as usize),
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
        ("types", card.types_off, card.types_bytes.len()),
        ("stats", card.stats_off, card.stats_values.len()),
        ("names", card.names_off, card.names_bytes.len()),
        ("flavors", card.flavors_off, card.flavors_bytes.len()),
        ("oracle", card.oracle_off, card.oracle_bytes.len()),
        (
            "oracle.trigram",
            card.oracle_trigram_off,
            card.oracle_trigram_items.len(),
        ),
    ] {
        offsets(name, off, items)?;
    }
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
        ("tag.name_off", card.tag_name_off, card.tag_name_keys.len()),
        ("tag.child_off", card.tag_child_off, counts.tags as usize),
        ("tag.card_off", card.tag_card_off, counts.tags as usize),
        ("tag.illus_off", card.tag_illus_off, counts.tags as usize),
        (
            "idx.folded_names.off",
            card.idx_folded_names_off,
            card.idx_folded_names_keys.len(),
        ),
    ] {
        if off.len() != rows + 1 {
            bail!("{name} holds {} offsets for {rows} rows", off.len());
        }
    }
    if is_legacy && card.image_off.len() != n + 1 {
        bail!(
            "image.off holds {} offsets for {n} rows",
            card.image_off.len()
        );
    }

    let str_count = card.str_off.len() - 1;
    if jobs <= 1 || (n < 1024 && str_count < 4096) {
        let str_res = check_str_chunk(card.str_off, card.str_bytes, 0, str_count, str_count);
        finish_str_checks(card.str_off, card.str_bytes, &[str_res])?;
        check_card_columns(version, counts, card, n)?;
        check_order(card)?;
        check_card_terms(card, n)?;
        return check_suggest(card);
    }

    enum Task {
        Terms,
        Order,
        Columns,
        Suggest,
        StrChunk(usize, usize, usize),
    }

    let str_chunks = if str_count == 0 {
        0
    } else {
        jobs.min(str_count.div_ceil(4096)).max(1)
    };
    let str_step = if str_chunks == 0 {
        0
    } else {
        str_count.div_ceil(str_chunks)
    };
    let mut tasks = Vec::with_capacity(4 + str_chunks);
    tasks.push(Task::Terms);
    tasks.push(Task::Order);
    for chunk_idx in 0..str_chunks {
        let start = chunk_idx * str_step;
        let end = (start + str_step).min(str_count);
        if start < end {
            tasks.push(Task::StrChunk(chunk_idx, start, end));
        }
    }
    tasks.push(Task::Columns);
    tasks.push(Task::Suggest);

    let str_chunk_count = tasks
        .iter()
        .filter(|t| matches!(t, Task::StrChunk(..)))
        .count();
    let str_results: Vec<OnceLock<(bool, Option<usize>)>> =
        (0..str_chunk_count).map(|_| OnceLock::new()).collect();
    let cols_res = OnceLock::new();
    let order_res = OnceLock::new();
    let terms_res = OnceLock::new();
    let suggest_res = OnceLock::new();

    let next = AtomicUsize::new(0);
    let workers = jobs.min(tasks.len());
    let work = || {
        loop {
            let idx = next.fetch_add(1, AtomicOrdering::Relaxed);
            let Some(task) = tasks.get(idx) else {
                break;
            };
            match *task {
                Task::Terms => {
                    let _ = terms_res.set(check_card_terms(card, n));
                }
                Task::Order => {
                    let _ = order_res.set(check_order(card));
                }
                Task::Columns => {
                    let _ = cols_res.set(check_card_columns(version, counts, card, n));
                }
                Task::Suggest => {
                    let _ = suggest_res.set(check_suggest(card));
                }
                Task::StrChunk(chunk_idx, start, end) => {
                    let _ = str_results[chunk_idx].set(check_str_chunk(
                        card.str_off,
                        card.str_bytes,
                        start,
                        end,
                        str_count,
                    ));
                }
            }
        }
    };
    std::thread::scope(|scope| {
        for _ in 1..workers {
            scope.spawn(work);
        }
        work();
    });

    let str_checked: Vec<(bool, Option<usize>)> = str_results
        .into_iter()
        .map(|cell| cell.into_inner().unwrap())
        .collect();
    finish_str_checks(card.str_off, card.str_bytes, &str_checked)?;
    cols_res.into_inner().unwrap()?;
    order_res.into_inner().unwrap()?;
    terms_res.into_inner().unwrap()?;
    suggest_res.into_inner().unwrap()
}

fn check_stock_part(counts: &Counts, stock: &StockView) -> Result<()> {
    let (n, words) = (counts.printings as usize, counts.words as usize);
    if words != n.div_ceil(64) {
        bail!("{words} words don't hold {n} printings");
    }
    let line_words = (counts.lines as usize).div_ceil(64);
    for (name, len) in stock.lengths() {
        let want = match name {
            "stock.line_start" => Some(n + 1),
            _ if name.starts_with("bits.") => Some(words),
            "stock.shop_bits" => Some(line_words * counts.shops as usize),
            "stock.shop_printings" => Some(words * counts.shops as usize),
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
    for (name, off, rows) in [
        ("shop.slug.off", stock.shop_slug_off, counts.shops as usize),
        ("shop.name.off", stock.shop_name_off, counts.shops as usize),
    ] {
        if off.len() != rows + 1 {
            bail!("{name} holds {} offsets for {rows} rows", off.len());
        }
    }
    let langs = stock.stock_langs_off.len().saturating_sub(1);
    for (name, items, bound) in [
        ("stock.printing", stock.stock_printing, counts.printings),
        ("stock.shop", stock.stock_shop, counts.shops),
        ("stock.lang", stock.stock_lang, langs as u64),
    ] {
        below(name, items, bound, false)?;
    }
    for (name, bits, rows, items) in [
        ("bits.with_lines", stock.stock_with_lines, 1, n),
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
    check_stock_terms(stock)?;
    for (i, ends) in stock.stock_line_start.windows(2).enumerate() {
        let lines = &stock.stock_printing[ends[0] as usize..ends[1] as usize];
        if lines.iter().any(|&printing| printing as usize != i)
            || get(stock.stock_with_lines, i) == lines.is_empty()
        {
            bail!("printing {i}'s listings aren't where stock.line_start says");
        }
    }
    Ok(())
}

macro_rules! ignore_other_json {
    ($default:expr; $($kind:ident),* $(,)?) => {
        $(ignore_other_json!(@one $default, $kind);)*
    };
    (@one $default:expr, bool) => {
        fn visit_bool<E>(self, _: bool) -> std::result::Result<Self::Value, E> { Ok($default) }
    };
    (@one $default:expr, i64) => {
        fn visit_i64<E>(self, _: i64) -> std::result::Result<Self::Value, E> { Ok($default) }
    };
    (@one $default:expr, u64) => {
        fn visit_u64<E>(self, _: u64) -> std::result::Result<Self::Value, E> { Ok($default) }
    };
    (@one $default:expr, f64) => {
        fn visit_f64<E>(self, _: f64) -> std::result::Result<Self::Value, E> { Ok($default) }
    };
    (@one $default:expr, str) => {
        fn visit_str<E>(self, _: &str) -> std::result::Result<Self::Value, E> { Ok($default) }
    };
    (@one $default:expr, unit) => {
        fn visit_unit<E>(self) -> std::result::Result<Self::Value, E> { Ok($default) }
    };
    (@one $default:expr, seq) => {
        fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<Self::Value, A::Error> {
            while seq.next_element::<IgnoredAny>()?.is_some() {}
            Ok($default)
        }
    };
    (@one $default:expr, map) => {
        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> std::result::Result<Self::Value, A::Error> {
            while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
            Ok($default)
        }
    };
}

/// Counts elements in a JSON array without allocating them; returns 0 for any non-array.
#[derive(Default)]
struct ArrayLen(usize);

impl<'de> de::Deserialize<'de> for ArrayLen {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = ArrayLen;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_seq<A: SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> std::result::Result<Self::Value, A::Error> {
                let mut count = 0;
                while seq.next_element::<IgnoredAny>()?.is_some() {
                    count += 1;
                }
                Ok(ArrayLen(count))
            }
            ignore_other_json!(ArrayLen(0); bool, i64, u64, f64, str, unit, map);
        }
        deserializer.deserialize_any(V)
    }
}

/// Some(n) iff the JSON value is an array of `n` booleans; None otherwise.
#[derive(Default)]
struct BoolArrayLen(Option<usize>);

impl<'de> de::Deserialize<'de> for BoolArrayLen {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct MaybeBool(bool);
        impl<'de> de::Deserialize<'de> for MaybeBool {
            fn deserialize<D: Deserializer<'de>>(
                deserializer: D,
            ) -> std::result::Result<Self, D::Error> {
                struct V;
                impl<'de> Visitor<'de> for V {
                    type Value = MaybeBool;
                    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                        f.write_str("any JSON value")
                    }
                    fn visit_bool<E>(self, _: bool) -> std::result::Result<Self::Value, E> {
                        Ok(MaybeBool(true))
                    }
                    ignore_other_json!(MaybeBool(false); i64, u64, f64, str, unit, seq, map);
                }
                deserializer.deserialize_any(V)
            }
        }
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = BoolArrayLen;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_seq<A: SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> std::result::Result<Self::Value, A::Error> {
                let mut count = 0;
                let mut all_bool = true;
                while let Some(MaybeBool(is_bool)) = seq.next_element::<MaybeBool>()? {
                    all_bool &= is_bool;
                    count += 1;
                }
                Ok(BoolArrayLen(all_bool.then_some(count)))
            }
            ignore_other_json!(BoolArrayLen(None); bool, i64, u64, f64, str, unit, map);
        }
        deserializer.deserialize_any(V)
    }
}

/// Reads a JSON string or ignores any other JSON value (like `Value::as_str`).
#[derive(Default)]
struct OptString(Option<String>);

impl<'de> de::Deserialize<'de> for OptString {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = OptString;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_str<E>(self, v: &str) -> std::result::Result<Self::Value, E> {
                Ok(OptString(Some(v.to_owned())))
            }
            fn visit_string<E>(self, v: String) -> std::result::Result<Self::Value, E> {
                Ok(OptString(Some(v)))
            }
            ignore_other_json!(OptString(None); bool, i64, u64, f64, unit, seq, map);
        }
        deserializer.deserialize_any(V)
    }
}

/// Reads an i64 integer or ignores any other JSON value (like `Value::as_i64`).
#[derive(Default)]
struct OptI64(Option<i64>);

impl<'de> de::Deserialize<'de> for OptI64 {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = OptI64;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_i64<E>(self, v: i64) -> std::result::Result<Self::Value, E> {
                Ok(OptI64(Some(v)))
            }
            fn visit_u64<E>(self, v: u64) -> std::result::Result<Self::Value, E> {
                Ok(OptI64(i64::try_from(v).ok()))
            }
            ignore_other_json!(OptI64(None); bool, f64, str, unit, seq, map);
        }
        deserializer.deserialize_any(V)
    }
}

/// Reads an array of JSON values or ignores any non-array (like `Value::as_array`).
#[derive(Default)]
struct OptValues(Vec<Value>);

impl<'de> de::Deserialize<'de> for OptValues {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = OptValues;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_seq<A: SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> std::result::Result<Self::Value, A::Error> {
                let mut out = Vec::new();
                while let Some(v) = seq.next_element::<Value>()? {
                    out.push(v);
                }
                Ok(OptValues(out))
            }
            ignore_other_json!(OptValues(Vec::new()); bool, i64, u64, f64, str, unit, map);
        }
        deserializer.deserialize_any(V)
    }
}

#[derive(Default)]
struct MetaSets {
    code: usize,
}

impl<'de> de::Deserialize<'de> for MetaSets {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = MetaSets;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_map<A: MapAccess<'de>>(
                self,
                mut map: A,
            ) -> std::result::Result<Self::Value, A::Error> {
                let mut code = 0;
                while let Some(key) = map.next_key::<&str>()? {
                    if key == "code" {
                        code = map.next_value::<ArrayLen>()?.0;
                    } else {
                        let _: IgnoredAny = map.next_value()?;
                    }
                }
                Ok(MetaSets { code })
            }
            ignore_other_json!(MetaSets::default(); bool, i64, u64, f64, str, unit, seq);
        }
        deserializer.deserialize_any(V)
    }
}

#[derive(Default)]
struct MetaShops {
    slug: usize,
    arrived: Option<usize>,
}

impl<'de> de::Deserialize<'de> for MetaShops {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = MetaShops;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_map<A: MapAccess<'de>>(
                self,
                mut map: A,
            ) -> std::result::Result<Self::Value, A::Error> {
                let mut shops = MetaShops::default();
                while let Some(key) = map.next_key::<&str>()? {
                    match key {
                        "slug" => shops.slug = map.next_value::<ArrayLen>()?.0,
                        "arrived" => shops.arrived = map.next_value::<BoolArrayLen>()?.0,
                        _ => {
                            let _: IgnoredAny = map.next_value()?;
                        }
                    }
                }
                Ok(shops)
            }
            ignore_other_json!(MetaShops::default(); bool, i64, u64, f64, str, unit, seq);
        }
        deserializer.deserialize_any(V)
    }
}

#[derive(Default)]
struct ParsedMeta {
    sets: MetaSets,
    closed_keys: usize,
    shops: MetaShops,
    generation: Option<String>,
    built_at_ms: Option<i64>,
    stock_at_ms: Option<i64>,
    hidden_tags: Vec<Value>,
}

impl<'de> de::Deserialize<'de> for ParsedMeta {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = ParsedMeta;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_map<A: MapAccess<'de>>(
                self,
                mut map: A,
            ) -> std::result::Result<Self::Value, A::Error> {
                let mut out = ParsedMeta::default();
                while let Some(key) = map.next_key::<&str>()? {
                    match key {
                        "sets" => out.sets = map.next_value()?,
                        "closedKeys" => out.closed_keys = map.next_value::<ArrayLen>()?.0,
                        "shops" => out.shops = map.next_value()?,
                        "generation" => out.generation = map.next_value::<OptString>()?.0,
                        "builtAtMs" => out.built_at_ms = map.next_value::<OptI64>()?.0,
                        "stockAtMs" => out.stock_at_ms = map.next_value::<OptI64>()?.0,
                        "hiddenTags" => out.hidden_tags = map.next_value::<OptValues>()?.0,
                        _ => {
                            let _: IgnoredAny = map.next_value()?;
                        }
                    }
                }
                Ok(out)
            }
            ignore_other_json!(ParsedMeta::default(); bool, i64, u64, f64, str, unit, seq);
        }
        deserializer.deserialize_any(V)
    }
}

fn check_meta(
    directory: &Directory,
    meta_bytes: &[u8],
    check_sets: impl FnOnce(usize) -> Result<()>,
) -> Result<MetaSummary> {
    let counts = &directory.counts;
    let meta: ParsedMeta = serde_json::from_slice(meta_bytes)?;
    check_sets(meta.sets.code)?;
    let keys = meta.closed_keys;
    let shops = meta.shops.slug;
    if keys as u64 != counts.closed_terms || shops as u64 != counts.shops {
        bail!("meta_json's {keys} closed keys and {shops} shops don't match the counts");
    }
    if meta.shops.arrived != Some(shops) {
        bail!("meta_json's shops don't each have a stock arrival flag");
    }
    if meta.generation.as_deref() != Some(directory.generation.as_str()) {
        bail!("meta_json's generation isn't the directory's");
    }
    Ok(MetaSummary {
        built_at_ms: meta.built_at_ms,
        stock_at_ms: meta.stock_at_ms,
        hidden_tags: meta.hidden_tags,
    })
}

/// Checks that postings give each index as many terms as `terms` does, and that they
/// hold no row past `rows`.
fn check_postings(name: &str, postings: &Postings, rows: usize, terms: &[usize]) -> Result<()> {
    let part = |part: &str| format!("{name}.{part}");
    let mut starts = vec![0];
    for count in terms {
        starts.push(starts[starts.len() - 1] + *count as u32);
    }
    if postings.first != starts {
        bail!("{} is {:?}, not {starts:?}", part("first"), postings.first);
    }
    let total: usize = terms.iter().sum();
    if postings.place.len() != total || postings.off.len() != total + 1 {
        bail!("{name} doesn't have a place and a list for each of its {total} terms");
    }
    let mut bitsets = 0;
    for &place in postings.place.iter().filter(|&&place| place != LISTED) {
        if place != bitsets {
            bail!("{} holds {place}, not {bitsets}", part("place"));
        }
        bitsets += 1;
    }
    if postings.bits.len() != bitsets as usize * postings.words {
        bail!("{} doesn't hold {bitsets} bitsets", part("bits"));
    }
    zero_tail(&part("bits"), postings.bits, bitsets as usize, rows)?;
    offsets(name, postings.off, postings.items.len())?;
    below(&part("items"), postings.items, rows as u64, false)?;
    rising_runs(&part("items"), postings.off, postings.items)
}

/// Checks what searches look card terms up in.
fn check_card_terms(card: &CardView, printings: usize) -> Result<()> {
    let texts = |off: &[u32]| off.len() - 1;
    let colours = 1 + 32 + COLOUR_MASKS.len();
    let (values, oracle_words) = (card.stats_values.len(), texts(card.oracle_off));
    let terms = [
        1 + texts(card.types_off),
        colours,
        colours,
        1 + 64,
        3 * values,
        4,
        36,
        2,
        card.idx_folded_name_ids.len(),
        2 * texts(card.flavors_off),
        oracle_words,
    ];
    if texts(card.names_off) != card.idx_folded_name_ids.len() {
        bail!("names.off doesn't give each folded name its text");
    }
    check_postings("terms", &card.postings(), printings, &terms)?;
    ascending_pool("types", card.types_off, card.types_bytes)?;
    if card.stats_off.len() != 5 {
        bail!("stats.off holds {} offsets, not 5", card.stats_off.len());
    }
    for w in card.stats_off.windows(2) {
        let values = &card.stats_values[w[0] as usize..w[1] as usize];
        if values.iter().any(|v| v.is_nan()) || !values.is_sorted_by(|a, b| a < b) {
            bail!("stats.values aren't numbers in order");
        }
    }
    for (name, off, bytes) in [
        ("names", card.names_off, card.names_bytes),
        ("flavors", card.flavors_off, card.flavors_bytes),
        ("oracle", card.oracle_off, card.oracle_bytes),
    ] {
        let nuls = memchr::memchr_iter(0, bytes).map(|at| at as u32 + 1);
        if !nuls.eq(off[1..].iter().copied()) {
            bail!("{name}'s texts don't each end at their only NUL");
        }
    }
    ascending("oracle.trigram.keys", card.oracle_trigram_keys)?;
    if card.oracle_trigram_off.len() != card.oracle_trigram_keys.len() + 1 {
        bail!("oracle.trigram.off doesn't give each key its words");
    }
    let (off, items) = (card.oracle_trigram_off, card.oracle_trigram_items);
    below("oracle.trigram.items", items, oracle_words as u64, false)?;
    rising_runs("oracle.trigram.items", off, items)
}

/// Checks what searches look listing terms up in.
fn check_stock_terms(stock: &StockView) -> Result<()> {
    let lines = stock.stock_printing.len();
    ascending_pool(
        "stock.langs",
        stock.stock_langs_off,
        stock.stock_langs_bytes,
    )?;
    let langs = stock.stock_langs_off.len().saturating_sub(1);
    let terms = [usize::from(FINISH_ETCHED) + 1, langs];
    check_postings("line_terms", &stock.postings(), lines, &terms)?;
    let priced = stock.priced_lines;
    below("priced.lines", priced, lines as u64, false)?;
    let price = |&l: &u32| (stock.stock_price_cents[l as usize], l);
    let cheapest = priced.first().map_or(0, |l| price(l).0);
    if cheapest < 0 || !priced.is_sorted_by(|a, b| price(a) < price(b)) {
        bail!("priced.lines aren't lines with a price, cheapest first");
    }
    let mut unpriced = priced.len() as u32..;
    for (l, &rank) in stock.stock_price_rank.iter().enumerate() {
        let is_place = if stock.stock_price_cents[l] < 0 {
            unpriced.next() == Some(rank)
        } else {
            priced.get(rank as usize) == Some(&(l as u32))
        };
        if !is_place {
            bail!("stock.price_rank holds {rank} for listing {l}, which isn't its place");
        }
    }
    if (stock.stock_text[priced.len()..].iter()).any(|text| text[15] >= TOO_LONG) {
        bail!("stock.text leaves out the text of a listing with no price");
    }
    if stock.priced_bits.len() != PRICE_STEPS * lines.div_ceil(64) {
        bail!("priced.bits doesn't hold {PRICE_STEPS} bitsets");
    }
    zero_tail("priced.bits", stock.priced_bits, PRICE_STEPS, lines)
}

#[cfg(test)]
mod laws;

#[cfg(test)]
mod tests {
    use std::path::Path;

    use serde_json::json;

    use super::*;
    use crate::format::{self, Counts, Generation};
    use crate::layout::CardSections;
    use crate::postings::Builder;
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
    fn refuses_a_snapshot_whose_shops_have_no_arrival_flags() {
        for shops in [
            json!({ "slug": [] }),
            json!({ "slug": [], "arrived": [true] }),
            json!({ "slug": [], "arrived": null }),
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
    fn refuses_damaged_postings() {
        let mut terms = Builder::new(130);
        terms.start(0);
        terms.add(&[0, 64, 128, 129]);
        terms.add(&[5, 129]);
        let (first, place, bits, off, items) = terms.finish().unwrap();
        let whole = Postings {
            words: 3,
            first: &first,
            place: &place,
            bits: &bits,
            off: &off,
            items: &items,
        };
        let refused = |postings: &Postings| check_postings("terms", postings, 130, &[2]).is_err();
        assert!(!refused(&whole));
        let damaged = [
            (
                "too few terms",
                Postings {
                    first: &[0, 1],
                    ..whole
                },
            ),
            (
                "no such bitset",
                Postings {
                    place: &[1, LISTED],
                    ..whole
                },
            ),
            (
                "half a bitset",
                Postings {
                    bits: &bits[1..],
                    ..whole
                },
            ),
            (
                "a row past the last",
                Postings {
                    bits: &[1, 1, 1 << 2],
                    ..whole
                },
            ),
            (
                "a list past the last",
                Postings {
                    off: &[0, 0, 3],
                    ..whole
                },
            ),
            (
                "a listed row past the last",
                Postings {
                    items: &[5, 130],
                    ..whole
                },
            ),
            (
                "a row twice",
                Postings {
                    items: &[5, 5],
                    ..whole
                },
            ),
        ];
        for (what, postings) in damaged {
            assert!(refused(&postings), "{what}");
        }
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

    #[test]
    fn refuses_invalid_image_codes() {
        let with_code = |code: u64, extras: &[&[u8]]| {
            let (mut card, _) = crate::testing::blank_sections(1);
            card.image_code = vec![code];
            card.image_off = vec![0];
            card.image_json.clear();
            for item in extras {
                card.image_json.extend_from_slice(item);
                card.image_off.push(card.image_json.len() as u32);
            }
            let counts = Counts {
                printings: 1,
                words: 1,
                cards: 1,
                ..Counts::default()
            };
            check_card_part_with_jobs(VERSION, &counts, &card.view(), 1)
        };
        assert!(with_code(IMAGE_TAG_NONE << IMAGE_TAG_SHIFT, &[]).is_ok());
        assert!(
            with_code(
                (IMAGE_TAG_SINGLE << IMAGE_TAG_SHIFT) | IMAGE_MAX_TEMPLATE_TS,
                &[]
            )
            .is_ok()
        );
        assert!(
            with_code(
                (IMAGE_TAG_DFC << IMAGE_TAG_SHIFT) | IMAGE_MAX_TEMPLATE_TS,
                &[]
            )
            .is_ok()
        );
        assert!(with_code(IMAGE_TAG_EXTRA << IMAGE_TAG_SHIFT, &[b"[]"]).is_ok());
        for bad in [
            (IMAGE_TAG_NONE << IMAGE_TAG_SHIFT) | 1,
            (IMAGE_TAG_SINGLE << IMAGE_TAG_SHIFT) | (IMAGE_MAX_TEMPLATE_TS + 1),
            (IMAGE_TAG_DFC << IMAGE_TAG_SHIFT) | (IMAGE_MAX_TEMPLATE_TS + 1),
            IMAGE_TAG_EXTRA << IMAGE_TAG_SHIFT,
            (IMAGE_TAG_EXTRA << IMAGE_TAG_SHIFT) | 1,
        ] {
            let err = with_code(bad, &[]).unwrap_err();
            assert!(
                err.0.contains("isn't a valid image code"),
                "{bad:#x}: {err}"
            );
        }

        // Legacy LCBNAT07 checks require image.code empty and image.off of length n + 1.
        let (mut legacy, _) = crate::testing::blank_sections(2);
        legacy.image_code.clear();
        legacy.image_off = vec![0, 4, 8];
        legacy.image_json = b"nullnull".to_vec();
        let counts = Counts {
            printings: 2,
            words: 1,
            cards: 1,
            ..Counts::default()
        };
        check_card_part_with_jobs(LEGACY_VERSION, &counts, &legacy.view(), 1).unwrap();

        legacy.image_off = vec![0, 8];
        let err =
            check_card_part_with_jobs(LEGACY_VERSION, &counts, &legacy.view(), 1).unwrap_err();
        assert_eq!(err.0, "image.off holds 2 offsets for 2 rows");
    }

    #[test]
    fn parallel_str_pool_check_catches_chunk_boundary_order_and_utf8_errors() {
        let mut bytes = Vec::new();
        let mut off = vec![0u32];
        let count = 10_000usize;
        for i in 0..count {
            let s = format!("s{i:06}");
            bytes.extend_from_slice(s.as_bytes());
            off.push(bytes.len() as u32);
        }

        let check_chunks = |off: &[u32], bytes: &[u8]| {
            let total = off.len() - 1;
            let step = total.div_ceil(4);
            let results: Vec<_> = (0..4)
                .map(|c| {
                    let start = c * step;
                    let end = (start + step).min(total);
                    check_str_chunk(off, bytes, start, end, total)
                })
                .collect();
            finish_str_checks(off, bytes, &results)
        };
        check_chunks(&off, &bytes).unwrap();

        // Duplicate right across chunk 0 -> chunk 1 boundary (index 2499 and 2500).
        let mut dup_bytes = bytes.clone();
        let a = off[2499] as usize..off[2500] as usize;
        let b = off[2500] as usize..off[2501] as usize;
        let copied = dup_bytes[a].to_vec();
        dup_bytes[b].copy_from_slice(&copied);
        let err = check_chunks(&off, &dup_bytes).unwrap_err();
        assert_eq!(err.0, "str isn't strictly ascending");

        // Invalid UTF-8 in chunk 2 while still strictly ascending in bytes (0xff > 's').
        let mut bad_utf8 = bytes.clone();
        let last_start = off[count - 1] as usize;
        bad_utf8[last_start] = 0xff;
        let err = check_chunks(&off, &bad_utf8).unwrap_err();
        assert!(err.0.contains("isn't UTF-8"), "{err}");

        // Ascending error takes precedence over an earlier UTF-8 error in chunk 0.
        let mut both_bad = dup_bytes;
        let first_end = off[1] as usize;
        both_bad[first_end - 1] = 0xff;
        let err = check_chunks(&off, &both_bad).unwrap_err();
        assert_eq!(err.0, "str isn't strictly ascending");
    }

    #[test]
    fn parallel_check_card_part_matches_serial_on_large_snapshot() {
        let (mut card, _) = empty_sections();
        let count = 5000usize;
        card.str_off = Vec::with_capacity(count + 1);
        card.str_off.push(0);
        for i in 0..count {
            let s = format!("str{i:06}");
            card.str_bytes.extend_from_slice(s.as_bytes());
            card.str_off.push(card.str_bytes.len() as u32);
        }
        card.str_flags = vec![0; count];
        let counts = Counts {
            strings: count as u64,
            ..Counts::default()
        };
        let view = card.view();
        check_card_part_with_jobs(VERSION, &counts, &view, 1).unwrap();
        check_card_part_with_jobs(VERSION, &counts, &view, 4).unwrap();
    }
}
