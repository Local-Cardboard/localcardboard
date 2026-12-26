//! A stock-only reload keeps the card part and everything worked out from it, and answers
//! every search that reads stock, shops or shop prices as a daemon started on the new file.

use std::path::Path;
use std::time::Duration;

use serde_json::{Value, json};

use super::*;
use crate::format::Generation;
use crate::layout::{CardSections, StockSections};
use crate::query::eval::marked;
use crate::query::ops::STR_FOLDED_ARTIST;
use crate::query::search;
use crate::query::sort::Order;
use crate::query::{Clock, Q, ones_below};
use crate::testing::{TempDir, blank_sections, empty_sections, write, write_restocked};

const CARDS: usize = 300;
const TODAY: i32 = 18_005;

/// Every order with a place in `CardPart::sort_orders`.
const STATIC: [(&str, Order); STATIC_ORDERS] = [
    ("cmc", Order::Cmc),
    ("released", Order::Released),
    ("power", Order::Power),
    ("toughness", Order::Toughness),
    ("edhrec", Order::Edhrec),
    ("rarity", Order::Rarity),
    ("set", Order::Set),
    ("artist", Order::Artist),
    ("penny", Order::Penny),
    ("spoiled", Order::Spoiled),
    ("color", Order::Color),
    ("usd", Order::Usd),
];

fn next(seed: &mut u64) -> usize {
    *seed ^= *seed << 13;
    *seed ^= *seed >> 7;
    *seed ^= *seed << 17;
    (*seed >> 11) as usize
}

/// A card part of `CARDS` cards with one to four printings each, some sharing their art.
/// `usd` is the price of the first printing, so two values give two card parts.
fn cards(usd: i64) -> CardSections {
    let mut seed = 0x5eed_c0de_u64;
    let counts: Vec<usize> = (0..CARDS).map(|_| 1 + next(&mut seed) % 4).collect();
    let n: usize = counts.iter().sum();
    let mut card = blank_sections(n).0;
    card.card_key = (0..CARDS as u128).map(u128::to_be_bytes).collect();
    card.card_rank = (0..CARDS as u32).collect();
    for col in [
        &mut card.card_prints,
        &mut card.card_paper_prints,
        &mut card.card_sets,
        &mut card.card_paper_sets,
        &mut card.card_illustrations,
    ] {
        *col = vec![0; CARDS];
    }
    let mut i = 0;
    for (k, &count) in counts.iter().enumerate() {
        for _ in 0..count {
            card.p_card[i] = k as u32;
            card.p_name_rank[i] = k as u32;
            card.rank_tail[i] = i as u32;
            card.rank_oldest[i] = (next(&mut seed) % n) as u32;
            card.rank_newest[i] = (next(&mut seed) % n) as u32;
            card.rank_promo[i] = (next(&mut seed) % n) as u32;
            card.rank_atypical[i] = (next(&mut seed) % n) as u32;
            card.p_setnum_rank[i] = i as u32;
            card.p_released[i] = 18_000 + (next(&mut seed) % 8) as i32;
            card.p_spoiled[i] = 18_000 + (next(&mut seed) % 6) as i32;
            card.p_rarity_place[i] = (next(&mut seed) % 6) as i32;
            card.p_colour_place[i] = (next(&mut seed) % 16) as i32;
            card.p_artist_rank[i] = (next(&mut seed) % 10) as i32;
            card.p_edhrec[i] = (next(&mut seed) % 12) as i32;
            card.p_penny[i] = (next(&mut seed) % 12) as i32;
            card.p_price[i] = (next(&mut seed) % 10) as i64 * 50;
            card.p_mv1[i] = (next(&mut seed) % 9) as f64;
            card.p_power[i] = (next(&mut seed) % 7) as f64;
            card.p_toughness[i] = (next(&mut seed) % 7) as f64;
            // A third have an art of their own. The rest share one with printings of the
            // same card or of its neighbours.
            card.p_art_key[i] = match next(&mut seed) % 3 {
                0 => -1,
                _ => (k / 2 * 2 + next(&mut seed) % 3) as i32,
            };
            i += 1;
        }
    }
    card.p_price[0] = usd;
    card
}

struct Shop {
    lat: f64,
    lng: f64,
    listed: bool,
}

/// Stock for a card part of `printings` printings: `shops`, and up to three listings for
/// about one printing in `one_in`, at prices that depend on `seed`.
fn stock(printings: usize, shops: &[Shop], one_in: usize, mut seed: u64) -> StockSections {
    let mut stock = empty_sections().1;
    stock.shop_id = (1..=shops.len() as i32).collect();
    stock.shop_listed = shops.iter().map(|s| u8::from(s.listed)).collect();
    stock.shop_lat = shops.iter().map(|s| s.lat).collect();
    stock.shop_lng = shops.iter().map(|s| s.lng).collect();
    stock.shop_slug_rank = (0..shops.len() as u32).collect();
    stock.shop_slug_off = vec![0; shops.len() + 1];
    stock.shop_name_off = vec![0; shops.len() + 1];
    stock.stock_langs_off = vec![0, 2, 4];
    stock.stock_langs_bytes = b"enja".to_vec();
    for i in 0..printings {
        if !next(&mut seed).is_multiple_of(one_in) {
            continue;
        }
        for _ in 0..1 + next(&mut seed) % 3 {
            stock.stock_printing.push(i as u32);
            stock
                .stock_shop
                .push((next(&mut seed) % shops.len()) as u32);
            stock.stock_finish.push((next(&mut seed) % 3) as u8);
            stock.stock_lang.push((next(&mut seed) % 2) as u32);
            stock.stock_price_cents.push(match next(&mut seed) % 5 {
                0 => -1,
                _ => 25 + (next(&mut seed) % 40) as i64 * 25,
            });
        }
    }
    stock
}

const TULSA: (f64, f64) = (36.154, -95.9928);

fn first_stock(printings: usize) -> StockSections {
    let shop = |lat, lng, listed| Shop { lat, lng, listed };
    let shops = [
        shop(TULSA.0, TULSA.1, true),
        shop(36.06, -95.79, true),
        shop(35.4676, -97.5164, true),
    ];
    stock(printings, &shops, 3, 11)
}

/// Other listings at other prices, a shop more, the first shop moved out of Tulsa and the
/// second one no longer listed.
fn second_stock(printings: usize) -> StockSections {
    let shop = |lat, lng, listed| Shop { lat, lng, listed };
    let shops = [
        shop(40.7128, -74.006, true),
        shop(36.06, -95.79, false),
        shop(35.4676, -97.5164, true),
        shop(36.12, -95.94, true),
    ];
    stock(printings, &shops, 2, 97)
}

fn request(extra: Value) -> Value {
    let mut req = json!({
        "today": TODAY,
        "hidden": [],
        "leaves": [{ "p": { "op": "const", "v": 1 } }],
        "tree": { "l": 0, "n": false },
        "copy": false,
        "extrasAll": true,
        "unique": "cards",
        "order": "name",
        "desc": false,
        "unstocked": false,
        "page": 1,
        "pageSize": 40,
    });
    for (key, value) in extra.as_object().unwrap() {
        req[key] = value.clone();
    }
    req
}

/// Searches that read stock, shops, listings or shop prices: `order:shopprice`, shop
/// prices compared with a number and with a stat, the finish, language and shop words,
/// areas, the counts of what is in stock and the listings of each art.
fn stock_requests() -> Vec<Value> {
    let near = json!({ "lat": TULSA.0, "lng": TULSA.1, "miles": 25 });
    let wide = json!({ "lat": TULSA.0, "lng": TULSA.1, "miles": 150 });
    let copy = |q: Value| json!([{ "p": { "op": "const", "v": 1 }, "q": q }]);
    let mut requests = Vec::new();
    for unique in ["cards", "prints", "art"] {
        for unstocked in [false, true] {
            for area in [Value::Null, near.clone(), wide.clone()] {
                let base = json!({ "unique": unique, "unstocked": unstocked, "area": area });
                let with = |extra: Value| {
                    let mut req = request(base.clone());
                    for (key, value) in extra.as_object().unwrap() {
                        req[key] = value.clone();
                    }
                    req
                };
                requests.push(with(json!({})));
                requests.push(with(json!({ "page": 2, "pageSize": 7 })));
                for desc in [false, true] {
                    requests.push(with(json!({ "order": "shopprice", "desc": desc })));
                    requests.push(with(
                        json!({ "order": "shopprice", "desc": desc, "page": 3, "pageSize": 5 }),
                    ));
                    requests.push(with(json!({ "order": "usd", "desc": desc })));
                    requests.push(with(
                        json!({ "order": "released", "desc": desc, "pageSize": 3 }),
                    ));
                }
                for q in [
                    json!({ "op": "pShopPrice", "cmp": "<", "n": "3" }),
                    json!({ "op": "pShopPrice", "cmp": ">=", "n": "6.25" }),
                    json!({ "op": "pShopPrice", "cmp": "<", "stat": "mv" }),
                    json!({ "op": "pUsd", "cmp": ">", "n": "1" }),
                    json!({ "op": "pUsd", "cmp": "<=", "stat": "pow" }),
                    json!({ "op": "pFinish", "bit": 0 }),
                    json!({ "op": "pFinish", "bit": 1 }),
                    json!({ "op": "pFinish", "bit": 2 }),
                    json!({ "op": "pLang", "code": "ja" }),
                    json!({ "op": "pLang", "code": "en" }),
                    json!({ "op": "pShop", "shops": [0] }),
                    json!({ "op": "pShop", "shops": [1, 2] }),
                ] {
                    requests.push(with(json!({ "copy": true, "leaves": copy(q.clone()) })));
                    requests.push(with(json!({
                        "copy": true,
                        "leaves": copy(q),
                        "order": "shopprice",
                        "tree": { "l": 0, "n": true },
                    })));
                }
            }
        }
    }
    requests
}

/// Searches that make the caches a search fills from the card part: the marks of each
/// string and face column.
fn warming_requests() -> Vec<Value> {
    let any = json!({ "k": "re", "src": "(?in)x.y", "icase": true });
    let strings = [
        "name",
        "typeLine",
        "foldedKeywords",
        "foldedArtist",
        "border",
        "collectorNumber",
    ];
    let faces = [
        "fOracle",
        "fFull",
        "fTilde",
        "fTildeFull",
        "fFlavor",
        "watermarks",
        "games",
    ];
    let leaf = |op: &str, col: &str| {
        request(json!({
            "unstocked": true,
            "leaves": [{ "p": { "op": op, "col": col, "m": any } }],
        }))
    };
    (strings.iter().map(|col| leaf("strcol", col)))
        .chain(faces.iter().map(|col| leaf("faces", col)))
        .collect()
}

fn answer(loaded: &LoadedSnapshot, req: &Value) -> String {
    let (card, stock) = (loaded.card_view(), loaded.stock());
    let clock = Clock::new(Duration::from_secs(60));
    let mut q = Q::new(loaded, &card, &stock, req, clock).unwrap();
    let mut out = b"{".to_vec();
    search::search(&mut q, req, &mut out).unwrap_or_else(|stop| panic!("{stop:?} for {req}"));
    out.push(b'}');
    String::from_utf8(out).unwrap()
}

fn answers(loaded: &LoadedSnapshot, requests: &[Value]) -> Vec<String> {
    requests.iter().map(|req| answer(loaded, req)).collect()
}

/// Makes everything a `CardPart` works out lazily.
fn warm(loaded: &LoadedSnapshot) {
    let part = &loaded.card_part;
    let card = part.card_view();
    for (_, order) in STATIC {
        part.sort_orders[order.static_index().unwrap()]
            .get_or_init(|| SortedOrder::build(&card, order));
    }
    for (slot, col) in [
        card.card_prints,
        card.card_paper_prints,
        card.card_sets,
        card.card_paper_sets,
        card.card_illustrations,
    ]
    .into_iter()
    .enumerate()
    {
        part.card_num_col(slot, col);
    }
    part.first_flavors();
    part.flavor_index();
    part.name_regex_fallback();
    part.type_regex_fallback();
    part.keyword_index();
    part.set_code_index();
    part.cn_index();
    part.card_ranges();
    part.oracle_id_index();
    part.watermarks_index();
    part.games_index();
    part.rarity_index();
    part.own_set_index();
    part.artist_index();
    part.oracle_lowers_to_ascii();
    part.oracle_word_edge_special();
    part.name_exact_special();
    part.ntup_exact();
    part.text_ext.flavor(&card);
    part.text_ext.full_delta(&card);
    part.text_ext.tilde_oracle(&card);
    part.text_ext.tilde_full(&card);
    answers(loaded, &warming_requests());
    // A search reads the artists from `artist_index` unless few printings are left and
    // its pattern is held to the start of a line. Then it makes these marks, as here.
    let strings = card.str_off.len() - 1;
    part.str_marks[STR_FOLDED_ARTIST]
        .get_or_init(|| marked(card.p_folded_artist, &ones_below(loaded.printings), strings));
    for at in 0..STR_COLUMNS {
        let marks = part.str_marks[at].get().expect("a search made the marks");
        part.str_has_newline(at, marks);
    }
}

fn write_three(dir: &TempDir) -> [std::path::PathBuf; 3] {
    let [base, restocked, rebuilt] =
        ["base.bin", "restocked.bin", "rebuilt.bin"].map(|f| dir.join(f));
    let mut card = cards(100);
    let printings = card.p_sid.len();
    write(
        &base,
        &mut card,
        &mut first_stock(printings),
        &Generation::named(1),
    );
    write_restocked(
        &base,
        &restocked,
        &mut second_stock(printings),
        &Generation::named(2),
    );
    write(
        &rebuilt,
        &mut cards(150),
        &mut second_stock(printings),
        &Generation::named(3),
    );
    [base, restocked, rebuilt]
}

fn differing(a: &[String], b: &[String]) -> usize {
    a.iter().zip(b).filter(|(a, b)| a != b).count()
}

fn open(path: &Path) -> LoadedSnapshot {
    LoadedSnapshot::open(path).unwrap()
}

#[test]
fn a_stock_reload_keeps_every_card_cache_and_answers_from_the_new_stock() {
    let dir = TempDir::new();
    let [base, restocked, rebuilt] = write_three(&dir);
    let requests = stock_requests();
    let every: Vec<Value> = (requests.iter().cloned())
        .chain(warming_requests())
        .chain(STATIC.iter().flat_map(|(order, _)| {
            ["cards", "prints", "art"].map(|unique| {
                request(
                    json!({ "order": order, "unique": unique, "unstocked": true, "pageSize": 9 }),
                )
            })
        }))
        .collect();

    let before = open(&base);
    warm(&before);
    // The searches run before the reload too, so that anything they keep is kept by now.
    let old = answers(&before, &every);
    let warmed = before.card_part.lazy_caches();
    let cold: Vec<_> = warmed.iter().filter(|(_, at)| at.is_none()).collect();
    assert!(cold.is_empty(), "not made before the reload: {cold:?}");

    let after = LoadedSnapshot::reload(&restocked, &before).unwrap();
    assert!(after.shares_card_part_with(&before));
    assert_eq!(after.card_part.lazy_caches(), warmed);
    assert_eq!(after.generation(), &Generation::named(2));
    assert_ne!(after.file_id(), before.file_id());

    // Nothing the reloaded snapshot answers differs from a daemon started on the new file.
    let fresh = open(&restocked);
    assert!(!fresh.shares_card_part_with(&before));
    let (got, want) = (answers(&after, &every), answers(&fresh, &every));
    for ((req, got), want) in every.iter().zip(&got).zip(&want) {
        assert_eq!(got, want, "after a stock reload, for {req}");
    }
    assert_eq!(after.lines, fresh.lines);
    assert_eq!(after.hidden, fresh.hidden);
    assert_eq!(after.meta_json().unwrap(), fresh.meta_json().unwrap());
    assert_eq!(
        after.stock().stock_price_cents,
        fresh.stock().stock_price_cents
    );
    assert_eq!(after.stock().shop_lat, fresh.stock().shop_lat);
    assert_eq!(after.bytes(), fresh.bytes());

    // And the new stock does change what each of those searches answers, so an answer
    // from the stock before the reload would have shown above.
    let stale = requests.len() - differing(&old[..requests.len()], &got[..requests.len()]);
    assert_eq!(stale, 0, "searches the new stock leaves as they were");
    assert_ne!(after.lines, before.lines);

    // The snapshot before the reload still answers from its own stock.
    assert_eq!(answers(&before, &every), old);

    // A reload that changes the card part keeps nothing.
    let full = LoadedSnapshot::reload(&rebuilt, &after).unwrap();
    assert!(!full.shares_card_part_with(&after));
    let made: Vec<_> = (full.card_part.lazy_caches().into_iter())
        .filter(|(_, at)| at.is_some())
        .collect();
    assert!(made.is_empty(), "kept across a card reload: {made:?}");
    assert_eq!(full.card_view().p_price[0], 150);
    assert_eq!(answers(&full, &every), answers(&open(&rebuilt), &every));
    assert_eq!(after.card_view().p_price[0], 100);
}

#[test]
fn a_stock_reload_of_a_reloaded_snapshot_keeps_the_card_part_again() {
    let dir = TempDir::new();
    let [base, restocked, _] = write_three(&dir);
    let requests = stock_requests();
    let first = open(&base);
    warm(&first);
    let second = LoadedSnapshot::reload(&restocked, &first).unwrap();
    // Back to the first stock, from a snapshot whose stock is a mapped tail.
    let third = LoadedSnapshot::reload(&base, &second).unwrap();
    assert!(third.shares_card_part_with(&first));
    assert_eq!(third.file_id(), first.file_id());
    drop(second);
    assert_eq!(answers(&third, &requests), answers(&first, &requests));
    drop(first);
    assert_eq!(answers(&third, &requests), answers(&open(&base), &requests));
}
