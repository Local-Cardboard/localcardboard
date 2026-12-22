//! Snapshot-backed leaf indexes built once after printings are in name order.
//! Every index is stored as flat snapshot sections so searches borrow `&[u64]` slices
//! with zero heap allocation and zero warm-up after a reload.

use std::collections::BTreeMap;

use crate::layout::{CardSections, TRI_FALSE, TRI_NULL, TRI_TRUE};
use crate::query::name_index::plain_tri;
use crate::query::{bits, get, set};
use crate::{Result, bail};

/// Words appearing on at least this many printings get a full printing bitset; rarer
/// words store a sorted list of printing indices.
const TYPE_DENSE_MIN: usize = 1000;
const ORACLE_DENSE_MIN: usize = 3500;
const HYBRID_DENSE_MIN: usize = 3000;

/// Folds ASCII letters to lowercase plus the two non-ASCII codepoints (`\u{212a}` Kelvin
/// and `\u{17f}` long s) that Unicode simple case folding maps to ASCII letters.
fn fold_ascii_ks(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\u{212a}' => out.push('k'),
            '\u{17f}' => out.push('s'),
            _ => out.push(c.to_ascii_lowercase()),
        }
    }
    out
}

fn str_of(c: &CardSections, id: i32) -> &str {
    let id = id as usize;
    let bytes = &c.str_bytes[c.str_off[id] as usize..c.str_off[id + 1] as usize];
    std::str::from_utf8(bytes).unwrap_or_default()
}

fn given_types(c: &CardSections, tuple_id: i32, out: &mut Vec<String>) {
    out.clear();
    if tuple_id < 0 {
        return;
    }
    let t = tuple_id as usize;
    let items = &c.tup_items[c.tup_off[t] as usize..c.tup_off[t + 1] as usize];
    let mut joined = String::new();
    for (k, &id) in items.iter().filter(|&&id| id >= 0).enumerate() {
        if k > 0 {
            joined.push('\n');
        }
        joined.push_str(str_of(c, id));
    }
    for line in joined.split('\n') {
        let folded = fold_ascii_ks(line);
        let Some(rest) = folded
            .strip_prefix("~ is also a ")
            .or_else(|| folded.strip_prefix("~ is also an "))
        else {
            continue;
        };
        let clause = rest.split('.').next().unwrap_or(rest);
        for tok in clause.split([' ', ',']) {
            if !tok.is_empty() && tok.is_ascii() {
                out.push(tok.to_owned());
            }
        }
    }
}

fn fill_types(c: &mut CardSections) -> Result<()> {
    let n = c.p_sid.len();
    let words = n.div_ceil(64);
    let mut postings: BTreeMap<String, Vec<u32>> = BTreeMap::new();
    let mut null_bits = vec![0u64; words];
    let mut any_null = false;
    let mut given_buf = Vec::new();
    let mut seen_for_p: Vec<String> = Vec::new();

    for i in 0..n {
        let tl = c.p_type_line[i];
        let tt = c.p_f_tilde[i];
        if tl < 0 || tt < 0 {
            set(&mut null_bits, i);
            any_null = true;
        }
        seen_for_p.clear();
        if tl >= 0 {
            let folded = fold_ascii_ks(str_of(c, tl));
            for tok in folded.split_whitespace() {
                if !tok.is_empty() && tok.is_ascii() {
                    seen_for_p.push(tok.to_owned());
                }
            }
        }
        if tt >= 0 && get(&c.bits_also_a, i) {
            given_types(c, tt, &mut given_buf);
            seen_for_p.append(&mut given_buf);
        }
        if seen_for_p.is_empty() {
            continue;
        }
        seen_for_p.sort_unstable();
        seen_for_p.dedup();
        for tok in seen_for_p.drain(..) {
            postings.entry(tok).or_default().push(i as u32);
        }
    }

    let mut word_off = vec![0u32];
    let mut word_bytes = Vec::new();
    let mut dense_slot: Vec<i32> = Vec::with_capacity(postings.len());
    let mut bits: Vec<u64> = Vec::new();
    let mut post_off = vec![0u32];
    let mut post_items: Vec<u32> = Vec::new();
    let mut dense_count = 0i32;
    let mut sparse_count = 0i32;

    for (word, list) in postings {
        word_bytes.extend_from_slice(word.as_bytes());
        let Ok(end) = u32::try_from(word_bytes.len()) else {
            bail!("type word bytes exceed u32");
        };
        word_off.push(end);
        if list.len() >= TYPE_DENSE_MIN {
            dense_slot.push(dense_count);
            dense_count += 1;
            let base = bits.len();
            bits.resize(base + words, 0);
            for &p in &list {
                set(&mut bits[base..], p as usize);
            }
        } else {
            dense_slot.push(!sparse_count);
            sparse_count += 1;
            post_items.extend_from_slice(&list);
            let Ok(pend) = u32::try_from(post_items.len()) else {
                bail!("type posting items exceed u32");
            };
            post_off.push(pend);
        }
    }

    c.idx_type_word_off = word_off;
    c.idx_type_word_bytes = word_bytes;
    c.idx_type_dense = dense_slot;
    c.idx_type_bits = bits;
    c.idx_type_post_off = post_off;
    c.idx_type_post_items = post_items;
    c.idx_type_null = if any_null { null_bits } else { Vec::new() };
    Ok(())
}

fn common_colour_masks() -> Vec<u32> {
    let mut masks = Vec::new();
    // Single-colour supersets (`c:r`, ...) and subsets (`id:w`, ...).
    for bit in 0u32..5 {
        let m = 1u32 << bit;
        let (mut sup, mut sub) = (0u32, 0u32);
        for v in 0u32..32 {
            if v & m == m {
                sup |= 1 << v;
            }
            if v & !m == 0 {
                sub |= 1 << v;
            }
        }
        masks.push(sup);
        masks.push(sub);
    }
    // Multicolour (`c:m`), monocolour (`c=1`), and at-most-one-colour (`c<=1`).
    let (mut multi, mut mono, mut le1) = (0u32, 0u32, 0u32);
    for v in 0u32..32 {
        let cnt = v.count_ones();
        if cnt >= 2 {
            multi |= 1 << v;
        }
        if cnt == 1 {
            mono |= 1 << v;
        }
        if cnt <= 1 {
            le1 |= 1 << v;
        }
    }
    masks.extend([multi, mono, le1]);
    masks.sort_unstable();
    masks.dedup();
    // Single-bit masks are already served directly from `val_bits[v]`.
    masks.retain(|&m| m.count_ones() > 1);
    masks
}

fn pack_hybrid_bits(
    rows: &[Vec<u64>],
    dense_min: usize,
) -> (Vec<i32>, Vec<u64>, Vec<u32>, Vec<u32>) {
    let mut dense = Vec::with_capacity(rows.len());
    let mut bits = Vec::new();
    let mut post_off = vec![0u32];
    let mut post_items = Vec::new();
    let mut dense_count = 0i32;
    let mut sparse_count = 0i32;
    for row in rows {
        let count: usize = row.iter().map(|w| w.count_ones() as usize).sum();
        if count >= dense_min && !row.is_empty() {
            dense.push(dense_count);
            dense_count += 1;
            bits.extend_from_slice(row);
        } else {
            dense.push(!sparse_count);
            sparse_count += 1;
            for p in crate::query::ones(row) {
                post_items.push(p as u32);
            }
            post_off.push(post_items.len() as u32);
        }
    }
    (dense, bits, post_off, post_items)
}

fn build_mask_bits(val_bits: &[u64], masks: &[u32], words: usize) -> Vec<u64> {
    let mut out = vec![0u64; masks.len() * words];
    for (idx, &mask) in masks.iter().enumerate() {
        let dst = &mut out[idx * words..(idx + 1) * words];
        let mut m = mask;
        while m != 0 {
            let v = m.trailing_zeros() as usize;
            m &= m - 1;
            bits::or(dst, &val_bits[v * words..(v + 1) * words]);
        }
    }
    out
}

fn fill_colours(c: &mut CardSections) {
    let n = c.p_sid.len();
    let words = n.div_ceil(64);
    if n == 0 {
        c.idx_fc_val_bits = Vec::new();
        c.idx_fc_mask_keys = Vec::new();
        c.idx_fc_mask_bits = Vec::new();
        c.idx_ci_val_bits = Vec::new();
        c.idx_ci_mask_keys = Vec::new();
        c.idx_ci_mask_bits = Vec::new();
        c.idx_ci_null = Vec::new();
        c.idx_pm_dense = Vec::new();
        c.idx_pm_bits = Vec::new();
        c.idx_pm_post_off = vec![0];
        c.idx_pm_post_items = Vec::new();
        c.idx_pm_null = Vec::new();
        return;
    }

    // Face colours (`c:`): valid whenever every non-NaN face colour fits in 0..32.
    let mut fc_ok = true;
    let mut fc_val = vec![0u64; 32 * words];
    for (i, &tid) in c.p_face_colors.iter().enumerate() {
        if tid < 0 {
            continue;
        }
        let t = tid as usize;
        for &b in &c.ntup_items[c.ntup_off[t] as usize..c.ntup_off[t + 1] as usize] {
            if b.is_nan() {
                continue;
            }
            let v = (b as i64 & 255) as usize;
            if v >= 32 {
                fc_ok = false;
                break;
            }
            set(&mut fc_val[v * words..], i);
        }
        if !fc_ok {
            break;
        }
    }
    if fc_ok {
        let masks = common_colour_masks();
        c.idx_fc_mask_bits = build_mask_bits(&fc_val, &masks, words);
        c.idx_fc_mask_keys = masks;
        c.idx_fc_val_bits = fc_val;
    } else {
        c.idx_fc_val_bits = Vec::new();
        c.idx_fc_mask_keys = Vec::new();
        c.idx_fc_mask_bits = Vec::new();
    }

    // Colour identity (`id:`): single byte 0..32 per printing.
    let mut ci_ok = true;
    let mut ci_val = vec![0u64; 32 * words];
    let mut ci_null = vec![0u64; words];
    let mut ci_any_null = false;
    for (i, &raw) in c.p_color_identity.iter().enumerate() {
        if raw < 0 {
            set(&mut ci_null, i);
            ci_any_null = true;
            continue;
        }
        let v = (raw & 255) as usize;
        if v >= 32 {
            ci_ok = false;
            break;
        }
        set(&mut ci_val[v * words..], i);
    }
    if ci_ok {
        let masks = common_colour_masks();
        c.idx_ci_mask_bits = build_mask_bits(&ci_val, &masks, words);
        c.idx_ci_mask_keys = masks;
        c.idx_ci_val_bits = ci_val;
        c.idx_ci_null = if ci_any_null { ci_null } else { Vec::new() };
    } else {
        c.idx_ci_val_bits = Vec::new();
        c.idx_ci_mask_keys = Vec::new();
        c.idx_ci_mask_bits = Vec::new();
        c.idx_ci_null = Vec::new();
    }

    // Produced mana (`produces:`): single byte 0..64 per printing, stored hybrid dense/sparse.
    let mut pm_ok = true;
    let mut pm_lists: Vec<Vec<u32>> = vec![Vec::new(); 64];
    let mut pm_null = vec![0u64; words];
    let mut pm_any_null = false;
    for (i, &raw) in c.p_produced_mana.iter().enumerate() {
        if raw < 0 {
            set(&mut pm_null, i);
            pm_any_null = true;
            continue;
        }
        let v = (raw & 255) as usize;
        if v >= 64 {
            pm_ok = false;
            break;
        }
        pm_lists[v].push(i as u32);
    }
    if pm_ok {
        let mut dense = Vec::with_capacity(64);
        let mut pm_bits = Vec::new();
        let mut post_off = vec![0u32];
        let mut post_items = Vec::new();
        let mut dense_count = 0i32;
        let mut sparse_count = 0i32;
        for list in pm_lists {
            if list.len() >= HYBRID_DENSE_MIN {
                dense.push(dense_count);
                dense_count += 1;
                let base = pm_bits.len();
                pm_bits.resize(base + words, 0);
                for &p in &list {
                    set(&mut pm_bits[base..], p as usize);
                }
            } else {
                dense.push(!sparse_count);
                sparse_count += 1;
                post_items.extend_from_slice(&list);
                post_off.push(post_items.len() as u32);
            }
        }
        c.idx_pm_dense = dense;
        c.idx_pm_bits = pm_bits;
        c.idx_pm_post_off = post_off;
        c.idx_pm_post_items = post_items;
        c.idx_pm_null = if pm_any_null { pm_null } else { Vec::new() };
    } else {
        c.idx_pm_dense = Vec::new();
        c.idx_pm_bits = Vec::new();
        c.idx_pm_post_off = vec![0];
        c.idx_pm_post_items = Vec::new();
        c.idx_pm_null = Vec::new();
    }
}

fn fill_stats(c: &mut CardSections) {
    let n = c.p_sid.len();
    let words = n.div_ceil(64);
    let mut stat_off = vec![0u32];
    let mut stat_vals: Vec<f64> = Vec::new();

    if n == 0 {
        c.idx_stat_off = vec![0; 5];
        c.idx_stat_vals = stat_vals;
        c.idx_stat_dense = Vec::new();
        c.idx_stat_bits = Vec::new();
        c.idx_stat_post_off = vec![0];
        c.idx_stat_post_items = Vec::new();
        c.idx_mv_parity = Vec::new();
        return;
    }

    let mut all_ge: Vec<Vec<u64>> = Vec::new();
    let mut all_le: Vec<Vec<u64>> = Vec::new();
    let mut all_eq: Vec<Vec<u64>> = Vec::new();

    for col in [&c.p_f_mv, &c.p_f_pow, &c.p_f_tou, &c.p_f_loy] {
        let mut vals: Vec<f64> = Vec::new();
        for &tid in col.iter() {
            if tid < 0 {
                continue;
            }
            let t = tid as usize;
            for &v in &c.ntup_items[c.ntup_off[t] as usize..c.ntup_off[t + 1] as usize] {
                if !v.is_nan() {
                    vals.push(if v == 0.0 { 0.0 } else { v });
                }
            }
        }
        vals.sort_by(f64::total_cmp);
        vals.dedup();
        let k = vals.len();
        let mut eq: Vec<Vec<u64>> = vec![vec![0u64; words]; k];
        for (i, &tid) in col.iter().enumerate() {
            if tid < 0 {
                continue;
            }
            let t = tid as usize;
            for &v in &c.ntup_items[c.ntup_off[t] as usize..c.ntup_off[t + 1] as usize] {
                if v.is_nan() {
                    continue;
                }
                let norm = if v == 0.0 { 0.0 } else { v };
                let at = vals.binary_search_by(|x| x.total_cmp(&norm)).unwrap();
                set(&mut eq[at], i);
            }
        }
        // Prefix OR -> `le[r]` (any face <= vals[r]); suffix OR -> `ge[r]` (any face >= vals[r]).
        let mut le = eq.clone();
        for r in 1..k {
            let (prev, rest) = le.split_at_mut(r);
            bits::or(&mut rest[0], &prev[r - 1]);
        }
        let mut ge = eq.clone();
        for r in (0..k.saturating_sub(1)).rev() {
            let (left, right) = ge.split_at_mut(r + 1);
            bits::or(&mut left[r], &right[0]);
        }
        stat_vals.extend_from_slice(&vals);
        all_ge.extend(ge);
        all_le.extend(le);
        all_eq.extend(eq);
        stat_off.push(stat_vals.len() as u32);
    }

    let mut all_rows = Vec::with_capacity(stat_vals.len() * 3);
    all_rows.extend(all_ge);
    all_rows.extend(all_le);
    all_rows.extend(all_eq);
    let (stat_dense, stat_bits, stat_post_off, stat_post_items) =
        pack_hybrid_bits(&all_rows, HYBRID_DENSE_MIN);

    // MvParity: [rem=0 neg=false, rem=1 neg=false, rem=0 neg=true, rem=1 neg=true].
    let mut parity = vec![0u64; 4 * words];
    for (i, &tid) in c.p_f_mv.iter().enumerate() {
        if tid < 0 {
            continue;
        }
        let t = tid as usize;
        for &mv in &c.ntup_items[c.ntup_off[t] as usize..c.ntup_off[t + 1] as usize] {
            if mv.is_nan() {
                continue;
            }
            let r = mv - 2.0 * (mv / 2.0).trunc();
            if r == 0.0 {
                set(&mut parity[..words], i);
            } else {
                set(&mut parity[2 * words..3 * words], i);
            }
            if r == 1.0 {
                set(&mut parity[words..2 * words], i);
            } else {
                set(&mut parity[3 * words..4 * words], i);
            }
        }
    }

    c.idx_stat_off = stat_off;
    c.idx_stat_vals = stat_vals;
    c.idx_stat_dense = stat_dense;
    c.idx_stat_bits = stat_bits;
    c.idx_stat_post_off = stat_post_off;
    c.idx_stat_post_items = stat_post_items;
    c.idx_mv_parity = parity;
}

fn fill_names(c: &mut CardSections) -> Result<()> {
    let n = c.p_sid.len();
    let words = n.div_ceil(64);
    if n == 0 {
        c.idx_name_char_bits = Vec::new();
        c.idx_name_base_f = Vec::new();
        c.idx_name_post_off = vec![0];
        c.idx_name_post_items = Vec::new();
        c.idx_name_flavor_hay = Vec::new();
        c.idx_name_flavor_starts = vec![0];
        c.idx_name_flavor_post_off = vec![0];
        c.idx_name_flavor_post_items = Vec::new();
        return Ok(());
    }

    let text_bytes = |id: i32| -> &[u8] {
        let id = id as usize;
        &c.str_bytes[c.str_off[id] as usize..c.str_off[id + 1] as usize]
    };

    // 36 single-character bitsets (0-9 -> 0..10, a-z -> 10..36) for `!trigram` NamePlain.
    let mut char_bits = vec![0u64; 36 * words];
    let mut base_f = vec![0u64; 2 * words];
    for i in 0..n {
        let fn_id = c.p_folded_name[i];
        let fl_id = c.p_flavor_folded[i];
        let present = c.p_flavor_present[i];
        let absent = |id: i32| if id >= 0 { TRI_FALSE } else { TRI_NULL };
        for (row, trigram) in [(0, false), (1, true)] {
            if plain_tri(
                present,
                trigram,
                absent(fn_id),
                absent(fl_id),
                TRI_TRUE,
                TRI_TRUE,
            ) == TRI_FALSE
            {
                set(&mut base_f[row * words..], i);
            }
        }
        let mut mask = 0u64;
        if fn_id >= 0 {
            for &b in text_bytes(fn_id) {
                if let Some(slot) = crate::query::name_index::char_slot(b) {
                    mask |= 1u64 << slot;
                }
            }
        }
        if present == TRI_TRUE && fl_id >= 0 {
            for &b in text_bytes(fl_id) {
                if let Some(slot) = crate::query::name_index::char_slot(b) {
                    mask |= 1u64 << slot;
                }
            }
        }
        while mask != 0 {
            let slot = mask.trailing_zeros() as usize;
            mask &= mask - 1;
            set(&mut char_bits[slot * words..], i);
        }
    }

    // Printing postings aligned with `idx.folded_name_ids` (only when every folded name is listed).
    let mut post_off = vec![0u32];
    let mut post_items = Vec::new();
    if !c.idx_folded_name_ids.is_empty() && c.idx_folded_name_ids.windows(2).all(|w| w[0] < w[1]) {
        let k_count = c.idx_folded_name_ids.len();
        let mut counts = vec![0u32; k_count + 1];
        let mut all_present = true;
        for &id in &c.p_folded_name {
            if id < 0 {
                continue;
            }
            match c.idx_folded_name_ids.binary_search(&(id as u32)) {
                Ok(k) => counts[k + 1] += 1,
                Err(_) => {
                    all_present = false;
                    break;
                }
            }
        }
        if all_present {
            for k in 0..k_count {
                counts[k + 1] += counts[k];
            }
            let mut next = counts.clone();
            let mut items = vec![0u32; counts[k_count] as usize];
            for (i, &id) in c.p_folded_name.iter().enumerate() {
                if id >= 0 {
                    let k = c.idx_folded_name_ids.binary_search(&(id as u32)).unwrap();
                    items[next[k] as usize] = i as u32;
                    next[k] += 1;
                }
            }
            post_off = counts;
            post_items = items;
        }
    }

    // Compact haystack and postings for the ~618 unique flavor names on printings with
    // `p_flavor_present != F` (both T and NUL, so 3-valued negation stays exact).
    let mut fl_map: BTreeMap<u32, Vec<u32>> = BTreeMap::new();
    for i in 0..n {
        if c.p_flavor_present[i] != TRI_FALSE && c.p_flavor_folded[i] >= 0 {
            fl_map
                .entry(c.p_flavor_folded[i] as u32)
                .or_default()
                .push(i as u32);
        }
    }
    let mut fl_hay = Vec::new();
    let mut fl_starts = vec![0u32];
    let mut fl_post_off = vec![0u32];
    let mut fl_post_items = Vec::new();
    for (sid, list) in fl_map {
        fl_hay.extend_from_slice(text_bytes(sid as i32));
        fl_hay.push(0);
        let Ok(end) = u32::try_from(fl_hay.len()) else {
            bail!("flavor haystack exceeds u32");
        };
        fl_starts.push(end);
        fl_post_items.extend_from_slice(&list);
        let Ok(pend) = u32::try_from(fl_post_items.len()) else {
            bail!("flavor postings exceed u32");
        };
        fl_post_off.push(pend);
    }

    c.idx_name_char_bits = char_bits;
    c.idx_name_base_f = base_f;
    c.idx_name_post_off = post_off;
    c.idx_name_post_items = post_items;
    c.idx_name_flavor_hay = fl_hay;
    c.idx_name_flavor_starts = fl_starts;
    c.idx_name_flavor_post_off = fl_post_off;
    c.idx_name_flavor_post_items = fl_post_items;
    Ok(())
}

fn oracle_words(text: &str, out: &mut Vec<String>) {
    out.clear();
    let mut cur = String::new();
    for ch in text.chars() {
        let mapped = match ch {
            c if c.is_ascii_alphanumeric() => Some(c.to_ascii_lowercase()),
            '\u{212a}' => Some('k'),
            '\u{17f}' => Some('s'),
            _ => None,
        };
        if let Some(c) = mapped {
            cur.push(c);
        } else if !cur.is_empty() {
            out.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
}

fn fill_oracle(c: &mut CardSections) -> Result<()> {
    use std::collections::HashMap;

    let n = c.p_sid.len();
    let words = n.div_ceil(64);
    let num_tuples = c.tup_off.len().saturating_sub(1);
    let num_strings = c.str_off.len().saturating_sub(1);

    let mut used_tup = vec![false; num_tuples];
    for &tid in &c.p_f_oracle {
        if tid >= 0 {
            used_tup[tid as usize] = true;
        }
    }
    let mut used_str = vec![false; num_strings];
    for (t, &used) in used_tup.iter().enumerate() {
        if !used {
            continue;
        }
        for &sid in &c.tup_items[c.tup_off[t] as usize..c.tup_off[t + 1] as usize] {
            if sid >= 0 {
                used_str[sid as usize] = true;
            }
        }
    }

    // Extract unique ASCII [a-z0-9]+ words per used oracle face string.
    let mut raw_vocab: HashMap<String, u32> = HashMap::new();
    let mut raw_str_words: Vec<Vec<u32>> = vec![Vec::new(); num_strings];
    let mut tok_buf = Vec::new();
    for (sid, &used) in used_str.iter().enumerate() {
        if !used {
            continue;
        }
        oracle_words(str_of(c, sid as i32), &mut tok_buf);
        if tok_buf.is_empty() {
            continue;
        }
        let ids = &mut raw_str_words[sid];
        ids.reserve(tok_buf.len());
        for tok in tok_buf.drain(..) {
            let next = raw_vocab.len() as u32;
            let id = *raw_vocab.entry(tok).or_insert(next);
            ids.push(id);
        }
        ids.sort_unstable();
        ids.dedup();
    }

    if raw_vocab.is_empty() || n == 0 {
        c.idx_oracle_word_off = vec![0];
        c.idx_oracle_word_bytes = Vec::new();
        c.idx_oracle_tri_keys = Vec::new();
        c.idx_oracle_tri_off = vec![0];
        c.idx_oracle_tri_items = Vec::new();
        c.idx_oracle_dense = Vec::new();
        c.idx_oracle_bits = Vec::new();
        c.idx_oracle_post_off = vec![0];
        c.idx_oracle_post_items = Vec::new();
        return Ok(());
    }

    let mut vocab: Vec<(String, u32)> = raw_vocab.into_iter().collect();
    vocab.sort_unstable_by(|a, b| a.0.cmp(&b.0));
    let mut remap_wid = vec![0u32; vocab.len()];
    for (new_id, &(_, old_id)) in vocab.iter().enumerate() {
        remap_wid[old_id as usize] = new_id as u32;
    }
    for ids in &mut raw_str_words {
        for id in ids.iter_mut() {
            *id = remap_wid[*id as usize];
        }
    }

    // Build printing postings in ascending printing order (deduped via `last()`).
    let mut postings: Vec<Vec<u32>> = vec![Vec::new(); vocab.len()];
    for (p, &tid) in c.p_f_oracle.iter().enumerate() {
        if tid < 0 {
            continue;
        }
        let p_u32 = p as u32;
        let t = tid as usize;
        for &sid in &c.tup_items[c.tup_off[t] as usize..c.tup_off[t + 1] as usize] {
            if sid < 0 {
                continue;
            }
            for &wid in &raw_str_words[sid as usize] {
                let list = &mut postings[wid as usize];
                if list.last() != Some(&p_u32) {
                    list.push(p_u32);
                }
            }
        }
    }

    let mut word_off = Vec::with_capacity(vocab.len() + 1);
    word_off.push(0u32);
    let mut word_bytes = Vec::new();
    let mut tri_pairs: Vec<(u32, u32)> = Vec::new();
    let mut tri_buf: Vec<u32> = Vec::new();
    let mut dense_slot: Vec<i32> = Vec::with_capacity(vocab.len());
    let mut bits: Vec<u64> = Vec::new();
    let mut post_off = vec![0u32];
    let mut post_items: Vec<u32> = Vec::new();
    let mut dense_count = 0i32;
    let mut sparse_count = 0i32;

    for (wid, ((word, _), list)) in vocab.into_iter().zip(postings).enumerate() {
        let bytes = word.as_bytes();
        word_bytes.extend_from_slice(bytes);
        word_bytes.push(0);
        let Ok(end) = u32::try_from(word_bytes.len()) else {
            bail!("oracle word bytes exceed u32");
        };
        word_off.push(end);

        tri_buf.clear();
        for win in bytes.windows(3) {
            tri_buf.push(u32::from(win[0]) << 16 | u32::from(win[1]) << 8 | u32::from(win[2]));
        }
        tri_buf.sort_unstable();
        tri_buf.dedup();
        tri_pairs.extend(tri_buf.iter().map(|&k| (k, wid as u32)));

        if list.len() >= ORACLE_DENSE_MIN {
            dense_slot.push(dense_count);
            dense_count += 1;
            let base = bits.len();
            bits.resize(base + words, 0);
            for &p in &list {
                set(&mut bits[base..], p as usize);
            }
        } else {
            dense_slot.push(!sparse_count);
            sparse_count += 1;
            post_items.extend_from_slice(&list);
            let Ok(pend) = u32::try_from(post_items.len()) else {
                bail!("oracle posting items exceed u32");
            };
            post_off.push(pend);
        }
    }

    tri_pairs.sort_unstable();
    let tri = crate::trigram::group(&tri_pairs);

    c.idx_oracle_word_off = word_off;
    c.idx_oracle_word_bytes = word_bytes;
    c.idx_oracle_tri_keys = tri.keys;
    c.idx_oracle_tri_off = tri.off;
    c.idx_oracle_tri_items = tri.items;
    c.idx_oracle_dense = dense_slot;
    c.idx_oracle_bits = bits;
    c.idx_oracle_post_off = post_off;
    c.idx_oracle_post_items = post_items;
    Ok(())
}

/// Fills every snapshot-backed leaf index section after printings are in final name order.
pub fn fill(c: &mut CardSections) -> Result<()> {
    fill_types(c)?;
    fill_colours(c);
    fill_stats(c);
    fill_names(c)?;
    fill_oracle(c)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use serde_json::json;

    use super::*;
    use crate::format::{self, Counts, Generation};
    use crate::intern::{Interner, Strings, remap};
    use crate::layout::META_JSON;
    use crate::loaded::LoadedSnapshot;
    use crate::query::eval::{eval_op, eval_type_known_scan};
    use crate::query::ops::Op;
    use crate::query::{Clock, Q, set};
    use crate::testing::{TempDir, empty_sections};

    #[test]
    fn type_index_matches_regex_scan_including_also_a_and_nulls() {
        let dir = TempDir::new();
        let path = dir.join("types.bin");
        let (mut c, mut s) = empty_sections();
        let mut strings = Strings::default();
        let mut tuples = Interner::<i32>::default();

        let rows: Vec<(Option<&str>, Option<Vec<&str>>)> = vec![
            (Some("Creature — Elf Warrior"), Some(vec!["Flying"])),
            (
                Some("Creature — Elf"),
                Some(vec!["~ is also a Cleric, Rogue, Warrior, and Wizard."]),
            ),
            (
                Some("Legendary Artifact Creature — Golem"),
                Some(vec!["If the Mirrans won, ~ is also a Rebel with hexproof."]),
            ),
            (
                Some("Basic Land — Urza's Power-Plant"),
                Some(vec!["{T}: Add {C}."]),
            ),
            (Some("Artifact Creature — Urzan Automaton"), Some(vec![""])),
            (Some("Instant"), None),
            (None, Some(vec!["~ is also an Angel."])),
            (None, None),
            (
                Some("Creature — \u{212a}night \u{17f}oldier"),
                Some(vec!["~ is also a \u{212a}night."]),
            ),
        ];

        // Repeat first row enough times to exercise both dense (>= 1000) and sparse paths.
        let mut all_rows = rows;
        while all_rows.len() < 1020 {
            all_rows.push((Some("Creature — Goblin"), Some(vec!["Haste"])));
        }
        let n = all_rows.len();
        let words = n.div_ceil(64);

        c.p_sid = (0..n)
            .map(|i| {
                let mut id = [0u8; 16];
                id[12..16].copy_from_slice(&(i as u32).to_be_bytes());
                id
            })
            .collect();
        c.p_card = vec![0; n];
        c.p_oracle_null = vec![0; n];
        c.p_name = vec![-1; n];
        c.row_off = vec![0; n + 1];
        c.image_off = vec![0; n + 1];
        c.p_name_rank = vec![0; n];
        c.p_set_code = vec![-1; n];
        c.p_own_set = vec![-1; n];
        c.p_collector_number = vec![-1; n];
        c.p_collector_value = vec![0.0; n];
        c.p_setnum_rank = vec![0; n];
        c.p_released = vec![0; n];
        c.p_spoiled = vec![0; n];
        c.p_year = vec![0; n];
        c.p_lang = vec![-1; n];
        c.p_promo = vec![0; n];
        c.p_rarity = vec![-1; n];
        c.p_edhrec = vec![-1; n];
        c.p_penny = vec![-1; n];
        c.p_rarity_place = vec![-1; n];
        c.p_artist_rank = vec![-1; n];
        c.p_is_default = vec![1; n];
        c.p_ub = vec![0; n];
        c.p_price = vec![-1; n];
        c.p_price_nonfoil = vec![-1; n];
        c.p_price_foil = vec![-1; n];
        c.p_price_etched = vec![-1; n];
        c.p_mv1 = vec![f64::NAN; n];
        c.p_power = vec![f64::NAN; n];
        c.p_toughness = vec![f64::NAN; n];
        c.p_colour_place = vec![-1; n];
        c.p_art_key = vec![-1; n];
        c.p_f_oracle = vec![-1; n];
        c.p_f_full = vec![-1; n];
        c.p_f_tilde_full = vec![-1; n];
        c.p_f_flavor = vec![-1; n];
        c.p_front_flavor = vec![-1; n];
        c.p_layout = vec![-1; n];
        c.p_folded_keywords = vec![-1; n];
        c.p_folded_artist = vec![-1; n];
        c.p_artist_count = vec![-1; n];
        c.p_watermarks = vec![-1; n];
        c.p_border = vec![-1; n];
        c.p_face_colors = vec![-1; n];
        c.p_color_identity = vec![-1; n];
        c.p_produced_mana = vec![-1; n];
        c.p_f_mv = vec![-1; n];
        c.p_f_pow = vec![-1; n];
        c.p_f_tou = vec![-1; n];
        c.p_f_loy = vec![-1; n];
        c.p_f_cost = vec![-1; n];
        c.p_f_perm_cost = vec![-1; n];
        c.p_games = vec![-1; n];
        c.p_exact_names = vec![-1; n];
        c.p_flavor_present = vec![0; n];
        c.p_flavor_folded = vec![-1; n];
        c.p_name_matched = vec![-1; n];
        c.p_flavor_whole_matched = vec![-1; n];
        c.p_name_phrase = vec![-1; n];
        c.p_flavor_front_phrase = vec![-1; n];
        c.p_folded_name = vec![-1; n];
        c.p_illus_off = vec![0; n + 1];
        c.bits_shown = vec![0; words];
        c.bits_extra = vec![0; words];
        c.bits_also_a = vec![0; words];
        for i in 0..n {
            set(&mut c.bits_shown, i);
        }
        c.rank_tail = (0..n as u32).collect();
        c.rank_oldest = vec![0; n];
        c.rank_newest = vec![0; n];
        c.rank_promo = vec![0; n];
        c.rank_atypical = vec![0; n];
        c.card_key = vec![[1; 16]];
        c.card_rank = vec![0];
        c.card_prints = vec![n as i32];
        c.card_paper_prints = vec![n as i32];
        c.card_sets = vec![1];
        c.card_paper_sets = vec![1];
        c.card_illustrations = vec![1];

        for (i, (tl, tilde)) in all_rows.iter().enumerate() {
            c.p_type_line.push(strings.opt(*tl));
            match tilde {
                None => c.p_f_tilde.push(-1),
                Some(faces) => {
                    if faces.iter().any(|f| f.contains("~ is also a")) {
                        set(&mut c.bits_also_a, i);
                    }
                    let ids: Vec<i32> = faces.iter().map(|&f| strings.intern(f)).collect();
                    c.p_f_tilde.push(tuples.intern(&ids) as i32);
                }
            }
        }

        let (str_bytes, str_off, new_id) = strings.sorted();
        let str_count = str_off.len() - 1;
        let (mut tup_items, tup_off) = tuples.into_parts();
        remap(&mut c.p_type_line, &new_id);
        remap(&mut tup_items, &new_id);
        c.str_flags = (0..str_count)
            .map(|id| {
                let txt =
                    std::str::from_utf8(&str_bytes[str_off[id] as usize..str_off[id + 1] as usize])
                        .unwrap();
                let mut f = 0;
                if !txt.is_ascii() {
                    f |= crate::layout::STR_NOT_ASCII;
                }
                if txt.contains(['\u{212a}', '\u{17f}']) {
                    f |= crate::layout::STR_HOLDS_KS;
                }
                f
            })
            .collect();
        c.str_bytes = str_bytes;
        c.str_off = str_off;
        c.tup_off = tup_off;
        c.tup_items = tup_items;

        fill(&mut c).unwrap();
        c.row_off = vec![0; n + 1];
        c.image_off = vec![0; n + 1];

        s.stock_line_start = vec![0; n + 1];
        s.stock_with_lines = vec![0; words];
        let generation = Generation::named(99);
        let counts = Counts {
            printings: n as u64,
            words: words as u64,
            cards: 1,
            strings: str_count as u64,
            tuples: (c.tup_off.len() - 1) as u64,
            ..Counts::default()
        };
        format::write_atomically(&path, |w| {
            c.write(w)?;
            w.end_card_part()?;
            s.write(w)?;
            let meta = serde_json::to_vec(&json!({
                "generation": generation,
                "hiddenTags": [],
                "closedKeys": [],
                "shops": { "id": [], "slug": [], "name": [], "lat": [], "lng": [], "listed": [], "arrived": [] },
            }))?;
            w.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
            Ok((generation, counts))
        })
        .unwrap();

        let loaded = LoadedSnapshot::open(&path).unwrap();
        let card = loaded.card_view().unwrap();
        let stock = loaded.stock().unwrap();
        let req = json!({ "today": 20_000 });
        let mut q = Q::new(
            &loaded,
            &card,
            &stock,
            &req,
            Clock::new(Duration::from_secs(10)),
        )
        .unwrap();
        let dom = q.all();

        let cases = [
            vec!["creature"],
            vec!["goblin"],
            vec!["elf"],
            vec!["cleric"],
            vec!["warrior"],
            vec!["rebel"],
            vec!["angel"],
            vec!["plant"],
            vec!["power-plant"],
            vec!["urza", "urza's", "urzan"],
            vec!["knight"],
            vec!["soldier"],
            vec!["instant"],
            vec!["notatype"],
        ];
        for words in cases {
            let alt = words.join("|");
            let op_json = json!({
                "op": "typeKnown",
                "line": { "k": "re", "src": format!(r"(^|\s)({alt})(\s|$)"), "icase": true, "minus": false },
                "given": { "k": "re", "src": format!(r"(^|\n)~ is also an? ([^.\n]*[ ,])?({alt})([ ,.\n]|$)"), "icase": true, "minus": false },
            });
            let op = Op::read(&q, &op_json).unwrap();
            let Op::TypeKnown {
                ref line,
                ref given,
            } = op
            else {
                unreachable!();
            };
            for want in [true, false] {
                let got = eval_op(&mut q, &op, &dom, want).unwrap();
                let expect = eval_type_known_scan(&mut q, line, given, &dom, want).unwrap();
                let masked: Vec<u64> = got.iter().zip(&dom).map(|(a, b)| a & b).collect();
                assert_eq!(masked, expect, "mismatch for words={words:?} want={want}");
            }
        }
    }

    #[test]
    fn colour_and_stat_indexes_match_scan() {
        let dir = TempDir::new();
        let path = dir.join("colour_stat.bin");
        let (mut c, mut s) = empty_sections();
        let mut numbers = Interner::<u64>::default();
        let mut intern_f = |vals: &[f64]| -> i32 {
            let bits: Vec<u64> = vals
                .iter()
                .map(|&v| {
                    if v.is_nan() {
                        f64::NAN
                    } else if v == 0.0 {
                        0.0
                    } else {
                        v
                    }
                    .to_bits()
                })
                .collect();
            numbers.intern(&bits) as i32
        };

        type Row = (
            Option<Vec<f64>>,
            i32,
            i32,
            Option<Vec<f64>>,
            Option<Vec<f64>>,
        );
        let rows: Vec<Row> = vec![
            (
                Some(vec![0.0]),
                0,
                32,
                Some(vec![0.0]),
                Some(vec![f64::NAN]),
            ),
            (Some(vec![8.0]), 8, 8, Some(vec![1.0]), Some(vec![1.0])),
            (
                Some(vec![8.0, 2.0]),
                10,
                10,
                Some(vec![2.0, 4.0]),
                Some(vec![2.0, 5.0]),
            ),
            (Some(vec![24.0]), 24, 24, Some(vec![3.0]), Some(vec![3.5])),
            (
                Some(vec![1.0, 16.0, 31.0]),
                31,
                63,
                Some(vec![0.5, 3.0]),
                Some(vec![-1.0, 0.0]),
            ),
            (
                Some(vec![f64::NAN]),
                -1,
                -1,
                Some(vec![f64::NAN]),
                Some(vec![]),
            ),
            (None, 4, 0, None, None),
            (
                Some(vec![12.0]),
                12,
                40,
                Some(vec![6.0, 7.0]),
                Some(vec![0.0]),
            ),
        ];
        let n = rows.len();
        let words = n.div_ceil(64);
        c.p_sid = (0..n)
            .map(|i| {
                let mut id = [0u8; 16];
                id[12..16].copy_from_slice(&(i as u32).to_be_bytes());
                id
            })
            .collect();
        c.p_card = vec![0; n];
        c.p_oracle_null = vec![0; n];
        c.p_name = vec![-1; n];
        c.row_off = vec![0; n + 1];
        c.image_off = vec![0; n + 1];
        c.p_name_rank = vec![0; n];
        c.p_set_code = vec![-1; n];
        c.p_own_set = vec![-1; n];
        c.p_collector_number = vec![-1; n];
        c.p_collector_value = vec![0.0; n];
        c.p_setnum_rank = vec![0; n];
        c.p_released = vec![0; n];
        c.p_spoiled = vec![0; n];
        c.p_year = vec![0; n];
        c.p_lang = vec![-1; n];
        c.p_promo = vec![0; n];
        c.p_rarity = vec![-1; n];
        c.p_edhrec = vec![-1; n];
        c.p_penny = vec![-1; n];
        c.p_rarity_place = vec![-1; n];
        c.p_artist_rank = vec![-1; n];
        c.p_is_default = vec![1; n];
        c.p_ub = vec![0; n];
        c.p_price = vec![-1; n];
        c.p_price_nonfoil = vec![-1; n];
        c.p_price_foil = vec![-1; n];
        c.p_price_etched = vec![-1; n];
        c.p_mv1 = vec![f64::NAN; n];
        c.p_power = vec![f64::NAN; n];
        c.p_toughness = vec![f64::NAN; n];
        c.p_colour_place = vec![-1; n];
        c.p_art_key = vec![-1; n];
        c.p_type_line = vec![-1; n];
        c.p_f_oracle = vec![-1; n];
        c.p_f_full = vec![-1; n];
        c.p_f_tilde = vec![-1; n];
        c.p_f_tilde_full = vec![-1; n];
        c.p_f_flavor = vec![-1; n];
        c.p_front_flavor = vec![-1; n];
        c.p_layout = vec![-1; n];
        c.p_folded_keywords = vec![-1; n];
        c.p_folded_artist = vec![-1; n];
        c.p_artist_count = vec![-1; n];
        c.p_watermarks = vec![-1; n];
        c.p_border = vec![-1; n];
        c.p_f_tou = vec![-1; n];
        c.p_f_loy = vec![-1; n];
        c.p_f_cost = vec![-1; n];
        c.p_f_perm_cost = vec![-1; n];
        c.p_games = vec![-1; n];
        c.p_exact_names = vec![-1; n];
        c.p_flavor_present = vec![0; n];
        c.p_flavor_folded = vec![-1; n];
        c.p_name_matched = vec![-1; n];
        c.p_flavor_whole_matched = vec![-1; n];
        c.p_name_phrase = vec![-1; n];
        c.p_flavor_front_phrase = vec![-1; n];
        c.p_folded_name = vec![-1; n];
        c.p_illus_off = vec![0; n + 1];
        c.bits_shown = vec![(1u64 << n) - 1];
        c.bits_extra = vec![0; words];
        c.bits_also_a = vec![0; words];
        c.rank_tail = (0..n as u32).collect();
        c.rank_oldest = vec![0; n];
        c.rank_newest = vec![0; n];
        c.rank_promo = vec![0; n];
        c.rank_atypical = vec![0; n];
        c.card_key = vec![[1; 16]];
        c.card_rank = vec![0];
        c.card_prints = vec![n as i32];
        c.card_paper_prints = vec![n as i32];
        c.card_sets = vec![1];
        c.card_paper_sets = vec![1];
        c.card_illustrations = vec![1];

        for (fc, ci, pm, mv, pow) in &rows {
            c.p_face_colors
                .push(fc.as_deref().map_or(-1, &mut intern_f));
            c.p_color_identity.push(*ci);
            c.p_produced_mana.push(*pm);
            c.p_f_mv.push(mv.as_deref().map_or(-1, &mut intern_f));
            c.p_f_pow.push(pow.as_deref().map_or(-1, &mut intern_f));
        }
        let (nbits, ntup_off) = numbers.into_parts();
        c.ntup_off = ntup_off;
        c.ntup_items = nbits.into_iter().map(f64::from_bits).collect();
        fill(&mut c).unwrap();
        c.row_off = vec![0; n + 1];
        c.image_off = vec![0; n + 1];

        s.stock_line_start = vec![0; n + 1];
        s.stock_with_lines = vec![0; words];
        let generation = Generation::named(100);
        let counts = Counts {
            printings: n as u64,
            words: words as u64,
            cards: 1,
            number_tuples: (c.ntup_off.len() - 1) as u64,
            ..Counts::default()
        };
        format::write_atomically(&path, |w| {
            c.write(w)?;
            w.end_card_part()?;
            s.write(w)?;
            let meta = serde_json::to_vec(&json!({
                "generation": generation,
                "hiddenTags": [],
                "closedKeys": [],
                "shops": { "id": [], "slug": [], "name": [], "lat": [], "lng": [], "listed": [], "arrived": [] },
            }))?;
            w.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
            Ok((generation, counts))
        })
        .unwrap();

        let loaded = LoadedSnapshot::open(&path).unwrap();
        let card = loaded.card_view().unwrap();
        let stock = loaded.stock().unwrap();
        let req = json!({ "today": 20_000 });
        let mut q = Q::new(
            &loaded,
            &card,
            &stock,
            &req,
            Clock::new(Duration::from_secs(10)),
        )
        .unwrap();
        let dom = q.all();

        let make_table = |pred: &dyn Fn(usize) -> bool| -> String {
            (0..256).map(|v| if pred(v) { '1' } else { '0' }).collect()
        };
        let preds: Vec<Box<dyn Fn(usize) -> bool>> = vec![
            Box::new(|_| false),
            Box::new(|v| v == 0),
            Box::new(|v| v == 8),
            Box::new(|v| v & 8 == 8),
            Box::new(|v| v & !10 == 0),
            Box::new(|v| (v & 31).count_ones() >= 2),
            Box::new(|v| v != 8),
            Box::new(|v| v == 32),
            Box::new(|v| v & 40 != 0),
            Box::new(|_| true),
        ];
        for pred in &preds {
            let tbl = make_table(pred.as_ref());
            for (op_name, col_kind) in [("colourFaces", 0), ("colourId", 1), ("produced", 2)] {
                let op = Op::read(&q, &json!({ "op": op_name, "table": tbl })).unwrap();
                for want in [true, false] {
                    let got = eval_op(&mut q, &op, &dom, want).unwrap();
                    let mut expect = vec![0u64; words];
                    for i in 0..n {
                        let tri_v = match col_kind {
                            0 => crate::query::tri(
                                q.ntuple(card.p_face_colors[i])
                                    .iter()
                                    .any(|&b| !b.is_nan() && pred((b as i64 & 255) as usize)),
                            ),
                            1 => {
                                let v = card.p_color_identity[i];
                                if v < 0 {
                                    crate::query::NUL
                                } else {
                                    crate::query::tri(pred((v & 255) as usize))
                                }
                            }
                            _ => {
                                let v = card.p_produced_mana[i];
                                if v < 0 {
                                    crate::query::NUL
                                } else {
                                    crate::query::tri(pred((v & 255) as usize))
                                }
                            }
                        };
                        if tri_v
                            == if want {
                                crate::query::T
                            } else {
                                crate::query::F
                            }
                        {
                            set(&mut expect, i);
                        }
                    }
                    let masked: Vec<u64> = got.iter().zip(&dom).map(|(a, b)| a & b).collect();
                    assert_eq!(masked, expect, "{op_name} want={want}");
                }
            }
        }

        for side in ["mv", "pow"] {
            for cmp in ["=", "!=", "<", "<=", ">", ">="] {
                for val in [
                    "-Infinity",
                    "-1",
                    "0",
                    "0.5",
                    "2.5",
                    "3",
                    "3.00000000000000001",
                    "7",
                    "Infinity",
                    "NaN",
                ] {
                    let op = Op::read(
                        &q,
                        &json!({ "op": "side", "side": side, "cmp": cmp, "n": val }),
                    )
                    .unwrap();
                    let Op::Side { side: s_enum, by } = &op else {
                        unreachable!();
                    };
                    let crate::query::ops::Against::Number(num) = by.against else {
                        unreachable!();
                    };
                    for want in [true, false] {
                        let got = eval_op(&mut q, &op, &dom, want).unwrap();
                        let mut expect = vec![0u64; words];
                        let col = if matches!(s_enum, crate::query::ops::Side::Mv) {
                            card.p_f_mv
                        } else {
                            card.p_f_pow
                        };
                        for (i, &tuple) in col.iter().enumerate() {
                            let hit = q.ntuple(tuple).iter().any(|&v| {
                                !v.is_nan() && num.cmp_f64(v).is_some_and(|o| by.cmp.test_ord(o))
                            });
                            if hit == want {
                                set(&mut expect, i);
                            }
                        }
                        let masked: Vec<u64> = got.iter().zip(&dom).map(|(a, b)| a & b).collect();
                        assert_eq!(masked, expect, "{side} {cmp} {val} want={want}");
                    }
                }
            }
        }
        for rem in [0, 1] {
            for neg in [false, true] {
                let op =
                    Op::read(&q, &json!({ "op": "mvParity", "rem": rem, "neg": neg })).unwrap();
                for want in [true, false] {
                    let got = eval_op(&mut q, &op, &dom, want).unwrap();
                    let mut expect = vec![0u64; words];
                    for (i, &tuple) in card.p_f_mv.iter().enumerate() {
                        let hit = q.ntuple(tuple).iter().any(|&mv| {
                            let r = mv - 2.0 * (mv / 2.0).trunc();
                            !mv.is_nan()
                                && if neg {
                                    r != rem as f64
                                } else {
                                    r == rem as f64
                                }
                        });
                        if hit == want {
                            set(&mut expect, i);
                        }
                    }
                    let masked: Vec<u64> = got.iter().zip(&dom).map(|(a, b)| a & b).collect();
                    assert_eq!(masked, expect, "mvParity rem={rem} neg={neg} want={want}");
                }
            }
        }
    }

    #[test]
    fn name_index_sections_match_scan() {
        use crate::query::eval::name_plain_scan;
        use crate::trigram;

        let dir = TempDir::new();
        let path = dir.join("names_idx.bin");
        let (mut c, mut s) = empty_sections();
        let mut strings = Strings::default();

        // Cover normal names, flavor names (T/F/NUL), missing folded_name, repeated trigrams,
        // and enough rows (>= FEWEST_FOR_INDEX) to exercise both plain_char and plain_trigram.
        let mut rows: Vec<(Option<&str>, u8, Option<&str>)> = vec![
            (Some("lightning bolt"), TRI_FALSE, None),
            (Some("bolt bend"), TRI_FALSE, None),
            (Some("bola colt"), TRI_FALSE, None),
            (Some("aaa"), TRI_FALSE, None),
            (Some("aaaa"), TRI_FALSE, None),
            (Some("goblin guide"), TRI_TRUE, Some("bolt of doom")),
            (Some("godzilla king"), TRI_TRUE, Some("godzilla king")),
            (Some("hidden flavor"), TRI_FALSE, Some("bolt hidden")),
            (Some("null present"), TRI_NULL, Some("bolt maybe")),
            (Some("null present none"), TRI_NULL, None),
            (Some("present null flavor"), TRI_TRUE, None),
            (None, TRI_TRUE, Some("bolt only flavor")),
            (None, TRI_NULL, Some("bolt null both")),
            (None, TRI_FALSE, None),
            (Some("12345"), TRI_FALSE, None),
        ];
        while rows.len() < 1100 {
            rows.push((Some("grizzly bears"), TRI_FALSE, None));
        }
        let n = rows.len();
        let words = n.div_ceil(64);
        c.p_sid = (0..n)
            .map(|i| {
                let mut id = [0u8; 16];
                id[12..16].copy_from_slice(&(i as u32).to_be_bytes());
                id
            })
            .collect();
        c.p_card = vec![0; n];
        c.p_oracle_null = vec![0; n];
        c.p_name = vec![-1; n];
        c.row_off = vec![0; n + 1];
        c.image_off = vec![0; n + 1];
        c.p_name_rank = vec![0; n];
        c.p_set_code = vec![-1; n];
        c.p_own_set = vec![-1; n];
        c.p_collector_number = vec![-1; n];
        c.p_collector_value = vec![0.0; n];
        c.p_setnum_rank = vec![0; n];
        c.p_released = vec![0; n];
        c.p_spoiled = vec![0; n];
        c.p_year = vec![0; n];
        c.p_lang = vec![-1; n];
        c.p_promo = vec![0; n];
        c.p_rarity = vec![-1; n];
        c.p_edhrec = vec![-1; n];
        c.p_penny = vec![-1; n];
        c.p_rarity_place = vec![-1; n];
        c.p_artist_rank = vec![-1; n];
        c.p_is_default = vec![1; n];
        c.p_ub = vec![0; n];
        c.p_price = vec![-1; n];
        c.p_price_nonfoil = vec![-1; n];
        c.p_price_foil = vec![-1; n];
        c.p_price_etched = vec![-1; n];
        c.p_mv1 = vec![f64::NAN; n];
        c.p_power = vec![f64::NAN; n];
        c.p_toughness = vec![f64::NAN; n];
        c.p_colour_place = vec![-1; n];
        c.p_art_key = vec![-1; n];
        c.p_type_line = vec![-1; n];
        c.p_f_oracle = vec![-1; n];
        c.p_f_full = vec![-1; n];
        c.p_f_tilde = vec![-1; n];
        c.p_f_tilde_full = vec![-1; n];
        c.p_f_flavor = vec![-1; n];
        c.p_front_flavor = vec![-1; n];
        c.p_layout = vec![-1; n];
        c.p_folded_keywords = vec![-1; n];
        c.p_folded_artist = vec![-1; n];
        c.p_artist_count = vec![-1; n];
        c.p_watermarks = vec![-1; n];
        c.p_border = vec![-1; n];
        c.p_face_colors = vec![-1; n];
        c.p_color_identity = vec![-1; n];
        c.p_produced_mana = vec![-1; n];
        c.p_f_mv = vec![-1; n];
        c.p_f_pow = vec![-1; n];
        c.p_f_tou = vec![-1; n];
        c.p_f_loy = vec![-1; n];
        c.p_f_cost = vec![-1; n];
        c.p_f_perm_cost = vec![-1; n];
        c.p_games = vec![-1; n];
        c.p_exact_names = vec![-1; n];
        c.p_name_matched = vec![-1; n];
        c.p_flavor_whole_matched = vec![-1; n];
        c.p_name_phrase = vec![-1; n];
        c.p_flavor_front_phrase = vec![-1; n];
        c.p_illus_off = vec![0; n + 1];
        c.bits_shown = vec![0; words];
        for i in 0..n {
            set(&mut c.bits_shown, i);
        }
        c.bits_extra = vec![0; words];
        c.bits_also_a = vec![0; words];
        c.rank_tail = (0..n as u32).collect();
        c.rank_oldest = vec![0; n];
        c.rank_newest = vec![0; n];
        c.rank_promo = vec![0; n];
        c.rank_atypical = vec![0; n];
        c.card_key = vec![[1; 16]];
        c.card_rank = vec![0];
        c.card_prints = vec![n as i32];
        c.card_paper_prints = vec![n as i32];
        c.card_sets = vec![1];
        c.card_paper_sets = vec![1];
        c.card_illustrations = vec![1];

        for (folded, present, flavor) in &rows {
            c.p_folded_name.push(strings.opt(*folded));
            c.p_flavor_present.push(*present);
            c.p_flavor_folded.push(strings.opt(*flavor));
        }
        let (str_bytes, str_off, new_id) = strings.sorted();
        let str_count = str_off.len() - 1;
        remap(&mut c.p_folded_name, &new_id);
        remap(&mut c.p_flavor_folded, &new_id);
        c.str_flags = vec![0; str_count];
        c.str_bytes = str_bytes;
        c.str_off = str_off;

        let mut folded_ids: Vec<u32> = c
            .p_folded_name
            .iter()
            .filter(|&&id| id >= 0)
            .map(|&id| id as u32)
            .collect();
        folded_ids.sort_unstable();
        folded_ids.dedup();
        let tri = trigram::index(folded_ids.iter().map(|&id| {
            let id = id as usize;
            &c.str_bytes[c.str_off[id] as usize..c.str_off[id + 1] as usize]
        }))
        .unwrap();
        c.idx_folded_name_ids = folded_ids;
        c.idx_folded_names_keys = tri.keys;
        c.idx_folded_names_off = tri.off;
        c.idx_folded_names_items = tri.items;

        fill(&mut c).unwrap();

        s.stock_line_start = vec![0; n + 1];
        s.stock_with_lines = vec![0; words];
        let generation = Generation::named(101);
        let counts = Counts {
            printings: n as u64,
            words: words as u64,
            cards: 1,
            strings: str_count as u64,
            ..Counts::default()
        };
        format::write_atomically(&path, |w| {
            c.write(w)?;
            w.end_card_part()?;
            s.write(w)?;
            let meta = serde_json::to_vec(&json!({
                "generation": generation,
                "hiddenTags": [],
                "closedKeys": [],
                "shops": { "id": [], "slug": [], "name": [], "lat": [], "lng": [], "listed": [], "arrived": [] },
            }))?;
            w.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
            Ok((generation, counts))
        })
        .unwrap();

        let loaded = LoadedSnapshot::open(&path).unwrap();
        let card = loaded.card_view().unwrap();
        let stock = loaded.stock().unwrap();
        let req = json!({ "today": 20_000 });
        let mut q = Q::new(
            &loaded,
            &card,
            &stock,
            &req,
            Clock::new(Duration::from_secs(10)),
        )
        .unwrap();
        let dom = q.all();

        for needle in [
            "a", "b", "z", "1", "bo", "bol", "bolt", "aaa", "aaaa", "godzilla", "missing",
        ] {
            for trigram_flag in [false, true] {
                let op = Op::read(
                    &q,
                    &json!({
                        "op": "namePlain",
                        "folded": needle,
                        "matched": needle,
                        "more": false,
                        "trigram": trigram_flag,
                    }),
                )
                .unwrap();
                for want in [true, false] {
                    let got = eval_op(&mut q, &op, &dom, want).unwrap();
                    let expect = name_plain_scan(
                        &mut q,
                        needle.as_bytes(),
                        needle.as_bytes(),
                        trigram_flag,
                        false,
                        &dom,
                        want,
                    )
                    .unwrap();
                    let masked: Vec<u64> = got.iter().zip(&dom).map(|(a, b)| a & b).collect();
                    assert_eq!(
                        masked, expect,
                        "name_index mismatch needle={needle} trigram={trigram_flag} want={want}"
                    );
                }
            }
        }
    }

    #[test]
    fn oracle_word_index_matches_faces_scan() {
        use crate::query::eval::eval_faces_scan;

        let dir = TempDir::new();
        let path = dir.join("oracle_idx.bin");
        let (mut c, mut s) = empty_sections();
        let mut strings = Strings::default();
        let mut tuples = Interner::<i32>::default();

        let mut rows: Vec<Option<Vec<&str>>> = vec![
            Some(vec!["Draw a card."]),
            Some(vec!["Whenever a player draws a card, you gain 1 life."]),
            Some(vec!["Target player puts the drawn card on top."]),
            Some(vec!["Drawing cards is fun; draw another."]),
            Some(vec!["You may withdraw from combat."]),
            Some(vec!["{T}: Add {G}.", "Transform: Flying, trample."]),
            Some(vec![
                "Target creature gets \u{2212}1/\u{2212}1 until end of turn.",
            ]),
            Some(vec!["\u{212a}night with \u{17f}torm."]),
            Some(vec!["aaa aaaa abcd"]),
            Some(vec!["dr aw"]),
            Some(vec![""]),
            Some(vec![]),
            None,
        ];
        // Add enough rows to exercise both dense (>= 2500) and sparse (< 2500) postings.
        while rows.len() < 2600 {
            rows.push(Some(vec!["Draw two cards, then discard a card."]));
        }
        let n = rows.len();
        let words = n.div_ceil(64);
        c.p_sid = (0..n)
            .map(|i| {
                let mut id = [0u8; 16];
                id[12..16].copy_from_slice(&(i as u32).to_be_bytes());
                id
            })
            .collect();
        c.p_card = vec![0; n];
        c.p_oracle_null = vec![0; n];
        c.p_name = vec![-1; n];
        c.row_off = vec![0; n + 1];
        c.image_off = vec![0; n + 1];
        c.p_name_rank = vec![0; n];
        c.p_set_code = vec![-1; n];
        c.p_own_set = vec![-1; n];
        c.p_collector_number = vec![-1; n];
        c.p_collector_value = vec![0.0; n];
        c.p_setnum_rank = vec![0; n];
        c.p_released = vec![0; n];
        c.p_spoiled = vec![0; n];
        c.p_year = vec![0; n];
        c.p_lang = vec![-1; n];
        c.p_promo = vec![0; n];
        c.p_rarity = vec![-1; n];
        c.p_edhrec = vec![-1; n];
        c.p_penny = vec![-1; n];
        c.p_rarity_place = vec![-1; n];
        c.p_artist_rank = vec![-1; n];
        c.p_is_default = vec![1; n];
        c.p_ub = vec![0; n];
        c.p_price = vec![-1; n];
        c.p_price_nonfoil = vec![-1; n];
        c.p_price_foil = vec![-1; n];
        c.p_price_etched = vec![-1; n];
        c.p_mv1 = vec![f64::NAN; n];
        c.p_power = vec![f64::NAN; n];
        c.p_toughness = vec![f64::NAN; n];
        c.p_colour_place = vec![-1; n];
        c.p_art_key = vec![-1; n];
        c.p_type_line = vec![-1; n];
        c.p_f_full = vec![-1; n];
        c.p_f_tilde = vec![-1; n];
        c.p_f_tilde_full = vec![-1; n];
        c.p_f_flavor = vec![-1; n];
        c.p_front_flavor = vec![-1; n];
        c.p_layout = vec![-1; n];
        c.p_folded_keywords = vec![-1; n];
        c.p_folded_artist = vec![-1; n];
        c.p_artist_count = vec![-1; n];
        c.p_watermarks = vec![-1; n];
        c.p_border = vec![-1; n];
        c.p_face_colors = vec![-1; n];
        c.p_color_identity = vec![-1; n];
        c.p_produced_mana = vec![-1; n];
        c.p_f_mv = vec![-1; n];
        c.p_f_pow = vec![-1; n];
        c.p_f_tou = vec![-1; n];
        c.p_f_loy = vec![-1; n];
        c.p_f_cost = vec![-1; n];
        c.p_f_perm_cost = vec![-1; n];
        c.p_games = vec![-1; n];
        c.p_exact_names = vec![-1; n];
        c.p_flavor_present = vec![0; n];
        c.p_flavor_folded = vec![-1; n];
        c.p_name_matched = vec![-1; n];
        c.p_flavor_whole_matched = vec![-1; n];
        c.p_name_phrase = vec![-1; n];
        c.p_flavor_front_phrase = vec![-1; n];
        c.p_folded_name = vec![-1; n];
        c.p_illus_off = vec![0; n + 1];
        c.bits_shown = vec![0; words];
        for i in 0..n {
            set(&mut c.bits_shown, i);
        }
        c.bits_extra = vec![0; words];
        c.bits_also_a = vec![0; words];
        c.rank_tail = (0..n as u32).collect();
        c.rank_oldest = vec![0; n];
        c.rank_newest = vec![0; n];
        c.rank_promo = vec![0; n];
        c.rank_atypical = vec![0; n];
        c.card_key = vec![[1; 16]];
        c.card_rank = vec![0];
        c.card_prints = vec![n as i32];
        c.card_paper_prints = vec![n as i32];
        c.card_sets = vec![1];
        c.card_paper_sets = vec![1];
        c.card_illustrations = vec![1];

        for faces in &rows {
            match faces {
                None => c.p_f_oracle.push(-1),
                Some(list) => {
                    let ids: Vec<i32> = list.iter().map(|&f| strings.intern(f)).collect();
                    c.p_f_oracle.push(tuples.intern(&ids) as i32);
                }
            }
        }
        let (str_bytes, str_off, new_id) = strings.sorted();
        let str_count = str_off.len() - 1;
        let (mut tup_items, tup_off) = tuples.into_parts();
        remap(&mut tup_items, &new_id);
        c.str_flags = (0..str_count)
            .map(|id| {
                let txt =
                    std::str::from_utf8(&str_bytes[str_off[id] as usize..str_off[id + 1] as usize])
                        .unwrap();
                let mut f = 0;
                if !txt.is_ascii() {
                    f |= crate::layout::STR_NOT_ASCII;
                }
                if txt.contains(['\u{212a}', '\u{17f}']) {
                    f |= crate::layout::STR_HOLDS_KS;
                }
                if txt.contains('\u{2212}') {
                    f |= crate::layout::STR_HOLDS_MINUS;
                }
                f
            })
            .collect();
        c.str_bytes = str_bytes;
        c.str_off = str_off;
        c.tup_off = tup_off;
        c.tup_items = tup_items;

        fill(&mut c).unwrap();

        s.stock_line_start = vec![0; n + 1];
        s.stock_with_lines = vec![0; words];
        let generation = Generation::named(102);
        let counts = Counts {
            printings: n as u64,
            words: words as u64,
            cards: 1,
            strings: str_count as u64,
            tuples: (c.tup_off.len() - 1) as u64,
            ..Counts::default()
        };
        format::write_atomically(&path, |w| {
            c.write(w)?;
            w.end_card_part()?;
            s.write(w)?;
            let meta = serde_json::to_vec(&json!({
                "generation": generation,
                "hiddenTags": [],
                "closedKeys": [],
                "shops": { "id": [], "slug": [], "name": [], "lat": [], "lng": [], "listed": [], "arrived": [] },
            }))?;
            w.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
            Ok((generation, counts))
        })
        .unwrap();

        let loaded = LoadedSnapshot::open(&path).unwrap();
        let card = loaded.card_view().unwrap();
        let stock = loaded.stock().unwrap();
        let req = json!({ "today": 20_000 });
        let mut q = Q::new(
            &loaded,
            &card,
            &stock,
            &req,
            Clock::new(Duration::from_secs(10)),
        )
        .unwrap();
        let dom = q.all();

        for (needle, minus) in [
            ("draw", false),
            ("DRAW", false),
            ("dra", false),
            ("dr", false),
            ("d", false),
            ("1", true),
            ("1", false),
            ("knight", false),
            ("storm", false),
            ("k", false),
            ("s", false),
            ("flying", false),
            ("aaa", false),
            ("aaaa", false),
            ("missing", false),
            ("draw a", false),
            ("-1/-1", true),
            ("", false),
        ] {
            let op = Op::read(
                &q,
                &json!({
                    "op": "faces",
                    "col": "fOracle",
                    "m": { "k": "ilike", "s": needle, "minus": minus },
                }),
            )
            .unwrap();
            let Op::Faces { col, at, ref m } = op else {
                unreachable!();
            };
            for want in [true, false] {
                let got = eval_op(&mut q, &op, &dom, want).unwrap();
                let expect = eval_faces_scan(&mut q, col, at, m, &dom, want).unwrap();
                let masked: Vec<u64> = got.iter().zip(&dom).map(|(a, b)| a & b).collect();
                assert_eq!(
                    masked, expect,
                    "oracle_index mismatch needle={needle:?} minus={minus} want={want}"
                );
            }
        }
    }
}
