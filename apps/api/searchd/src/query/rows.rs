//! Writes a page of results: a row per printing with its lowest price at each shop.

use std::mem::MaybeUninit;
use std::ops::Range;

use super::get;
use super::results::Area;
use crate::layout::{
    CardView, IMAGE_PAYLOAD_MASK, IMAGE_TAG_DFC, IMAGE_TAG_NONE, IMAGE_TAG_SHIFT, IMAGE_TAG_SINGLE,
    StockView,
};

/// More than most rows take with their prices and compact image codes.
const ROW_BYTES: usize = 240;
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
    out.reserve(rows.len() * ROW_BYTES);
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
                    let mut buf = [0u8; 36];
                    let len = format_line(&mut buf, s.stock_shop[line], s.stock_price_cents[line]);
                    room.put(&buf[..len]);
                }
            }
            room.put_some(b"],", 2);
        });
    }
    if !rows.is_empty() {
        out.pop();
    }
    out.extend_from_slice(between);
    if c.image_code.is_empty() {
        // Legacy LCBNAT07 snapshot: `image.off` / `image.json` holds one pre-escaped JSON
        // string (or `null`) per printing.
        for row in rows {
            let images = item(c.image_off, c.image_json, row.printing);
            add(out, images.len() + 1, |room| {
                room.put(images);
                room.put_some(b",", 1);
            });
        }
    } else {
        for row in rows {
            let code = c.image_code[row.printing as usize];
            let tag = code >> IMAGE_TAG_SHIFT;
            let payload = code & IMAGE_PAYLOAD_MASK;
            match tag {
                IMAGE_TAG_NONE => {
                    add(out, 5, |room| {
                        room.put_some(b"null,", 5);
                    });
                }
                IMAGE_TAG_SINGLE => {
                    let mut buf = [0u8; 24];
                    let len = write_u64(&mut buf, payload);
                    buf[len] = b',';
                    add(out, len + 1, |room| {
                        room.put(&buf[..len + 1]);
                    });
                }
                IMAGE_TAG_DFC => {
                    let mut buf = [0u8; 24];
                    buf[0] = b'-';
                    let len = 1 + write_u64(&mut buf[1..], payload + 1);
                    buf[len] = b',';
                    add(out, len + 1, |room| {
                        room.put(&buf[..len + 1]);
                    });
                }
                _ => {
                    let images = item(c.image_off, c.image_json, payload as u32);
                    add(out, images.len() + 1, |room| {
                        room.put(images);
                        room.put_some(b",", 1);
                    });
                }
            }
        }
    }
    if !rows.is_empty() {
        out.pop();
    }
}

/// Longer than any text a listing's section holds.
pub const TOO_LONG: u8 = 16;

#[inline]
fn write_u64(out: &mut [u8], mut n: u64) -> usize {
    let mut tmp = [0u8; 20];
    let mut pos = 20;
    loop {
        pos -= 1;
        tmp[pos] = b'0' + (n % 10) as u8;
        n /= 10;
        if n == 0 {
            break;
        }
    }
    let len = 20 - pos;
    out[..len].copy_from_slice(&tmp[pos..]);
    len
}

/// Formats a listing's shop and price into `buf`, returning its byte length (at most 34).
#[inline]
fn format_line(buf: &mut [u8; 36], shop: u32, cents: i64) -> usize {
    let mut at = 0;
    buf[at] = b',';
    at += 1;
    at += write_u64(&mut buf[at..], u64::from(shop));
    match u64::try_from(cents) {
        Ok(cents) => {
            buf[at] = b',';
            buf[at + 1] = b'"';
            at += 2;
            at += write_u64(&mut buf[at..], cents / 100);
            let rem = (cents % 100) as u8;
            buf[at] = b'.';
            buf[at + 1] = b'0' + rem / 10;
            buf[at + 2] = b'0' + rem % 10;
            buf[at + 3] = b'"';
            at += 4;
        }
        Err(_) => {
            buf[at..at + 5].copy_from_slice(b",null");
            at += 5;
        }
    }
    at
}

/// A listing's shop and price as a row holds them, then how long that text is.
pub fn line_text(shop: u32, cents: i64) -> [u8; 16] {
    let mut buf = [0u8; 36];
    let len = format_line(&mut buf, shop, cents);
    let mut out = [0; 16];
    if len < out.len() {
        out[..len].copy_from_slice(&buf[..len]);
        out[15] = len as u8;
    } else {
        out[15] = TOO_LONG;
    }
    out
}

#[cfg(test)]
fn written(shop: u32, cents: i64) -> String {
    let mut buf = [0u8; 36];
    let len = format_line(&mut buf, shop, cents);
    String::from_utf8(buf[..len].to_vec()).unwrap()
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
    /// The lowest price at each counted place.
    lowest: Vec<u32>,
    /// Which counted places saw a listing on the current row.
    seen: Vec<u64>,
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
        let places = shops.len();
        Page {
            s,
            place,
            lowest: vec![NO_PRICE; places],
            seen: vec![0; places.div_ceil(64)],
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
        mut counts: impl FnMut(usize, usize) -> bool,
    ) {
        if self.lowest.is_empty() {
            for &row in printings {
                self.end_row(row);
            }
            return;
        }
        for &row in printings {
            let all = lines_of(row);
            if !all.is_empty() {
                let line_printings = &self.s.stock_printing[all.clone()];
                let shops = &self.s.stock_shop[all.clone()];
                let ranks = &self.s.stock_price_rank[all.clone()];
                for at in 0..line_printings.len() {
                    if counts(line_printings[at] as usize, all.start + at) {
                        self.see(shops[at], ranks[at]);
                    }
                }
                self.keep();
            }
            self.end_row(row);
        }
    }

    /// Adds a row for `printing` whose prices come from all of `lines`.
    pub fn add_row(&mut self, printing: usize, lines: &[usize]) {
        if !self.lowest.is_empty() && !lines.is_empty() {
            for &l in lines {
                self.see(self.s.stock_shop[l], self.s.stock_price_rank[l]);
            }
            self.keep();
        }
        self.end_row(printing);
    }

    /// Takes in a price for a counted shop.
    #[inline(always)]
    fn see(&mut self, shop: u32, rank: u32) {
        let at = self.place[shop as usize];
        if at < self.lowest.len() {
            let lowest = &mut self.lowest[at];
            if rank < *lowest {
                *lowest = rank;
            }
            self.seen[at >> 6] |= 1u64 << (at & 63);
        }
    }

    /// Adds the lowest price at each seen place to the row's, and forgets it.
    #[inline(always)]
    fn keep(&mut self) {
        for (w, word) in self.seen.iter_mut().enumerate() {
            let mut m = std::mem::replace(word, 0);
            let base = w << 6;
            while m != 0 {
                let at = base | m.trailing_zeros() as usize;
                m &= m - 1;
                self.prices
                    .push(std::mem::replace(&mut self.lowest[at], NO_PRICE));
            }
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
        card.row_off = vec![0, 2, 4, 6, 8];
        card.row_json = b"<a<b<c<d".to_vec();
        card.image_code = vec![
            IMAGE_TAG_NONE << IMAGE_TAG_SHIFT,
            crate::layout::IMAGE_TAG_EXTRA << IMAGE_TAG_SHIFT,
            (IMAGE_TAG_SINGLE << IMAGE_TAG_SHIFT) | 1783902767,
            (IMAGE_TAG_DFC << IMAGE_TAG_SHIFT) | 1783909678,
        ];
        card.image_off = vec![0, 1];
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
            written(&[1, 0, 2, 3], |row| if row == 1 { 0..7 } else { 0..0 }),
            r#"<b1,0,"0.07",2,"2.50",3,"92233720368547758.07",5,"0.99"],<a0],<c0],<d0]|"#
                .to_owned()
                + "B,null,1783902767,-1783909679"
        );
        assert_eq!(written(&[0], |_| 2..4), "<a0,2,null]|null");
        assert_eq!(written(&[], |_| 0..0), "|");

        // Legacy LCBNAT07 layout (empty image_code) emits `image.off` / `image.json` verbatim.
        card.image_code.clear();
        card.image_off = vec![0, 4, 10];
        card.image_json = br#"null"[{}]""#.to_vec();
        let (legacy_c, s) = (&card.view(), &stock.view());
        let legacy_rows = [
            Row {
                printing: 1,
                prices_end: 0,
            },
            Row {
                printing: 0,
                prices_end: 0,
            },
        ];
        let mut out = Vec::new();
        write(&mut out, legacy_c, s, &[0], &legacy_rows, &[], b"|");
        assert_eq!(String::from_utf8(out).unwrap(), r#"<b0],<a0]|"[{}]",null"#);
    }

    #[test]
    fn page_add_rows_matches_reference_across_shop_counts() {
        for n_shops in [0usize, 1, 16, 64, 65, 200, 1000] {
            let (_, mut stock) = empty_sections();
            stock.shop_id = (0..n_shops as i32).collect();
            stock.shop_slug_rank = (0..n_shops as u32).rev().collect();
            let n_rows = 8usize;
            for p in 0..n_rows as u32 {
                if n_shops == 0 {
                    continue;
                }
                for j in 0..(n_shops.min(180) + 7) {
                    stock.stock_printing.push(p);
                    stock
                        .stock_shop
                        .push(((p as usize * 13 + j * 7) % n_shops) as u32);
                    let price = if j % 9 == 0 {
                        -1
                    } else {
                        ((j * 31 + p as usize * 17) % 900) as i64
                    };
                    stock.stock_price_cents.push(price);
                }
            }
            index_lines(&mut stock, n_rows).unwrap();
            let s = stock.view();
            let inside: Vec<bool> = (0..n_shops).map(|k| k % 5 != 2).collect();
            let miles: Vec<f64> = (0..n_shops)
                .map(|k| {
                    if inside[k] {
                        (k % 23) as f64 * 0.7
                    } else {
                        f64::NAN
                    }
                })
                .collect();
            let area = Area { inside, miles };
            let rows: Vec<usize> = (0..n_rows).collect();
            let lines_of =
                |row: usize| s.stock_line_start[row] as usize..s.stock_line_start[row + 1] as usize;
            let counts = |p: usize, l: usize| !(p + l).is_multiple_of(3);

            let mut by_rows = Page::new(&area, &s, rows.len());
            by_rows.add_rows(&rows, lines_of, counts);

            let mut by_row = Page::new(&area, &s, rows.len());
            for &r in &rows {
                let kept: Vec<usize> = lines_of(r)
                    .filter(|&l| counts(s.stock_printing[l] as usize, l))
                    .collect();
                by_row.add_row(r, &kept);
            }
            assert_eq!(by_rows.rows, by_row.rows, "n_shops={n_shops}");
            assert_eq!(by_rows.prices, by_row.prices, "n_shops={n_shops}");

            // Verify against brute-force per-shop nearest-first order.
            let nearest = area.nearest_first(&s);
            let mut from = 0usize;
            for (r, row) in by_rows.rows.iter().enumerate() {
                let got = &by_rows.prices[from..row.prices_end as usize];
                from = row.prices_end as usize;
                let mut want = Vec::new();
                for &shop in &nearest {
                    if let Some(best_rank) = lines_of(r)
                        .filter(|&l| {
                            s.stock_shop[l] as usize == shop
                                && counts(s.stock_printing[l] as usize, l)
                        })
                        .map(|l| s.stock_price_rank[l])
                        .min()
                    {
                        want.push(best_rank);
                    }
                }
                assert_eq!(got, want.as_slice(), "n_shops={n_shops} row={r}");
            }
        }
    }
}
