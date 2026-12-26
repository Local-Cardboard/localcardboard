#[cfg(test)]
use std::cmp::Ordering;
use std::cmp::Reverse;
use std::collections::HashSet;
use std::sync::Mutex;

use super::closed::{
    PrintCounts, compute_illustration_counts, compute_print_counts, compute_ranks,
    fill_native_closed,
};
use super::printings::{Printings, Sets};
use super::queue::{ClosedBatch, Gathered, Ranks};
use super::tables::Tags;
use super::{index, order};
use crate::format::Counts;
use crate::intern::{Strings, remap};
use crate::layout::{
    CardSections, STR_HOLDS_MINUS, STR_LOWERS_TO_ASCII, STR_NOT_ASCII, TRI_FALSE, TRI_TRUE,
};
use crate::loaded::pool_find;
use crate::plan::Plan;
use crate::stock;
use crate::{Error, Result, bail, trigram};

pub struct Assembled {
    pub sections: CardSections,
    pub counts: Counts,
    pub printing_set_codes: Vec<String>,
    pub extra_set_codes: Vec<String>,
    pub stock: stock::Stock,
}

#[cfg(test)]
pub fn rank_by(n: usize, cmp: impl Fn(usize, usize) -> Ordering) -> Vec<u32> {
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_unstable_by(|&a, &b| cmp(a, b).then(a.cmp(&b)));
    let mut rank = vec![0; n];
    for (place, &i) in order.iter().enumerate() {
        rank[i] = place as u32;
    }
    rank
}

/// Computes ranks from a flat per-row key, breaking ties by row index `i` (strict total order).
fn rank_by_key<K: Ord>(n: usize, key: impl Fn(usize) -> K) -> Vec<u32> {
    let mut keyed: Vec<(K, u32)> = (0..n).map(|i| (key(i), i as u32)).collect();
    keyed.sort_unstable();
    let mut rank = vec![0; n];
    for (place, (_, i)) in keyed.into_iter().enumerate() {
        rank[i as usize] = place as u32;
    }
    rank
}

pub fn string_flags(bytes: &[u8], off: &[u32]) -> Vec<u8> {
    let texts = off.windows(2).map(|w| &bytes[w[0] as usize..w[1] as usize]);
    texts
        .map(|text| {
            let s = std::str::from_utf8(text).unwrap_or_default();
            let mut flags = 0;
            if !s.is_ascii() {
                flags |= STR_NOT_ASCII;
            }
            if s.contains(['\u{212a}', '\u{130}']) {
                flags |= STR_LOWERS_TO_ASCII;
            }
            if s.contains('\u{2212}') {
                flags |= STR_HOLDS_MINUS;
            }
            flags
        })
        .collect()
}

#[derive(Default)]
struct SuggestOrders {
    name_by_folded: Vec<u16>,
    sug_stripped_text: Vec<i32>,
    sug_stripped_rank: Vec<u16>,
    sug_acronym_text: Vec<i32>,
    sug_acronym_rank: Vec<u16>,
    sug_acronym_spoken: Vec<u8>,
}

#[derive(Default)]
struct CardCounts {
    prints: Vec<i32>,
    paper_prints: Vec<i32>,
    sets: Vec<i32>,
    paper_sets: Vec<i32>,
    illustrations: Vec<i32>,
}

#[derive(Default)]
struct ClosedSections {
    truths: Vec<u64>,
    null_index: Vec<i32>,
    nulls: Vec<u64>,
    with_nulls: i32,
}

type RowChunk = (Vec<u32>, Vec<u8>);

/// Sorts all unique strings in byte order via 257-way first-byte radix bucketing, sorting
/// non-empty buckets in parallel across up to `jobs` threads. Produces the exact same
/// `(bytes, off, new_id)` as `Strings::sorted`.
fn sort_strings(strings: Strings, jobs: usize) -> (Vec<u8>, Vec<u32>, Vec<u32>) {
    let (raw_bytes, raw_off) = strings.into_parts();
    let count = raw_off.len() - 1;
    let mut buckets: Vec<Vec<u32>> = vec![Vec::new(); 257];
    let mut counts = [0usize; 257];
    for id in 0..count {
        let start = raw_off[id] as usize;
        let end = raw_off[id + 1] as usize;
        let b = if start == end {
            0
        } else {
            1 + raw_bytes[start] as usize
        };
        counts[b] += 1;
    }
    for (bucket, &len) in buckets.iter_mut().zip(&counts) {
        bucket.reserve_exact(len);
    }
    for id in 0..count {
        let start = raw_off[id] as usize;
        let end = raw_off[id + 1] as usize;
        let b = if start == end {
            0
        } else {
            1 + raw_bytes[start] as usize
        };
        buckets[b].push(id as u32);
    }

    let raw_bytes_ref = &raw_bytes;
    let raw_off_ref = &raw_off;
    let sort_bucket = |ids: &mut Vec<u32>| {
        if ids.len() > 1 {
            ids.sort_unstable_by(|&a, &b| {
                let sa = &raw_bytes_ref
                    [raw_off_ref[a as usize] as usize + 1..raw_off_ref[a as usize + 1] as usize];
                let sb = &raw_bytes_ref
                    [raw_off_ref[b as usize] as usize + 1..raw_off_ref[b as usize + 1] as usize];
                sa.cmp(sb)
            });
        }
    };
    if jobs <= 1 {
        for bucket in &mut buckets[1..] {
            sort_bucket(bucket);
        }
    } else {
        // Schedule largest buckets first so no single large letter bucket sits at the tail.
        let mut work: Vec<&mut Vec<u32>> =
            buckets[1..].iter_mut().filter(|b| b.len() > 1).collect();
        work.sort_unstable_by_key(|b| Reverse(b.len()));
        let tasks: Vec<Box<dyn FnOnce() + Send + '_>> = work
            .into_iter()
            .map(|bucket| Box::new(move || sort_bucket(bucket)) as Box<dyn FnOnce() + Send + '_>)
            .collect();
        run_tasks(jobs, tasks);
    }

    let mut new_id = vec![0u32; count];
    let mut bytes = Vec::with_capacity(raw_bytes.len());
    let mut off = Vec::with_capacity(count + 1);
    off.push(0u32);
    let mut rank = 0u32;
    for bucket in buckets {
        for old in bucket {
            new_id[old as usize] = rank;
            rank += 1;
            let start = raw_off[old as usize] as usize;
            let end = raw_off[old as usize + 1] as usize;
            bytes.extend_from_slice(&raw_bytes[start..end]);
            off.push(bytes.len() as u32);
        }
    }
    (bytes, off, new_id)
}

/// Runs `tasks` using up to `jobs` threads (current thread acts as worker 0; `jobs <= 1`
/// spawns no threads).
fn run_tasks<'a>(jobs: usize, tasks: Vec<Box<dyn FnOnce() + Send + 'a>>) {
    if jobs <= 1 || tasks.len() <= 1 {
        for task in tasks {
            task();
        }
        return;
    }
    let workers = jobs.min(tasks.len());
    let queue = Mutex::new(tasks.into_iter());
    let work = || {
        while let Some(task) = {
            let mut guard = queue.lock().unwrap();
            guard.next()
        } {
            task();
        }
    };
    std::thread::scope(|scope| {
        for _ in 1..workers {
            scope.spawn(work);
        }
        work();
    });
}

pub fn assemble(
    printings: Printings,
    sets: &Sets,
    gathered: &mut Gathered,
    tags: Tags,
    stock: stock::Lines,
    plan: &Plan,
    jobs: usize,
) -> Result<Assembled> {
    let Printings {
        sections: mut c,
        strings,
        tuples,
        numbers,
        cards,
        card_index,
        illustrations,
        extra,
    } = printings;
    let n = c.p_sid.len();
    let words = n.div_ceil(64);

    let (str_bytes, str_off, new_id) = sort_strings(strings, jobs);
    let (mut tup_items, tup_off) = tuples.into_parts();
    {
        let new_id_ref = &new_id;
        let columns: [&mut [i32]; 26] = [
            &mut c.p_name,
            &mut c.p_set_code,
            &mut c.p_collector_number,
            &mut c.p_lang,
            &mut c.p_rarity,
            &mut c.p_type_line,
            &mut c.p_front_flavor,
            &mut c.p_layout,
            &mut c.p_folded_keywords,
            &mut c.p_folded_artist,
            &mut c.p_border,
            &mut c.p_flavor_folded,
            &mut c.p_name_matched,
            &mut c.p_flavor_whole_matched,
            &mut c.p_name_phrase,
            &mut c.p_flavor_front_phrase,
            &mut c.p_folded_name,
            &mut tup_items,
            &mut c.name_name,
            &mut c.name_face,
            &mut c.name_folded,
            &mut c.name_spaced,
            &mut c.name_name_matched,
            &mut c.sug_stripped_text,
            &mut c.sug_acronym_text,
            &mut c.sug_word,
        ];
        if jobs <= 1 {
            for column in columns {
                remap(column, new_id_ref);
            }
        } else {
            let mut tasks: Vec<Box<dyn FnOnce() + Send + '_>> = Vec::new();
            let mut iter = columns.into_iter();
            loop {
                let batch: Vec<&mut [i32]> = iter.by_ref().take(4).collect();
                if batch.is_empty() {
                    break;
                }
                tasks.push(Box::new(move || {
                    for column in batch {
                        remap(column, new_id_ref);
                    }
                }));
            }
            run_tasks(jobs, tasks);
        }
    }
    let (number_bits, ntup_off) = numbers.into_parts();
    let string_count = str_off.len() - 1;

    let Ranks {
        name: name_rank,
        setnum: setnum_rank,
        artist: artist_rank,
    } = compute_ranks(&c, &str_bytes, &str_off);
    c.p_name_rank = name_rank;
    c.p_setnum_rank = setnum_rank;
    c.p_artist_rank = artist_rank;

    let english = pool_find(&str_off, &str_bytes, b"en").unwrap_or(-1);
    let set_flag = |flags: &[bool], i: usize| c.p_own_set[i] >= 0 && flags[c.p_own_set[i] as usize];
    let promo_place = |i: usize| match c.p_promo[i] {
        TRI_TRUE => 0u8,
        TRI_FALSE => 1,
        _ => 2,
    };

    let pictures = illustrations.len();
    let card_count = cards.len();

    // Run the 5 independent rank sorts alongside string_flags, collector numbers,
    // illustration reverse-index, card ranks, tag name grouping, and suggest name sorts.
    let mut rank_tail = Vec::new();
    let mut rank_oldest = Vec::new();
    let mut rank_newest = Vec::new();
    let mut rank_promo = Vec::new();
    let mut rank_atypical = Vec::new();
    let mut str_flags = Vec::new();
    let mut illus_print = (Vec::new(), Vec::new());
    let mut cn_out = (Vec::new(), Vec::new(), Vec::new());
    let mut card_rank = Vec::new();
    let mut tag_by_name = trigram::Index::default();
    let mut sug_out: Result<SuggestOrders> = Ok(SuggestOrders::default());
    let mut set_codes_out: (Vec<String>, Vec<String>) = (Vec::new(), Vec::new());
    let mut card_counts_out: Result<CardCounts> = Ok(CardCounts::default());
    let mut closed_out: Result<ClosedSections> = Ok(ClosedSections::default());
    let closed_batches = std::mem::take(&mut gathered.closed);
    let digital = gathered.digital_printings.take();

    {
        let c_ref = &c;
        let str_bytes_ref = &str_bytes;
        let str_off_ref = &str_off;
        let new_id_ref = &new_id;
        let cards_ref = &cards;
        let card_index_ref = &card_index;
        let print_counts_ref = &gathered.print_counts;
        let digital_ref = digital.as_deref();
        let extra_ref = &extra;
        let tag_names_ref = &tags.names;
        let tasks: Vec<Box<dyn FnOnce() + Send + '_>> = vec![
            Box::new(|| {
                rank_tail = rank_by_key(n, |i| {
                    (
                        c_ref.p_lang[i] != english,
                        c_ref.p_is_default[i] == 0,
                        Reverse(c_ref.p_released[i]),
                        c_ref.p_setnum_rank[i],
                    )
                });
            }),
            Box::new(|| {
                rank_oldest =
                    rank_by_key(n, |i| (c_ref.p_released[i], set_flag(&sets.promo_like, i)));
            }),
            Box::new(|| {
                rank_newest = rank_by_key(n, |i| {
                    (
                        Reverse(c_ref.p_released[i]),
                        Reverse(set_flag(&sets.promo_like, i)),
                    )
                });
            }),
            Box::new(|| {
                rank_promo = rank_by_key(n, |i| {
                    (
                        promo_place(i),
                        Reverse(c_ref.p_released[i]),
                        Reverse(set_flag(&sets.promo, i)),
                        c_ref.p_setnum_rank[i],
                    )
                });
            }),
            Box::new(|| {
                rank_atypical = rank_by_key(n, |i| {
                    (
                        c_ref.p_is_default[i],
                        Reverse(c_ref.p_released[i]),
                        Reverse(set_flag(&sets.promo, i)),
                        c_ref.p_setnum_rank[i],
                    )
                });
            }),
            Box::new(|| {
                str_flags = string_flags(str_bytes_ref, str_off_ref);
            }),
            Box::new(|| {
                let mut illus_print_off = vec![0u32; pictures + 1];
                for &number in &c_ref.p_illus_items {
                    illus_print_off[number as usize + 1] += 1;
                }
                for k in 0..pictures {
                    illus_print_off[k + 1] += illus_print_off[k];
                }
                let mut fill: Vec<u32> = illus_print_off[..pictures].to_vec();
                let mut illus_print_items = vec![0u32; c_ref.p_illus_items.len()];
                for i in 0..n {
                    for k in c_ref.p_illus_off[i]..c_ref.p_illus_off[i + 1] {
                        let number = c_ref.p_illus_items[k as usize] as usize;
                        illus_print_items[fill[number] as usize] = i as u32;
                        fill[number] += 1;
                    }
                }
                illus_print = (illus_print_off, illus_print_items);

                let mut by_key: Vec<usize> = (0..card_count).collect();
                by_key.sort_unstable_by_key(|&k| cards_ref[k]);
                let mut ranks = vec![0; card_count];
                for (rank, &k) in by_key.iter().enumerate() {
                    ranks[k] = rank as u32;
                }
                card_rank = ranks;
            }),
            Box::new(|| {
                let mut cn_ids: Vec<u32> = c_ref
                    .p_collector_number
                    .iter()
                    .filter(|&&id| id >= 0)
                    .map(|&id| id as u32)
                    .collect();
                cn_ids.sort_unstable();
                cn_ids.dedup();
                let mut cn_off = Vec::with_capacity(cn_ids.len() + 1);
                cn_off.push(0);
                let mut cn_bytes = Vec::new();
                for &id in &cn_ids {
                    let s = &str_bytes_ref
                        [str_off_ref[id as usize] as usize..str_off_ref[id as usize + 1] as usize];
                    let lower = String::from_utf8_lossy(s).to_lowercase();
                    cn_bytes.extend_from_slice(lower.as_bytes());
                    cn_off.push(cn_bytes.len() as u32);
                }
                cn_out = (cn_ids, cn_off, cn_bytes);

                let mut tag_names: Vec<(u32, u32)> = tag_names_ref
                    .iter()
                    .map(|&(id, t)| (new_id_ref[id as usize], t))
                    .collect();
                tag_names.sort_unstable();
                tag_names.dedup();
                tag_by_name = trigram::group(&tag_names);
            }),
            Box::new(|| {
                card_counts_out = (|| {
                    let mut card_prints = vec![0; card_count];
                    let mut card_paper_prints = vec![0; card_count];
                    let mut card_sets = vec![0; card_count];
                    let mut card_paper_sets = vec![0; card_count];
                    let mut card_illustrations = vec![0; card_count];
                    if let Some(digital) = digital_ref {
                        // The queue read these in place of Postgres's own counts, so
                        // there is nothing to fall back on.
                        if !extra_ref.present {
                            bail!(
                                "the plan reads digital printings, but its printings query \
                                 lacks the columns the print counts need"
                            );
                        }
                        compute_print_counts(
                            c_ref,
                            &mut PrintCounts {
                                prints: &mut card_prints,
                                paper_prints: &mut card_paper_prints,
                                sets: &mut card_sets,
                                paper_sets: &mut card_paper_sets,
                            },
                            str_bytes_ref,
                            str_off_ref,
                            sets,
                            card_index_ref,
                            extra_ref,
                            digital,
                        );
                    } else {
                        for (key, counts) in print_counts_ref {
                            let Some(&k) = card_index_ref.get(key) else {
                                continue;
                            };
                            let [prints, paper_prints, sets, paper_sets] = counts[..] else {
                                bail!("card {key} has {} print counts, not 4", counts.len());
                            };
                            card_prints[k as usize] = prints;
                            card_paper_prints[k as usize] = paper_prints;
                            card_sets[k as usize] = sets;
                            card_paper_sets[k as usize] = paper_sets;
                        }
                    }
                    compute_illustration_counts(c_ref, &mut card_illustrations);
                    Ok(CardCounts {
                        prints: card_prints,
                        paper_prints: card_paper_prints,
                        sets: card_sets,
                        paper_sets: card_paper_sets,
                        illustrations: card_illustrations,
                    })
                })();

                let mut printing_set_codes = Vec::new();
                let mut extra_set_codes = Vec::new();
                let (mut seen, mut seen_extra) = (HashSet::new(), HashSet::new());
                for i in 0..n {
                    let code = c_ref.p_set_code[i];
                    if code < 0 {
                        continue;
                    }
                    let code_text = || {
                        let s = &str_bytes_ref[str_off_ref[code as usize] as usize
                            ..str_off_ref[code as usize + 1] as usize];
                        String::from_utf8_lossy(s).into_owned()
                    };
                    if seen.insert(code) {
                        printing_set_codes.push(code_text());
                    }
                    if c_ref.bits_extra[i / 64] >> (i % 64) & 1 == 1 && seen_extra.insert(code) {
                        extra_set_codes.push(code_text());
                    }
                }
                set_codes_out = (printing_set_codes, extra_set_codes);
            }),
            Box::new(|| {
                // Postgres's batches land at their own terms. The terms marked `native`
                // stay zero here: `fill_native_closed` fills them after this block, once
                // the string flags and card counts it reads are in place.
                closed_out = (|| {
                    let terms = plan.terms.len();
                    let mut closed_true = vec![0u64; terms * words];
                    let mut filled: Vec<bool> = plan.terms.iter().map(|t| t.native).collect();
                    let mut term_nulls: Vec<Option<Vec<u64>>> = vec![None; terms];
                    for ClosedBatch {
                        first,
                        truths,
                        nulls,
                    } in closed_batches
                    {
                        let count = truths.len().checked_div(words).unwrap_or(0);
                        if first + count > terms {
                            bail!("closed-term batches don't line up at term {first}");
                        }
                        for (k, filled) in filled.iter_mut().enumerate().skip(first).take(count) {
                            if std::mem::replace(filled, true) {
                                bail!("closed term {k} was evaluated twice");
                            }
                        }
                        closed_true[first * words..(first + count) * words]
                            .copy_from_slice(&truths);
                        for (term, bits) in nulls {
                            term_nulls[term] = Some(bits);
                        }
                    }
                    if let Some(missing) = filled.iter().position(|&ok| !ok) {
                        bail!("closed term {missing} wasn't evaluated");
                    }
                    let mut closed_null_index = vec![-1; terms];
                    let mut closed_null = Vec::new();
                    let mut closed_with_nulls = 0;
                    for (term, bits) in term_nulls.into_iter().enumerate() {
                        if let Some(bits) = bits {
                            closed_null_index[term] = closed_with_nulls;
                            closed_null.extend_from_slice(&bits);
                            closed_with_nulls += 1;
                        }
                    }
                    Ok(ClosedSections {
                        truths: closed_true,
                        null_index: closed_null_index,
                        nulls: closed_null,
                        with_nulls: closed_with_nulls,
                    })
                })();
            }),
            Box::new(|| {
                sug_out = (|| {
                    if let Some(&folded) = c_ref.name_folded.iter().find(|&&folded| {
                        let s = &str_bytes_ref[str_off_ref[folded as usize] as usize
                            ..str_off_ref[folded as usize + 1] as usize];
                        !s.iter()
                            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
                    }) {
                        let s = &str_bytes_ref[str_off_ref[folded as usize] as usize
                            ..str_off_ref[folded as usize + 1] as usize];
                        bail!(
                            "folded name {:?} isn't a-z and 0-9",
                            String::from_utf8_lossy(s)
                        );
                    }
                    // String ids rise in byte order, so ordering by id orders by text.
                    let mut by_folded: Vec<(i32, u16)> = c_ref
                        .name_by_rank
                        .iter()
                        .enumerate()
                        .map(|(rank, &r)| (c_ref.name_folded[r as usize], rank as u16))
                        .collect();
                    by_folded.sort_unstable();
                    let name_by_folded = by_folded.into_iter().map(|(_, rank)| rank).collect();
                    let mut stripped: Vec<(i32, u16)> = c_ref
                        .sug_stripped_text
                        .iter()
                        .copied()
                        .zip(c_ref.sug_stripped_rank.iter().copied())
                        .collect();
                    stripped.sort_unstable();
                    let (sug_stripped_text, sug_stripped_rank) = stripped.into_iter().unzip();
                    let mut acronyms: Vec<(i32, u16, u8)> = (0..c_ref.sug_acronym_text.len())
                        .map(|k| {
                            (
                                c_ref.sug_acronym_text[k],
                                c_ref.sug_acronym_rank[k],
                                c_ref.sug_acronym_spoken[k],
                            )
                        })
                        .collect();
                    acronyms.sort_unstable();
                    let sug_acronym_text = acronyms.iter().map(|a| a.0).collect();
                    let sug_acronym_rank = acronyms.iter().map(|a| a.1).collect();
                    let sug_acronym_spoken = acronyms.iter().map(|a| a.2).collect();
                    if c_ref.sug_word.windows(2).any(|w| w[0] >= w[1]) {
                        bail!("card_name_vocab words aren't in byte order");
                    }
                    Ok(SuggestOrders {
                        name_by_folded,
                        sug_stripped_text,
                        sug_stripped_rank,
                        sug_acronym_text,
                        sug_acronym_rank,
                        sug_acronym_spoken,
                    })
                })();
            }),
        ];
        run_tasks(jobs, tasks);
    }

    c.str_flags = str_flags;
    (
        c.rank_tail,
        c.rank_oldest,
        c.rank_newest,
        c.rank_promo,
        c.rank_atypical,
    ) = (
        rank_tail,
        rank_oldest,
        rank_newest,
        rank_promo,
        rank_atypical,
    );
    (c.illus_print_off, c.illus_print_items) = illus_print;
    (c.cn_ids, c.cn_off, c.cn_bytes) = cn_out;
    c.card_rank = card_rank;
    (c.tag_name_keys, c.tag_name_off, c.tag_name_items) =
        (tag_by_name.keys, tag_by_name.off, tag_by_name.items);
    let sug = sug_out?;
    c.name_by_folded = sug.name_by_folded;
    c.sug_stripped_text = sug.sug_stripped_text;
    c.sug_stripped_rank = sug.sug_stripped_rank;
    c.sug_acronym_text = sug.sug_acronym_text;
    c.sug_acronym_rank = sug.sug_acronym_rank;
    c.sug_acronym_spoken = sug.sug_acronym_spoken;

    c.card_key = cards.iter().map(|k| k.0).collect();
    let card_counts = card_counts_out?;
    c.card_prints = card_counts.prints;
    c.card_paper_prints = card_counts.paper_prints;
    c.card_sets = card_counts.sets;
    c.card_paper_sets = card_counts.paper_sets;
    c.card_illustrations = card_counts.illustrations;

    let tag_count = tags.ids.len();
    (c.tag_id, c.tag_child_off, c.tag_child_items) = (tags.ids, tags.child_off, tags.child_items);
    (c.tag_card_off, c.tag_card_items) = (tags.card_off, tags.card_items);
    (c.tag_illus_off, c.tag_illus_items) = (tags.illus_off, tags.illus_items);

    let mut closed = closed_out?;
    fill_native_closed(
        &c,
        &str_bytes,
        &str_off,
        &tup_items,
        &tup_off,
        &number_bits,
        &ntup_off,
        sets,
        &extra,
        plan,
        &mut closed.truths,
    )?;
    drop(extra);
    c.closed_true = closed.truths;
    c.closed_null_index = closed.null_index;
    c.closed_null = closed.nulls;
    let closed_with_nulls = closed.with_nulls;
    let closed_terms = c.closed_null_index.len();
    let (printing_set_codes, extra_set_codes) = set_codes_out;

    let counts = Counts {
        printings: n as u64,
        words: words as u64,
        strings: string_count as u64,
        tuples: (tup_off.len() - 1) as u64,
        number_tuples: (ntup_off.len() - 1) as u64,
        cards: card_count as u64,
        illustrations: pictures as u64,
        names: c.name_card.len() as u64,
        tags: tag_count as u64,
        closed_terms: closed_terms as u64,
        closed_with_nulls: closed_with_nulls as u64,
        shops: 0,
        lines: 0,
    };
    (c.str_bytes, c.str_off) = (str_bytes, str_off);
    (c.tup_off, c.tup_items) = (tup_off, tup_items);
    c.ntup_off = ntup_off;
    c.ntup_items = number_bits.into_iter().map(f64::from_bits).collect();

    let place = order::by_name_parallel(&mut c, jobs);

    // After printings are in final order, row rendering, all 5 card index builders,
    // and stock placement are completely independent and read-only over `c` and `place`.
    let stock = if jobs <= 1 {
        order::render_rows(&mut c)?;
        index::fill(&mut c)?;
        stock.placed(&place)?
    } else {
        let row_chunks = jobs.min(n.div_ceil(8192)).max(1);
        let row_step = n.div_ceil(row_chunks);
        let row_ranges: Vec<(usize, usize)> = if n == 0 {
            vec![(0, 0)]
        } else {
            (0..n)
                .step_by(row_step)
                .map(|s| (s, (s + row_step).min(n)))
                .collect()
        };
        let mut row_results: Vec<Option<Result<RowChunk>>> =
            (0..row_ranges.len()).map(|_| None).collect();
        let mut types_out: Option<Result<index::TypesPart>> = None;
        let mut colours_out: Option<Result<index::PostingsPart>> = None;
        let mut stats_out: Option<Result<index::StatsPart>> = None;
        let mut names_out: Option<Result<index::NamesPart>> = None;
        let mut oracle_out: Option<Result<index::OraclePart>> = None;
        let mut stock_out: Option<Result<stock::Stock>> = None;

        {
            let c_ref = &c;
            let place_ref = &place;
            let mut tasks: Vec<Box<dyn FnOnce() + Send + '_>> = Vec::new();
            // Schedule the heaviest tasks first (oracle, names, stock, stats, types, colours,
            // then chunked row rendering) for even load balancing across `jobs` threads.
            tasks.push(Box::new(|| {
                oracle_out = Some(index::build_oracle(c_ref));
            }));
            tasks.push(Box::new(|| {
                names_out = Some(index::build_names(c_ref));
            }));
            tasks.push(Box::new(|| {
                stock_out = Some(stock.placed(place_ref));
            }));
            tasks.push(Box::new(|| {
                stats_out = Some(index::build_stats(c_ref));
            }));
            tasks.push(Box::new(|| {
                types_out = Some(index::build_types(c_ref));
            }));
            tasks.push(Box::new(|| {
                colours_out = Some(index::build_colours(c_ref));
            }));
            for (slot, &(start, end)) in row_results.iter_mut().zip(&row_ranges) {
                tasks.push(Box::new(move || {
                    *slot = Some(order::render_rows_range(c_ref, start, end));
                }));
            }
            run_tasks(jobs, tasks);
        }

        let chunks = row_results
            .into_iter()
            .map(|slot| slot.ok_or_else(|| Error("row render task missing".into()))?)
            .collect::<Result<Vec<_>>>()?;
        (c.row_off, c.row_json) = order::join_rendered_rows(n, chunks)?;
        index::apply_parts(
            &mut c,
            types_out.ok_or_else(|| Error("types index task missing".into()))??,
            colours_out.ok_or_else(|| Error("colours index task missing".into()))??,
            stats_out.ok_or_else(|| Error("stats index task missing".into()))??,
            names_out.ok_or_else(|| Error("names index task missing".into()))??,
            oracle_out.ok_or_else(|| Error("oracle index task missing".into()))??,
        )?;
        stock_out.ok_or_else(|| Error("stock placement task missing".into()))??
    };

    Ok(Assembled {
        sections: c,
        counts,
        printing_set_codes,
        extra_set_codes,
        stock,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parallel_sort_strings_matches_strings_sorted() {
        let samples = [
            "",
            "pear",
            "apple",
            "apricot",
            "éclair",
            "a",
            "aa",
            "ab",
            "Lightning Bolt",
            "lightning bolt",
            "001",
            "100",
        ];
        let mut reference = Strings::default();
        let mut table1 = Strings::default();
        let mut table4 = Strings::default();
        for s in samples {
            assert_eq!(reference.intern(s), table1.intern(s));
            assert_eq!(reference.intern(s), table4.intern(s));
        }
        let want = reference.sorted();
        assert_eq!(sort_strings(table1, 1), want);
        assert_eq!(sort_strings(table4, 4), want);
    }
}
