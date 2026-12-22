//! Writes a page of results: a row per printing with its lowest price at each shop.

use super::results::Area;
use crate::layout::StockView;

/// About how much a row adds to what the snapshot holds of it.
pub const PRICES_BYTES: usize = 128;

/// Where a snapshot's offsets put item `i`.
pub fn span(off: &[u32], i: usize) -> std::ops::Range<usize> {
    off[i] as usize..off[i + 1] as usize
}

/// The lowest price of one result at each shop in the area, nearest first.
pub struct Prices {
    shops: Vec<usize>,
    /// Each shop's place in `shops`.
    place: Vec<usize>,
    /// The lowest price in cents at each place.
    lowest: Vec<u64>,
}

/// No copy at a shop. A copy with no price is one below, so it loses to any price.
const NO_COPY: u64 = u64::MAX;
const NO_PRICE: u64 = NO_COPY - 1;

impl Prices {
    pub fn new(area: &Area, s: &StockView) -> Prices {
        let shops = area.nearest_first(s);
        let mut place = vec![usize::MAX; s.shop_id.len()];
        for (at, &shop) in shops.iter().enumerate() {
            place[shop] = at;
        }
        Prices {
            lowest: vec![NO_COPY; shops.len()],
            shops,
            place,
        }
    }

    /// Writes each shop with one of `lines`, and its lowest price among them.
    pub fn write(&mut self, s: &StockView, lines: impl Iterator<Item = usize>, out: &mut Vec<u8>) {
        for l in lines {
            let lowest = &mut self.lowest[self.place[s.stock_shop[l] as usize]];
            let cents = u64::try_from(s.stock_price_cents[l]).unwrap_or(NO_PRICE);
            *lowest = cents.min(*lowest);
        }
        for (&shop, lowest) in self.shops.iter().zip(&mut self.lowest) {
            match std::mem::replace(lowest, NO_COPY) {
                NO_COPY => {}
                NO_PRICE => {
                    let mut text = Backwards::default();
                    text.put(b",null");
                    text.integer(shop as u64);
                    text.put(b",");
                    out.extend_from_slice(text.written());
                }
                cents => {
                    let mut text = Backwards::default();
                    let part = (cents % 100) as u8;
                    text.put(&[b'.', b'0' + part / 10, b'0' + part % 10, b'"']);
                    text.integer(cents / 100);
                    text.put(b",\"");
                    text.integer(shop as u64);
                    text.put(b",");
                    out.extend_from_slice(text.written());
                }
            }
        }
    }
}

/// Text written from its end, as digits come. Holds two integers and their punctuation.
struct Backwards {
    bytes: [u8; 64],
    at: usize,
}

impl Default for Backwards {
    fn default() -> Backwards {
        Backwards {
            bytes: [0; 64],
            at: 64,
        }
    }
}

impl Backwards {
    #[inline]
    fn put<const N: usize>(&mut self, text: &[u8; N]) {
        self.bytes[self.at - N..self.at].copy_from_slice(text);
        self.at -= N;
    }

    #[inline]
    fn integer(&mut self, mut n: u64) {
        loop {
            self.put(&[b'0' + (n % 10) as u8]);
            n /= 10;
            if n == 0 {
                break;
            }
        }
    }

    fn written(&self) -> &[u8] {
        &self.bytes[self.at..]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::empty_sections;

    #[test]
    fn writes_each_shops_lowest_price_nearest_first() {
        let mut stock = empty_sections().1;
        stock.shop_id = vec![1; 12];
        stock.shop_slug_rank = (0..12).collect();
        stock.stock_shop = vec![0, 0, 11, 2, 2, 5, 3];
        stock.stock_price_cents = vec![1205, 7, -1, -1, 250, 99, i64::MAX];
        let mut area = Area {
            inside: vec![true; 12],
            miles: vec![9.0; 12],
        };
        area.miles[11] = 1.5;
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
