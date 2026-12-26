//! Puts a snapshot's printings in name order, a card's together and in the order searches
//! prefer them. A card is then one run of bits, so a search counts cards with whole-word
//! arithmetic, and a page of results reads neighbouring rows.

use std::sync::Mutex;

use crate::layout::{CardSections, is_printing_column};
use crate::query::{ones, set};
use crate::{Error, Result, bail, json_out};

const BITSET_CHUNK_ROWS: usize = 32;
const RENDER_MIN_CHUNK: usize = 4096;

/// Reorders every section that holds or names printings, and gives each printing's new
/// place by its old one.
pub fn by_name(c: &mut CardSections) -> Vec<u32> {
    by_name_parallel(c, 1)
}

/// Reorders every section that holds or names printings, using up to `jobs` threads.
/// With `jobs <= 1`, runs strictly single-threaded with no extra threads spawned.
pub fn by_name_parallel(c: &mut CardSections, jobs: usize) -> Vec<u32> {
    let n = c.p_sid.len();
    // Some printings of a card go by another name. The card goes by its first.
    let mut card_name = vec![u32::MAX; c.card_rank.len()];
    for (&card, &rank) in c.p_card.iter().zip(&c.p_name_rank) {
        let first = &mut card_name[card as usize];
        *first = rank.min(*first);
    }
    let mut keyed: Vec<(u32, u32, u32, u32)> = (0..n as u32)
        .map(|i| {
            let card = c.p_card[i as usize] as usize;
            (
                card_name[card],
                c.card_rank[card],
                c.rank_tail[i as usize],
                i,
            )
        })
        .collect();
    keyed.sort_unstable();
    let order: Vec<u32> = keyed.into_iter().map(|(_, _, _, i)| i).collect();
    let mut place = vec![0u32; n];
    for (at, &i) in order.iter().enumerate() {
        place[i as usize] = at as u32;
    }

    let words = n.div_ceil(64);
    if jobs <= 1 {
        c.permute_rows(is_printing_column, &order);
        for bits in [
            &mut c.bits_shown,
            &mut c.bits_extra,
            &mut c.bits_also_a,
            &mut c.closed_true,
            &mut c.closed_null,
        ] {
            permute_bitsets_serial(bits, words, &place);
        }
        (c.p_illus_off, c.p_illus_items) = regroup(&c.p_illus_off, &c.p_illus_items, &order);
        remap_illus_printings(&c.illus_print_off, &mut c.illus_print_items, &place);
        (c.image_off, c.image_json) = regroup(&c.image_off, &c.image_json, &order);
        return place;
    }

    permute_sections_parallel(c, &order, &place, words, jobs);
    place
}

trait PermuteCol: Send {
    fn permute_with(&mut self, order: &[u32]);
}

impl<T: Copy + Send> PermuteCol for Vec<T> {
    fn permute_with(&mut self, order: &[u32]) {
        *self = order.iter().map(|&i| self[i as usize]).collect();
    }
}

fn permute_bitset_chunk(src: &[u64], dst: &mut [u64], words: usize, place: &[u32]) {
    for (row, moved) in src.chunks_exact(words).zip(dst.chunks_exact_mut(words)) {
        for i in ones(row) {
            set(moved, place[i] as usize);
        }
    }
}

fn permute_bitsets_serial(bits: &mut Vec<u64>, words: usize, place: &[u32]) {
    if bits.is_empty() || words == 0 {
        return;
    }
    let mut out = vec![0u64; bits.len()];
    permute_bitset_chunk(bits, &mut out, words, place);
    *bits = out;
}

fn remap_illus_printings(off: &[u32], items: &mut [u32], place: &[u32]) {
    for group in off.windows(2) {
        let printings = &mut items[group[0] as usize..group[1] as usize];
        for i in printings.iter_mut() {
            *i = place[*i as usize];
        }
        printings.sort_unstable();
    }
}

/// Exhaustively destructures `CardSections` so adding any printing column requires
/// classifying it here at compile time, then permutes columns, bitsets, and grouped
/// sections in parallel across at most `jobs` threads.
fn permute_sections_parallel(
    c: &mut CardSections,
    order: &[u32],
    place: &[u32],
    words: usize,
    jobs: usize,
) {
    let CardSections {
        // Printing columns (`p.*` except `p.illus_*`, and `rank.*`).
        p_sid,
        p_card,
        p_oracle_null,
        p_name,
        p_name_rank,
        p_set_code,
        p_own_set,
        p_collector_number,
        p_collector_value,
        p_setnum_rank,
        p_released,
        p_spoiled,
        p_year,
        p_lang,
        p_promo,
        p_rarity,
        p_edhrec,
        p_penny,
        p_rarity_place,
        p_artist_rank,
        p_is_default,
        p_ub,
        p_price,
        p_price_nonfoil,
        p_price_foil,
        p_price_etched,
        p_mv1,
        p_power,
        p_toughness,
        p_colour_place,
        p_art_key,
        p_type_line,
        p_f_oracle,
        p_f_full,
        p_f_tilde,
        p_f_tilde_full,
        p_f_flavor,
        p_front_flavor,
        p_layout,
        p_folded_keywords,
        p_folded_artist,
        p_artist_count,
        p_watermarks,
        p_border,
        p_face_colors,
        p_color_identity,
        p_produced_mana,
        p_f_mv,
        p_f_pow,
        p_f_tou,
        p_f_loy,
        p_f_cost,
        p_f_perm_cost,
        p_games,
        p_exact_names,
        p_flavor_present,
        p_flavor_folded,
        p_name_matched,
        p_flavor_whole_matched,
        p_name_phrase,
        p_flavor_front_phrase,
        p_folded_name,
        rank_tail,
        rank_oldest,
        rank_newest,
        rank_promo,
        rank_atypical,
        // Bitsets and grouped sections permuted separately.
        bits_shown,
        bits_extra,
        bits_also_a,
        closed_true,
        closed_null,
        p_illus_off,
        p_illus_items,
        illus_print_off,
        illus_print_items,
        image_off,
        image_json,
        // Non-printing sections (untouched by `by_name`).
        str_off: _,
        str_bytes: _,
        str_flags: _,
        tup_off: _,
        tup_items: _,
        ntup_off: _,
        ntup_items: _,
        row_off: _,
        row_json: _,
        cn_ids: _,
        cn_off: _,
        cn_bytes: _,
        card_key: _,
        card_rank: _,
        card_prints: _,
        card_paper_prints: _,
        card_sets: _,
        card_paper_sets: _,
        card_illustrations: _,
        tag_id: _,
        tag_name_keys: _,
        tag_name_off: _,
        tag_name_items: _,
        tag_child_off: _,
        tag_child_items: _,
        tag_card_off: _,
        tag_card_items: _,
        tag_illus_off: _,
        tag_illus_items: _,
        closed_null_index: _,
        name_card: _,
        name_name: _,
        name_face: _,
        name_folded: _,
        name_spaced: _,
        name_name_matched: _,
        name_prior: _,
        name_face_place: _,
        name_face_length: _,
        name_front: _,
        name_kind: _,
        name_sets: _,
        name_game_changer: _,
        name_word_count: _,
        name_rank: _,
        name_by_rank: _,
        name_by_folded: _,
        sug_stripped_text: _,
        sug_stripped_rank: _,
        sug_acronym_text: _,
        sug_acronym_rank: _,
        sug_acronym_spoken: _,
        sug_word: _,
        sug_word_rarity: _,
        sug_word_first_count: _,
        sug_word_first_min_prior: _,
        sug_word_off: _,
        sug_word_ranks: _,
        sug_word_key_off: _,
        sug_word_key_items: _,
        sug_name_key_off: _,
        sug_name_key_items: _,
        sug_run_keys: _,
        sug_run_off: _,
        sug_run_ranks: _,
        idx_folded_name_ids: _,
        idx_folded_names_keys: _,
        idx_folded_names_off: _,
        idx_folded_names_items: _,
        terms_first: _,
        terms_place: _,
        terms_bits: _,
        terms_off: _,
        terms_items: _,
        types_off: _,
        types_bytes: _,
        stats_off: _,
        stats_values: _,
        names_off: _,
        names_bytes: _,
        flavors_off: _,
        flavors_bytes: _,
        oracle_off: _,
        oracle_bytes: _,
        oracle_trigram_keys: _,
        oracle_trigram_items: _,
        oracle_trigram_off: _,
    } = c;

    let columns: [&mut dyn PermuteCol; 67] = [
        p_sid,
        p_card,
        p_oracle_null,
        p_name,
        p_name_rank,
        p_set_code,
        p_own_set,
        p_collector_number,
        p_collector_value,
        p_setnum_rank,
        p_released,
        p_spoiled,
        p_year,
        p_lang,
        p_promo,
        p_rarity,
        p_edhrec,
        p_penny,
        p_rarity_place,
        p_artist_rank,
        p_is_default,
        p_ub,
        p_price,
        p_price_nonfoil,
        p_price_foil,
        p_price_etched,
        p_mv1,
        p_power,
        p_toughness,
        p_colour_place,
        p_art_key,
        p_type_line,
        p_f_oracle,
        p_f_full,
        p_f_tilde,
        p_f_tilde_full,
        p_f_flavor,
        p_front_flavor,
        p_layout,
        p_folded_keywords,
        p_folded_artist,
        p_artist_count,
        p_watermarks,
        p_border,
        p_face_colors,
        p_color_identity,
        p_produced_mana,
        p_f_mv,
        p_f_pow,
        p_f_tou,
        p_f_loy,
        p_f_cost,
        p_f_perm_cost,
        p_games,
        p_exact_names,
        p_flavor_present,
        p_flavor_folded,
        p_name_matched,
        p_flavor_whole_matched,
        p_name_phrase,
        p_flavor_front_phrase,
        p_folded_name,
        rank_tail,
        rank_oldest,
        rank_newest,
        rank_promo,
        rank_atypical,
    ];

    let mut closed_true_out = if words > 0 {
        vec![0u64; closed_true.len()]
    } else {
        Vec::new()
    };
    let mut closed_null_out = if words > 0 {
        vec![0u64; closed_null.len()]
    } else {
        Vec::new()
    };

    {
        type Task<'a> = Box<dyn FnOnce() + Send + 'a>;
        let mut tasks: Vec<Task<'_>> = Vec::new();

        if words > 0 {
            let chunk_words = BITSET_CHUNK_ROWS * words;
            for (src, dst) in closed_true
                .chunks(chunk_words)
                .zip(closed_true_out.chunks_mut(chunk_words))
            {
                tasks.push(Box::new(move || {
                    permute_bitset_chunk(src, dst, words, place);
                }));
            }
            for (src, dst) in closed_null
                .chunks(chunk_words)
                .zip(closed_null_out.chunks_mut(chunk_words))
            {
                tasks.push(Box::new(move || {
                    permute_bitset_chunk(src, dst, words, place);
                }));
            }
            tasks.push(Box::new(move || {
                permute_bitsets_serial(bits_shown, words, place);
                permute_bitsets_serial(bits_extra, words, place);
                permute_bitsets_serial(bits_also_a, words, place);
            }));
        }
        tasks.push(Box::new(move || {
            (*image_off, *image_json) = regroup(image_off, image_json, order);
        }));
        tasks.push(Box::new(move || {
            (*p_illus_off, *p_illus_items) = regroup(p_illus_off, p_illus_items, order);
        }));
        tasks.push(Box::new(move || {
            remap_illus_printings(illus_print_off, illus_print_items, place);
        }));

        // Batch printing columns into small groups so tasks stay coarse enough for low contention.
        let mut col_iter = columns.into_iter();
        loop {
            let batch: Vec<&mut dyn PermuteCol> = col_iter.by_ref().take(4).collect();
            if batch.is_empty() {
                break;
            }
            tasks.push(Box::new(move || {
                for col in batch {
                    col.permute_with(order);
                }
            }));
        }

        let workers = jobs.min(tasks.len()).max(1);
        let queue = Mutex::new(tasks.into_iter());
        let run = || {
            while let Some(task) = {
                let mut guard = queue.lock().unwrap();
                guard.next()
            } {
                task();
            }
        };
        std::thread::scope(|scope| {
            for _ in 1..workers {
                scope.spawn(run);
            }
            run();
        });
    }

    if words > 0 {
        *closed_true = closed_true_out;
        *closed_null = closed_null_out;
    }
}

/// Writes the part of each printing's row that every search gives alike.
pub fn render_rows(c: &mut CardSections) -> Result<()> {
    let (off, json) = render_rows_part(c, 1)?;
    (c.row_off, c.row_json) = (off, json);
    Ok(())
}

/// Renders one contiguous range `start..end` of printing row prefixes into relative offsets
/// (length `end - start`, each entry being the end offset within the returned byte buffer).
pub(crate) fn render_rows_range(
    c: &CardSections,
    start: usize,
    end: usize,
) -> Result<(Vec<u32>, Vec<u8>)> {
    let count = end - start;
    let mut off = Vec::with_capacity(count);
    let mut json = Vec::with_capacity(count * 140);
    for i in start..end {
        write_row(c, i, &mut json);
        let Ok(rel_end) = u32::try_from(json.len()) else {
            bail!("printing rows exceed the 32-bit snapshot offset");
        };
        off.push(rel_end);
    }
    Ok((off, json))
}

/// Joins chunked `(relative_off, bytes)` outputs produced by `render_rows_range` in exact order.
pub(crate) fn join_rendered_rows(
    n: usize,
    chunks: Vec<(Vec<u32>, Vec<u8>)>,
) -> Result<(Vec<u32>, Vec<u8>)> {
    let total_bytes: usize = chunks.iter().map(|(_, j)| j.len()).sum();
    if u32::try_from(total_bytes).is_err() {
        bail!("printing rows exceed the 32-bit snapshot offset");
    }
    let mut off = Vec::with_capacity(n + 1);
    off.push(0);
    let mut json = Vec::with_capacity(total_bytes);
    for (chunk_off, chunk_json) in chunks {
        let base = json.len() as u32;
        off.extend(chunk_off.into_iter().map(|rel| base + rel));
        json.extend_from_slice(&chunk_json);
    }
    Ok((off, json))
}

/// Renders all printing row prefixes using up to `jobs` threads without mutating `c`.
pub(crate) fn render_rows_part(c: &CardSections, jobs: usize) -> Result<(Vec<u32>, Vec<u8>)> {
    let n = c.p_sid.len();
    let workers = jobs.min(n.div_ceil(RENDER_MIN_CHUNK)).max(1);
    if workers <= 1 {
        let (rel_off, json) = render_rows_range(c, 0, n)?;
        let mut off = Vec::with_capacity(n + 1);
        off.push(0);
        off.extend(rel_off);
        return Ok((off, json));
    }
    let chunk = n.div_ceil(workers);
    let ranges: Vec<(usize, usize)> = (0..n)
        .step_by(chunk)
        .map(|s| (s, (s + chunk).min(n)))
        .collect();
    let chunks = std::thread::scope(|scope| -> Result<Vec<(Vec<u32>, Vec<u8>)>> {
        let handles: Vec<_> = ranges[1..]
            .iter()
            .map(|&(s, e)| scope.spawn(move || render_rows_range(c, s, e)))
            .collect();
        let mut out = Vec::with_capacity(ranges.len());
        out.push(render_rows_range(c, ranges[0].0, ranges[0].1)?);
        for handle in handles {
            out.push(
                handle
                    .join()
                    .map_err(|_| Error("row render worker panicked".into()))??,
            );
        }
        Ok(out)
    })?;
    join_rendered_rows(n, chunks)
}

fn write_row(c: &CardSections, i: usize, out: &mut Vec<u8>) {
    let text = |id: i32| {
        let id = usize::try_from(id).ok()?;
        Some(&c.str_bytes[c.str_off[id] as usize..c.str_off[id + 1] as usize])
    };
    out.push(b'[');
    json_out::uuid(out, &c.card_key[c.p_card[i] as usize]);
    out.extend_from_slice(if c.p_oracle_null[i] != 0 {
        b",0,"
    } else {
        b",1,"
    });
    json_out::str_or_null(out, text(c.p_name[i]));
    out.push(b',');
    json_out::uuid(out, &c.p_sid[i]);
    out.push(b',');
    json_out::str_or_null(out, text(c.p_set_code[i]));
    out.push(b',');
    json_out::str_or_null(out, text(c.p_collector_number[i]));
    out.push(b',');
    json_out::iso_day(out, c.p_released[i]);
    out.push(b',');
}

fn regroup<T: Copy>(off: &[u32], items: &[T], order: &[u32]) -> (Vec<u32>, Vec<T>) {
    let mut moved_off = Vec::with_capacity(order.len() + 1);
    moved_off.push(0);
    let mut moved = Vec::with_capacity(items.len());
    for &i in order {
        let i = i as usize;
        moved.extend_from_slice(&items[off[i] as usize..off[i + 1] as usize]);
        moved_off.push(moved.len() as u32);
    }
    (moved_off, moved)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::empty_sections;

    fn sample_sections() -> CardSections {
        let (mut c, _) = empty_sections();
        // Card 0 goes by names 7 and 2, card 1 by 3, and card 2 shares its name with card 1.
        c.card_rank = vec![1, 2, 0];
        c.p_sid = (0..6).map(|i| [i; 16]).collect();
        c.p_card = vec![0, 1, 0, 2, 1, 0];
        c.p_name_rank = vec![7, 3, 2, 3, 3, 7];
        c.rank_tail = vec![4, 5, 3, 0, 1, 2];
        c.bits_shown = vec![0b100110];
        c.closed_true = vec![0b000001, 0b010010];
        c.p_illus_off = vec![0, 1, 1, 3, 3, 4, 4];
        c.p_illus_items = vec![0, 0, 1, 1];
        c.illus_print_off = vec![0, 2, 4];
        c.illus_print_items = vec![0, 2, 2, 4];
        c.image_off = vec![0, 1, 2, 4, 5, 6, 7];
        c.image_json = b"abccdef".to_vec();
        c.fill_empty(is_printing_column, 6);
        c
    }

    #[test]
    fn keeps_every_row_with_its_printing() {
        let mut c = sample_sections();
        let place = by_name(&mut c);

        assert_eq!(place, [2, 5, 1, 3, 4, 0]);
        let ids: Vec<u8> = c.p_sid.iter().map(|id| id[0]).collect();
        assert_eq!(ids, [5, 2, 0, 3, 4, 1]);
        assert_eq!(c.p_card, [0, 0, 0, 2, 1, 1]);
        assert_eq!(c.rank_tail, [2, 3, 4, 0, 1, 5]);
        assert_eq!(c.bits_shown, [0b100011]);
        assert_eq!(c.closed_true, [0b000100, 0b110000]);
        assert_eq!(c.p_illus_off, [0, 0, 2, 3, 3, 4, 4]);
        assert_eq!(c.p_illus_items, [0, 1, 0, 1]);
        assert_eq!(c.illus_print_items, [1, 2, 1, 4]);
        assert_eq!(c.image_off, [0, 1, 3, 4, 5, 6, 7]);
        assert_eq!(c.image_json, b"fccadeb");
    }

    #[test]
    fn parallel_by_name_and_render_match_serial() {
        let mut serial = sample_sections();
        let mut parallel = sample_sections();
        for (i, v) in serial.p_price.iter_mut().enumerate() {
            *v = (i as i64) * 100;
        }
        parallel.p_price = serial.p_price.clone();
        serial.card_key = vec![[1; 16], [2; 16], [3; 16]];
        parallel.card_key = serial.card_key.clone();

        let p1 = by_name_parallel(&mut serial, 1);
        let p4 = by_name_parallel(&mut parallel, 4);
        assert_eq!(p1, p4);
        assert_eq!(serial.p_sid, parallel.p_sid);
        assert_eq!(serial.p_price, parallel.p_price);
        assert_eq!(serial.bits_shown, parallel.bits_shown);
        assert_eq!(serial.closed_true, parallel.closed_true);
        assert_eq!(serial.p_illus_off, parallel.p_illus_off);
        assert_eq!(serial.p_illus_items, parallel.p_illus_items);
        assert_eq!(serial.illus_print_items, parallel.illus_print_items);
        assert_eq!(serial.image_off, parallel.image_off);
        assert_eq!(serial.image_json, parallel.image_json);

        let (off1, json1) = render_rows_part(&serial, 1).unwrap();
        let chunks = vec![
            render_rows_range(&parallel, 0, 2).unwrap(),
            render_rows_range(&parallel, 2, 4).unwrap(),
            render_rows_range(&parallel, 4, 6).unwrap(),
        ];
        let (off4, json4) = join_rendered_rows(6, chunks).unwrap();
        assert_eq!(off1, off4);
        assert_eq!(json1, json4);
    }
}
