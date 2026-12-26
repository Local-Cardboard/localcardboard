use postgres::Transaction;
use serde_json::{Value, json};

use crate::db::{self, Uuid};
use crate::intern::pool;
use crate::layout::{
    FINISH_ETCHED, FINISH_FOIL, FINISH_NONFOIL, LineIndex, PRICE_STEPS, StockSections,
};
use crate::plan::StockQueries;
use crate::postings::Builder;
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

/// The stock as Postgres has it, before its printings have places in the snapshot.
pub struct Lines {
    shops: Vec<Shop>,
    /// Listings whose printing is its place in ID order.
    lines: Vec<StockLine>,
}

pub struct Stock {
    pub sections: StockSections,
    pub shops_json: Value,
}

impl Lines {
    /// The stock of a snapshot whose printings lie at `place`, by their place in ID order.
    pub fn placed(mut self, place: &[u32]) -> Result<Stock> {
        for line in &mut self.lines {
            line.printing = place[line.printing as usize];
        }
        self.lines.sort_unstable();
        Ok(Stock {
            sections: sections(&self.shops, &self.lines, place.len())?,
            shops_json: shops_json(&self.shops),
        })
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
) -> Result<Lines> {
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
    Ok(Lines { shops, lines })
}

fn sections(shops: &[Shop], lines: &[StockLine], printings: usize) -> Result<StockSections> {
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
    index_lines(&mut sections, printings)?;
    Ok(sections)
}

/// Sorts listing indices `0..cents.len()` by `(cents[l] as u64, l)`, so priced listings
/// (`>= 0`) come first in ascending price order, unpriced listings (`-1`) come last, and
/// ties preserve ascending listing index.
fn sort_by_price(cents: &[i64]) -> Vec<u32> {
    if cents.len() < 1024 {
        let mut by_price: Vec<u32> = (0..cents.len() as u32).collect();
        // -1, for no price, is the highest number unsigned.
        by_price.sort_unstable_by_key(|&l| (cents[l as usize] as u64, l));
        return by_price;
    }
    sort_by_price_radix(cents)
}

fn sort_by_price_radix(cents: &[i64]) -> Vec<u32> {
    const BITS: usize = 11;
    const BUCKETS: usize = 1 << BITS;
    const MASK: usize = BUCKETS - 1;

    let mut c0 = [0u32; BUCKETS];
    let mut c1 = [0u32; BUCKETS];
    let mut c2 = [0u32; BUCKETS];
    let mut normal: Vec<(u32, u32)> = Vec::with_capacity(cents.len());
    let mut high: Vec<u32> = Vec::new();
    let mut other_neg: Vec<u32> = Vec::new();
    let mut unpriced: Vec<u32> = Vec::new();
    let mut max_normal = 0u32;

    for (l, &price) in cents.iter().enumerate() {
        let l = l as u32;
        if let Ok(p) = u32::try_from(price) {
            normal.push((p, l));
            max_normal = max_normal.max(p);
            c0[(p as usize) & MASK] += 1;
            c1[((p >> BITS) as usize) & MASK] += 1;
            c2[(p >> (2 * BITS)) as usize] += 1;
        } else if price == -1 {
            unpriced.push(l);
        } else if price > 0 {
            high.push(l);
        } else {
            other_neg.push(l);
        }
    }

    let mut scratch = if normal.len() > 1 && max_normal > 0 {
        vec![(0u32, 0u32); normal.len()]
    } else {
        Vec::new()
    };

    let prefix = |counts: &mut [u32; BUCKETS]| {
        let mut sum = 0u32;
        for c in counts.iter_mut() {
            let n = *c;
            *c = sum;
            sum += n;
        }
    };

    let sorted_normal: &[(u32, u32)] = if normal.len() <= 1 || max_normal == 0 {
        &normal
    } else {
        prefix(&mut c0);
        for &item in &normal {
            let b = (item.0 as usize) & MASK;
            scratch[c0[b] as usize] = item;
            c0[b] += 1;
        }
        if max_normal < (1u32 << BITS) {
            &scratch
        } else {
            prefix(&mut c1);
            for &item in &scratch {
                let b = ((item.0 >> BITS) as usize) & MASK;
                normal[c1[b] as usize] = item;
                c1[b] += 1;
            }
            if max_normal < (1u32 << (2 * BITS)) {
                &normal
            } else {
                prefix(&mut c2);
                for &item in &normal {
                    let b = (item.0 >> (2 * BITS)) as usize;
                    scratch[c2[b] as usize] = item;
                    c2[b] += 1;
                }
                &scratch
            }
        }
    };

    if high.len() > 1 {
        high.sort_unstable_by_key(|&l| (cents[l as usize] as u64, l));
    }
    if other_neg.len() > 1 {
        other_neg.sort_unstable_by_key(|&l| (cents[l as usize] as u64, l));
    }

    let mut out = Vec::with_capacity(cents.len());
    out.extend(sorted_normal.iter().map(|&(_, l)| l));
    out.extend_from_slice(&high);
    out.extend_from_slice(&other_neg);
    out.extend_from_slice(&unpriced);
    out
}

/// Fills the sections worked out from the listings: their text and prices in order, which
/// ones a printing has, which ones and which printings a shop has, and which ones have each
/// finish and language.
pub fn index_lines(stock: &mut StockSections, printings: usize) -> Result<()> {
    let lines = stock.stock_printing.len();
    let (words, line_words) = (printings.div_ceil(64), lines.div_ceil(64));
    let shops = stock.shop_id.len();
    stock.priced_bits.clear();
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
    let by_price = sort_by_price(&stock.stock_price_cents);
    let mut price_rank = vec![0; lines];
    for (rank, &l) in by_price.iter().enumerate() {
        price_rank[l as usize] = rank as u32;
    }
    stock.stock_price_rank = price_rank;
    stock.stock_text = by_price
        .iter()
        .map(|&l| {
            rows::line_text(
                stock.stock_shop[l as usize],
                stock.stock_price_cents[l as usize],
            )
        })
        .collect();
    stock.stock_line_start = line_start;
    stock.stock_with_lines = with_lines;
    stock.stock_shop_bits = shop_bits;
    stock.stock_shop_printings = shop_printings;

    let has_price = |&l: &u32| stock.stock_price_cents[l as usize] >= 0;
    stock.priced_lines = by_price.iter().copied().take_while(has_price).collect();
    stock.priced_bits.reserve(PRICE_STEPS * line_words);
    let mut cheapest = vec![0; line_words];
    let mut from = 0;
    for step in 1..=PRICE_STEPS {
        let to = step * stock.priced_lines.len() / PRICE_STEPS;
        for &l in &stock.priced_lines[from..to] {
            set(&mut cheapest, l as usize);
        }
        stock.priced_bits.extend_from_slice(&cheapest);
        from = to;
    }

    let mut finishes = vec![Vec::new(); usize::from(FINISH_ETCHED) + 1];
    let mut langs = vec![Vec::new(); stock.stock_langs_off.len() - 1];
    for (l, (&finish, &lang)) in stock.stock_finish.iter().zip(&stock.stock_lang).enumerate() {
        finishes[usize::from(finish)].push(l as u32);
        langs[lang as usize].push(l as u32);
    }
    let mut terms = Builder::new(lines);
    terms.start(LineIndex::Finishes as usize);
    finishes.iter().for_each(|rows| terms.add(rows));
    terms.start(LineIndex::Langs as usize);
    langs.iter().for_each(|rows| terms.add(rows));
    (
        stock.line_terms_first,
        stock.line_terms_place,
        stock.line_terms_bits,
        stock.line_terms_off,
        stock.line_terms_items,
    ) = terms.finish()?;
    Ok(())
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
mod exhaustive;

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::query::eval::eval_pair_op;
    use crate::query::ops::Op;
    use crate::query::{Clock, Q, bits, ones, ones_below};
    use crate::testing::{blank_sections, open};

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

    #[test]
    fn finds_lines_by_price_finish_language_and_shop() {
        let (card, mut stock) = blank_sections(60);
        stock.shop_id = vec![10, 20, 30];
        stock.fill_empty(
            |name| name.starts_with("shop.") && !name.contains(".bytes"),
            3,
        );
        (stock.shop_slug_off, stock.shop_name_off) = (vec![0; 4], vec![0; 4]);
        let langs = ["de", "en", "ja"];
        (stock.stock_langs_off, stock.stock_langs_bytes) = pool(langs);
        let prices = [-1, 0, 25, 99, 100, 101];
        for l in 0..1350 {
            stock.stock_printing.push(l as u32 / 23);
            stock.stock_shop.push(l as u32 % 3);
            stock.stock_finish.push([0, 1, 1, 2, 4][l % 5]);
            stock
                .stock_lang
                .push([1, 1, 1, 1, 2][l % 5] * u32::from(l > 20));
            let price = prices.get(l % 15).copied();
            stock
                .stock_price_cents
                .push(price.unwrap_or(l as i64 * 37 % 5000));
        }
        let (_dir, loaded) = open(card, stock);
        let (card, s) = (loaded.card_view(), loaded.stock());
        let clock = Clock::new(Duration::from_secs(60));
        let mut q = Q::new(&loaded, &card, &s, &json!({ "today": 0 }), clock).unwrap();
        let every = ones_below(1350);
        let mut check = |op: Value, holds: &dyn Fn(usize) -> bool| {
            let read = Op::read(&q, &op).unwrap();
            for matching in [true, false] {
                let found = eval_pair_op(&mut q, &read, &every, matching).unwrap();
                let found: Vec<usize> = ones(&bits::both(&found, &every)).collect();
                let want = (0..1350).filter(|&l| holds(l) == matching);
                assert_eq!(found, want.collect::<Vec<_>>(), "{op} {matching}");
            }
        };

        // Each price in cents, with a half for one a double or a cent can't hold.
        for (dollars, cents) in [
            ("-Infinity", f64::NEG_INFINITY),
            ("-1", -100.0),
            ("0", 0.0),
            ("0.25", 25.0),
            ("0.995", 99.5),
            ("1", 100.0),
            ("1.00000000000000001", 100.5),
            ("50", 5000.0),
            ("Infinity", f64::INFINITY),
            ("NaN", f64::NAN),
        ] {
            let holds = |cmp: &str, price: f64| match cmp {
                "<" => price < cents,
                "<=" => price <= cents,
                ">" => price > cents,
                ">=" => price >= cents,
                "=" => price == cents,
                _ => price != cents && !cents.is_nan(),
            };
            for cmp in ["<", "<=", ">", ">=", "=", "!="] {
                let op = json!({ "op": "pShopPrice", "cmp": cmp, "n": dollars });
                check(op, &|l| {
                    s.stock_price_cents[l] >= 0 && holds(cmp, s.stock_price_cents[l] as f64)
                });
            }
        }
        for bit in [0, FINISH_NONFOIL, FINISH_FOIL, FINISH_ETCHED, 8] {
            check(json!({ "op": "pFinish", "bit": bit }), &|l| {
                s.stock_finish[l] == bit
            });
        }
        check(json!({ "op": "pLang" }), &|_| true);
        for code in ["de", "en", "ja", "fr"] {
            check(json!({ "op": "pLang", "code": code }), &|l| {
                langs[s.stock_lang[l] as usize] == code
            });
        }
        for shops in [&[][..], &[0], &[1], &[0, 2], &[0, 1, 2]] {
            check(json!({ "op": "pShop", "shops": shops }), &|l| {
                shops.contains(&s.stock_shop[l])
            });
        }
    }

    #[test]
    fn radix_price_sort_matches_reference_across_boundaries() {
        let edges = [
            -1i64,
            -2,
            i64::MIN,
            0,
            1,
            2047,
            2048,
            2049,
            (1 << 22) - 1,
            1 << 22,
            (1 << 22) + 1,
            i64::from(u32::MAX) - 1,
            i64::from(u32::MAX),
            i64::from(u32::MAX) + 1,
            i64::MAX - 1,
            i64::MAX,
        ];
        // Test every bucket regime directly with radix sort.
        for case in [
            vec![],
            vec![0],
            vec![-1, 0, -1, 0],
            vec![500, 10, 500, 0, 2047, 10],
            vec![5000, 10, (1 << 22) - 1, 2048, 0, -1],
            edges.iter().copied().rev().chain(edges).collect(),
        ] {
            let mut want: Vec<u32> = (0..case.len() as u32).collect();
            want.sort_unstable_by_key(|&l| (case[l as usize] as u64, l));
            assert_eq!(sort_by_price_radix(&case), want);
            assert_eq!(sort_by_price(&case), want);
        }
        // Test >= 1024 elements exercising the dispatch threshold.
        let mut seed = 42u64;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        let mut big = Vec::with_capacity(2500);
        for k in 0..2500 {
            let v = match k % 8 {
                0 => -1,
                1 => edges[k % edges.len()],
                2 => (next() % 2048) as i64,
                3 => (next() % (1 << 22)) as i64,
                4 => (next() % u64::from(u32::MAX)) as i64,
                5 => 0,
                6 => 250,
                _ => next() as i64,
            };
            big.push(v);
        }
        let mut want: Vec<u32> = (0..big.len() as u32).collect();
        want.sort_unstable_by_key(|&l| (big[l as usize] as u64, l));
        assert_eq!(sort_by_price(&big), want);
    }
}
