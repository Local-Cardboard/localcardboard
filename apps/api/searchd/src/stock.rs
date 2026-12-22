use postgres::Transaction;
use serde_json::{Value, json};

use crate::db::{self, Uuid};
use crate::layout::{FINISH_ETCHED, FINISH_FOIL, FINISH_NONFOIL, StockSections};
use crate::plan::StockQueries;
use crate::query::{rows, set};
use crate::{Result, bail};

struct Shop {
    id: i32,
    slug: String,
    name: String,
    lat: f64,
    lng: f64,
    listed: bool,
    arrived: bool,
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct StockLine {
    printing: u32,
    shop: u32,
    finish: u8,
    lang: String,
    price_cents: i64,
}

pub struct Stock {
    shops: Vec<Shop>,
    /// Lines whose printing is its place in ID order.
    lines: Vec<StockLine>,
}

impl Stock {
    /// The stock of a snapshot whose printings lie at `place`, by their place in ID order.
    pub fn sections(mut self, place: &[u32]) -> StockSections {
        for line in &mut self.lines {
            line.printing = place[line.printing as usize];
        }
        self.lines.sort_unstable();
        sections(&self.shops, &self.lines, place.len())
    }

    pub fn shops_json(&self) -> Value {
        shops_json(&self.shops)
    }
}

fn finish_bit(finish: &str) -> u8 {
    match finish {
        "nonfoil" => FINISH_NONFOIL,
        "foil" => FINISH_FOIL,
        "etched" => FINISH_ETCHED,
        _ => 0,
    }
}

pub fn read(
    transaction: &mut Transaction<'_>,
    queries: &StockQueries,
    sids: &[[u8; 16]],
) -> Result<Stock> {
    let mut shops = Vec::new();
    for row in transaction.query(&queries.shops, &[])? {
        let [id, slug, name, lat, lng, listed, arrived] = db::columns(
            &row,
            ["id", "slug", "name", "lat", "lng", "listed", "arrived"],
        )?;
        shops.push(Shop {
            id: db::get(&row, id)?,
            slug: db::get(&row, slug)?,
            name: db::get(&row, name)?,
            lat: db::get(&row, lat)?,
            lng: db::get(&row, lng)?,
            listed: db::get(&row, listed)?,
            arrived: db::get(&row, arrived)?,
        });
    }
    let mut lines: Vec<StockLine> = Vec::new();
    let mut at = None;
    let lines_sql = &queries.lines;
    db::stream(transaction, "stock_cur", lines_sql, 4000, |row| {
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
        lines.push(StockLine {
            printing: printing as u32,
            shop: shop as u32,
            finish: finish_bit(db::get(row, finish)?),
            lang: db::get(row, lang)?,
            price_cents: price.unwrap_or(-1),
        });
        Ok(())
    })?;
    Ok(Stock { shops, lines })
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

fn sections(shops: &[Shop], lines: &[StockLine], printings: usize) -> StockSections {
    let mut langs: Vec<&str> = lines.iter().map(|l| l.lang.as_str()).collect();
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
    let mut sections = StockSections {
        shop_id: shops.iter().map(|s| s.id).collect(),
        shop_listed: shops.iter().map(|s| u8::from(s.listed)).collect(),
        shop_lat: shops.iter().map(|s| s.lat).collect(),
        shop_lng: shops.iter().map(|s| s.lng).collect(),
        shop_slug_rank,
        shop_slug_off,
        shop_slug_bytes,
        shop_name_off,
        shop_name_bytes,
        stock_printing: lines.iter().map(|l| l.printing).collect(),
        stock_shop: lines.iter().map(|l| l.shop).collect(),
        stock_finish: lines.iter().map(|l| l.finish).collect(),
        stock_lang: lines
            .iter()
            .map(|l| langs.binary_search(&l.lang.as_str()).unwrap() as u32)
            .collect(),
        stock_price_cents: lines.iter().map(|l| l.price_cents).collect(),
        stock_langs_off,
        stock_langs_bytes,
        ..StockSections::default()
    };
    index_lines(&mut sections, printings);
    sections
}

/// Fills the sections worked out from the lines: their text, which lines a printing has,
/// and which printings and lines a shop has.
pub fn index_lines(stock: &mut StockSections, printings: usize) {
    let (words, line_words) = (
        printings.div_ceil(64),
        stock.stock_printing.len().div_ceil(64),
    );
    let shops = stock.shop_id.len();
    let mut line_start = vec![0u32; printings + 1];
    let mut with_lines = vec![0u64; words];
    let mut shop_bits = vec![0u64; line_words * shops];
    let mut shop_printings = vec![0u64; words * shops];
    for (l, (&printing, &shop)) in stock
        .stock_printing
        .iter()
        .zip(&stock.stock_shop)
        .enumerate()
    {
        let (printing, shop) = (printing as usize, shop as usize);
        line_start[printing + 1] += 1;
        set(&mut with_lines, printing);
        set(&mut shop_bits[shop * line_words..], l);
        set(&mut shop_printings[shop * words..], printing);
    }
    for i in 0..printings {
        line_start[i + 1] += line_start[i];
    }
    stock.stock_text = stock
        .stock_shop
        .iter()
        .zip(&stock.stock_price_cents)
        .map(|(&shop, &cents)| rows::line_text(shop, cents))
        .collect();
    stock.stock_line_start = line_start;
    stock.stock_with_lines = with_lines;
    stock.stock_shop_bits = shop_bits;
    stock.stock_shop_printings = shop_printings;
}

fn shops_json(shops: &[Shop]) -> Value {
    json!({
        "id": shops.iter().map(|s| s.id).collect::<Vec<_>>(),
        "slug": shops.iter().map(|s| s.slug.as_str()).collect::<Vec<_>>(),
        "name": shops.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(),
        "lat": shops.iter().map(|s| s.lat).collect::<Vec<_>>(),
        "lng": shops.iter().map(|s| s.lng).collect::<Vec<_>>(),
        "arrived": shops.iter().map(|s| s.arrived).collect::<Vec<_>>(),
        "listed": shops.iter().map(|s| u8::from(s.listed)).collect::<Vec<_>>(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arrivals_follow_the_same_shop_order_as_slugs() {
        let shop = |id, slug: &str, arrived| Shop {
            id,
            slug: slug.into(),
            name: slug.into(),
            lat: 0.0,
            lng: 0.0,
            listed: true,
            arrived,
        };
        let meta = shops_json(&[shop(1, "west", false), shop(2, "east", true)]);
        assert_eq!(meta["slug"], json!(["west", "east"]));
        assert_eq!(meta["arrived"], json!([false, true]));
        assert_eq!(shops_json(&[])["arrived"], json!([]));
    }
}
