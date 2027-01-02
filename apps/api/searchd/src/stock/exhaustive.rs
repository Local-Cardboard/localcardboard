//! What a build and a stock update write about listings, for every small stock there can be
//! and every length a price's text can have.

use super::*;
use crate::laws::full;
use crate::query::rows::{Row, TOO_LONG, line_text, write};
use crate::query::{get, ones};
use crate::testing::empty_sections;

const PRINTINGS: usize = 3;
const LANGS: [&str; 2] = ["ja", "en"];
const PRICES: [i64; 4] = [5, -1, i64::MAX, 0];

fn shops(count: i32) -> Vec<Shop> {
    let shop = |id: i32| Shop {
        id,
        slug: format!("shop-{id}"),
        name: String::new(),
        lat: 0.0,
        lng: 0.0,
        listed: true,
        arrived: true,
    };
    (0..count).map(shop).collect()
}

/// A listing's printing, shop, finish, language and price.
type Listing = (u32, u32, u8, &'static str, i64);

/// Every listing over 3 printings, 2 shops, 2 finishes, 2 languages and 4 prices.
fn every_listing() -> Vec<Listing> {
    let mut listings = Vec::new();
    for printing in 0..PRINTINGS as u32 {
        for shop in 0..2 {
            for finish in [FINISH_NONFOIL, FINISH_FOIL] {
                for lang in LANGS {
                    listings.extend(PRICES.map(|price| (printing, shop, finish, lang, price)));
                }
            }
        }
    }
    listings
}

fn check(lines: &[Listing], place: &[u32]) {
    let line = |&(printing, shop, finish, lang, price_cents): &Listing| StockLine {
        printing,
        shop,
        finish,
        lang: lang.into(),
        price_cents,
    };
    let stock = Lines {
        shops: shops(2),
        lines: lines.iter().map(line).collect(),
    };
    let s = stock.placed(place).unwrap().sections;
    // The same listings, each at its printing's place, in order of all five.
    let mut want: Vec<Listing> = (lines.iter())
        .map(|&(p, shop, finish, lang, price)| (place[p as usize], shop, finish, lang, price))
        .collect();
    want.sort_unstable();
    let lang = |l: usize| {
        let id = s.stock_lang[l] as usize;
        let run = s.stock_langs_off[id] as usize..s.stock_langs_off[id + 1] as usize;
        std::str::from_utf8(&s.stock_langs_bytes[run]).unwrap()
    };
    let wrote: Vec<_> = (0..lines.len())
        .map(|l| {
            (
                s.stock_printing[l],
                s.stock_shop[l],
                s.stock_finish[l],
                lang(l),
                s.stock_price_cents[l],
            )
        })
        .collect();
    assert_eq!(wrote, want, "{lines:?}");
    // Each printing's run holds its lines and no others.
    for p in 0..PRINTINGS {
        let run = s.stock_line_start[p] as usize..s.stock_line_start[p + 1] as usize;
        let has = |l: &usize| s.stock_printing[*l] as usize == p;
        assert_eq!(
            run.clone().collect::<Vec<_>>(),
            (0..lines.len()).filter(has).collect::<Vec<_>>()
        );
        assert_eq!(get(&s.stock_with_lines, p), !run.is_empty());
        for shop in 0..2 {
            let words = PRINTINGS.div_ceil(64);
            let sold = run.clone().any(|l| s.stock_shop[l] == shop as u32);
            assert_eq!(get(&s.stock_shop_printings[shop * words..], p), sold);
        }
    }
    // Lines with a price come first, from the lowest up, and only they have a priced rank.
    let mut by_rank = vec![usize::MAX; lines.len()];
    for (l, &rank) in s.stock_price_rank.iter().enumerate() {
        by_rank[rank as usize] = l;
    }
    let mut want: Vec<usize> = (0..lines.len()).collect();
    want.sort_by_key(|&l| (s.stock_price_cents[l] < 0, s.stock_price_cents[l], l));
    assert_eq!(by_rank, want, "{lines:?}");
    for (rank, &l) in by_rank.iter().enumerate() {
        assert_eq!(rank < s.priced_lines.len(), s.stock_price_cents[l] >= 0);
        if let Some(&priced) = s.priced_lines.get(rank) {
            assert_eq!(priced as usize, l);
        } else {
            assert!(s.stock_text[rank][15] < TOO_LONG);
        }
    }
    let last = &s.priced_bits[s.priced_bits.len() - lines.len().div_ceil(64)..];
    assert_eq!(ones(last).count(), s.priced_lines.len());
}

/// All stocks of up to 2 listings (3 with `LCB_PROOFS=full`), at 2 orders of the printings.
#[test]
fn every_small_stock_keeps_each_line_with_its_printing_and_price() {
    let every = every_listing();
    let most = if full() { 3 } else { 2 };
    let mut stocks: Vec<Vec<usize>> = vec![Vec::new()];
    let mut checked = 0;
    while let Some(stock) = stocks.pop() {
        let lines: Vec<Listing> = stock.iter().map(|&k| every[k]).collect();
        check(&lines, &[0, 1, 2]);
        check(&lines, &[2, 0, 1]);
        checked += 1;
        if stock.len() < most {
            for k in stock.last().copied().unwrap_or(0)..every.len() {
                stocks.push(stock.iter().copied().chain([k]).collect());
            }
        }
    }
    // Multisets of 96 listings.
    assert_eq!(checked, if full() { 156_849 } else { 4_753 });
}

/// A text's length depends on how many digits its numbers have, so the least and most of
/// each length stand for every shop and price. A row's room holds none of them, each one
/// alone and 500 times, and a pair of every two lengths.
#[test]
fn every_length_of_price_fits_its_room() {
    let edges = |most: u64, digits: u32| {
        (0..digits)
            .flat_map(move |d| [10u64.pow(d), 10u64.pow(d + 1).saturating_sub(1).min(most)])
            .chain([0])
    };
    let mut listings = Vec::new();
    for shop in edges(u64::from(u32::MAX), 10) {
        let cents = edges(i64::MAX as u64, 19).map(|cents| cents as i64);
        listings.extend(cents.chain([-1]).map(|cents| (shop as u32, cents)));
    }
    assert_eq!(listings.len(), 21 * 40);
    let want = |(shop, cents): (u32, i64)| match cents {
        -1 => format!(",{shop},null"),
        _ => format!(",{shop},\"{}.{:02}\"", cents / 100, cents % 100),
    };
    let (mut card, mut stock) = empty_sections();
    // Unpriced listings last, as index_lines puts them. One at a shop past 999,999,999
    // would have no text, and no snapshot has that many shops.
    listings.sort_by_key(|&(_, cents)| cents < 0);
    listings.retain(|&(shop, cents)| cents >= 0 || shop < 1_000_000_000);
    let priced = listings.iter().filter(|&&(_, cents)| cents >= 0).count();
    stock.stock_shop = listings.iter().map(|l| l.0).collect();
    stock.stock_price_cents = listings.iter().map(|l| l.1).collect();
    stock.stock_text = listings.iter().map(|l| line_text(l.0, l.1)).collect();
    stock.priced_lines = (0..priced as u32).collect();
    for (listing, text) in listings.iter().zip(&stock.stock_text) {
        assert!(want(*listing).len() <= 34);
        assert_eq!(text[15] < TOO_LONG, want(*listing).len() < 16);
        assert!(listing.1 >= 0 || text[15] < TOO_LONG);
    }
    (card.row_off, card.row_json) = (vec![0, 1], b"[".to_vec());
    card.image_code = vec![crate::layout::IMAGE_TAG_EXTRA << crate::layout::IMAGE_TAG_SHIFT];
    (card.image_off, card.image_json) = (vec![0, 1], b"i".to_vec());
    let (c, s) = (&card.view(), &stock.view());
    let writes = |prices: &[u32]| {
        let rows = [Row {
            printing: 0,
            prices_end: prices.len() as u32,
        }];
        let mut out = Vec::new();
        write(&mut out, c, s, &[1], &rows, prices, b"|");
        let texts: String = prices.iter().map(|&l| want(listings[l as usize])).collect();
        assert_eq!(String::from_utf8(out).unwrap(), format!("[1{texts}]|i"));
    };
    writes(&[]);
    let mut lengths = std::collections::HashSet::new();
    let mut one_of_each = Vec::new();
    for (l, &listing) in listings.iter().enumerate() {
        writes(&[l as u32]);
        writes(&[l as u32; 500]);
        if lengths.insert(want(listing).len()) {
            one_of_each.push(l as u32);
        }
    }
    for &a in &one_of_each {
        one_of_each.iter().for_each(|&b| writes(&[a, b]));
    }
}
