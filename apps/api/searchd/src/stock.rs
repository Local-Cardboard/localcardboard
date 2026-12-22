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

/// Cumulative prefix checkpoints for `idx.line.price_prefix`.
const PRICE_CHECKPOINTS: usize = 32;
/// Stock languages appearing on at least this many lines get a full line bitset.
const LINE_LANG_DENSE_MIN: usize = 1000;

/// Fills the sections worked out from the lines: their text, which lines a printing has,
/// which printings and lines a shop has, and the stock-line leaf indexes (price, finish,
/// language).
pub fn index_lines(stock: &mut StockSections, printings: usize) {
    let lines = stock.stock_printing.len();
    let (words, line_words) = (printings.div_ceil(64), lines.div_ceil(64));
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
    let mut by_price: Vec<usize> = (0..lines).collect();
    // -1, for no price, is the highest number unsigned.
    by_price.sort_unstable_by_key(|&l| (stock.stock_price_cents[l] as u64, l));
    let mut price_rank = vec![0; lines];
    for (rank, &l) in by_price.iter().enumerate() {
        price_rank[l] = rank as u32;
    }
    stock.stock_price_rank = price_rank;
    stock.stock_text = by_price
        .iter()
        .map(|&l| rows::line_text(stock.stock_shop[l], stock.stock_price_cents[l]))
        .collect();
    stock.stock_line_start = line_start;
    stock.stock_with_lines = with_lines;
    stock.stock_shop_bits = shop_bits;
    stock.stock_shop_printings = shop_printings;

    // Price index: all priced lines (`cents >= 0`) sorted by `(cents, line)` plus
    // cumulative prefix line bitsets at evenly spaced checkpoints.
    if stock.stock_price_cents.len() == lines && lines > 0 {
        let priced: Vec<(i64, u32)> = by_price
            .iter()
            .map(|&l| (stock.stock_price_cents[l], l as u32))
            .take_while(|&(cents, _)| cents >= 0)
            .collect();
        stock.idx_line_price_cents = priced.iter().map(|x| x.0).collect();
        stock.idx_line_price_lines = priced.iter().map(|x| x.1).collect();
        if priced.is_empty() {
            stock.idx_line_price_cp = Vec::new();
            stock.idx_line_price_prefix = Vec::new();
        } else {
            let k_cp = PRICE_CHECKPOINTS.min(priced.len());
            let mut cp = Vec::with_capacity(k_cp);
            let mut prefix = vec![0u64; k_cp * line_words];
            let mut running = vec![0u64; line_words];
            let mut prev = 0usize;
            for c in 1..=k_cp {
                let end = (c * priced.len()) / k_cp;
                for &(_, line) in &priced[prev..end] {
                    set(&mut running, line as usize);
                }
                prefix[(c - 1) * line_words..c * line_words].copy_from_slice(&running);
                cp.push(end as u32);
                prev = end;
            }
            stock.idx_line_price_cp = cp;
            stock.idx_line_price_prefix = prefix;
        }
    } else {
        stock.idx_line_price_cents = Vec::new();
        stock.idx_line_price_lines = Vec::new();
        stock.idx_line_price_cp = Vec::new();
        stock.idx_line_price_prefix = Vec::new();
    }

    // Finish index: 3 line bitsets for `[nonfoil, foil, etched]`.
    if stock.stock_finish.len() == lines && lines > 0 {
        let mut finish = vec![0u64; 3 * line_words];
        for (l, &f) in stock.stock_finish.iter().enumerate() {
            let row = match f {
                FINISH_NONFOIL => 0,
                FINISH_FOIL => 1,
                FINISH_ETCHED => 2,
                _ => continue,
            };
            set(&mut finish[row * line_words..], l);
        }
        stock.idx_line_finish = finish;
    } else {
        stock.idx_line_finish = Vec::new();
    }

    // Language index: hybrid dense bitset / sparse line list per stock language.
    let langs = stock.stock_langs_off.len().saturating_sub(1);
    if stock.stock_lang.len() == lines && langs > 0 {
        let mut by_lang: Vec<Vec<u32>> = vec![Vec::new(); langs];
        for (l, &lang) in stock.stock_lang.iter().enumerate() {
            if (lang as usize) < langs {
                by_lang[lang as usize].push(l as u32);
            }
        }
        let mut dense_slot = Vec::with_capacity(langs);
        let mut lang_bits = Vec::new();
        let mut post_off = vec![0u32];
        let mut post_items = Vec::new();
        let mut dense_count = 0i32;
        let mut sparse_count = 0i32;
        for list in by_lang {
            if list.len() >= LINE_LANG_DENSE_MIN && line_words > 0 {
                dense_slot.push(dense_count);
                dense_count += 1;
                let base = lang_bits.len();
                lang_bits.resize(base + line_words, 0);
                for &l in &list {
                    set(&mut lang_bits[base..], l as usize);
                }
            } else {
                dense_slot.push(!sparse_count);
                sparse_count += 1;
                post_items.extend_from_slice(&list);
                post_off.push(post_items.len() as u32);
            }
        }
        stock.idx_line_lang_dense = dense_slot;
        stock.idx_line_lang_bits = lang_bits;
        stock.idx_line_lang_post_off = post_off;
        stock.idx_line_lang_post_items = post_items;
    } else {
        stock.idx_line_lang_dense = Vec::new();
        stock.idx_line_lang_bits = Vec::new();
        stock.idx_line_lang_post_off = vec![0];
        stock.idx_line_lang_post_items = Vec::new();
    }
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

    #[test]
    fn stock_line_indexes_match_scan() {
        use std::time::Duration;

        use crate::builder::index;
        use crate::format::{self, Counts, Generation};
        use crate::layout::META_JSON;
        use crate::loaded::LoadedSnapshot;
        use crate::query::eval::{eval_pair_op, eval_pair_op_scan};
        use crate::query::ops::Op;
        use crate::query::{Clock, Q, ones_below};
        use crate::testing::{TempDir, empty_sections};

        let dir = TempDir::new();
        let path = dir.join("stock_idx.bin");
        let (mut c, _) = empty_sections();
        let n = 60usize;
        let words = n.div_ceil(64);
        c.p_sid = (0..n)
            .map(|i| {
                let mut id = [0u8; 16];
                id[12..16].copy_from_slice(&(i as u32).to_be_bytes());
                id
            })
            .collect();
        c.p_card = vec![0; n];
        c.p_oracle_null = vec![0; n];
        c.p_name = vec![-1; n];
        c.row_off = vec![0; n + 1];
        c.image_off = vec![0; n + 1];
        c.p_name_rank = vec![0; n];
        c.p_set_code = vec![-1; n];
        c.p_own_set = vec![-1; n];
        c.p_collector_number = vec![-1; n];
        c.p_collector_value = vec![0.0; n];
        c.p_setnum_rank = vec![0; n];
        c.p_released = vec![0; n];
        c.p_spoiled = vec![0; n];
        c.p_year = vec![0; n];
        c.p_lang = vec![-1; n];
        c.p_promo = vec![0; n];
        c.p_rarity = vec![-1; n];
        c.p_edhrec = vec![-1; n];
        c.p_penny = vec![-1; n];
        c.p_rarity_place = vec![-1; n];
        c.p_artist_rank = vec![-1; n];
        c.p_is_default = vec![1; n];
        c.p_ub = vec![0; n];
        c.p_price = vec![-1; n];
        c.p_price_nonfoil = vec![-1; n];
        c.p_price_foil = vec![-1; n];
        c.p_price_etched = vec![-1; n];
        c.p_mv1 = vec![f64::NAN; n];
        c.p_power = vec![f64::NAN; n];
        c.p_toughness = vec![f64::NAN; n];
        c.p_colour_place = vec![-1; n];
        c.p_art_key = vec![-1; n];
        c.p_type_line = vec![-1; n];
        c.p_f_oracle = vec![-1; n];
        c.p_f_full = vec![-1; n];
        c.p_f_tilde = vec![-1; n];
        c.p_f_tilde_full = vec![-1; n];
        c.p_f_flavor = vec![-1; n];
        c.p_front_flavor = vec![-1; n];
        c.p_layout = vec![-1; n];
        c.p_folded_keywords = vec![-1; n];
        c.p_folded_artist = vec![-1; n];
        c.p_artist_count = vec![-1; n];
        c.p_watermarks = vec![-1; n];
        c.p_border = vec![-1; n];
        c.p_face_colors = vec![-1; n];
        c.p_color_identity = vec![-1; n];
        c.p_produced_mana = vec![-1; n];
        c.p_f_mv = vec![-1; n];
        c.p_f_pow = vec![-1; n];
        c.p_f_tou = vec![-1; n];
        c.p_f_loy = vec![-1; n];
        c.p_f_cost = vec![-1; n];
        c.p_f_perm_cost = vec![-1; n];
        c.p_games = vec![-1; n];
        c.p_exact_names = vec![-1; n];
        c.p_flavor_present = vec![0; n];
        c.p_flavor_folded = vec![-1; n];
        c.p_name_matched = vec![-1; n];
        c.p_flavor_whole_matched = vec![-1; n];
        c.p_name_phrase = vec![-1; n];
        c.p_flavor_front_phrase = vec![-1; n];
        c.p_folded_name = vec![-1; n];
        c.p_illus_off = vec![0; n + 1];
        c.bits_shown = ones_below(n);
        c.bits_extra = vec![0; words];
        c.bits_also_a = vec![0; words];
        c.rank_tail = (0..n as u32).collect();
        c.rank_oldest = vec![0; n];
        c.rank_newest = vec![0; n];
        c.rank_promo = vec![0; n];
        c.rank_atypical = vec![0; n];
        c.card_key = vec![[1; 16]];
        c.card_rank = vec![0];
        c.card_prints = vec![n as i32];
        c.card_paper_prints = vec![n as i32];
        c.card_sets = vec![1];
        c.card_paper_sets = vec![1];
        c.card_illustrations = vec![1];
        index::fill(&mut c).unwrap();

        let shops = vec![
            Shop {
                id: 10,
                slug: "alpha".into(),
                name: "Alpha".into(),
                lat: 36.1,
                lng: -95.9,
                listed: true,
                arrived: true,
            },
            Shop {
                id: 20,
                slug: "beta".into(),
                name: "Beta".into(),
                lat: 36.2,
                lng: -96.0,
                listed: true,
                arrived: true,
            },
            Shop {
                id: 30,
                slug: "gamma".into(),
                name: "Gamma".into(),
                lat: 36.3,
                lng: -96.1,
                listed: true,
                arrived: true,
            },
        ];
        // Build 1,350 lines: exercises dense lang (`en` >= 1000), sparse langs (`ja`, `de`),
        // all finishes + unknown finish `0`, unpriced `-1`, and 64 price checkpoints.
        let mut lines = Vec::new();
        for k in 0..1350usize {
            let price_cents = match k % 15 {
                0 => -1,
                1 => 0,
                2 => 25,
                3 => 99,
                4 => 100,
                5 => 101,
                _ => ((k * 37) % 5000) as i64,
            };
            let finish = match k % 10 {
                0 => 0,
                1 | 2 => FINISH_FOIL,
                3 => FINISH_ETCHED,
                _ => FINISH_NONFOIL,
            };
            let lang = if k < 1200 {
                "en"
            } else if k < 1300 {
                "ja"
            } else {
                "de"
            };
            lines.push(StockLine {
                printing: (k % n) as u32,
                shop: (k % 3) as u32,
                finish,
                lang: lang.into(),
                price_cents,
            });
        }
        lines.sort_unstable();
        let stock_sec = sections(&shops, &lines, n);
        let generation = Generation::named(103);
        let counts = Counts {
            printings: n as u64,
            words: words as u64,
            cards: 1,
            shops: shops.len() as u64,
            lines: lines.len() as u64,
            ..Counts::default()
        };
        format::write_atomically(&path, |w| {
            c.write(w)?;
            w.end_card_part()?;
            stock_sec.write(w)?;
            let meta = serde_json::to_vec(&json!({
                "generation": generation,
                "hiddenTags": [],
                "closedKeys": [],
                "shops": shops_json(&shops),
            }))?;
            w.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
            Ok((generation, counts))
        })
        .unwrap();

        let loaded = LoadedSnapshot::open(&path).unwrap();
        let card = loaded.card_view().unwrap();
        let stock = loaded.stock().unwrap();
        let req = json!({ "today": 20_000 });
        let mut q = Q::new(
            &loaded,
            &card,
            &stock,
            &req,
            Clock::new(Duration::from_secs(10)),
        )
        .unwrap();
        let ldom = ones_below(lines.len());

        for cmp in ["<", "<=", ">", ">=", "=", "!="] {
            for val in [
                "-Infinity",
                "-1",
                "0",
                "0.25",
                "0.99",
                "0.995",
                "1",
                "1.00000000000000001",
                "1.01",
                "50",
                "9999",
                "Infinity",
                "NaN",
            ] {
                let op =
                    Op::read(&q, &json!({ "op": "pShopPrice", "cmp": cmp, "n": val })).unwrap();
                for want in [true, false] {
                    let got = eval_pair_op(&mut q, &op, &ldom, want).unwrap();
                    let expect = eval_pair_op_scan(&mut q, &op, &ldom, want).unwrap();
                    let masked: Vec<u64> = got.iter().zip(&ldom).map(|(a, b)| a & b).collect();
                    assert_eq!(masked, expect, "pShopPrice {cmp} {val} want={want}");
                }
            }
        }
        for bit in [0u8, FINISH_NONFOIL, FINISH_FOIL, FINISH_ETCHED, 8] {
            let op = Op::read(&q, &json!({ "op": "pFinish", "bit": bit })).unwrap();
            for want in [true, false] {
                let got = eval_pair_op(&mut q, &op, &ldom, want).unwrap();
                let expect = eval_pair_op_scan(&mut q, &op, &ldom, want).unwrap();
                let masked: Vec<u64> = got.iter().zip(&ldom).map(|(a, b)| a & b).collect();
                assert_eq!(masked, expect, "pFinish {bit} want={want}");
            }
        }
        for code in [None, Some("en"), Some("ja"), Some("de"), Some("fr")] {
            let j = match code {
                None => json!({ "op": "pLang" }),
                Some(c) => json!({ "op": "pLang", "code": c }),
            };
            let op = Op::read(&q, &j).unwrap();
            for want in [true, false] {
                let got = eval_pair_op(&mut q, &op, &ldom, want).unwrap();
                let expect = eval_pair_op_scan(&mut q, &op, &ldom, want).unwrap();
                let masked: Vec<u64> = got.iter().zip(&ldom).map(|(a, b)| a & b).collect();
                assert_eq!(masked, expect, "pLang {code:?} want={want}");
            }
        }
        for picked in [vec![], vec![0], vec![1], vec![0, 2], vec![0, 1, 2]] {
            let op = Op::read(&q, &json!({ "op": "pShop", "shops": picked })).unwrap();
            for want in [true, false] {
                let got = eval_pair_op(&mut q, &op, &ldom, want).unwrap();
                let expect = eval_pair_op_scan(&mut q, &op, &ldom, want).unwrap();
                let masked: Vec<u64> = got.iter().zip(&ldom).map(|(a, b)| a & b).collect();
                assert_eq!(masked, expect, "pShop {picked:?} want={want}");
            }
        }
    }
}
