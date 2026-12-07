//! Turns what the build read into the card sections: strings in byte order, sort orders,
//! inverse indexes, the closed-term bitsets and the trigram indexes.

use std::cmp::Ordering;
use std::collections::HashSet;

use super::printings::{Printings, Sets};
use super::queue::{ClosedBatch, Gathered, Ranks};
use super::tables::{Names, Tags};
use crate::format::Counts;
use crate::intern::remap;
use crate::layout::CardSections;
use crate::{Result, bail, trigram};

pub struct Assembled {
    pub sections: CardSections,
    pub counts: Counts,
    pub printing_set_codes: Vec<String>,
    pub extra_set_codes: Vec<String>,
}

/// Each item's place when the items are sorted by `cmp`, ties broken by item order.
pub fn rank_by(n: usize, cmp: impl Fn(usize, usize) -> Ordering) -> Vec<u32> {
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| cmp(a, b).then(a.cmp(&b)));
    let mut rank = vec![0; n];
    for (place, &i) in order.iter().enumerate() {
        rank[i] = place as u32;
    }
    rank
}

/// Sorts the strings, rewrites every id to the sorted table, and derives the orders and
/// indexes the daemon reads.
pub fn assemble(
    printings: Printings,
    sets: &Sets,
    gathered: &mut Gathered,
    tags: Tags,
    names: Names,
) -> Result<Assembled> {
    let Printings {
        sections: mut c,
        strings,
        tuples,
        numbers,
        cards,
        card_index,
        illustrations,
    } = printings;
    let n = c.p_sid.len();
    let words = n.div_ceil(64);

    // Strings, sorted by bytes, and every string id rewritten to the sorted table.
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
    let find = |s: &str| -> i32 {
        let (mut lo, mut hi) = (0, string_count);
        while lo < hi {
            let mid = (lo + hi) / 2;
            match text(mid as i32).cmp(s.as_bytes()) {
                Ordering::Less => lo = mid + 1,
                Ordering::Greater => hi = mid,
                Ordering::Equal => return mid as i32,
            }
        }
        -1
    };
    c.str_flags = (0..string_count)
        .map(|id| {
            let s = std::str::from_utf8(text(id as i32)).unwrap_or_default();
            u8::from(!s.is_ascii())
                | if s.contains(['\u{212a}', '\u{17f}']) {
                    2
                } else {
                    0
                }
                | if s.contains('\u{2212}') { 4 } else { 0 }
        })
        .collect();

    // Sort orders from the ranks query.
    let Some(Ranks {
        name: name_rank,
        setnum: setnum_rank,
        artist: artist_rank,
    }) = gathered.ranks.take()
    else {
        bail!("the printing ranks weren't read");
    };
    c.p_name_rank = name_rank;
    c.p_setnum_rank = setnum_rank;
    c.p_artist_rank = artist_rank;

    // Pick orders (representative.ts's steps), each tie broken by scryfall order.
    let english = find("en");
    let set_flag = |flags: &[bool], i: usize| c.p_own_set[i] >= 0 && flags[c.p_own_set[i] as usize];
    let newest_kind = |a: usize, b: usize| {
        c.p_released[b]
            .cmp(&c.p_released[a])
            .then(set_flag(&sets.promo, b).cmp(&set_flag(&sets.promo, a)))
            .then(c.p_setnum_rank[a].cmp(&c.p_setnum_rank[b]))
    };
    // Released after today, the first of the default steps, is the daemon's to put first.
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
    // Promos first: a promo printing, then a non-promo one, then one whose promo is null.
    let promo_place = |i: usize| match c.p_promo[i] {
        2 => 2,
        v => 1 - v,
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

    // Each illustration's printings.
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

    // Collector numbers lower-cased, by string id.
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

    // Cards: keys, their order, and their print counts.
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
    for (key, count) in &gathered.illustration_counts {
        if let Some(&k) = card_index.get(key) {
            c.card_illustrations[k as usize] = *count;
        }
    }

    // Tags.
    let mut tag_names: Vec<(u32, u32)> = tags
        .names
        .iter()
        .map(|&(id, t)| (new_id[id as usize], t))
        .collect();
    tag_names.sort_unstable();
    tag_names.dedup();
    c.tag_name_off = vec![0];
    for &(key, t) in &tag_names {
        if c.tag_name_keys.last() != Some(&key) {
            if !c.tag_name_keys.is_empty() {
                c.tag_name_off.push(c.tag_name_items.len() as u32);
            }
            c.tag_name_keys.push(key);
        }
        c.tag_name_items.push(t);
    }
    if !tag_names.is_empty() {
        c.tag_name_off.push(c.tag_name_items.len() as u32);
    }
    let tag_count = tags.ids.len();
    (c.tag_id, c.tag_child_off, c.tag_child_items) = (tags.ids, tags.child_off, tags.child_items);
    (c.tag_card_off, c.tag_card_items) = (tags.card_off, tags.card_items);
    (c.tag_illus_off, c.tag_illus_items) = (tags.illus_off, tags.illus_items);

    // Closed terms, in plan order.
    gathered.closed.sort_unstable_by_key(|batch| batch.first);
    let mut closed_with_nulls = 0;
    for ClosedBatch {
        first,
        truths,
        nulls,
    } in std::mem::take(&mut gathered.closed)
    {
        if first * words != c.closed_true.len() {
            bail!("closed-term batches don't line up at term {first}");
        }
        c.closed_true.extend_from_slice(&truths);
        c.closed_null_index
            .extend(std::iter::repeat_n(-1, truths.len() / words));
        for (term, bits) in nulls {
            c.closed_null_index[term] = closed_with_nulls;
            c.closed_null.extend_from_slice(&bits);
            closed_with_nulls += 1;
        }
    }
    let closed_terms = c.closed_null_index.len();

    // card_name, and its folded names as one blob.
    let mut names = names;
    for column in [
        &mut names.name,
        &mut names.face,
        &mut names.folded,
        &mut names.spaced,
        &mut names.name_matched,
    ] {
        remap(column, &new_id);
    }
    c.name_blob_off = vec![0];
    for &folded in &names.folded {
        let folded = text(folded);
        if !folded
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        {
            bail!(
                "folded name {:?} isn't a-z and 0-9",
                String::from_utf8_lossy(folded)
            );
        }
        c.name_blob.extend_from_slice(folded);
        c.name_blob.push(b'\n');
        c.name_blob_off.push(c.name_blob.len() as u32);
    }
    let mut by_folded: Vec<u32> = (0..names.folded.len() as u32).collect();
    by_folded.sort_unstable_by_key(|&r| (names.folded[r as usize], r));
    c.name_by_folded = by_folded;

    // Trigram indexes over the printings' folded names and card_name's spaced names.
    let mut folded_ids: Vec<u32> = c
        .p_folded_name
        .iter()
        .filter(|&&id| id >= 0)
        .map(|&id| id as u32)
        .collect();
    folded_ids.sort_unstable();
    folded_ids.dedup();
    let folded_index = trigram::index(folded_ids.iter().map(|&id| text(id as i32)))?;
    let spaced_index = trigram::index(names.spaced.iter().map(|&id| text(id)))?;
    c.idx_folded_name_ids = folded_ids;
    (
        c.idx_folded_names_keys,
        c.idx_folded_names_off,
        c.idx_folded_names_items,
    ) = (folded_index.keys, folded_index.off, folded_index.items);
    (
        c.idx_spaced_names_keys,
        c.idx_spaced_names_off,
        c.idx_spaced_names_items,
    ) = (spaced_index.keys, spaced_index.off, spaced_index.items);

    // The set codes printings use, in printing order, and those of extra printings.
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
        names: names.card.len() as u64,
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
    c.name_card = names.card;
    c.name_name = names.name;
    c.name_face = names.face;
    c.name_folded = names.folded;
    c.name_spaced = names.spaced;
    c.name_name_matched = names.name_matched;
    c.name_prior = names.prior;
    c.name_face_place = names.face_place;
    c.name_name_rank = names.name_rank;
    c.name_name_length = names.name_length;
    c.name_face_length = names.face_length;
    c.name_front = names.front;
    Ok(Assembled {
        sections: c,
        counts,
        printing_set_codes,
        extra_set_codes,
    })
}
