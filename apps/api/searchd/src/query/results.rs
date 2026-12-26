//! What a search found, and the pictured printing of each result.

use std::borrow::Cow;
use std::ops::Range;

use serde_json::Value;

use super::runs::Cards;
use super::{Bits, F, NUL, Q, Res, T, bits, first_in, get, need_num, ones};
use crate::geo;
use crate::layout::{CardView, StockView};
use crate::loaded::ArtPrintings;

#[derive(Clone, Copy, PartialEq)]
pub enum Prefer {
    Best,
    Oldest,
    Newest,
    Promo,
    Default,
    Atypical,
    Ub,
    NotUb,
    UsdLow,
    UsdHigh,
}

pub struct Area {
    pub inside: Vec<bool>,
    /// NaN for a shop outside, or when the search names no place.
    pub miles: Vec<f64>,
}

impl Area {
    pub fn read(q: &Q, req: &Value) -> Res<Area> {
        let s = q.s;
        let shops = s.shop_id.len();
        let mut area = Area {
            inside: vec![false; shops],
            miles: vec![f64::NAN; shops],
        };
        if let Some(a) = req.get("area").filter(|a| !a.is_null()) {
            let place = geo::Place {
                lat: need_num(a, "lat")?,
                lng: need_num(a, "lng")?,
            };
            let miles = need_num(a, "miles")?;
            let most = miles * geo::METRES_PER_MILE;
            let bounds = geo::Bounds::new(place, most);
            for k in (0..shops).filter(|&k| s.shop_listed[k] != 0) {
                let shop = geo::Place {
                    lat: s.shop_lat[k],
                    lng: s.shop_lng[k],
                };
                if !bounds.might_contain(shop) {
                    continue;
                }
                let metres = geo::metres(place, shop);
                if metres <= most {
                    area.inside[k] = true;
                    area.miles[k] = geo::miles_of(metres);
                }
            }
        } else {
            for k in 0..shops {
                area.inside[k] = s.shop_listed[k] != 0;
            }
        }
        Ok(area)
    }

    /// The shops inside, nearest first.
    pub fn nearest_first(&self, s: &StockView) -> Vec<usize> {
        let mut order: Vec<usize> = (0..self.inside.len()).filter(|&k| self.inside[k]).collect();
        // The bits of a distance sort as it does, since none is negative. NaN comes last.
        order.sort_unstable_by_key(|&k| (self.miles[k].to_bits(), s.shop_slug_rank[k]));
        order
    }

    /// The rows any shop inside has, from a bitset per shop and one of every shop's rows.
    pub fn union<'b>(
        &self,
        by_shop: &'b [u64],
        every: impl FnOnce() -> Cow<'b, [u64]>,
    ) -> Cow<'b, [u64]> {
        if self.inside.iter().all(|&inside| inside) {
            return every();
        }
        shop_rows(by_shop, by_shop.len() / self.inside.len(), &self.inside)
    }

    /// The rows any shop inside has, when each row belongs to exactly one shop and `every`
    /// holds their disjoint union (e.g. `stock_shop_bits`, never `stock_shop_printings`).
    pub fn union_disjoint<'b>(
        &self,
        by_shop: &'b [u64],
        every: impl FnOnce() -> Cow<'b, [u64]>,
    ) -> Cow<'b, [u64]> {
        if self.inside.iter().all(|&inside| inside) {
            return every();
        }
        shop_rows_disjoint(
            by_shop,
            by_shop.len() / self.inside.len(),
            &self.inside,
            every,
        )
    }
}

/// The rows any of the chosen shops has, from a bitset of `words` words per shop.
pub fn shop_rows<'a>(by_shop: &'a [u64], words: usize, chosen: &[bool]) -> Cow<'a, [u64]> {
    let mut shops = ones_of(chosen).map(|k| &by_shop[k * words..(k + 1) * words]);
    let mut any = shops.next().map_or(vec![0; words].into(), Cow::Borrowed);
    shops.for_each(|rows| bits::or(any.to_mut(), rows));
    any
}

/// The rows any of the chosen shops has, when each row belongs to at most one shop and
/// `every` holds their union. Uses complement subtraction when more than half of shops are chosen.
pub fn shop_rows_disjoint<'a>(
    by_shop: &'a [u64],
    words: usize,
    chosen: &[bool],
    every: impl FnOnce() -> Cow<'a, [u64]>,
) -> Cow<'a, [u64]> {
    let picked = chosen.iter().filter(|&&c| c).count();
    if picked * 2 <= chosen.len() {
        return shop_rows(by_shop, words, chosen);
    }
    let mut any = every();
    for (k, &is_chosen) in chosen.iter().enumerate() {
        if !is_chosen {
            bits::and_not(any.to_mut(), &by_shop[k * words..(k + 1) * words]);
        }
    }
    any
}

pub fn ones_of(flags: &[bool]) -> impl Iterator<Item = usize> + '_ {
    flags
        .iter()
        .enumerate()
        .filter_map(|(k, &flag)| flag.then_some(k))
}

/// What a search found, by printing. Each bitset holds only printings the search may show.
pub struct Found {
    pub matching: Bits,
    /// Matches a counted shop has a matching copy of.
    pub in_stock: Bits,
    /// The listings of a copy search's matching copies. None when every listing of a match
    /// at a counted shop is one.
    pub fitting: Option<Bits>,
}

impl Found {
    /// Whether a printing's listing counts towards a match's prices, if its shop is a
    /// counted one.
    #[inline]
    pub fn counts(&self, printing: usize, line: usize) -> bool {
        get(&self.in_stock, printing) && self.fitting.as_ref().is_none_or(|fits| get(fits, line))
    }

    /// The listings in `lines` that count towards a match's prices.
    pub fn lines<'a>(
        &'a self,
        s: &'a StockView,
        area: &'a Area,
        lines: impl Iterator<Item = usize> + 'a,
    ) -> impl Iterator<Item = usize> + 'a {
        lines.filter(move |&l| {
            area.inside[s.stock_shop[l] as usize] && self.counts(s.stock_printing[l] as usize, l)
        })
    }
}

/// Picks the pictured printing of each result.
pub struct Pick<'a> {
    pub c: &'a CardView<'a>,
    pub prefer: Prefer,
    pub today: i32,
}

impl Pick<'_> {
    fn future(&self, i: usize) -> bool {
        self.c.p_released[i] > self.today
    }

    fn rank(&self, i: usize) -> u64 {
        let c = self.c;
        let tail = |p: u64| p << 25 | u64::from(self.future(i)) << 24 | u64::from(c.rank_tail[i]);
        match self.prefer {
            Prefer::Oldest => u64::from(c.rank_oldest[i]),
            Prefer::Newest => u64::from(c.rank_newest[i]),
            Prefer::Promo => u64::from(c.rank_promo[i]),
            Prefer::Atypical => u64::from(c.rank_atypical[i]),
            Prefer::Default => tail(u64::from(c.p_is_default[i] == 0)),
            Prefer::Ub | Prefer::NotUb => tail(match (c.p_ub[i], self.prefer == Prefer::Ub) {
                (NUL, _) => 2,
                (T, true) | (F, false) => 0,
                _ => 1,
            }),
            Prefer::UsdLow | Prefer::UsdHigh => {
                let a = c.p_price[i];
                tail(if a < 0 {
                    0xFFFF_FFFF
                } else if self.prefer == Prefer::UsdHigh {
                    0x7FFF_FFFF_u64.saturating_sub(a as u64)
                } else {
                    (a as u64).min(0xFFFF_FFFE)
                })
            }
            Prefer::Best => tail(0),
        }
    }

    /// A card's pictured printing, given its first in `listed`. One in stock comes before
    /// one that isn't.
    #[inline]
    pub fn card(&self, cards: &Cards, listed: &[u64], in_stock: &[u64], first: usize) -> usize {
        if self.prefer == Prefer::Best && get(in_stock, first) && !self.future(first) {
            return first;
        }
        self.best_of_card(cards, listed, in_stock, first)
    }

    #[inline(never)]
    fn best_of_card(&self, cards: &Cards, listed: &[u64], in_stock: &[u64], first: usize) -> usize {
        let run = first..cards.runs.end(first) + 1;
        if self.prefer == Prefer::Best {
            // A card's printings lie in the order a plain search prefers them, but for
            // those not out yet, which come last. Each in stock is listed too.
            return [in_stock, listed]
                .into_iter()
                .find_map(|held| {
                    let mut left = run.clone();
                    let soonest = first_in(held, left.clone())?;
                    while let Some(i) = first_in(held, left.clone()) {
                        if !self.future(i) {
                            return Some(i);
                        }
                        left.start = i + 1;
                    }
                    Some(soonest)
                })
                .unwrap_or(first);
        }
        run.filter(|&i| get(listed, i))
            .min_by_key(|&i| (!get(in_stock, i), self.rank(i)))
            .unwrap_or(first)
    }
}

/// The listings of a printing.
pub fn lines_of(s: &StockView, printing: usize) -> Range<usize> {
    s.stock_line_start[printing] as usize..s.stock_line_start[printing + 1] as usize
}

/// Which art a printing has. None when nothing else shares it.
fn art_of(c: &CardView, i: usize) -> Option<usize> {
    usize::try_from(c.p_art_key[i]).ok()
}

/// How many arts `printings` have.
pub fn count_arts(q: &Q, printings: &[u64]) -> usize {
    let mut seen = vec![false; q.loaded.art_keys];
    ones(printings)
        .filter(|&i| art_of(q.c, i).is_none_or(|art| !std::mem::replace(&mut seen[art], true)))
        .count()
}

/// The pictured printing for each art among `listed`.
pub fn one_of_each_art(q: &Q, pick: &Pick, listed: &[u64], in_stock: &[u64]) -> Vec<usize> {
    let mut shown: Vec<Option<u32>> = vec![None; q.loaded.art_keys];
    let mut own = Vec::new();
    let key = |i: usize| (!get(in_stock, i), pick.rank(i));
    for i in ones(listed) {
        let Some(art) = art_of(q.c, i) else {
            own.push(i);
            continue;
        };
        if shown[art].is_none_or(|now| key(i) < key(now as usize)) {
            shown[art] = Some(i as u32);
        }
    }
    own.extend(shown.into_iter().flatten().map(|i| i as usize));
    own
}

/// The lowest price in cents at a counted shop for each art, by one of its printings.
pub fn lowest_by_art<'a>(
    q: &'a Q,
    found: &Found,
    area: &Area,
) -> impl Fn(usize) -> Option<i64> + 'a {
    let (c, s) = (q.c, q.s);
    let mut shared = vec![None; q.loaded.art_keys];
    let mut own = std::collections::HashMap::new();
    for l in found.lines(s, area, 0..s.stock_printing.len()) {
        let (i, cents) = (s.stock_printing[l] as usize, s.stock_price_cents[l]);
        if cents < 0 {
            continue;
        }
        let lowest = match art_of(c, i) {
            Some(art) => &mut shared[art],
            None => own.entry(i).or_insert(None),
        };
        *lowest = Some(lowest.map_or(cents, |low: i64| low.min(cents)));
    }
    move |i| match art_of(c, i) {
        Some(art) => shared[art],
        None => own.get(&i).copied().flatten(),
    }
}

/// The listings that count towards the prices of each row on an art page.
pub fn lines_by_art(q: &Q, found: &Found, area: &Area, rows: &[usize]) -> Vec<Vec<usize>> {
    let (c, s) = (q.c, q.s);
    let mut lines = vec![Vec::new(); rows.len()];
    let has_shared = rows.iter().any(|&i| art_of(c, i).is_some());
    let by_art = has_shared.then(|| {
        q.loaded
            .art_printings
            .get_or_init(|| ArtPrintings::of(c, q.loaded.art_keys))
    });
    for (x, &i) in rows.iter().enumerate() {
        match art_of(c, i) {
            Some(art) => {
                for &p in by_art.unwrap().get(art) {
                    let p = p as usize;
                    if get(&found.in_stock, p) {
                        lines[x].extend(found.lines(s, area, lines_of(s, p)));
                    }
                }
            }
            None => {
                if get(&found.in_stock, i) {
                    lines[x].extend(found.lines(s, area, lines_of(s, i)));
                }
            }
        }
    }
    lines
}

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::set;
    use crate::testing::empty_sections;

    #[test]
    fn picks_the_best_printing_of_a_card() {
        let mut seed = 5_u64;
        let mut below = |n: u64| {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
            (seed >> 33) % n
        };
        for _ in 0..300 {
            let n = 1 + below(200) as usize;
            let (mut card, _) = empty_sections();
            card.p_card = vec![0; n];
            card.p_name_rank = vec![0; n];
            card.card_rank = vec![0];
            card.rank_tail = (0..n as u32).collect();
            card.p_released = (0..n).map(|_| below(3) as i32).collect();
            let (mut listed, mut in_stock) = (vec![0; 4], vec![0; 4]);
            let some = 1 + below(40);
            for i in 0..n {
                if below(some) == 0 {
                    set(&mut listed, i);
                    if below(some) == 0 {
                        set(&mut in_stock, i);
                    }
                }
            }
            let c = &card.view();
            let today = below(3) as i32;
            let pick = Pick {
                c,
                prefer: Prefer::Best,
                today,
            };
            let best = ones(&listed).min_by_key(|&i| (!get(&in_stock, i), pick.rank(i)));
            if let Some(first) = first_in(&listed, 0..n) {
                let shown = pick.card(&Cards::of(c), &listed, &in_stock, first);
                assert_eq!(Some(shown), best);
            }
        }
    }

    #[test]
    fn union_disjoint_matches_union_for_every_fill_ratio() {
        use crate::query::ones_below;

        for (shops, lines) in [
            (0usize, 0usize),
            (1, 0),
            (1, 17),
            (2, 130),
            (16, 200),
            (200, 1000),
        ] {
            let words = lines.div_ceil(64);
            let mut by_shop = vec![0u64; shops * words];
            for l in 0..lines {
                // Leave some shops completely empty when shops >= 4.
                let s = if shops >= 4 && l % 17 == 0 {
                    0
                } else if shops >= 4 {
                    1 + (l % (shops - 2).max(1))
                } else {
                    l % shops
                };
                set(&mut by_shop[s * words..], l);
            }
            let every = || Cow::Owned(ones_below(lines));
            let ratios: &[usize] = if shops == 0 {
                &[0]
            } else {
                &[
                    0,
                    1,
                    shops / 2,
                    (shops / 2 + 1).min(shops),
                    shops.saturating_sub(1),
                    shops,
                ]
            };
            for &picked in ratios {
                let mut inside = vec![false; shops];
                for flag in inside.iter_mut().take(picked) {
                    *flag = true;
                }
                let area = Area {
                    inside: inside.clone(),
                    miles: vec![f64::NAN; shops],
                };
                let got = area.union_disjoint(&by_shop, every);
                let want = area.union(&by_shop, every);
                assert_eq!(got.as_ref(), want.as_ref(), "shops={shops} picked={picked}");
                let got_fn = shop_rows_disjoint(&by_shop, words, &inside, every);
                let want_fn = shop_rows(&by_shop, words, &inside);
                assert_eq!(
                    got_fn.as_ref(),
                    want_fn.as_ref(),
                    "fn shops={shops} picked={picked}"
                );
            }
        }
    }

    #[test]
    fn lines_by_art_matches_brute_force_scan() {
        use crate::query::{Clock, ones_below};
        use crate::testing::{blank_sections, open};
        use std::time::Duration;

        let n = 80;
        let (mut card, mut stock) = blank_sections(n);
        for (i, slot) in card.p_art_key.iter_mut().enumerate().take(n) {
            *slot = if i % 5 == 0 { -1 } else { (i % 12) as i32 };
        }
        stock.shop_id = vec![1, 2, 3, 4];
        stock.fill_empty(
            |name| name.starts_with("shop.") && !name.contains(".bytes"),
            4,
        );
        stock.shop_slug_off = vec![0; 5];
        stock.shop_name_off = vec![0; 5];
        stock.stock_langs_off = vec![0, 0];
        for i in 0..n {
            if i % 3 == 0 {
                continue;
            }
            for k in 0..3 {
                stock.stock_printing.push(i as u32);
                stock.stock_shop.push(((i + k) % 4) as u32);
                stock.stock_finish.push(1);
                stock.stock_lang.push(0);
                stock.stock_price_cents.push((i as i64 + k as i64) * 50);
            }
        }
        let (_dir, loaded) = open(card, stock);
        let (c, s) = (loaded.card_view(), loaded.stock());
        let clock = Clock::new(Duration::from_secs(60));
        let q = Q::new(&loaded, &c, &s, &serde_json::json!({ "today": 0 }), clock).unwrap();
        let area = Area {
            inside: vec![true, false, true, true],
            miles: vec![1.0, f64::NAN, 2.0, 3.0],
        };
        let mut fitting = ones_below(loaded.lines);
        fitting[0] &= !0b1010_1010;
        let mut in_stock = vec![0u64; loaded.words];
        for i in (0..n).filter(|i| i % 2 == 0) {
            set(&mut in_stock, i);
        }
        for fits in [None, Some(fitting)] {
            let found = Found {
                matching: ones_below(n),
                in_stock: in_stock.clone(),
                fitting: fits,
            };
            // Distinct arts (as one_of_each_art produces), mixing shared arts, unshared arts, and out-of-stock rows.
            let rows = vec![0, 1, 2, 5, 10, 11, 15, 20];
            let got = lines_by_art(&q, &found, &area, &rows);
            // Brute-force reference: scan every printing in `found.in_stock`.
            let row_of: std::collections::HashMap<usize, usize> = rows
                .iter()
                .enumerate()
                .filter_map(|(x, &i)| Some((art_of(&c, i)?, x)))
                .collect();
            let mut want = vec![Vec::new(); rows.len()];
            for i in ones(&found.in_stock) {
                if let Some(&x) = art_of(&c, i).and_then(|art| row_of.get(&art)) {
                    want[x].extend(found.lines(&s, &area, lines_of(&s, i)));
                }
            }
            for (x, &i) in rows.iter().enumerate() {
                if art_of(&c, i).is_none() {
                    want[x].extend(found.lines(&s, &area, lines_of(&s, i)));
                }
            }
            assert_eq!(got, want);
        }
    }
}
