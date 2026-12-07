//! Shops and their in-stock lines, the part of a snapshot a stock update rewrites. The
//! build and `update-stock` both read them here, so the two can't differ.

use postgres::Transaction;
use serde_json::{Value, json};

use crate::db::{self, Uuid};
use crate::layout::StockSections;
use crate::{Result, bail};

const SHOPS: &str = "SELECT id, slug, name, ST_Y(location::geometry) AS lat,
  ST_X(location::geometry) AS lng, listed FROM shop ORDER BY id";
const LINES: &str = "SELECT scryfall_id, shop_id, finish, lang, shop_price::text AS price
  FROM stock_line WHERE in_stock";

struct Shop {
    id: i32,
    slug: String,
    name: String,
    lat: f64,
    lng: f64,
    listed: bool,
}

/// What a stock read gives a snapshot: its sections, and the shops for meta_json.
pub struct Stock {
    pub sections: StockSections,
    pub shops_json: Value,
}

fn finish_bit(finish: &str) -> u8 {
    match finish {
        "nonfoil" => 1,
        "foil" => 2,
        "etched" => 4,
        _ => 0,
    }
}

/// Reads every shop and in-stock line. `sids` is the snapshot's printings in order; a line
/// for a printing it lacks is left out, as search can't show it.
pub fn read(transaction: &mut Transaction<'_>, sids: &[[u8; 16]], words: usize) -> Result<Stock> {
    let mut shops = Vec::new();
    for row in transaction.query(SHOPS, &[])? {
        shops.push(Shop {
            id: db::get(&row, 0)?,
            slug: db::get(&row, 1)?,
            name: db::get(&row, 2)?,
            lat: db::get(&row, 3)?,
            lng: db::get(&row, 4)?,
            listed: db::get(&row, 5)?,
        });
    }
    // (printing, shop, finish, language, cents), sorted below.
    let mut lines: Vec<(u32, u32, u8, String, i64)> = Vec::new();
    let mut at = None;
    db::stream(transaction, "stock_cur", LINES, 4000, |row| {
        let [sid, shop, finish, lang, price] = *at.get_or_insert(db::columns(
            row,
            ["scryfall_id", "shop_id", "finish", "lang", "price"],
        )?);
        let Ok(printing) = sids.binary_search(&db::get::<Uuid>(row, sid)?.0) else {
            return Ok(());
        };
        let shop_id: i32 = db::get(row, shop)?;
        let Ok(shop) = shops.binary_search_by_key(&shop_id, |s| s.id) else {
            bail!("stock line for shop {shop_id}, which isn't a shop");
        };
        let price = db::get::<Option<&str>>(row, price)?
            .map(db::cents)
            .transpose()?;
        lines.push((
            printing as u32,
            shop as u32,
            finish_bit(db::get(row, finish)?),
            db::get(row, lang)?,
            price.unwrap_or(-1),
        ));
        Ok(())
    })?;
    lines.sort_unstable();
    Ok(Stock {
        sections: sections(&shops, &lines, sids.len(), words),
        shops_json: shops_json(&shops),
    })
}

fn pool<'a>(texts: impl Iterator<Item = &'a str>) -> (Vec<u32>, Vec<u8>) {
    let mut off = vec![0];
    let mut bytes = Vec::new();
    for text in texts {
        bytes.extend_from_slice(text.as_bytes());
        off.push(bytes.len() as u32);
    }
    (off, bytes)
}

fn sections(
    shops: &[Shop],
    lines: &[(u32, u32, u8, String, i64)],
    printings: usize,
    words: usize,
) -> StockSections {
    let mut langs: Vec<&str> = lines.iter().map(|l| l.3.as_str()).collect();
    langs.sort_unstable();
    langs.dedup();
    let (shop_slug_off, shop_slug_bytes) = pool(shops.iter().map(|s| s.slug.as_str()));
    let (shop_name_off, shop_name_bytes) = pool(shops.iter().map(|s| s.name.as_str()));
    let (stock_langs_off, stock_langs_bytes) = pool(langs.iter().copied());
    let mut by_slug: Vec<usize> = (0..shops.len()).collect();
    by_slug.sort_by(|&a, &b| shops[a].slug.cmp(&shops[b].slug));
    let mut shop_slug_rank = vec![0; shops.len()];
    for (rank, &shop) in by_slug.iter().enumerate() {
        shop_slug_rank[shop] = rank as u32;
    }
    let mut stock_line_start = vec![0u32; printings + 1];
    let mut stock_with_lines = vec![0u64; words];
    let line_words = lines.len().div_ceil(64);
    let mut stock_shop_bits = vec![0u64; line_words * shops.len()];
    for (l, line) in lines.iter().enumerate() {
        let printing = line.0 as usize;
        stock_line_start[printing + 1] += 1;
        stock_with_lines[printing / 64] |= 1 << (printing % 64);
        stock_shop_bits[line.1 as usize * line_words + l / 64] |= 1 << (l % 64);
    }
    for i in 0..printings {
        stock_line_start[i + 1] += stock_line_start[i];
    }
    StockSections {
        shop_id: shops.iter().map(|s| s.id).collect(),
        shop_listed: shops.iter().map(|s| u8::from(s.listed)).collect(),
        shop_lat: shops.iter().map(|s| s.lat).collect(),
        shop_lng: shops.iter().map(|s| s.lng).collect(),
        shop_slug_rank,
        shop_slug_off,
        shop_slug_bytes,
        shop_name_off,
        shop_name_bytes,
        stock_printing: lines.iter().map(|l| l.0).collect(),
        stock_shop: lines.iter().map(|l| l.1).collect(),
        stock_finish: lines.iter().map(|l| l.2).collect(),
        stock_lang: lines
            .iter()
            .map(|l| langs.binary_search(&l.3.as_str()).unwrap() as u32)
            .collect(),
        stock_price_cents: lines.iter().map(|l| l.4).collect(),
        stock_langs_off,
        stock_langs_bytes,
        stock_line_start,
        stock_with_lines,
        stock_shop_bits,
    }
}

fn shops_json(shops: &[Shop]) -> Value {
    json!({
        "id": shops.iter().map(|s| s.id).collect::<Vec<_>>(),
        "slug": shops.iter().map(|s| s.slug.as_str()).collect::<Vec<_>>(),
        "name": shops.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(),
        "lat": shops.iter().map(|s| s.lat).collect::<Vec<_>>(),
        "lng": shops.iter().map(|s| s.lng).collect::<Vec<_>>(),
        "listed": shops.iter().map(|s| u8::from(s.listed)).collect::<Vec<_>>(),
    })
}
