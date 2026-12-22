use std::borrow::Cow;
use std::num::NonZeroU32;

use memchr::memmem;

use super::{Bits, F, NUL, Q, Res, T, and3, bits, get, or3, set, tri};
use crate::layout::CardView;
use crate::loaded;

/// Maps an ASCII digit or lowercase letter to `0..36`, matching `idx.name.char_bits`.
#[inline]
pub fn char_slot(b: u8) -> Option<usize> {
    match b {
        b'0'..=b'9' => Some((b - b'0') as usize),
        b'a'..=b'z' => Some(10 + (b - b'a') as usize),
        _ => None,
    }
}

/// Fast single-character `NamePlain` lookup from snapshot-backed `idx.name.char_bits`.
pub fn plain_char<'a>(
    q: &Q<'a>,
    folded: &[u8],
    trigram: bool,
    more: bool,
    dom: &[u64],
    want: bool,
) -> Option<Cow<'a, [u64]>> {
    if more || trigram || folded.len() != 1 || q.n == 0 {
        return None;
    }
    let c = q.c;
    if c.idx_name_char_bits.is_empty() || c.idx_name_base_f.is_empty() {
        return None;
    }
    let slot = char_slot(folded[0])?;
    let w = q.w;
    let slice = &c.idx_name_char_bits[slot * w..(slot + 1) * w];
    Some(if want {
        Cow::Borrowed(slice)
    } else {
        let mut out = dom.to_vec();
        bits::and(&mut out, &c.idx_name_base_f[..w]);
        bits::and_not(&mut out, slice);
        Cow::Owned(out)
    })
}

pub(super) fn intersect_sorted(a: &[u32], b: &[u32], out: &mut Vec<u32>) {
    out.clear();
    if a.is_empty() || b.is_empty() {
        return;
    }
    let (small, large) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    if large.len() > small.len().saturating_mul(8) {
        // Galloping binary search when one posting list is much shorter.
        let mut lo = 0usize;
        for &x in small {
            let mut step = 1usize;
            while lo + step < large.len() && large[lo + step] < x {
                lo += step;
                step *= 2;
            }
            let hi = (lo + step + 1).min(large.len());
            lo += large[lo..hi].partition_point(|&v| v < x);
            if lo >= large.len() {
                break;
            }
            if large[lo] == x {
                out.push(x);
                lo += 1;
            }
        }
    } else {
        let (mut i, mut j) = (0, 0);
        while i < small.len() && j < large.len() {
            match small[i].cmp(&large[j]) {
                std::cmp::Ordering::Equal => {
                    out.push(small[i]);
                    i += 1;
                    j += 1;
                }
                std::cmp::Ordering::Less => i += 1,
                std::cmp::Ordering::Greater => j += 1,
            }
        }
    }
}

/// Fast trigram-indexed `NamePlain` lookup using `idx.folded_names` and `idx.name.*`.
fn plain_trigram(
    q: &mut Q,
    folded: &[u8],
    trigram: bool,
    dom: &[u64],
    want: bool,
) -> Option<Res<Bits>> {
    let c = q.c;
    let w = q.w;
    if folded.len() < 3
        || !folded.iter().all(|&b| char_slot(b).is_some())
        || c.idx_name_post_off.len() != c.idx_folded_name_ids.len() + 1
        || c.idx_name_post_off.len() <= 1
        || c.idx_name_base_f.len() < 2 * w
        || c.idx_name_flavor_starts.is_empty()
    {
        return None;
    }

    // Look up posting lists for each internal trigram.
    let mut lists: Vec<&[u32]> = Vec::with_capacity(folded.len() - 2);
    let mut any_missing = false;
    for win in folded.windows(3) {
        let key = u32::from(win[0]) << 16 | u32::from(win[1]) << 8 | u32::from(win[2]);
        match c.idx_folded_names_keys.binary_search(&key) {
            Ok(at) => {
                let s = &c.idx_folded_names_items
                    [c.idx_folded_names_off[at] as usize..c.idx_folded_names_off[at + 1] as usize];
                lists.push(s);
            }
            Err(_) => {
                any_missing = true;
                break;
            }
        }
    }

    let mut out = if want {
        vec![0u64; w]
    } else {
        let base = &c.idx_name_base_f[usize::from(trigram) * w..(usize::from(trigram) + 1) * w];
        let mut buf = dom.to_vec();
        bits::and(&mut buf, base);
        buf
    };

    let apply_name_row = |out: &mut [u64], row: usize| {
        let (from, to) = (
            c.idx_name_post_off[row] as usize,
            c.idx_name_post_off[row + 1] as usize,
        );
        if want {
            for &p in &c.idx_name_post_items[from..to] {
                set(out, p as usize);
            }
        } else {
            for &p in &c.idx_name_post_items[from..to] {
                let p = p as usize;
                out[p >> 6] &= !(1u64 << (p & 63));
            }
        }
    };

    let finder = memmem::Finder::new(folded);
    if !any_missing {
        lists.sort_unstable_by_key(|l| l.len());
        if lists.len() == 1 {
            // Length-3 ASCII needle with no spaces: every posting already contains it.
            for &row in lists[0] {
                apply_name_row(&mut out, row as usize);
            }
        } else {
            let mut cur = Vec::new();
            let mut next = Vec::new();
            intersect_sorted(lists[0], lists[1], &mut cur);
            for &list in &lists[2..] {
                if cur.is_empty() {
                    break;
                }
                intersect_sorted(&cur, list, &mut next);
                std::mem::swap(&mut cur, &mut next);
            }
            for &row in &cur {
                let sid = c.idx_folded_name_ids[row as usize] as usize;
                if finder.find(loaded::text(c, sid)).is_some() {
                    apply_name_row(&mut out, row as usize);
                }
            }
        }
    }

    // Scan the tiny flavor-name haystack (~12 KB for ~618 names).
    let fl_count = c.idx_name_flavor_starts.len() - 1;
    let (mut at, mut k) = (0usize, 0usize);
    while k < fl_count
        && let Some(found) = finder.find(&c.idx_name_flavor_hay[at..])
    {
        let pos = (at + found) as u32;
        let (mut lo, mut step) = (k, 1usize);
        while k + step < fl_count && c.idx_name_flavor_starts[k + step] <= pos {
            lo = k + step;
            step *= 2;
        }
        let hi = (k + step).min(fl_count);
        k = lo + c.idx_name_flavor_starts[lo..hi].partition_point(|&s| s <= pos) - 1;
        let (from, to) = (
            c.idx_name_flavor_post_off[k] as usize,
            c.idx_name_flavor_post_off[k + 1] as usize,
        );
        for &p in &c.idx_name_flavor_post_items[from..to] {
            let p = p as usize;
            let pres = c.p_flavor_present[p];
            if want {
                if pres == T {
                    set(&mut out, p);
                }
            } else if pres == T || (pres == NUL && trigram) {
                out[p >> 6] &= !(1u64 << (p & 63));
            }
        }
        at = c.idx_name_flavor_starts[k + 1] as usize;
        k += 1;
    }
    if let Err(e) = q.clock.check() {
        return Some(Err(e));
    }
    Some(Ok(out))
}

/// Domains with fewer printings than this scan directly instead of scanning every name.
pub(super) const FEWEST_FOR_INDEX: usize = 1024;

pub struct NameIndex {
    hay: Vec<u8>,
    starts: Vec<u32>,
    name_k: Vec<Option<NonZeroU32>>,
    flavor_k: Vec<Option<NonZeroU32>>,
    post_off: Vec<u32>,
    post: Vec<u32>,
    base_f: [Vec<u64>; 2],
}

/// Three-valued answer of `Op::NamePlain` for one printing.
/// Both the scan path in `eval.rs` and the name index call this so one rule decides both.
#[inline]
pub fn plain_tri(
    flavor_present: u8,
    trigram: bool,
    in_name: u8,
    in_flavor: u8,
    name_more: u8,
    flavor_more: u8,
) -> u8 {
    let name_matches = and3(in_name, name_more);
    let mut flavor = and3(and3(flavor_present, in_flavor), flavor_more);
    if !trigram && flavor == NUL {
        flavor = F;
    }
    or3(name_matches, flavor)
}

impl NameIndex {
    pub fn of(c: &CardView, n: usize, w: usize) -> NameIndex {
        let mut ids: Vec<u32> = Vec::with_capacity(n);
        for i in 0..n {
            for id in [c.p_folded_name[i], c.p_flavor_folded[i]] {
                if id >= 0 {
                    ids.push(id as u32);
                }
            }
        }
        ids.sort_unstable();
        ids.dedup();
        let hay_len: usize = ids
            .iter()
            .map(|&id| loaded::text(c, id as usize).len() + 1)
            .sum();
        let mut hay = Vec::with_capacity(hay_len);
        let mut starts = Vec::with_capacity(ids.len() + 1);
        for &id in &ids {
            starts.push(u32::try_from(hay.len()).expect("folded names exceed 4 GiB"));
            hay.extend_from_slice(loaded::text(c, id as usize));
            hay.push(0);
        }
        starts.push(u32::try_from(hay.len()).expect("folded names exceed 4 GiB"));

        let k_of = |id: i32| -> Option<NonZeroU32> {
            if id < 0 {
                None
            } else {
                let idx = ids.binary_search(&(id as u32)).unwrap() as u32;
                NonZeroU32::new(idx + 1)
            }
        };
        let name_k: Vec<Option<NonZeroU32>> = (0..n).map(|i| k_of(c.p_folded_name[i])).collect();
        let flavor_k: Vec<Option<NonZeroU32>> =
            (0..n).map(|i| k_of(c.p_flavor_folded[i])).collect();

        let each_k = |i: usize| {
            let (a, b) = (name_k[i], flavor_k[i]);
            [a, b.filter(|&b| Some(b) != a)]
        };
        let mut post_off = vec![0u32; ids.len() + 1];
        for i in 0..n {
            for k in each_k(i).into_iter().flatten() {
                let idx = k.get() as usize - 1;
                post_off[idx + 1] += 1;
            }
        }
        for k in 0..ids.len() {
            post_off[k + 1] += post_off[k];
        }
        let mut next = post_off.clone();
        let mut post = vec![0u32; post_off[ids.len()] as usize];
        for i in 0..n {
            for k in each_k(i).into_iter().flatten() {
                let idx = k.get() as usize - 1;
                post[next[idx] as usize] = i as u32;
                next[idx] += 1;
            }
        }

        let absent = |slot: Option<NonZeroU32>| if slot.is_some() { F } else { NUL };
        let base = |trigram: bool| {
            let mut f = vec![0u64; w];
            for i in 0..n {
                match plain_tri(
                    c.p_flavor_present[i],
                    trigram,
                    absent(name_k[i]),
                    absent(flavor_k[i]),
                    T,
                    T,
                ) {
                    F => set(&mut f, i),
                    T => unreachable!("a word in no name can't match a printing"),
                    _ => {}
                }
            }
            f
        };

        let base_f = [base(false), base(true)];
        NameIndex {
            hay,
            starts,
            name_k,
            flavor_k,
            post_off,
            post,
            base_f,
        }
    }
}

/// True when the index answers this `Op::NamePlain` over `dom`.
pub fn fits(q: &Q, folded: &[u8], more: bool, dom: &[u64]) -> bool {
    if more || folded.is_empty() || folded.contains(&0) || q.n == 0 {
        return false;
    }
    let mut seen = 0usize;
    for &word in dom {
        seen += word.count_ones() as usize;
        if seen >= FEWEST_FOR_INDEX {
            return true;
        }
    }
    false
}

pub fn plain(q: &mut Q, folded: &[u8], trigram: bool, dom: &[u64], want: bool) -> Res<Bits> {
    if let Some(res) = plain_trigram(q, folded, trigram, dom, want) {
        return res;
    }
    let index = q
        .loaded
        .name_index
        .get_or_init(|| NameIndex::of(q.c, q.n, q.w));
    let c = q.c;
    let texts = index.starts.len() - 1;
    let finder = memmem::Finder::new(folded);
    let mut hit = vec![0u64; texts.div_ceil(64)];
    let mut hits: Vec<u32> = Vec::new();
    let mut touched = 0usize;
    let (mut at, mut k) = (0usize, 0usize);
    while k < texts
        && let Some(found) = finder.find(&index.hay[at..])
    {
        q.clock.tick()?;
        let pos = (at + found) as u32;
        let (mut lo, mut step) = (k, 1usize);
        while k + step < texts && index.starts[k + step] <= pos {
            lo = k + step;
            step *= 2;
        }
        let hi = (k + step).min(texts);
        k = lo + index.starts[lo..hi].partition_point(|&s| s <= pos) - 1;
        set(&mut hit, k);
        hits.push(k as u32);
        touched += (index.post_off[k + 1] - index.post_off[k]) as usize;
        at = index.starts[k + 1] as usize;
        k += 1;
    }
    q.clock.check()?;
    let tri_of = |slot: Option<NonZeroU32>| match slot {
        None => NUL,
        Some(k) => tri(get(&hit, k.get() as usize - 1)),
    };
    let value = |i: usize| {
        plain_tri(
            c.p_flavor_present[i],
            trigram,
            tri_of(index.name_k[i]),
            tri_of(index.flavor_k[i]),
            T,
            T,
        )
    };
    if touched * 8 >= q.n {
        return super::eval::each(q.w, q.clock.deadline(), dom, want, |i| Ok(value(i)));
    }
    let target = if want { T } else { F };
    let mut out = if want {
        vec![0u64; q.w]
    } else {
        dom.iter()
            .zip(&index.base_f[usize::from(trigram)])
            .map(|(d, b)| d & b)
            .collect()
    };
    for &k in &hits {
        q.clock.tick()?;
        let (from, to) = (index.post_off[k as usize], index.post_off[k as usize + 1]);
        for &i in &index.post[from as usize..to as usize] {
            let i = i as usize;
            if !get(dom, i) {
                continue;
            }
            let (word, bit) = (i >> 6, 1u64 << (i & 63));
            if value(i) == target {
                out[word] |= bit;
            } else {
                out[word] &= !bit;
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;
    use std::time::Duration;

    use serde_json::json;

    use super::*;
    use crate::format::{self, Counts, Generation};
    use crate::intern::{Strings, remap};
    use crate::layout::META_JSON;
    use crate::loaded::LoadedSnapshot;
    use crate::query::eval::{eval_op, name_plain_scan};
    use crate::query::ops::Op;
    use crate::query::tree::{Leaf, Node, matches};
    use crate::query::{Bits, Clock, Stop, ones};
    use crate::testing::{TempDir, empty_sections};

    struct Row {
        folded: Option<&'static str>,
        matched: Option<&'static str>,
        flavor_present: u8,
        flavor_folded: Option<&'static str>,
        flavor_matched: Option<&'static str>,
    }

    impl Row {
        fn plain(folded: &'static str) -> Row {
            Row {
                folded: Some(folded),
                matched: Some(folded),
                flavor_present: F,
                flavor_folded: None,
                flavor_matched: None,
            }
        }
    }

    fn test_rows() -> Vec<Row> {
        let mut rows = vec![
            Row {
                folded: Some("urzas saga"),
                matched: Some("urza's saga"),
                flavor_present: F,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some("urzas saga"),
                matched: Some("urzas saga"),
                flavor_present: F,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some("fable of the mirrorbreaker"),
                matched: Some("fable of the mirror-breaker"),
                flavor_present: F,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some("sheoldred the apocalypse"),
                matched: Some("sheoldred, the apocalypse"),
                flavor_present: F,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some("jace the mind sculptor"),
                matched: Some("jace, the mind sculptor"),
                flavor_present: F,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some("zilortha strength incarnate"),
                matched: Some("zilortha, strength incarnate"),
                flavor_present: T,
                flavor_folded: Some("godzilla king of the monsters"),
                flavor_matched: Some("godzilla, king of the monsters"),
            },
            Row {
                folded: Some("dirge bat"),
                matched: Some("dirge bat"),
                flavor_present: T,
                flavor_folded: Some("battra dark destroyer"),
                flavor_matched: Some("battra, dark destroyer"),
            },
            Row {
                folded: Some("same folded"),
                matched: Some("same folded"),
                flavor_present: T,
                flavor_folded: Some("same folded"),
                flavor_matched: Some("same-folded"),
            },
            Row {
                folded: Some("null present no flavor"),
                matched: Some("null present no flavor"),
                flavor_present: NUL,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some("null present with flavor"),
                matched: Some("null present with flavor"),
                flavor_present: NUL,
                flavor_folded: Some("biollante plant beast form"),
                flavor_matched: Some("biollante, plant beast form"),
            },
            Row {
                folded: Some("present null flavor"),
                matched: Some("present null flavor"),
                flavor_present: T,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some("false present with flavor"),
                matched: Some("false present with flavor"),
                flavor_present: F,
                flavor_folded: Some("hidden flavor word"),
                flavor_matched: Some("hidden flavor word"),
            },
            Row {
                folded: None,
                matched: None,
                flavor_present: F,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: None,
                matched: None,
                flavor_present: T,
                flavor_folded: Some("only flavor name"),
                flavor_matched: Some("only flavor name"),
            },
            Row {
                folded: None,
                matched: None,
                flavor_present: T,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: None,
                matched: None,
                flavor_present: NUL,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some(""),
                matched: Some(""),
                flavor_present: F,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some("empty flavor"),
                matched: Some("empty flavor"),
                flavor_present: T,
                flavor_folded: Some(""),
                flavor_matched: Some(""),
            },
        ];

        let named = [
            "lightning bolt",
            "lightning greaves",
            "chain lightning",
            "sol ring",
            "the one ring",
            "counterspell",
            "dark ritual",
            "black lotus",
            "swords to plowshares",
            "path to exile",
            "birds of paradise",
            "llanowar elves",
            "llanowar wastes",
            "blood artist",
            "demonic tutor",
            "force of will",
            "rhystic study",
            "cyclonic rift",
            "smothering tithe",
            "arcane signet",
            "command tower",
            "delver of secrets insectile aberration",
            "attrition",
            "abracadabra",
            "aether vial",
            "tarmogoyf",
            "ragavan nimble pilferer",
            "orcish bowmasters",
            "fatal push",
            "thoughtseize",
            "brainstorm",
            "ponder",
            "preordain",
            "mystic remora",
            "esper sentinel",
            "wrath of god",
            "damnation",
            "mox sapphire",
            "1996 world champion",
            "3d printer",
            "2001 monolith",
            "c20 commander",
            "a1b2c3",
            "seance",
            "séance",
            "lim-dûl's vault",
            "limduls vault",
            "jötun grunt",
            "ætherize",
            "dandân",
            "déjà vu",
            "éclair",
            "café",
            "稲妻",
            "神河",
            "太陽の指輪",
            "молния",
            "кольцо",
            "ελληνικά",
            "서울",
            "مصر",
        ];
        for name in named {
            rows.push(Row::plain(name));
        }

        let reprints = [
            "sol ring",
            "lightning bolt",
            "command tower",
            "arcane signet",
            "llanowar elves",
            "counterspell",
            "dark ritual",
            "swords to plowshares",
            "birds of paradise",
            "rhystic study",
            "path to exile",
            "brainstorm",
            "ponder",
            "the one ring",
            "fable of the mirrorbreaker",
            "demonic tutor",
        ];
        let mut idx = 0;
        while rows.len() < 1280 {
            rows.push(Row::plain(reprints[idx % reprints.len()]));
            idx += 1;
        }
        rows
    }

    fn build_snapshot(rows: &[Row]) -> (TempDir, LoadedSnapshot) {
        let dir = TempDir::new();
        let path = dir.join("names.bin");
        let n = rows.len();
        let words = n.div_ceil(64);
        let (mut card, mut stock) = empty_sections();
        let mut strings = Strings::default();

        card.p_sid = (0..n)
            .map(|i| {
                let mut id = [0u8; 16];
                id[12..16].copy_from_slice(&(i as u32).to_be_bytes());
                id
            })
            .collect();
        card.p_card = vec![0; n];
        card.p_oracle_null = vec![0; n];
        card.p_name = vec![-1; n];
        card.row_off = vec![0; n + 1];
        card.image_off = vec![0; n + 1];
        card.p_name_rank = vec![0; n];
        card.p_set_code = vec![-1; n];
        card.p_own_set = vec![-1; n];
        card.p_collector_number = vec![-1; n];
        card.p_collector_value = vec![0.0; n];
        card.p_setnum_rank = vec![0; n];
        card.p_released = vec![0; n];
        card.p_spoiled = vec![0; n];
        card.p_year = vec![0; n];
        card.p_lang = vec![-1; n];
        card.p_promo = vec![0; n];
        card.p_rarity = vec![-1; n];
        card.p_edhrec = vec![-1; n];
        card.p_penny = vec![-1; n];
        card.p_rarity_place = vec![-1; n];
        card.p_artist_rank = vec![-1; n];
        card.p_is_default = vec![1; n];
        card.p_ub = vec![F; n];
        card.p_price = vec![-1; n];
        card.p_price_nonfoil = vec![-1; n];
        card.p_price_foil = vec![-1; n];
        card.p_price_etched = vec![-1; n];
        card.p_mv1 = vec![f64::NAN; n];
        card.p_power = vec![f64::NAN; n];
        card.p_toughness = vec![f64::NAN; n];
        card.p_colour_place = vec![-1; n];
        card.p_art_key = vec![-1; n];
        card.p_type_line = vec![-1; n];
        card.p_f_oracle = vec![-1; n];
        card.p_f_full = vec![-1; n];
        card.p_f_tilde = vec![-1; n];
        card.p_f_tilde_full = vec![-1; n];
        card.p_f_flavor = vec![-1; n];
        card.p_front_flavor = vec![-1; n];
        card.p_layout = vec![-1; n];
        card.p_folded_keywords = vec![-1; n];
        card.p_folded_artist = vec![-1; n];
        card.p_artist_count = vec![-1; n];
        card.p_watermarks = vec![-1; n];
        card.p_border = vec![-1; n];
        card.p_face_colors = vec![-1; n];
        card.p_color_identity = vec![-1; n];
        card.p_produced_mana = vec![-1; n];
        card.p_f_mv = vec![-1; n];
        card.p_f_pow = vec![-1; n];
        card.p_f_tou = vec![-1; n];
        card.p_f_loy = vec![-1; n];
        card.p_f_cost = vec![-1; n];
        card.p_f_perm_cost = vec![-1; n];
        card.p_games = vec![-1; n];
        card.p_exact_names = vec![-1; n];
        card.p_name_phrase = vec![-1; n];
        card.p_flavor_front_phrase = vec![-1; n];
        card.p_illus_off = vec![0; n + 1];

        for row in rows {
            card.p_folded_name.push(strings.opt(row.folded));
            card.p_name_matched.push(strings.opt(row.matched));
            card.p_flavor_present.push(row.flavor_present);
            card.p_flavor_folded.push(strings.opt(row.flavor_folded));
            card.p_flavor_whole_matched
                .push(strings.opt(row.flavor_matched));
        }

        let (str_bytes, str_off, new_id) = strings.sorted();
        let str_count = str_off.len() - 1;
        card.str_bytes = str_bytes;
        card.str_off = str_off;
        card.str_flags = vec![0; str_count];
        for col in [
            &mut card.p_folded_name,
            &mut card.p_name_matched,
            &mut card.p_flavor_folded,
            &mut card.p_flavor_whole_matched,
        ] {
            remap(col, &new_id);
        }

        let mut shown = vec![0u64; words];
        for i in 0..n {
            set(&mut shown, i);
        }
        card.bits_shown = shown;
        card.bits_extra = vec![0; words];
        card.bits_also_a = vec![0; words];
        card.rank_tail = (0..n as u32).collect();
        card.rank_oldest = vec![0; n];
        card.rank_newest = vec![0; n];
        card.rank_promo = vec![0; n];
        card.rank_atypical = vec![0; n];

        let cards = if n > 0 { 1 } else { 0 };
        card.card_key = vec![[1; 16]; cards];
        card.card_rank = vec![0; cards];
        card.card_prints = vec![n as i32; cards];
        card.card_paper_prints = vec![n as i32; cards];
        card.card_sets = vec![1; cards];
        card.card_paper_sets = vec![1; cards];
        card.card_illustrations = vec![1; cards];

        stock.stock_line_start = vec![0; n + 1];
        stock.stock_with_lines = vec![0; words];

        let generation = Generation::named(42);
        let counts = Counts {
            printings: n as u64,
            words: words as u64,
            cards: cards as u64,
            strings: str_count as u64,
            ..Counts::default()
        };
        format::write_atomically(&path, |writer| {
            card.write(writer)?;
            writer.end_card_part()?;
            stock.write(writer)?;
            let meta = serde_json::to_vec(&json!({
                "generation": generation,
                "hiddenTags": [],
                "closedKeys": [],
                "shops": { "id": [], "slug": [], "name": [], "lat": [], "lng": [], "listed": [], "arrived": [] },
            }))?;
            writer.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
            Ok((generation, counts))
        })
        .unwrap();
        let loaded = LoadedSnapshot::open(&path).unwrap();
        (dir, loaded)
    }

    fn domain_of(w: usize, indices: impl IntoIterator<Item = usize>) -> Bits {
        let mut dom = vec![0u64; w];
        for i in indices {
            set(&mut dom, i);
        }
        dom
    }

    fn generated_words(rows: &[Row]) -> Vec<String> {
        let mut words = BTreeSet::new();
        for row in rows {
            for text in [row.folded, row.flavor_folded].into_iter().flatten() {
                for word in text.split_whitespace() {
                    if !word.is_empty() {
                        words.insert(word.to_owned());
                    }
                    let chars: Vec<char> = word.chars().collect();
                    for len in 1..=3 {
                        for win in chars.windows(len) {
                            words.insert(win.iter().collect());
                        }
                    }
                }
            }
        }
        for c in ('a'..='z').chain('0'..='9') {
            words.insert(c.to_string());
        }
        for extra in [
            "0",
            "1",
            "9",
            "96",
            "1996",
            "3d",
            "2001",
            "é",
            "séance",
            "ö",
            "jötun",
            "û",
            "æ",
            "â",
            "éclair",
            "café",
            "稲",
            "稲妻",
            "神河",
            "太陽",
            "мол",
            "молния",
            "ελλ",
            "서",
            "مصر",
            "zzzz",
            "qqq",
            "notacard",
            "99999",
            "日本語なし",
            "éééé",
        ] {
            words.insert(extra.to_owned());
        }
        words.into_iter().collect()
    }

    #[test]
    fn plain_tri_answers_fixed_cases() {
        // (flavor_present, trigram, in_name, in_flavor, name_more, flavor_more), answer
        let cases = [
            ((F, false, T, NUL, T, T), T),
            ((T, false, F, T, T, T), T),
            ((NUL, true, T, T, T, T), T),
            // A flavour name counts only on a printing marked as having one.
            ((F, false, F, T, T, T), F),
            // An unknown flavour name is no match, except for a trigram word.
            ((T, false, F, NUL, T, T), F),
            ((T, true, F, NUL, T, T), NUL),
            ((NUL, false, F, T, T, T), F),
            ((NUL, true, F, T, T, T), NUL),
            // A printing with no name stays unknown.
            ((F, false, NUL, NUL, T, T), NUL),
            // Typed punctuation must match the same name that holds the word.
            ((F, false, T, NUL, F, T), F),
            ((T, false, F, T, T, F), F),
            ((T, false, T, T, F, T), T),
        ];
        for (case, want) in cases {
            let (present, trigram, in_name, in_flavor, name_more, flavor_more) = case;
            let got = plain_tri(present, trigram, in_name, in_flavor, name_more, flavor_more);
            assert_eq!(got, want, "{case:?}");
        }
    }

    #[test]
    fn name_index_matches_scan_on_generated_words() {
        let rows = test_rows();
        let (_dir, loaded) = build_snapshot(&rows);
        let card = loaded.card_view().unwrap();
        let stock = loaded.stock().unwrap();
        let req = json!({ "today": 20_000 });
        let mut q = Q::new(
            &loaded,
            &card,
            &stock,
            &req,
            Clock::new(Duration::from_secs(30)),
        )
        .unwrap();

        let wide_all = q.all();
        let wide_partial = domain_of(q.w, (0..q.n).filter(|i| i % 8 != 0));
        let narrow_edge = domain_of(q.w, 0..(FEWEST_FOR_INDEX - 1));
        let narrow_small = domain_of(q.w, 0..79);
        assert!(
            wide_partial
                .iter()
                .map(|x| x.count_ones() as usize)
                .sum::<usize>()
                >= FEWEST_FOR_INDEX
        );

        let domains = [wide_all, wide_partial, narrow_edge, narrow_small];
        let words = generated_words(&rows);
        let mut saw_zero = false;
        let mut saw_sparse = false;
        let mut saw_dense = false;

        for word in &words {
            let bytes = word.as_bytes();
            for trigram in [false, true] {
                for dom in &domains {
                    let scan_t =
                        name_plain_scan(&mut q, bytes, bytes, trigram, false, dom, true).unwrap();
                    let scan_f =
                        name_plain_scan(&mut q, bytes, bytes, trigram, false, dom, false).unwrap();
                    let idx_t = plain(&mut q, bytes, trigram, dom, true).unwrap();
                    let idx_f = plain(&mut q, bytes, trigram, dom, false).unwrap();
                    assert_eq!(
                        idx_t, scan_t,
                        "t mismatch for word={word:?} trigram={trigram}"
                    );
                    assert_eq!(
                        idx_f, scan_f,
                        "f mismatch for word={word:?} trigram={trigram}"
                    );

                    let leaves = [Leaf {
                        p: Op::NamePlain {
                            folded: bytes.to_vec(),
                            matched: bytes.to_vec(),
                            trigram,
                            more: false,
                        },
                        q: None,
                    }];
                    q.memo = vec![None];
                    let plain_t = matches(
                        &mut q,
                        &Node::Leaf {
                            index: 0,
                            neg: false,
                        },
                        &leaves,
                        dom,
                        true,
                    )
                    .unwrap();
                    assert_eq!(&*plain_t, &scan_t);

                    q.memo = vec![None];
                    let neg_t = matches(
                        &mut q,
                        &Node::Leaf {
                            index: 0,
                            neg: true,
                        },
                        &leaves,
                        dom,
                        true,
                    )
                    .unwrap();
                    assert_eq!(&*neg_t, &scan_f);

                    let hits = ones(&idx_t).count();
                    if hits == 0 {
                        saw_zero = true;
                    } else if hits * 8 < q.n {
                        saw_sparse = true;
                    } else {
                        saw_dense = true;
                    }
                }
            }
        }
        assert!(saw_zero && saw_sparse && saw_dense);
    }

    #[test]
    fn unhandled_words_and_narrow_domains_use_scan_path() {
        let rows = test_rows();
        let (_dir, loaded) = build_snapshot(&rows);
        let card = loaded.card_view().unwrap();
        let stock = loaded.stock().unwrap();
        let req = json!({ "today": 20_000 });
        let mut q = Q::new(
            &loaded,
            &card,
            &stock,
            &req,
            Clock::new(Duration::from_secs(30)),
        )
        .unwrap();
        let wide = q.all();

        assert!(!fits(&q, b"urzas", true, &wide));
        let punct = Op::NamePlain {
            folded: b"urzas".to_vec(),
            matched: b"urza's".to_vec(),
            trigram: true,
            more: true,
        };
        let r = eval_op(&mut q, &punct, &wide, true).unwrap();
        assert!(get(&r, 0), "urza's saga must match");
        assert!(!get(&r, 1), "urzas saga without apostrophe must not match");
        assert!(loaded.name_index.get().is_none());

        assert!(!fits(&q, b"", false, &wide));
        let empty = Op::NamePlain {
            folded: Vec::new(),
            matched: Vec::new(),
            trigram: false,
            more: false,
        };
        let rt = eval_op(&mut q, &empty, &wide, true).unwrap();
        let rf = eval_op(&mut q, &empty, &wide, false).unwrap();
        let et = name_plain_scan(&mut q, b"", b"", false, false, &wide, true).unwrap();
        let ef = name_plain_scan(&mut q, b"", b"", false, false, &wide, false).unwrap();
        assert_eq!((&*rt, &*rf), (et.as_slice(), ef.as_slice()));
        assert!(loaded.name_index.get().is_none());

        assert!(!fits(&q, b"a\0b", false, &wide));
        let nul = Op::NamePlain {
            folded: b"a\0b".to_vec(),
            matched: b"a\0b".to_vec(),
            trigram: false,
            more: false,
        };
        let r = eval_op(&mut q, &nul, &wide, true).unwrap();
        assert_eq!(ones(&r).count(), 0);
        assert!(loaded.name_index.get().is_none());

        for dom in [
            q.zeros(),
            domain_of(q.w, 0..10),
            domain_of(q.w, 0..(FEWEST_FOR_INDEX - 1)),
        ] {
            assert!(!fits(&q, b"bolt", false, &dom));
            let op = Op::NamePlain {
                folded: b"bolt".to_vec(),
                matched: b"bolt".to_vec(),
                trigram: true,
                more: false,
            };
            let rt = eval_op(&mut q, &op, &dom, true).unwrap();
            let rf = eval_op(&mut q, &op, &dom, false).unwrap();
            let et = name_plain_scan(&mut q, b"bolt", b"bolt", true, false, &dom, true).unwrap();
            let ef = name_plain_scan(&mut q, b"bolt", b"bolt", true, false, &dom, false).unwrap();
            assert_eq!((&*rt, &*rf), (et.as_slice(), ef.as_slice()));
            assert!(loaded.name_index.get().is_none());
        }

        let at_bar = domain_of(q.w, 0..FEWEST_FOR_INDEX);
        assert!(fits(&q, b"bolt", false, &at_bar));
        let op = Op::NamePlain {
            folded: b"bolt".to_vec(),
            matched: b"bolt".to_vec(),
            trigram: true,
            more: false,
        };
        let rt = eval_op(&mut q, &op, &at_bar, true).unwrap();
        let rf = eval_op(&mut q, &op, &at_bar, false).unwrap();
        let et = name_plain_scan(&mut q, b"bolt", b"bolt", true, false, &at_bar, true).unwrap();
        let ef = name_plain_scan(&mut q, b"bolt", b"bolt", true, false, &at_bar, false).unwrap();
        assert_eq!((&*rt, &*rf), (et.as_slice(), ef.as_slice()));
        assert!(loaded.name_index.get().is_some());
    }

    #[test]
    fn empty_and_all_null_snapshots_do_not_panic() {
        let (_dir, empty) = build_snapshot(&[]);
        let card = empty.card_view().unwrap();
        let stock = empty.stock().unwrap();
        let req = json!({ "today": 20_000 });
        let q = Q::new(
            &empty,
            &card,
            &stock,
            &req,
            Clock::new(Duration::from_secs(5)),
        )
        .unwrap();
        assert!(!fits(&q, b"bolt", false, &q.all()));

        let all_null: Vec<Row> = (0..FEWEST_FOR_INDEX)
            .map(|_| Row {
                folded: None,
                matched: None,
                flavor_present: NUL,
                flavor_folded: None,
                flavor_matched: None,
            })
            .collect();
        let (_dir2, nulls) = build_snapshot(&all_null);
        let card = nulls.card_view().unwrap();
        let stock = nulls.stock().unwrap();
        let mut q = Q::new(
            &nulls,
            &card,
            &stock,
            &req,
            Clock::new(Duration::from_secs(5)),
        )
        .unwrap();
        let dom = q.all();
        assert!(fits(&q, b"bolt", false, &dom));
        for trigram in [false, true] {
            let st = name_plain_scan(&mut q, b"bolt", b"bolt", trigram, false, &dom, true).unwrap();
            let sf =
                name_plain_scan(&mut q, b"bolt", b"bolt", trigram, false, &dom, false).unwrap();
            let it = plain(&mut q, b"bolt", trigram, &dom, true).unwrap();
            let if_ = plain(&mut q, b"bolt", trigram, &dom, false).unwrap();
            assert_eq!((it, if_), (st, sf));
        }
    }

    #[test]
    fn stops_when_clock_has_expired() {
        let rows = test_rows();
        let (_dir, loaded) = build_snapshot(&rows);
        let card = loaded.card_view().unwrap();
        let stock = loaded.stock().unwrap();
        let req = json!({ "today": 20_000 });
        let clock = Clock::new(Duration::ZERO);
        std::thread::sleep(Duration::from_millis(2));
        let mut q = Q::new(&loaded, &card, &stock, &req, clock).unwrap();
        let dom = q.all();
        assert_eq!(
            plain(&mut q, b"bolt", true, &dom, true).err(),
            Some(Stop::TimedOut)
        );
    }
}
