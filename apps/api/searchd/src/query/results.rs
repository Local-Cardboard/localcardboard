//! What a search found, and which printing stands for each result.

use std::cmp::Ordering;
use std::ops::RangeInclusive;

use serde_json::Value;

use super::runs::Cards;
use super::{Bits, F, NUL, Q, Res, T, bits, get, need_num, ones};
use crate::geo;
use crate::layout::{CardView, StockView};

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
            for k in (0..shops).filter(|&k| s.shop_listed[k] != 0) {
                let metres = geo::metres(
                    place,
                    geo::Place {
                        lat: s.shop_lat[k],
                        lng: s.shop_lng[k],
                    },
                );
                if metres <= miles * geo::METRES_PER_MILE {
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
        order.sort_by(|&u, &v| {
            let (du, dv) = (self.miles[u], self.miles[v]);
            du.is_nan()
                .cmp(&dv.is_nan())
                .then(du.partial_cmp(&dv).unwrap_or(Ordering::Equal))
                .then(s.shop_slug_rank[u].cmp(&s.shop_slug_rank[v]))
        });
        order
    }

    /// The rows any shop inside has, from a bitset per shop and one of every shop's rows.
    pub fn union(&self, by_shop: &[u64], every: impl FnOnce() -> Bits) -> Bits {
        if self.inside.iter().all(|&inside| inside) {
            return every();
        }
        let words = by_shop.len() / self.inside.len();
        let mut any = vec![0; words];
        for k in ones_of(&self.inside) {
            bits::or(&mut any, &by_shop[k * words..(k + 1) * words]);
        }
        any
    }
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
    /// Matches an area shop has a fitting copy of.
    pub in_stock: Bits,
    /// Stock lines a copy search fits. None when every line of a match in the area fits.
    pub fitting: Option<Bits>,
}

impl Found {
    /// Whether a line counts towards a match's prices, if its shop is in the area.
    #[inline]
    pub fn counts(&self, s: &StockView, line: usize) -> bool {
        get(&self.in_stock, s.stock_printing[line] as usize)
            && self.fitting.as_ref().is_none_or(|fits| get(fits, line))
    }

    /// The stock lines in `lines` that count towards a match's prices.
    pub fn lines<'a>(
        &'a self,
        s: &'a StockView,
        area: &'a Area,
        lines: impl Iterator<Item = usize> + 'a,
    ) -> impl Iterator<Item = usize> + 'a {
        lines.filter(move |&l| area.inside[s.stock_shop[l] as usize] && self.counts(s, l))
    }
}

/// Which of a card's printings a search shows.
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

    /// The printing shown for a card, given its first in `listed`. One in stock comes
    /// before one that isn't.
    pub fn card(&self, cards: &Cards, listed: &[u64], in_stock: &[u64], first: usize) -> usize {
        // A card's printings lie in the order a plain search prefers them.
        if self.prefer == Prefer::Best && get(in_stock, first) && !self.future(first) {
            return first;
        }
        (first..=cards.runs.end(first))
            .filter(|&i| get(listed, i))
            .min_by_key(|&i| (!get(in_stock, i), self.rank(i)))
            .unwrap_or(first)
    }
}

/// The stock lines of a run of printings.
pub fn lines_of(s: &StockView, printings: RangeInclusive<usize>) -> std::ops::Range<usize> {
    s.stock_line_start[*printings.start()] as usize
        ..s.stock_line_start[printings.end() + 1] as usize
}

/// Which picture a printing shows. None when nothing else shares it.
fn art_of(c: &CardView, i: usize) -> Option<usize> {
    usize::try_from(c.p_art_key[i]).ok()
}

/// How many pictures `printings` show.
pub fn count_arts(q: &Q, printings: &[u64]) -> usize {
    let mut seen = vec![false; q.loaded.art_keys];
    ones(printings)
        .filter(|&i| art_of(q.c, i).is_none_or(|art| !std::mem::replace(&mut seen[art], true)))
        .count()
}

/// The printing shown for each picture among `listed`.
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

/// The lowest price in cents at a shop in the area for each picture, by one of its
/// printings.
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

/// The stock lines that count towards the prices of each row on an art page.
pub fn lines_by_art(q: &Q, found: &Found, area: &Area, rows: &[usize]) -> Vec<Vec<usize>> {
    let (c, s) = (q.c, q.s);
    let row_of: std::collections::HashMap<usize, usize> = rows
        .iter()
        .enumerate()
        .filter_map(|(x, &i)| Some((art_of(c, i)?, x)))
        .collect();
    let mut lines = vec![Vec::new(); rows.len()];
    if !row_of.is_empty() {
        for l in found.lines(s, area, 0..s.stock_printing.len()) {
            if let Some(x) =
                art_of(c, s.stock_printing[l] as usize).and_then(|art| row_of.get(&art))
            {
                lines[*x].push(l);
            }
        }
    }
    for (x, &i) in rows.iter().enumerate() {
        if art_of(c, i).is_none() {
            lines[x].extend(found.lines(s, area, lines_of(s, i..=i)));
        }
    }
    lines
}
