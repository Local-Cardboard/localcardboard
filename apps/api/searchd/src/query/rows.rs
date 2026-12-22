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
    /// Each shop's place among those in the area. `OUTSIDE` for the others.
    place: Vec<u32>,
    /// Each place's shop as a price starts with it.
    starts: Vec<Text>,
    /// The lowest price in cents at each place.
    lowest: Vec<u64>,
    /// The places with a price in `lowest`.
    seen: Vec<u64>,
}

const OUTSIDE: u32 = u32::MAX;
/// No copy at a shop. A copy with no price is one below, so it loses to any price.
const NO_COPY: u64 = u64::MAX;
const NO_PRICE: u64 = NO_COPY - 1;

impl Prices {
    pub fn new(area: &Area, s: &StockView) -> Prices {
        let shops = area.nearest_first(s);
        let mut place = vec![OUTSIDE; s.shop_id.len()];
        for (at, &shop) in shops.iter().enumerate() {
            place[shop] = at as u32;
        }
        Prices {
            place,
            starts: shops.iter().map(|&shop| Text::start(shop)).collect(),
            lowest: vec![NO_COPY; shops.len()],
            seen: vec![0; shops.len().div_ceil(64)],
        }
    }

    /// Writes each shop in the area with one of `lines`, and its lowest price among them.
    #[inline]
    pub fn write(&mut self, s: &StockView, lines: impl Iterator<Item = usize>, out: &mut Vec<u8>) {
        for l in lines {
            let at = self.place[s.stock_shop[l] as usize] as usize;
            if let Some(lowest) = self.lowest.get_mut(at) {
                // A line with no price holds -1.
                *lowest = (s.stock_price_cents[l] as u64).min(NO_PRICE).min(*lowest);
                self.seen[at >> 6] |= 1 << (at & 63);
            }
        }
        for (first, seen) in (0..).step_by(64).zip(&mut self.seen) {
            let mut left = std::mem::take(seen);
            while left != 0 {
                let at = first + left.trailing_zeros() as usize;
                left &= left - 1;
                self.starts[at].put(out);
                match std::mem::replace(&mut self.lowest[at], NO_COPY) {
                    NO_PRICE => out.extend_from_slice(b"null"),
                    cents => Text::price(cents).put(out),
                }
            }
        }
    }
}

/// A short text, copied whole so its length needn't be known to copy it fast.
#[derive(Clone, Copy)]
struct Text {
    bytes: [u8; 32],
    len: usize,
}

impl Text {
    fn start(shop: usize) -> Text {
        Text::of(&format!(",{shop},"))
    }

    fn of(text: &str) -> Text {
        let mut bytes = [0; 32];
        bytes[..text.len()].copy_from_slice(text.as_bytes());
        Text {
            bytes,
            len: text.len(),
        }
    }

    #[inline]
    fn price(cents: u64) -> Text {
        let (whole, part) = (cents / 100, cents % 100);
        let digit = |n: u64| b'0' + (n % 10) as u8;
        let mut bytes = [0; 32];
        let len = match whole {
            0..10 => {
                bytes[..6].copy_from_slice(&[
                    b'"',
                    digit(whole),
                    b'.',
                    digit(part / 10),
                    digit(part),
                    b'"',
                ]);
                6
            }
            10..100 => {
                bytes[..7].copy_from_slice(&[
                    b'"',
                    digit(whole / 10),
                    digit(whole),
                    b'.',
                    digit(part / 10),
                    digit(part),
                    b'"',
                ]);
                7
            }
            _ => return Text::of(&format!("\"{whole}.{part:02}\"")),
        };
        Text { bytes, len }
    }

    #[inline]
    fn put(&self, out: &mut Vec<u8>) {
        let end = out.len() + self.len;
        out.extend_from_slice(&self.bytes);
        out.truncate(end);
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
