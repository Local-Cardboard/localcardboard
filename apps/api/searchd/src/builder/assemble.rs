use std::cmp::Ordering;
use std::collections::HashSet;

use super::closed::{
    compute_illustration_counts, compute_print_counts, compute_ranks, fill_native_closed,
};
use super::printings::{Printings, Sets};
use super::queue::{ClosedBatch, Gathered, Ranks};
use super::tables::Tags;
use super::{index, order};
use crate::format::Counts;
use crate::intern::remap;
use crate::layout::{
    CardSections, STR_HOLDS_MINUS, STR_LOWERS_TO_ASCII, STR_NOT_ASCII, TRI_FALSE, TRI_TRUE,
};
use crate::loaded::pool_find;
use crate::plan::Plan;
use crate::{Result, bail, trigram};

pub struct Assembled {
    pub sections: CardSections,
    pub counts: Counts,
    /// Each printing's place in the snapshot, by its place in ID order.
    pub place: Vec<u32>,
    pub printing_set_codes: Vec<String>,
    pub extra_set_codes: Vec<String>,
}

pub fn rank_by(n: usize, cmp: impl Fn(usize, usize) -> Ordering) -> Vec<u32> {
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| cmp(a, b).then(a.cmp(&b)));
    let mut rank = vec![0; n];
    for (place, &i) in order.iter().enumerate() {
        rank[i] = place as u32;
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

pub fn assemble(
    printings: Printings,
    sets: &Sets,
    gathered: &mut Gathered,
    tags: Tags,
    plan: &Plan,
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
        ..
    } = printings;
    let n = c.p_sid.len();
    let words = n.div_ceil(64);

    let (str_bytes, str_off, new_id) = strings.sorted();
    for column in [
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
    ] {
        remap(column, &new_id);
    }
    let (mut tup_items, tup_off) = tuples.into_parts();
    remap(&mut tup_items, &new_id);
    let (number_bits, ntup_off) = numbers.into_parts();
    let string_count = str_off.len() - 1;
    let text = |id: i32| -> &[u8] {
        &str_bytes[str_off[id as usize] as usize..str_off[id as usize + 1] as usize]
    };
    c.str_flags = string_flags(&str_bytes, &str_off);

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
    let newest_kind = |a: usize, b: usize| {
        c.p_released[b]
            .cmp(&c.p_released[a])
            .then(set_flag(&sets.promo, b).cmp(&set_flag(&sets.promo, a)))
            .then(c.p_setnum_rank[a].cmp(&c.p_setnum_rank[b]))
    };
    let rank_tail = rank_by(n, |a, b| {
        (c.p_lang[a] != english)
            .cmp(&(c.p_lang[b] != english))
            .then((c.p_is_default[a] == 0).cmp(&(c.p_is_default[b] == 0)))
            .then(c.p_released[b].cmp(&c.p_released[a]))
            .then(c.p_setnum_rank[a].cmp(&c.p_setnum_rank[b]))
    });
    let rank_oldest = rank_by(n, |a, b| {
        c.p_released[a]
            .cmp(&c.p_released[b])
            .then(set_flag(&sets.promo_like, a).cmp(&set_flag(&sets.promo_like, b)))
    });
    let rank_newest = rank_by(n, |a, b| {
        c.p_released[b]
            .cmp(&c.p_released[a])
            .then(set_flag(&sets.promo_like, b).cmp(&set_flag(&sets.promo_like, a)))
    });
    let promo_place = |i: usize| match c.p_promo[i] {
        TRI_TRUE => 0,
        TRI_FALSE => 1,
        _ => 2,
    };
    let rank_promo = rank_by(n, |a, b| {
        promo_place(a).cmp(&promo_place(b)).then(newest_kind(a, b))
    });
    let rank_atypical = rank_by(n, |a, b| {
        c.p_is_default[a]
            .cmp(&c.p_is_default[b])
            .then(newest_kind(a, b))
    });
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

    let pictures = illustrations.len();
    let mut illus_print_off = vec![0u32; pictures + 1];
    for &number in &c.p_illus_items {
        illus_print_off[number as usize + 1] += 1;
    }
    for k in 0..pictures {
        illus_print_off[k + 1] += illus_print_off[k];
    }
    let mut fill: Vec<u32> = illus_print_off[..pictures].to_vec();
    let mut illus_print_items = vec![0u32; c.p_illus_items.len()];
    for i in 0..n {
        for k in c.p_illus_off[i]..c.p_illus_off[i + 1] {
            let number = c.p_illus_items[k as usize] as usize;
            illus_print_items[fill[number] as usize] = i as u32;
            fill[number] += 1;
        }
    }
    (c.illus_print_off, c.illus_print_items) = (illus_print_off, illus_print_items);

    let mut cn_ids: Vec<u32> = c
        .p_collector_number
        .iter()
        .filter(|&&id| id >= 0)
        .map(|&id| id as u32)
        .collect();
    cn_ids.sort_unstable();
    cn_ids.dedup();
    c.cn_off = vec![0];
    for &id in &cn_ids {
        let lower = String::from_utf8_lossy(text(id as i32)).to_lowercase();
        c.cn_bytes.extend_from_slice(lower.as_bytes());
        c.cn_off.push(c.cn_bytes.len() as u32);
    }
    c.cn_ids = cn_ids;

    let card_count = cards.len();
    let mut by_key: Vec<usize> = (0..card_count).collect();
    by_key.sort_unstable_by_key(|&k| cards[k]);
    c.card_rank = vec![0; card_count];
    for (rank, &k) in by_key.iter().enumerate() {
        c.card_rank[k] = rank as u32;
    }
    c.card_key = cards.iter().map(|k| k.0).collect();
    c.card_prints = vec![0; card_count];
    c.card_paper_prints = vec![0; card_count];
    c.card_sets = vec![0; card_count];
    c.card_paper_sets = vec![0; card_count];
    c.card_illustrations = vec![0; card_count];
    if let Some(digital) = gathered.digital_printings.take()
        && extra.present
    {
        compute_print_counts(
            &mut c,
            &str_bytes,
            &str_off,
            sets,
            &card_index,
            &extra,
            &digital,
        );
    } else {
        for (key, counts) in &gathered.print_counts {
            let Some(&k) = card_index.get(key) else {
                continue;
            };
            let [prints, paper_prints, sets, paper_sets] = counts[..] else {
                bail!("card {key} has {} print counts, not 4", counts.len());
            };
            c.card_prints[k as usize] = prints;
            c.card_paper_prints[k as usize] = paper_prints;
            c.card_sets[k as usize] = sets;
            c.card_paper_sets[k as usize] = paper_sets;
        }
    }
    compute_illustration_counts(&mut c);

    let mut tag_names: Vec<(u32, u32)> = tags
        .names
        .iter()
        .map(|&(id, t)| (new_id[id as usize], t))
        .collect();
    tag_names.sort_unstable();
    tag_names.dedup();
    let by_name = trigram::group(&tag_names);
    (c.tag_name_keys, c.tag_name_off, c.tag_name_items) =
        (by_name.keys, by_name.off, by_name.items);
    let tag_count = tags.ids.len();
    (c.tag_id, c.tag_child_off, c.tag_child_items) = (tags.ids, tags.child_off, tags.child_items);
    (c.tag_card_off, c.tag_card_items) = (tags.card_off, tags.card_items);
    (c.tag_illus_off, c.tag_illus_items) = (tags.illus_off, tags.illus_items);

    let closed_terms = plan.terms.len();
    let mut closed_true = vec![0u64; closed_terms * words];
    c.closed_null_index = vec![-1; closed_terms];
    let mut term_nulls: Vec<Option<Vec<u64>>> = vec![None; closed_terms];
    let mut filled = vec![false; closed_terms];
    for ClosedBatch {
        indices,
        truths,
        nulls,
    } in std::mem::take(&mut gathered.closed)
    {
        for (j, &term_idx) in indices.iter().enumerate() {
            if filled[term_idx] {
                bail!("closed term {term_idx} was evaluated twice");
            }
            filled[term_idx] = true;
            closed_true[term_idx * words..(term_idx + 1) * words]
                .copy_from_slice(&truths[j * words..(j + 1) * words]);
        }
        for (term_idx, bits) in nulls {
            term_nulls[term_idx] = Some(bits);
        }
    }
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
        &mut closed_true,
    )?;
    c.closed_true = closed_true;
    for (k, term) in plan.terms.iter().enumerate() {
        if term.native {
            filled[k] = true;
        }
    }
    if let Some(missing) = filled.iter().position(|&ok| !ok) {
        bail!("closed term {missing} wasn't evaluated");
    }
    let mut closed_with_nulls = 0;
    for (term_idx, bits) in term_nulls.into_iter().enumerate() {
        if let Some(bits) = bits {
            c.closed_null_index[term_idx] = closed_with_nulls;
            c.closed_null.extend_from_slice(&bits);
            closed_with_nulls += 1;
        }
    }
    drop(extra);

    for column in [
        &mut c.name_name,
        &mut c.name_face,
        &mut c.name_folded,
        &mut c.name_spaced,
        &mut c.name_name_matched,
        &mut c.sug_stripped_text,
        &mut c.sug_acronym_text,
        &mut c.sug_word,
    ] {
        remap(column, &new_id);
    }
    if let Some(&folded) = c.name_folded.iter().find(|&&folded| {
        !text(folded)
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    }) {
        bail!(
            "folded name {:?} isn't a-z and 0-9",
            String::from_utf8_lossy(text(folded))
        );
    }
    // String ids rise in byte order, so ordering by id orders by text.
    let mut by_folded: Vec<(i32, u16)> = c
        .name_by_rank
        .iter()
        .enumerate()
        .map(|(rank, &r)| (c.name_folded[r as usize], rank as u16))
        .collect();
    by_folded.sort_unstable();
    c.name_by_folded = by_folded.into_iter().map(|(_, rank)| rank).collect();
    let mut stripped: Vec<(i32, u16)> = c
        .sug_stripped_text
        .iter()
        .copied()
        .zip(c.sug_stripped_rank.iter().copied())
        .collect();
    stripped.sort_unstable();
    (c.sug_stripped_text, c.sug_stripped_rank) = stripped.into_iter().unzip();
    let mut acronyms: Vec<(i32, u16, u8)> = (0..c.sug_acronym_text.len())
        .map(|k| {
            (
                c.sug_acronym_text[k],
                c.sug_acronym_rank[k],
                c.sug_acronym_spoken[k],
            )
        })
        .collect();
    acronyms.sort_unstable();
    c.sug_acronym_text = acronyms.iter().map(|a| a.0).collect();
    c.sug_acronym_rank = acronyms.iter().map(|a| a.1).collect();
    c.sug_acronym_spoken = acronyms.iter().map(|a| a.2).collect();
    if c.sug_word.windows(2).any(|w| w[0] >= w[1]) {
        bail!("card_name_vocab words aren't in byte order");
    }

    let mut printing_set_codes = Vec::new();
    let mut extra_set_codes = Vec::new();
    let (mut seen, mut seen_extra) = (HashSet::new(), HashSet::new());
    for i in 0..n {
        let code = c.p_set_code[i];
        if code < 0 {
            continue;
        }
        let code_text = || String::from_utf8_lossy(text(code)).into_owned();
        if seen.insert(code) {
            printing_set_codes.push(code_text());
        }
        if c.bits_extra[i / 64] >> (i % 64) & 1 == 1 && seen_extra.insert(code) {
            extra_set_codes.push(code_text());
        }
    }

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
    let place = order::by_name(&mut c);
    order::render_rows(&mut c)?;
    index::fill(&mut c)?;
    Ok(Assembled {
        sections: c,
        counts,
        place,
        printing_set_codes,
        extra_set_codes,
    })
}
