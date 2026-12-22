//! Writes a page of results: a row per printing with its lowest price at each shop.

use super::results::Area;
use crate::layout::StockView;

/// About how much a row adds to what the snapshot holds of it.
pub const PRICES_BYTES: usize = 128;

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
pub struct Prices {
    /// Each shop's place among those in the area. `OUTSIDE` for the others.
    place: Vec<u32>,
    /// The lowest price at each place, and its line.
    lowest: Vec<(u64, usize)>,
    /// The places with a price in `lowest`.
    seen: Vec<u64>,
}

const OUTSIDE: u32 = u32::MAX;

impl Prices {
    pub fn new(area: &Area, s: &StockView) -> Prices {
        let shops = area.nearest_first(s);
        let mut place = vec![OUTSIDE; s.shop_id.len()];
        for (at, &shop) in shops.iter().enumerate() {
            place[shop] = at as u32;
        }
        Prices {
            place,
            lowest: vec![(0, 0); shops.len()],
            seen: vec![0; shops.len().div_ceil(64)],
        }
    }

    /// Writes each shop in the area with one of `lines`, and its lowest price among them.
    #[inline]
    pub fn write(&mut self, s: &StockView, lines: impl Iterator<Item = usize>, out: &mut Vec<u8>) {
        for l in lines {
            let at = self.place[s.stock_shop[l] as usize] as usize;
            let Some(lowest) = self.lowest.get_mut(at) else {
                continue;
            };
            // A line with no price holds -1, which comes after every price here.
            let cents = s.stock_price_cents[l] as u64;
            let (seen, bit) = (&mut self.seen[at / 64], 1 << (at % 64));
            if *seen & bit == 0 || cents < lowest.0 {
                *lowest = (cents, l);
            }
            *seen |= bit;
        }
        for (first, seen) in (0..).step_by(64).zip(&mut self.seen) {
            let mut left = std::mem::take(seen);
            while left != 0 {
                let line = self.lowest[first + left.trailing_zeros() as usize].1;
                left &= left - 1;
                let text = &s.stock_text[line];
                if text[15] >= TOO_LONG {
                    let text = written(s.stock_shop[line], s.stock_price_cents[line]);
                    out.extend_from_slice(text.as_bytes());
                    continue;
                }
                // Copying the whole array is faster than copying only its text.
                let end = out.len() + usize::from(text[15]);
                out.extend_from_slice(text);
                out.truncate(end);
            }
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
        let mut prices = Prices::new(&area, s);
        let mut written = |lines: &[usize]| {
            let mut out = Vec::new();
            prices.write(s, lines.iter().copied(), &mut out);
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
