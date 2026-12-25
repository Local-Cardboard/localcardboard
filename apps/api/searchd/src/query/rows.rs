//! Writes a page of results: a row per printing with its lowest price at each shop.

use std::mem::MaybeUninit;
use std::ops::Range;

use super::get;
use super::results::Area;
use crate::layout::{CardView, StockView};

/// More than most rows take with their prices, and more than most rows' images take.
const ROW_BYTES: usize = 320;
/// The most a price takes: a shop, a price in cents and their punctuation.
const PRICE_BYTES: usize = 40;

/// Item `i` of a section whose offsets are `off`.
#[inline(always)]
fn item<'a>(off: &[u32], bytes: &'a [u8], i: u32) -> &'a [u8] {
    let (end, start) = (off[i as usize + 1], off[i as usize]);
    &bytes[start as usize..end as usize]
}

/// Room for text at the end of a reply, made before the text so that writing it needs
/// few checks.
struct Room<'a> {
    bytes: &'a mut [MaybeUninit<u8>],
    at: usize,
}

impl Room<'_> {
    #[inline(always)]
    fn put(&mut self, text: &[u8]) {
        self.bytes[self.at..][..text.len()].write_copy_of_slice(text);
        self.at += text.len();
    }

    /// Puts the first `len` bytes of `text`. Copying it whole is faster than that.
    #[inline(always)]
    fn put_some<const N: usize>(&mut self, text: &[u8; N], len: usize) {
        self.bytes[self.at..][..N].write_copy_of_slice(text);
        self.at += len.min(N);
    }
}

/// Lets `write` put up to `most` bytes at the end of `out`.
#[inline(always)]
fn add(out: &mut Vec<u8>, most: usize, write: impl FnOnce(&mut Room)) {
    out.reserve(most);
    let mut room = Room {
        bytes: out.spare_capacity_mut(),
        at: 0,
    };
    write(&mut room);
    let end = room.at;
    // SAFETY: `Room` only moves `at` past bytes it wrote.
    unsafe { out.set_len(out.len() + end) };
}

/// Writes `rows` and then their images, as the items of two JSON arrays with `between`
/// separating them.
#[inline(never)]
pub fn write(
    out: &mut Vec<u8>,
    c: &CardView,
    s: &StockView,
    in_stock: &[u64],
    rows: &[Row],
    prices: &[u32],
    between: &[u8],
) {
    out.reserve(rows.len() * 2 * ROW_BYTES);
    let mut from = 0;
    for row in rows {
        let prices = &prices[from..row.prices_end as usize];
        from = row.prices_end as usize;
        let text = item(c.row_off, c.row_json, row.printing);
        add(out, text.len() + prices.len() * PRICE_BYTES + 32, |room| {
            room.put(text);
            room.put_some(&[b'0' + u8::from(get(in_stock, row.printing as usize))], 1);
            for &rank in prices {
                let text = &s.stock_text[rank as usize];
                if text[15] < TOO_LONG {
                    room.put_some(text, usize::from(text[15]));
                } else {
                    let line = s.priced_lines[rank as usize] as usize;
                    let mut text = [0u8; PRICE_BYTES];
                    room.put(write_listing(
                        &mut text,
                        s.stock_shop[line],
                        s.stock_price_cents[line],
                    ));
                }
            }
            room.put_some(b"],", 2);
        });
    }
    if !rows.is_empty() {
        out.pop();
    }
    out.extend_from_slice(between);
    for row in rows {
        let images = item(c.image_off, c.image_json, row.printing);
        add(out, images.len() + 1, |room| {
            room.put(images);
            room.put_some(b",", 1);
        });
    }
    if !rows.is_empty() {
        out.pop();
    }
}

/// Longer than any text a listing's section holds.
pub const TOO_LONG: u8 = 16;

/// A listing's shop and price as a row holds them, then how long that text is.
pub fn line_text(shop: u32, cents: i64) -> [u8; 16] {
    let mut text = [0u8; PRICE_BYTES];
    let text = write_listing(&mut text, shop, cents);
    let mut out = [0; 16];
    if text.len() < out.len() {
        out[..text.len()].copy_from_slice(text);
        out[15] = text.len() as u8;
    } else {
        out[15] = TOO_LONG;
    }
    out
}

/// Formats a listing's shop and price into `buf` without heap allocation, returning the
/// written bytes. Always fits in `PRICE_BYTES` (longest is 34 bytes).
fn write_listing(buf: &mut [u8; PRICE_BYTES], shop: u32, cents: i64) -> &[u8] {
    let mut digits = [0u8; 20];
    let mut at = 0;
    buf[at] = b',';
    at += 1;
    let shop_bytes = crate::json_out::digits_into(&mut digits, u64::from(shop), 1);
    buf[at..at + shop_bytes.len()].copy_from_slice(shop_bytes);
    at += shop_bytes.len();
    match u64::try_from(cents) {
        Ok(cents) => {
            buf[at..at + 2].copy_from_slice(b",\"");
            at += 2;
            let whole = crate::json_out::digits_into(&mut digits, cents / 100, 1);
            buf[at..at + whole.len()].copy_from_slice(whole);
            at += whole.len();
            buf[at] = b'.';
            let frac = crate::json_out::pair((cents % 100) as u8);
            buf[at + 1..at + 3].copy_from_slice(&frac);
            buf[at + 3] = b'"';
            at += 4;
        }
        Err(_) => {
            buf[at..at + 5].copy_from_slice(b",null");
            at += 5;
        }
    }
    &buf[..at]
}

#[cfg(test)]
fn written(shop: u32, cents: i64) -> String {
    let mut buf = [0u8; PRICE_BYTES];
    std::str::from_utf8(write_listing(&mut buf, shop, cents))
        .unwrap()
        .to_owned()
}

/// A result on the page.
#[derive(Debug, PartialEq)]
pub struct Row {
    pub printing: u32,
    /// Where the row's prices end in the page's. They start where the last row's end.
    pub prices_end: u32,
}

/// The rows of a page and their prices: for each, the lowest at every counted shop,
/// nearest first. A price is its listing's `stock_price_rank`.
pub struct Page<'a> {
    s: &'a StockView<'a>,
    /// Each shop's place among the counted ones. `OUTSIDE` for the others.
    place: Vec<usize>,
    places: usize,
    /// The lowest price at each of 64 places.
    lowest: [u32; 64],
    pub rows: Vec<Row>,
    pub prices: Vec<u32>,
}

const OUTSIDE: usize = usize::MAX;
const NO_PRICE: u32 = u32::MAX;

impl<'a> Page<'a> {
    pub fn new(area: &Area, s: &'a StockView<'a>, rows: usize) -> Page<'a> {
        let shops = area.nearest_first(s);
        let mut place = vec![OUTSIDE; s.shop_id.len()];
        for (at, &shop) in shops.iter().enumerate() {
            place[shop] = at;
        }
        Page {
            s,
            place,
            places: shops.len(),
            lowest: [NO_PRICE; 64],
            rows: Vec::with_capacity(rows),
            prices: Vec::with_capacity(rows * 4),
        }
    }

    /// Adds a row for each of `printings`. The listings `lines_of` gives a printing count
    /// towards its prices if `counts` takes their own printing and listing.
    #[inline(always)]
    pub fn add_rows(
        &mut self,
        printings: &[usize],
        lines_of: impl Fn(usize) -> Range<usize>,
        counts: impl Fn(usize, usize) -> bool,
    ) {
        for &row in printings {
            let all = lines_of(row);
            let printings = &self.s.stock_printing[all.clone()];
            let shops = &self.s.stock_shop[all.clone()];
            let ranks = &self.s.stock_price_rank[all.clone()];
            let mut first = 0;
            loop {
                let mut seen = 0;
                for at in 0..printings.len() {
                    if counts(printings[at] as usize, all.start + at) {
                        seen |= self.see(first, shops[at], ranks[at]);
                    }
                }
                self.keep(seen);
                first += 64;
                if first >= self.places {
                    break;
                }
            }
            self.end_row(row);
        }
    }

    /// Adds a row for `printing` whose prices come from all of `lines`.
    pub fn add_row(&mut self, printing: usize, lines: &[usize]) {
        for first in (0..self.places).step_by(64) {
            let mut seen = 0;
            for &l in lines {
                seen |= self.see(first, self.s.stock_shop[l], self.s.stock_price_rank[l]);
            }
            self.keep(seen);
        }
        self.end_row(printing);
    }

    /// Takes in a price, and gives its shop's bit if that shop is one of 64 from `first`.
    #[inline(always)]
    fn see(&mut self, first: usize, shop: u32, rank: u32) -> u64 {
        let at = self.place[shop as usize].wrapping_sub(first);
        let Some(lowest) = self.lowest.get_mut(at) else {
            return 0;
        };
        *lowest = rank.min(*lowest);
        1 << at
    }

    /// Adds the lowest price at each place `seen` holds to the row's, and forgets it.
    #[inline(always)]
    fn keep(&mut self, mut seen: u64) {
        while seen != 0 {
            let lowest = &mut self.lowest[seen.trailing_zeros() as usize];
            seen &= seen - 1;
            self.prices.push(std::mem::replace(lowest, NO_PRICE));
        }
    }

    #[inline(always)]
    fn end_row(&mut self, printing: usize) {
        self.rows.push(Row {
            printing: printing as u32,
            prices_end: self.prices.len() as u32,
        });
    }
}

#[cfg(test)]
mod listing_text;

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stock::index_lines;
    use crate::testing::empty_sections;

    #[test]
    fn writes_each_shops_lowest_price_nearest_first() {
        let (mut card, mut stock) = empty_sections();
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
        index_lines(&mut stock, 1).unwrap();
        card.row_off = vec![0, 2, 4];
        card.row_json = b"<a<b".to_vec();
        card.image_off = vec![0, 0, 1];
        card.image_json = b"B".to_vec();
        let (c, s) = (&card.view(), &stock.view());
        let written = |rows: &[usize], lines_of: fn(usize) -> Range<usize>| {
            let fitting = [0b111_1011];
            let mut picked = Page::new(&area, s, rows.len());
            picked.add_rows(rows, lines_of, |_, line| get(&fitting, line));
            let mut each = Page::new(&area, s, rows.len());
            for &row in rows {
                let lines: Vec<usize> = lines_of(row).filter(|&l| get(&fitting, l)).collect();
                each.add_row(row, &lines);
            }
            assert_eq!((&picked.rows, &picked.prices), (&each.rows, &each.prices));
            let mut out = Vec::new();
            write(&mut out, c, s, &[0b10], &picked.rows, &picked.prices, b"|");
            String::from_utf8(out).unwrap()
        };
        assert_eq!(
            written(&[1, 0, 1], |row| if row == 0 { 0..0 } else { 0..7 }),
            r#"<b1,0,"0.07",2,"2.50",3,"92233720368547758.07",5,"0.99"],<a0],"#.to_owned()
                + r#"<b1,0,"0.07",2,"2.50",3,"92233720368547758.07",5,"0.99"]|B,,B"#
        );
        assert_eq!(written(&[0], |_| 2..4), "<a0,2,null]|");
        assert_eq!(written(&[], |_| 0..0), "|");
    }
}
