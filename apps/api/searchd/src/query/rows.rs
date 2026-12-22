//! Writes a page of results: a row per printing with its lowest price at each shop.

use std::ops::Range;

use super::results::{Area, Found};
use crate::layout::StockView;

/// More than most rows take with their prices and images.
pub const ROW_BYTES: usize = 640;

/// Where a snapshot's offsets put item `i`.
pub fn span(off: &[u32], i: usize) -> std::ops::Range<usize> {
    off[i] as usize..off[i + 1] as usize
}

/// Longer than any text a line's section holds.
const TOO_LONG: u8 = 16;

/// A stock line's shop and price as a row holds them, then how long that text is.
pub fn line_text(shop: u32, cents: i64) -> [u8; 16] {
    let text = written(shop, cents);
    let mut out = [0; 16];
    if text.len() < out.len() {
        out[..text.len()].copy_from_slice(text.as_bytes());
        out[15] = text.len() as u8;
    } else {
        out[15] = TOO_LONG;
    }
    out
}

fn written(shop: u32, cents: i64) -> String {
    match u64::try_from(cents) {
        Ok(cents) => format!(",{shop},\"{}.{:02}\"", cents / 100, cents % 100),
        Err(_) => format!(",{shop},null"),
    }
}

/// The lowest price of one result at each shop in the area, nearest first.
pub struct Prices<'a> {
    s: &'a StockView<'a>,
    found: &'a Found,
    /// Each shop's place among those in the area. `OUTSIDE` for the others.
    place: Vec<usize>,
    places: usize,
    /// The lowest price at each of 64 places, and its line.
    lowest: [(u64, usize); 64],
}

const OUTSIDE: usize = usize::MAX;
/// Above every price. A line with no price holds -1, which is as high.
const NO_LINE: u64 = u64::MAX;

impl<'a> Prices<'a> {
    pub fn new(area: &Area, found: &'a Found, s: &'a StockView<'a>) -> Prices<'a> {
        let shops = area.nearest_first(s);
        let mut place = vec![OUTSIDE; s.shop_id.len()];
        for (at, &shop) in shops.iter().enumerate() {
            place[shop] = at;
        }
        Prices {
            s,
            found,
            place,
            places: shops.len(),
            lowest: [(NO_LINE, 0); 64],
        }
    }

    /// Writes each shop in the area with one of `lines` that counts, and its lowest price
    /// among them.
    #[inline]
    pub fn write(&mut self, lines: Range<usize>, out: &mut Vec<u8>) {
        for first in (0..self.places).step_by(64) {
            let s = self.s;
            let each = (s.stock_shop[lines.clone()].iter())
                .zip(&s.stock_price_cents[lines.clone()])
                .zip(&s.stock_printing[lines.clone()])
                .zip(lines.clone());
            let mut seen = 0_u64;
            for (((&shop, &cents), &printing), line) in each {
                if self.found.counts(printing as usize, line) {
                    seen |= self.see(first, shop, cents, line);
                }
            }
            self.write_seen(seen, out);
        }
    }

    /// As `write`, for `lines` that all count.
    pub fn write_all(&mut self, lines: &[usize], out: &mut Vec<u8>) {
        for first in (0..self.places).step_by(64) {
            let mut seen = 0;
            for &line in lines {
                let (shop, cents) = (self.s.stock_shop[line], self.s.stock_price_cents[line]);
                seen |= self.see(first, shop, cents, line);
            }
            self.write_seen(seen, out);
        }
    }

    /// Takes in a line, and gives its place's bit if that is one of 64 from `first`.
    #[inline(always)]
    fn see(&mut self, first: usize, shop: u32, cents: i64, line: usize) -> u64 {
        let at = self.place[shop as usize].wrapping_sub(first);
        let Some(lowest) = self.lowest.get_mut(at) else {
            return 0;
        };
        if cents as u64 <= lowest.0 {
            *lowest = (cents as u64, line);
        }
        1 << at
    }

    /// Writes the lowest price at each place `seen` holds, and forgets them.
    #[inline(always)]
    fn write_seen(&mut self, mut seen: u64, out: &mut Vec<u8>) {
        while seen != 0 {
            let lowest = &mut self.lowest[seen.trailing_zeros() as usize];
            let line = lowest.1;
            lowest.0 = NO_LINE;
            seen &= seen - 1;
            let text = &self.s.stock_text[line];
            let len = usize::from(text[15]);
            if len >= usize::from(TOO_LONG) {
                let text = written(self.s.stock_shop[line], self.s.stock_price_cents[line]);
                out.extend_from_slice(text.as_bytes());
                continue;
            }
            // Copying the whole array is faster than copying only its text.
            let end = out.len() + len;
            out.extend_from_slice(text);
            out.truncate(end);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stock::index_lines;
    use crate::testing::empty_sections;

    #[test]
    fn writes_each_shops_lowest_price_nearest_first() {
        let mut stock = empty_sections().1;
        stock.shop_id = vec![1; 12];
        stock.shop_slug_rank = (0..12).collect();
        stock.stock_printing = vec![0; 7];
        stock.stock_shop = vec![0, 0, 11, 2, 2, 5, 3];
        stock.stock_price_cents = vec![1205, 7, -1, -1, 250, 99, i64::MAX];
        let mut area = Area {
            inside: vec![true; 12],
            miles: vec![9.0; 12],
        };
        area.miles[11] = 1.5;
        index_lines(&mut stock, 1);
        let s = &stock.view();
        let found = Found {
            matching: vec![1],
            in_stock: vec![1],
            fitting: Some(vec![0b101_1111]),
        };
        let mut prices = Prices::new(&area, &found, s);
        let mut out = Vec::new();
        prices.write(0..7, &mut out);
        assert_eq!(
            out,
            br#",11,null,0,"0.07",2,"2.50",3,"92233720368547758.07""#
        );
        let mut written = |lines: &[usize]| {
            let mut out = Vec::new();
            prices.write_all(lines, &mut out);
            String::from_utf8(out).unwrap()
        };
        assert_eq!(
            written(&[0, 1, 2, 3, 4, 5]),
            r#",11,null,0,"0.07",2,"2.50",5,"0.99""#
        );
        assert_eq!(written(&[0, 6]), r#",0,"12.05",3,"92233720368547758.07""#);
        assert_eq!(written(&[]), "");
    }
}
