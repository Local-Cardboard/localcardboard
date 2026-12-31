//! Artwork grouping metadata built in memory when a snapshot is opened.
//!
//! Splits printings into singletons, mono-art cards, same-card multi-art groups and
//! cross-card / renamed groups so `unique:art` counts arts with bitset popcount / run
//! arithmetic and streams `order:name dir:asc` pages without ranking or sorting every art.

use std::ops::Range;

use super::results::{Area, Found, Pick, lines_of};
use super::runs::Cards;
use super::{bits, first_in, get, ones, set};
use crate::layout::{CardView, StockView};

/// Sentinel in `Arts::printing_shared` for a printing that shares its art with no other.
pub const SINGLETON: u32 = u32::MAX;

pub struct Arts {
    /// Total number of arts shared by at least two printings.
    pub shared_count: usize,
    /// Shared arts `0..same_card_multi_count` lie wholly inside one card, have no renamed
    /// printings, and belong to a card that has more than one art.
    pub same_card_multi_count: usize,
    /// Shared arts `same_card_multi_count..non_mono_shared_count` either span multiple cards
    /// or include a renamed printing.
    pub non_mono_shared_count: usize,
    /// For each printing `i`, its dense shared-art id in `0..shared_count`, or `SINGLETON`.
    pub printing_shared: Vec<u32>,
    /// Bitset of all singleton printings (both in-place and renamed).
    pub singleton_bits: Vec<u64>,
    /// Bitset of singleton printings whose `p_name_rank` equals their card's minimum name rank.
    pub in_place_singletons: Vec<u64>,
    /// Bitset of printings belonging to mono-art cards (no renamed printings, not cross-card).
    pub mono_card_bits: Vec<u64>,
    /// Bitset of printings belonging to `0..same_card_multi_count`.
    pub same_card_multi_bits: Vec<u64>,
    /// Bitset of printings belonging to `0..non_mono_shared_count`.
    pub other_shared_bits: Vec<u64>,
    /// Bitset of printings whose `p_name_rank` differs from their card's minimum name rank.
    pub renamed_bits: Vec<u64>,
    /// Singleton printings whose `p_name_rank` differs from their card's minimum name rank.
    pub renamed_singletons: Vec<u32>,
    /// Minimum `p_name_rank` of each card (indexed by `p_card[i]`).
    pub card_name: Vec<u32>,
    /// CSR offsets (`len == shared_count + 1`) into `shared_printings`.
    pub shared_off: Vec<u32>,
    /// Printings of each shared art, in ascending printing order within each art.
    pub shared_printings: Vec<u32>,
}

impl Arts {
    pub fn of(c: &CardView, cards: &Cards) -> Arts {
        let n = c.p_art_key.len();
        let words = n.div_ceil(64);
        let mut card_name = vec![u32::MAX; c.card_rank.len()];
        for (&card, &rank) in c.p_card.iter().zip(c.p_name_rank) {
            let slot = &mut card_name[card as usize];
            *slot = (*slot).min(rank);
        }
        let mut renamed_bits = vec![0u64; words];
        for i in 0..n {
            if c.p_name_rank[i] != card_name[c.p_card[i] as usize] {
                set(&mut renamed_bits, i);
            }
        }

        let art_keys = c
            .p_art_key
            .iter()
            .filter_map(|&k| usize::try_from(k).ok()?.checked_add(1))
            .max()
            .unwrap_or(0);
        let mut art_counts = vec![0u32; art_keys];
        let mut art_card = vec![u32::MAX; art_keys];
        let mut art_cross_or_renamed = vec![false; art_keys];
        for i in 0..n {
            let Ok(art) = usize::try_from(c.p_art_key[i]) else {
                continue;
            };
            art_counts[art] += 1;
            let card = c.p_card[i];
            if art_card[art] == u32::MAX {
                art_card[art] = card;
            } else if art_card[art] != card {
                art_cross_or_renamed[art] = true;
            }
            if get(&renamed_bits, i) {
                art_cross_or_renamed[art] = true;
            }
        }

        // Identify mono-art cards: every printing in the card's contiguous run shares one
        // art key, no printing outside the card shares it, and no printing is renamed.
        let mut art_is_mono = vec![false; art_keys];
        let mut start = 0;
        while start < n {
            let end = cards.runs.end(start);
            let run_len = end - start + 1;
            if run_len >= 2
                && let Ok(art) = usize::try_from(c.p_art_key[start])
                && art_counts[art] as usize == run_len
                && !art_cross_or_renamed[art]
                && c.p_art_key[start..=end].iter().all(|&k| k == art as i32)
            {
                art_is_mono[art] = true;
            }
            start = end + 1;
        }

        // Assign dense shared IDs in three contiguous ranges:
        // [0..same_card_multi_count): same-card, non-renamed, multi-art card
        // [same_card_multi_count..non_mono_shared_count): cross-card or renamed
        // [non_mono_shared_count..shared_count): mono-art card
        let mut remap = vec![SINGLETON; art_keys];
        let mut next = 0u32;
        for art in 0..art_keys {
            if art_counts[art] >= 2 && !art_cross_or_renamed[art] && !art_is_mono[art] {
                remap[art] = next;
                next += 1;
            }
        }
        let same_card_multi_count = next as usize;
        for art in 0..art_keys {
            if art_counts[art] >= 2 && art_cross_or_renamed[art] {
                remap[art] = next;
                next += 1;
            }
        }
        let non_mono_shared_count = next as usize;
        for art in 0..art_keys {
            if art_counts[art] >= 2 && art_is_mono[art] {
                remap[art] = next;
                next += 1;
            }
        }
        let shared_count = next as usize;

        let mut shared_off = vec![0u32; shared_count + 1];
        for art in 0..art_keys {
            let id = remap[art];
            if id != SINGLETON {
                shared_off[id as usize + 1] = art_counts[art];
            }
        }
        for id in 0..shared_count {
            shared_off[id + 1] += shared_off[id];
        }
        let total_shared_printings = shared_off[shared_count] as usize;
        let mut shared_printings = vec![0u32; total_shared_printings];
        let mut cursor = shared_off[..shared_count].to_vec();

        let mut printing_shared = vec![SINGLETON; n];
        let mut singleton_bits = vec![0u64; words];
        let mut in_place_singletons = vec![0u64; words];
        let mut mono_card_bits = vec![0u64; words];
        let mut same_card_multi_bits = vec![0u64; words];
        let mut other_shared_bits = vec![0u64; words];
        let mut renamed_singletons = Vec::new();

        for i in 0..n {
            let id = usize::try_from(c.p_art_key[i])
                .ok()
                .map_or(SINGLETON, |art| remap[art]);
            printing_shared[i] = id;
            if id == SINGLETON {
                set(&mut singleton_bits, i);
                if get(&renamed_bits, i) {
                    renamed_singletons.push(i as u32);
                } else {
                    set(&mut in_place_singletons, i);
                }
            } else {
                let id_usize = id as usize;
                shared_printings[cursor[id_usize] as usize] = i as u32;
                cursor[id_usize] += 1;
                if id_usize < same_card_multi_count {
                    set(&mut same_card_multi_bits, i);
                    set(&mut other_shared_bits, i);
                } else if id_usize < non_mono_shared_count {
                    set(&mut other_shared_bits, i);
                } else {
                    set(&mut mono_card_bits, i);
                }
            }
        }

        Arts {
            shared_count,
            same_card_multi_count,
            non_mono_shared_count,
            printing_shared,
            singleton_bits,
            in_place_singletons,
            mono_card_bits,
            same_card_multi_bits,
            other_shared_bits,
            renamed_bits,
            renamed_singletons,
            card_name,
            shared_off,
            shared_printings,
        }
    }

    #[inline]
    pub fn shared_members(&self, id: usize) -> &[u32] {
        &self.shared_printings[self.shared_off[id] as usize..self.shared_off[id + 1] as usize]
    }

    /// The dense id of the art printing `i` shares and all its printings in ascending
    /// order, or None when no other printing shares its art.
    #[inline]
    pub fn sharing(&self, i: usize) -> Option<(u32, &[u32])> {
        let id = self.printing_shared[i];
        (id != SINGLETON).then(|| (id, self.shared_members(id as usize)))
    }

    /// How many distinct arts `printings` hold.
    pub fn count(&self, cards: &Cards, printings: &[u64]) -> usize {
        let singletons: usize = printings
            .iter()
            .zip(&self.singleton_bits)
            .map(|(&p, &s)| (p & s).count_ones() as usize)
            .sum();
        let mono_active = bits::both(printings, &self.mono_card_bits);
        let mono = cards.runs.count(&mono_active);
        let mut seen = vec![0u64; self.non_mono_shared_count.div_ceil(64)];
        for (w, (&p, &s)) in printings.iter().zip(&self.other_shared_bits).enumerate() {
            let mut m = p & s;
            while m != 0 {
                let i = (w << 6) | m.trailing_zeros() as usize;
                m &= m - 1;
                let id = self.printing_shared[i] as usize;
                seen[id >> 6] |= 1u64 << (id & 63);
            }
        }
        singletons + mono + bits::count(&seen)
    }

    /// The pictured printing for each art among `listed`.
    pub fn one_of_each(
        &self,
        cards: &Cards,
        pick: &Pick,
        listed: &[u64],
        in_stock: &[u64],
    ) -> Vec<usize> {
        let mut out = Vec::new();
        // Singletons need no deduplication or ranking.
        for (w, (&p, &s)) in listed.iter().zip(&self.singleton_bits).enumerate() {
            let mut m = p & s;
            while m != 0 {
                out.push((w << 6) | m.trailing_zeros() as usize);
                m &= m - 1;
            }
        }
        // Mono-art cards reuse `Pick::card`'s fast path.
        let mono_active = bits::both(listed, &self.mono_card_bits);
        let (mono_firsts, _) = cards.runs.firsts(&mono_active);
        for first in ones(&mono_firsts) {
            out.push(pick.card(cards, listed, in_stock, first));
        }
        // Remaining shared arts use a compact table sized to `non_mono_shared_count`.
        if self.non_mono_shared_count > 0 {
            let mut shown = vec![u32::MAX; self.non_mono_shared_count];
            let mut active_ids = Vec::new();
            let key = |i: usize| (!get(in_stock, i), pick.rank(i));
            for (w, (&p, &s)) in listed.iter().zip(&self.other_shared_bits).enumerate() {
                let mut m = p & s;
                while m != 0 {
                    let i = (w << 6) | m.trailing_zeros() as usize;
                    m &= m - 1;
                    let id = self.printing_shared[i] as usize;
                    let cur = shown[id];
                    if cur == u32::MAX {
                        shown[id] = i as u32;
                        active_ids.push(id as u32);
                    } else if key(i) < key(cur as usize) {
                        shown[id] = i as u32;
                    }
                }
            }
            out.reserve(active_ids.len());
            for id in active_ids {
                out.push(shown[id as usize] as usize);
            }
        }
        out
    }

    /// Streams a page of `unique:art` results in `order:name dir:asc` order and returns
    /// `(rows, total)`. Only picks the pictured printing for arts that overlap `page`
    /// (plus the small set of cross-card / renamed shared arts).
    pub fn by_name(
        &self,
        c: &CardView,
        cards: &Cards,
        pick: &Pick,
        listed: &[u64],
        in_stock: &[u64],
        page: Range<usize>,
    ) -> (Vec<usize>, usize) {
        let n = c.p_art_key.len();
        if n == 0 {
            return (Vec::new(), 0);
        }
        let words = listed.len();

        // 1. In-place singletons (not renamed).
        let mut eff_singletons = bits::both(listed, &self.in_place_singletons);
        let mut eff_sing_count = bits::count(&eff_singletons);

        // 2. Mono-art cards (not renamed, not cross-card).
        let mono_active = bits::both(listed, &self.mono_card_bits);
        let (mono_firsts, mono_count) = cards.runs.firsts(&mono_active);

        // 3. Same-card multi-art shared arts (not renamed, not cross-card): mark each
        //    art's first listed printing as its anchor inside its card run.
        let mut multi_firsts = vec![0u64; words];
        let mut multi_count = 0usize;
        if self.same_card_multi_count > 0 {
            let mut seen = vec![0u64; self.same_card_multi_count.div_ceil(64)];
            for (w, (&p, &s)) in listed.iter().zip(&self.same_card_multi_bits).enumerate() {
                let mut m = p & s;
                let mut acc = 0u64;
                while m != 0 {
                    let low = m.isolate_lowest_one();
                    let i = (w << 6) | m.trailing_zeros() as usize;
                    m ^= low;
                    let id = self.printing_shared[i] as usize;
                    let slot = &mut seen[id >> 6];
                    let bit = 1u64 << (id & 63);
                    let fresh = u64::from((*slot & bit) == 0);
                    *slot |= bit;
                    acc |= low & fresh.wrapping_neg();
                }
                multi_firsts[w] = acc;
                multi_count += acc.count_ones() as usize;
            }
        }

        // 4. Cross-card or renamed shared arts + renamed singletons.
        //    Non-renamed winners go straight into `eff_singletons` at their own card
        //    position; only actually renamed winners enter `moved`.
        let name_key = |i: usize| {
            (
                c.p_name_rank[i],
                c.card_rank[c.p_card[i] as usize],
                !get(in_stock, i),
                c.p_released[i] > pick.today,
                c.rank_tail[i],
            )
        };
        let mut moved = Vec::new();
        for &i in &self.renamed_singletons {
            let i = i as usize;
            if get(listed, i) {
                moved.push((name_key(i), i));
            }
        }
        let pick_key = |i: usize| (!get(in_stock, i), pick.rank(i));
        for id in self.same_card_multi_count..self.non_mono_shared_count {
            let mut best: Option<usize> = None;
            for &m in self.shared_members(id) {
                let i = m as usize;
                if get(listed, i) && best.is_none_or(|now| pick_key(i) < pick_key(now)) {
                    best = Some(i);
                }
            }
            if let Some(best) = best {
                if get(&self.renamed_bits, best) {
                    moved.push((name_key(best), best));
                } else {
                    set(&mut eff_singletons, best);
                    eff_sing_count += 1;
                }
            }
        }
        moved.sort_unstable();

        let total = eff_sing_count + mono_count + multi_count + moved.len();
        let page = page.start..page.end.min(total);
        if page.is_empty() {
            return (Vec::new(), total);
        }

        // Combine all in-place anchors into one bitset: each set bit stands for exactly
        // one distinct art inside its card's natural run.
        let mut anchors = vec![0u64; words];
        for w in 0..words {
            anchors[w] = eff_singletons[w] | mono_firsts[w] | multi_firsts[w];
        }

        let card_group = |i: usize| {
            let card = c.p_card[i] as usize;
            (self.card_name[card], c.card_rank[card])
        };

        let mut rows = Vec::with_capacity(page.len());
        let mut skipped = 0usize;
        let mut moved_idx = 0usize;
        let mut cursor = 0usize;
        let mut group_buf: Vec<usize> = Vec::new();

        while cursor < n && rows.len() < page.len() {
            let Some(anchor) = first_in(&anchors, cursor..n) else {
                break;
            };
            let g_start = cards.runs.start(anchor);
            let mut g_end = cards.runs.end(anchor);
            let g_key = card_group(anchor);
            while g_end + 1 < n && card_group(g_end + 1) == g_key {
                g_end = cards.runs.end(g_end + 1);
            }

            // Drain any moved items that strictly precede this card group.
            while moved_idx < moved.len() && (moved[moved_idx].0.0, moved[moved_idx].0.1) < g_key {
                if skipped < page.start {
                    skipped += 1;
                } else {
                    rows.push(moved[moved_idx].1);
                    if rows.len() == page.len() {
                        return (rows, total);
                    }
                }
                moved_idx += 1;
            }

            // Fast multi-card word skip while well before `page.start`.
            if skipped < page.start {
                let mut chunk_end = ((g_start / 64 + 1) * 64).min(n);
                if chunk_end <= g_end {
                    chunk_end = g_end + 1;
                } else {
                    let mut last_end = cards.runs.end(chunk_end - 1);
                    let last_key = card_group(last_end);
                    while last_end + 1 < n && card_group(last_end + 1) == last_key {
                        last_end = cards.runs.end(last_end + 1);
                    }
                    chunk_end = last_end + 1;
                }
                let no_moved_inside = moved_idx == moved.len()
                    || card_group(chunk_end - 1) < (moved[moved_idx].0.0, moved[moved_idx].0.1);
                if no_moved_inside {
                    let cnt = count_in_range(&anchors, g_start..chunk_end);
                    if skipped + cnt <= page.start {
                        skipped += cnt;
                        cursor = chunk_end;
                        continue;
                    }
                }
            }

            // Count how many moved items land inside this exact `(p_name_rank, card_rank)` group.
            let mut moved_here = 0usize;
            while moved_idx + moved_here < moved.len()
                && (
                    moved[moved_idx + moved_here].0.0,
                    moved[moved_idx + moved_here].0.1,
                ) == g_key
            {
                moved_here += 1;
            }

            let in_place_cnt = count_in_range(&anchors, g_start..g_end + 1);
            if skipped + in_place_cnt + moved_here <= page.start {
                skipped += in_place_cnt + moved_here;
                moved_idx += moved_here;
                cursor = g_end + 1;
                continue;
            }

            // This card group overlaps `page`: materialize and sort only its arts.
            group_buf.clear();
            for_ones_in_range(&eff_singletons, g_start..g_end + 1, |i| group_buf.push(i));
            for_ones_in_range(&mono_firsts, g_start..g_end + 1, |first| {
                group_buf.push(pick.card(cards, listed, in_stock, first));
            });
            for_ones_in_range(&multi_firsts, g_start..g_end + 1, |a| {
                let id = self.printing_shared[a] as usize;
                let best = self
                    .shared_members(id)
                    .iter()
                    .map(|&m| m as usize)
                    .filter(|&i| get(listed, i))
                    .min_by_key(|&i| pick_key(i))
                    .unwrap_or(a);
                group_buf.push(best);
            });
            for m in &moved[moved_idx..moved_idx + moved_here] {
                group_buf.push(m.1);
            }
            moved_idx += moved_here;

            if group_buf.len() > 1 {
                group_buf.sort_unstable_by_key(|&i| {
                    (
                        !get(in_stock, i),
                        c.p_released[i] > pick.today,
                        c.rank_tail[i],
                    )
                });
            }
            let take_from = page.start.saturating_sub(skipped);
            for &i in &group_buf[take_from..] {
                rows.push(i);
                if rows.len() == page.len() {
                    return (rows, total);
                }
            }
            skipped += group_buf.len();
            cursor = g_end + 1;
        }

        // Drain any trailing moved items after the last in-place anchor.
        while moved_idx < moved.len() && rows.len() < page.len() {
            if skipped < page.start {
                skipped += 1;
            } else {
                rows.push(moved[moved_idx].1);
            }
            moved_idx += 1;
        }

        (rows, total)
    }

    /// The listings that count towards the prices of each row on an art page, using the
    /// shared-art CSR instead of scanning every in-stock printing.
    pub fn lines_for_rows(
        &self,
        found: &Found,
        s: &StockView,
        area: &Area,
        rows: &[usize],
    ) -> Vec<Vec<usize>> {
        let mut lines = vec![Vec::new(); rows.len()];
        for (x, &row) in rows.iter().enumerate() {
            let id = self.printing_shared[row];
            if id == SINGLETON {
                if get(&found.in_stock, row) {
                    lines[x].extend(found.lines(s, area, lines_of(s, row)));
                }
            } else {
                for &m in self.shared_members(id as usize) {
                    let i = m as usize;
                    if get(&found.in_stock, i) {
                        lines[x].extend(found.lines(s, area, lines_of(s, i)));
                    }
                }
            }
        }
        lines
    }

    /// Lowest shop price in cents for each art, indexed by any printing of that art.
    pub fn lowest_by_art<'a>(
        &'a self,
        found: &Found,
        s: &StockView,
        area: &Area,
    ) -> impl Fn(usize) -> Option<i64> + 'a {
        let mut shared = vec![None; self.shared_count];
        let mut own = std::collections::HashMap::new();
        for l in found.lines(s, area, 0..s.stock_printing.len()) {
            let (i, cents) = (s.stock_printing[l] as usize, s.stock_price_cents[l]);
            if cents < 0 {
                continue;
            }
            let id = self.printing_shared[i];
            let lowest = if id == SINGLETON {
                own.entry(i as u32).or_insert(None)
            } else {
                &mut shared[id as usize]
            };
            *lowest = Some(lowest.map_or(cents, |low: i64| low.min(cents)));
        }
        move |i| {
            let id = self.printing_shared[i];
            if id == SINGLETON {
                own.get(&(i as u32)).copied().flatten()
            } else {
                shared[id as usize]
            }
        }
    }
}

/// Counts set bits in `bits` within `range`.
#[inline]
pub(super) fn count_in_range(bits: &[u64], range: Range<usize>) -> usize {
    if range.is_empty() {
        return 0;
    }
    let start_w = range.start / 64;
    let end_w = (range.end - 1) / 64;
    let start_mask = !0u64 << (range.start % 64);
    let end_shift = range.end % 64;
    let end_mask = if end_shift == 0 {
        !0u64
    } else {
        (1u64 << end_shift) - 1
    };
    if start_w == end_w {
        return (bits[start_w] & start_mask & end_mask).count_ones() as usize;
    }
    let mut total = (bits[start_w] & start_mask).count_ones() as usize;
    for &word in &bits[start_w + 1..end_w] {
        total += word.count_ones() as usize;
    }
    total += (bits[end_w] & end_mask).count_ones() as usize;
    total
}

/// Calls `f` for each set bit in `bits` within `range`, in ascending order.
#[inline]
fn for_ones_in_range(bits: &[u64], range: Range<usize>, mut f: impl FnMut(usize)) {
    if range.is_empty() {
        return;
    }
    let start_w = range.start / 64;
    let end_w = (range.end - 1) / 64;
    let start_mask = !0u64 << (range.start % 64);
    let end_shift = range.end % 64;
    let end_mask = if end_shift == 0 {
        !0u64
    } else {
        (1u64 << end_shift) - 1
    };
    for (w, &word) in bits.iter().enumerate().take(end_w + 1).skip(start_w) {
        let mut m = word;
        if w == start_w {
            m &= start_mask;
        }
        if w == end_w {
            m &= end_mask;
        }
        while m != 0 {
            f((w << 6) | m.trailing_zeros() as usize);
            m &= m - 1;
        }
    }
}
