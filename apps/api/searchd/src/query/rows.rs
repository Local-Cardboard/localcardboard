//! Writes a page of results: a row per printing with its lowest price at each shop.

use super::results::Area;
use super::{Q, get};
use crate::json_out;
use crate::layout::{STR_NEEDS_ESCAPES, StockView};

/// About how long a row is without its images.
pub const ROW_BYTES: usize = 256;

fn string(q: &Q, id: i32, out: &mut Vec<u8>) {
    let Ok(id) = usize::try_from(id) else {
        out.extend_from_slice(b"null");
        return;
    };
    if q.c.str_flags[id] & STR_NEEDS_ESCAPES != 0 {
        json_out::str(out, q.text(id));
        return;
    }
    out.push(b'"');
    out.extend_from_slice(q.text(id));
    out.push(b'"');
}

/// Writes the part of a row every search gives alike, leaving the row open.
pub fn write_printing(q: &Q, i: usize, in_stock: &[u64], out: &mut Vec<u8>) {
    let c = q.c;
    out.push(b'[');
    json_out::uuid(out, &c.card_key[c.p_card[i] as usize]);
    out.extend_from_slice(if c.p_oracle_null[i] != 0 {
        b",0,"
    } else {
        b",1,"
    });
    string(q, c.p_name[i], out);
    out.push(b',');
    json_out::uuid(out, &c.p_sid[i]);
    out.push(b',');
    string(q, c.p_set_code[i], out);
    out.push(b',');
    string(q, c.p_collector_number[i], out);
    out.push(b',');
    json_out::iso_day(out, c.p_released[i]);
    out.extend_from_slice(if get(in_stock, i) { b",1" } else { b",0" });
}

/// The lowest price of one result at each shop in the area, nearest first.
pub struct Prices {
    shops: Vec<usize>,
    /// Each shop's place in `shops`.
    place: Vec<usize>,
    /// The lowest price in cents at each place. Below 0 for a copy with no price.
    cents: Vec<Option<i64>>,
}

impl Prices {
    pub fn new(area: &Area, s: &StockView) -> Prices {
        let shops = area.nearest_first(s);
        let mut place = vec![usize::MAX; s.shop_id.len()];
        for (at, &shop) in shops.iter().enumerate() {
            place[shop] = at;
        }
        Prices {
            cents: vec![None; shops.len()],
            shops,
            place,
        }
    }

    /// Writes each shop with one of `lines`, and its lowest price among them.
    pub fn write(&mut self, s: &StockView, lines: impl Iterator<Item = usize>, out: &mut Vec<u8>) {
        self.cents.fill(None);
        for l in lines {
            let (cents, lowest) = (
                s.stock_price_cents[l],
                &mut self.cents[self.place[s.stock_shop[l] as usize]],
            );
            if lowest.is_none_or(|low| cents >= 0 && (low < 0 || cents < low)) {
                *lowest = Some(cents);
            }
        }
        for (shop, cents) in self.shops.iter().zip(&self.cents) {
            if let Some(cents) = *cents {
                out.push(b',');
                json_out::integer(out, *shop as u64);
                out.push(b',');
                json_out::price(out, cents);
            }
        }
    }
}
