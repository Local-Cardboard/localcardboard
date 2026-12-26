use std::borrow::Cow;
use std::collections::{BTreeMap, BinaryHeap};
use std::ops::Range;
use std::time::Duration;

use serde_json::Value;

use super::ops::Op;
use super::results::{
    Area, Found, Pick, Prefer, art_of, count_arts, lines_by_art, lines_of, lowest_by_art,
    one_of_each_art_with_map, ones_of,
};
use super::rows::{self, Page};
use super::similarity::{Sim, least_of, rows_with, trigram_set};
use super::sort::{Key, Order, Sort, by_name, by_name_desc, prints_by_name};
use super::tree::{Leaf, Node, leaf_matches, matches, matching_lines};
use super::{
    Memo, Q, Res, Stop, bits, fail, first_in, flag, get, need, need_arr, need_str, number, ones,
    ones_below, set,
};
use crate::json_out;

/// As long as Postgres gives a did-you-mean (SUGGESTION_TIME_LIMIT_MS in names.ts).
const DYM_TIME_LIMIT: Duration = Duration::from_secs(1);

macro_rules! put {
    ($out:expr, $($arg:tt)*) => {
        std::io::Write::write_fmt($out, format_args!($($arg)*)).unwrap()
    };
}

#[derive(Clone, Copy, PartialEq)]
enum Unique {
    Cards,
    Prints,
    Art,
}

fn lookup<T: Copy>(v: &str, names: &[(&str, T)], what: &str) -> Res<T> {
    names
        .iter()
        .find(|(name, _)| *name == v)
        .map(|&(_, t)| t)
        .ok_or_else(|| Stop::Fail(format!("unknown {what} {v}")))
}

pub fn search(q: &mut Q, req: &Value, out: &mut Vec<u8>) -> Res<()> {
    let (loaded, c, s) = (q.loaded, q.c, q.s);
    let leaves = need_arr(req, "leaves")?
        .iter()
        .map(|lv| {
            Ok(Leaf {
                p: Op::read(q, need(lv, "p")?)?,
                q: match lv.get("q") {
                    Some(o) if o.is_object() => Some(Op::read(q, o)?),
                    _ => None,
                },
            })
        })
        .collect::<Res<Vec<Leaf>>>()?;
    if leaves
        .iter()
        .any(|l| l.p.is_pair() || l.q.as_ref().is_some_and(|o| !o.is_pair()))
    {
        return fail("a leaf's op is on the wrong side");
    }
    let tree = Node::read(need(req, "tree")?, leaves.len())?;
    q.memo = vec![None; leaves.len()];
    let unique = lookup(
        need_str(req, "unique")?,
        &[
            ("cards", Unique::Cards),
            ("prints", Unique::Prints),
            ("art", Unique::Art),
        ],
        "unique",
    )?;
    let order = lookup(
        need_str(req, "order")?,
        &[
            ("name", Order::Name),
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
            ("shopprice", Order::ShopPrice),
        ],
        "order",
    )?;
    let desc = flag(req, "desc");
    let prefer = match req.get("prefer").and_then(Value::as_str) {
        Some(p) => lookup(
            p,
            &[
                ("best", Prefer::Best),
                ("oldest", Prefer::Oldest),
                ("newest", Prefer::Newest),
                ("promo", Prefer::Promo),
                ("default", Prefer::Default),
                ("atypical", Prefer::Atypical),
                ("universesbeyond", Prefer::Ub),
                ("notuniversesbeyond", Prefer::NotUb),
                ("usd-low", Prefer::UsdLow),
                ("usd-high", Prefer::UsdHigh),
            ],
            "prefer",
        )?,
        None if order == Order::Usd => Prefer::UsdLow,
        None => Prefer::Best,
    };
    let unstocked = flag(req, "unstocked");
    let (page, page_size) = (number(req.get("page"))?, number(req.get("pageSize"))?);
    if !(page >= 1.0 && page_size >= 1.0) {
        return fail("bad page");
    }
    let (page, page_size) = (page as usize, page_size as usize);
    let area = Area::read(q, req)?;

    let allowed = if flag(req, "extrasAll") {
        c.bits_shown
    } else {
        &loaded.shown_by_default
    };
    let mut matching = bits::both(&matches(q, &tree, &leaves, allowed, true)?, allowed);
    let found = if flag(req, "copy") {
        let every = || Cow::Owned(ones_below(loaded.lines));
        let in_area = area.union(s.stock_shop_bits, every);
        let fitting = matching_lines(q, &tree, &leaves, &in_area, true)?;
        let fitting = bits::both(&fitting, &in_area);
        let mut in_stock = loaded.lines_by_printing.printings(s, &fitting);
        bits::and(&mut in_stock, allowed);
        bits::or(&mut matching, &in_stock);
        Found {
            matching,
            in_stock,
            fitting: Some(fitting),
        }
    } else {
        let stocked = area.union(s.stock_shop_printings, || s.stock_with_lines.into());
        Found {
            in_stock: bits::both(&stocked, &matching),
            matching,
            fitting: None,
        }
    };
    q.clock.tick()?;

    let cards = &loaded.cards;
    let pick = Pick {
        c,
        prefer,
        today: q.today,
    };
    let (matching, in_stock) = (&found.matching[..], &found.in_stock[..]);
    let listed = if unstocked { matching } else { in_stock };
    let (mut firsts, mut arts, mut art_shown) = (Vec::new(), Vec::new(), Vec::new());
    let total;
    match unique {
        Unique::Cards => (firsts, total) = cards.runs.firsts(listed),
        Unique::Prints => total = bits::count(listed),
        Unique::Art => {
            (arts, art_shown) = one_of_each_art_with_map(q, &pick, listed, in_stock);
            total = arts.len();
        }
    }
    let left_out = if listed == matching {
        0
    } else {
        let results = match unique {
            Unique::Cards => cards.runs.count(matching),
            Unique::Prints => bits::count(matching),
            Unique::Art => count_arts(q, matching),
        };
        results - total
    };
    q.clock.tick()?;

    // The listings a result other than an art takes its prices from.
    let lines_with = |i: usize| match unique {
        Unique::Cards => loaded.lines_by_printing.of_card(c.p_card[i]),
        _ => lines_of(s, i),
    };
    let page = page.saturating_sub(1).saturating_mul(page_size);
    let page = page..page.saturating_add(page_size).min(total);
    let shown_for = move |first: usize| pick.card(cards, listed, in_stock, first);
    let sort = Sort {
        c,
        today: q.today,
        order,
        desc,
        in_stock,
    };
    let lowest = |i: usize| {
        found
            .lines(s, &area, lines_with(i))
            .map(|l| s.stock_price_cents[l])
            .filter(|&p| p >= 0)
            .min()
    };
    let rows = match unique {
        _ if page.is_empty() => Vec::new(),
        Unique::Cards if order == Order::Name && !desc => {
            by_name(c, cards, (&mut firsts, total), page, shown_for)
        }
        Unique::Cards if order == Order::Name && desc => {
            by_name_desc(c, cards, &mut firsts, page, shown_for)
        }
        Unique::Cards if order == Order::ShopPrice && !desc && total > 256 => shop_price_asc_cards(
            q,
            &found,
            &area,
            &sort,
            (&mut firsts, total),
            page,
            shown_for,
        ),
        Unique::Cards if order == Order::ShopPrice && desc && total > 256 => shop_price_desc_cards(
            q,
            &found,
            &area,
            &sort,
            (&mut firsts, total),
            page,
            shown_for,
        ),
        Unique::Cards => sort.page(ones(&firsts).map(shown_for), page, lowest),
        Unique::Prints if order == Order::Name => {
            prints_by_name(c, cards, listed, in_stock, q.today, desc, page)
        }
        Unique::Prints if order == Order::ShopPrice && !desc && total > 256 => {
            shop_price_asc_prints(q, &found, &area, &sort, listed, page)
        }
        Unique::Prints if order == Order::ShopPrice && desc && total > 256 => {
            shop_price_desc_prints(q, &found, &area, &sort, listed, page)
        }
        Unique::Prints => sort.page(ones(listed), page, lowest),
        Unique::Art if order == Order::ShopPrice && !desc && total > 256 => {
            shop_price_asc_art(q, &found, &area, &sort, arts, &art_shown, page)
        }
        Unique::Art if order == Order::ShopPrice => {
            sort.page(arts.into_iter(), page, lowest_by_art(q, &found, &area))
        }
        Unique::Art => sort.page(arts.into_iter(), page, |_| None),
    };

    put!(
        out,
        "\"ok\":true,\"total\":{total},\"leftOut\":{left_out},\"rows\":["
    );
    let mut page = Page::new(&area, s, rows.len());
    if unique == Unique::Art {
        let lines = lines_by_art(q, &found, &area, &rows);
        for (&i, lines) in rows.iter().zip(&lines) {
            page.add_row(i, lines);
        }
    } else if let Some(fitting) = &found.fitting {
        let counts = |i: usize, line: usize| get(in_stock, i) && get(fitting, line);
        page.add_rows(&rows, lines_with, counts);
    } else {
        page.add_rows(&rows, lines_with, |i, _| get(in_stock, i));
    }
    let between = b"],\"images\":[";
    rows::write(out, c, s, in_stock, &page.rows, &page.prices, between);
    out.extend_from_slice(b"],\"areaShops\":[");
    for (z, k) in ones_of(&area.inside).enumerate() {
        if z > 0 {
            out.push(b',');
        }
        out.push(b'[');
        json_out::integer(out, k as u64);
        out.push(b',');
        json_out::float(out, area.miles[k]);
        out.push(b']');
    }
    out.push(b']');
    if let Some(dym) = req.get("dym").filter(|d| d.is_object())
        && total == 0
        && left_out == 0
    {
        let mark = out.len();
        let capped = q.clock.capped(DYM_TIME_LIMIT);
        let clock = std::mem::replace(&mut q.clock, capped);
        let suggested = did_you_mean(q, dym, &leaves, allowed, out);
        q.clock = clock;
        match suggested {
            Err(Stop::TimedOut) => {
                out.truncate(mark);
                out.extend_from_slice(b",\"dym\":null");
            }
            other => other?,
        }
    }
    Ok(())
}

/// Flushes a finished price tier into `rows`, updating `seen_before`. Returns true when
/// `rows` has reached `page.len()`.
fn flush_price_tier(
    sort: &Sort,
    tier: &mut Vec<usize>,
    page: &Range<usize>,
    seen_before: &mut usize,
    rows: &mut Vec<usize>,
    mut resolve: impl FnMut(usize) -> usize,
) -> bool {
    if tier.is_empty() {
        return false;
    }
    let count = tier.len();
    if *seen_before + count <= page.start {
        *seen_before += count;
        tier.clear();
        return false;
    }
    for slot in tier.iter_mut() {
        *slot = resolve(*slot);
    }
    tier.sort_unstable_by_key(|&shown| sort.tail(shown));
    let start = page.start.saturating_sub(*seen_before);
    let take = (page.len() - rows.len()).min(count - start);
    rows.extend_from_slice(&tier[start..start + take]);
    *seen_before += count;
    tier.clear();
    rows.len() == page.len()
}

fn shop_price_asc_cards(
    q: &Q,
    found: &Found,
    area: &Area,
    sort: &Sort,
    (firsts, total): (&mut [u64], usize),
    page: Range<usize>,
    shown_for: impl Fn(usize) -> usize,
) -> Vec<usize> {
    let (c, s, cards) = (q.c, q.s, &q.loaded.cards);
    let in_stock = &found.in_stock[..];
    let fitting = found.fitting.as_deref();
    let mut seen_card = vec![0u64; c.card_key.len().div_ceil(64)];
    let mut rows = Vec::with_capacity(page.len());
    let mut tier: Vec<usize> = Vec::new();
    let mut tier_price = -1i64;
    let mut seen_before = 0usize;

    let resolve = |p: usize| {
        let run = cards.runs.start(p)..cards.runs.end(p) + 1;
        let first = first_in(firsts, run).unwrap();
        shown_for(first)
    };

    for &l in s.priced_lines {
        let l = l as usize;
        let p = s.stock_printing[l] as usize;
        if !get(in_stock, p) {
            continue;
        }
        if !area.inside[s.stock_shop[l] as usize] {
            continue;
        }
        if let Some(fits) = fitting
            && !get(fits, l)
        {
            continue;
        }
        let card = c.p_card[p] as usize;
        if get(&seen_card, card) {
            continue;
        }
        set(&mut seen_card, card);
        let price = s.stock_price_cents[l];
        if !tier.is_empty()
            && price != tier_price
            && flush_price_tier(sort, &mut tier, &page, &mut seen_before, &mut rows, resolve)
        {
            return rows;
        }
        tier_price = price;
        tier.push(p);
    }
    if flush_price_tier(sort, &mut tier, &page, &mut seen_before, &mut rows, resolve) {
        return rows;
    }
    if rows.len() < page.len() && seen_before < total {
        for (w, word) in firsts.iter_mut().enumerate() {
            let mut m = *word;
            while m != 0 {
                let low = m.isolate_lowest_one();
                let i = (w << 6) | m.trailing_zeros() as usize;
                m ^= low;
                if get(&seen_card, c.p_card[i] as usize) {
                    *word &= !low;
                }
            }
        }
        let rem_total = total - seen_before;
        let rem_start = page.start.saturating_sub(seen_before);
        let rem_end = (rem_start + (page.len() - rows.len())).min(rem_total);
        if rem_start < rem_end {
            rows.extend(by_name(
                c,
                cards,
                (firsts, rem_total),
                rem_start..rem_end,
                shown_for,
            ));
        }
    }
    rows
}

fn shop_price_desc_cards(
    q: &Q,
    found: &Found,
    area: &Area,
    sort: &Sort,
    (firsts, total): (&mut [u64], usize),
    page: Range<usize>,
    shown_for: impl Fn(usize) -> usize,
) -> Vec<usize> {
    let (c, s, cards) = (q.c, q.s, &q.loaded.cards);
    let in_stock = &found.in_stock[..];
    let (stock_firsts, _) = cards.runs.firsts(in_stock);
    let mut seen_card = vec![0u64; c.card_key.len().div_ceil(64)];
    let mut priced_count = 0usize;
    let mut heap: BinaryHeap<Key> = BinaryHeap::with_capacity(page.end + 1);

    for sf in ones(&stock_firsts) {
        let card = c.p_card[sf];
        let min_price = found
            .lines(s, area, q.loaded.lines_by_printing.of_card(card))
            .map(|l| s.stock_price_cents[l])
            .filter(|&p| p >= 0)
            .min();
        let Some(cents) = min_price else {
            continue;
        };
        set(&mut seen_card, card as usize);
        priced_count += 1;
        let k1 = -(cents as f64);
        if heap.len() == page.end && heap.peek().is_some_and(|top| k1 > top.k1) {
            continue;
        }
        let run = cards.runs.start(sf)..cards.runs.end(sf) + 1;
        let first = first_in(firsts, run).unwrap();
        let shown = shown_for(first);
        let key = sort.key_for_price(shown, Some(cents));
        if heap.len() < page.end {
            heap.push(key);
        } else if heap.peek().is_some_and(|top| key < *top) {
            heap.pop();
            heap.push(key);
        }
    }

    let sorted = heap.into_sorted_vec();
    let mut rows: Vec<usize> = sorted[page.start.min(sorted.len())..]
        .iter()
        .map(|k| k.i)
        .collect();
    if rows.len() < page.len() && priced_count < total {
        for (w, word) in firsts.iter_mut().enumerate() {
            let mut m = *word;
            while m != 0 {
                let low = m.isolate_lowest_one();
                let i = (w << 6) | m.trailing_zeros() as usize;
                m ^= low;
                if get(&seen_card, c.p_card[i] as usize) {
                    *word &= !low;
                }
            }
        }
        let rem_total = total - priced_count;
        let rem_start = page.start.saturating_sub(priced_count);
        let rem_end = (rem_start + (page.len() - rows.len())).min(rem_total);
        if rem_start < rem_end {
            rows.extend(by_name(
                c,
                cards,
                (firsts, rem_total),
                rem_start..rem_end,
                shown_for,
            ));
        }
    }
    rows
}

fn shop_price_asc_prints(
    q: &Q,
    found: &Found,
    area: &Area,
    sort: &Sort,
    listed: &[u64],
    page: Range<usize>,
) -> Vec<usize> {
    let (c, s, cards) = (q.c, q.s, &q.loaded.cards);
    let in_stock = &found.in_stock[..];
    let fitting = found.fitting.as_deref();
    let mut seen_printing = vec![0u64; q.w];
    let mut rows = Vec::with_capacity(page.len());
    let mut tier: Vec<usize> = Vec::new();
    let mut tier_price = -1i64;
    let mut seen_before = 0usize;

    for &l in s.priced_lines {
        let l = l as usize;
        let p = s.stock_printing[l] as usize;
        if !get(in_stock, p) || get(&seen_printing, p) {
            continue;
        }
        if !area.inside[s.stock_shop[l] as usize] {
            continue;
        }
        if let Some(fits) = fitting
            && !get(fits, l)
        {
            continue;
        }
        set(&mut seen_printing, p);
        let price = s.stock_price_cents[l];
        if !tier.is_empty()
            && price != tier_price
            && flush_price_tier(sort, &mut tier, &page, &mut seen_before, &mut rows, |p| p)
        {
            return rows;
        }
        tier_price = price;
        tier.push(p);
    }
    if flush_price_tier(sort, &mut tier, &page, &mut seen_before, &mut rows, |p| p) {
        return rows;
    }
    if rows.len() < page.len() {
        let mut unpriced = listed.to_vec();
        bits::and_not(&mut unpriced, &seen_printing);
        let rem_start = page.start.saturating_sub(seen_before);
        let rem_end = rem_start + (page.len() - rows.len());
        rows.extend(prints_by_name(
            c,
            cards,
            &unpriced,
            in_stock,
            q.today,
            false,
            rem_start..rem_end,
        ));
    }
    rows
}

fn shop_price_desc_prints(
    q: &Q,
    found: &Found,
    area: &Area,
    sort: &Sort,
    listed: &[u64],
    page: Range<usize>,
) -> Vec<usize> {
    let (c, s, cards) = (q.c, q.s, &q.loaded.cards);
    let in_stock = &found.in_stock[..];
    let mut seen_printing = vec![0u64; q.w];
    let mut priced_count = 0usize;
    let mut heap: BinaryHeap<Key> = BinaryHeap::with_capacity(page.end + 1);

    for p in ones(in_stock) {
        let min_price = found
            .lines(s, area, lines_of(s, p))
            .map(|l| s.stock_price_cents[l])
            .filter(|&cents| cents >= 0)
            .min();
        let Some(cents) = min_price else {
            continue;
        };
        set(&mut seen_printing, p);
        priced_count += 1;
        let key = sort.key_for_price(p, Some(cents));
        if heap.len() < page.end {
            heap.push(key);
        } else if heap.peek().is_some_and(|top| key < *top) {
            heap.pop();
            heap.push(key);
        }
    }

    let sorted = heap.into_sorted_vec();
    let mut rows: Vec<usize> = sorted[page.start.min(sorted.len())..]
        .iter()
        .map(|k| k.i)
        .collect();
    if rows.len() < page.len() {
        let mut unpriced = listed.to_vec();
        bits::and_not(&mut unpriced, &seen_printing);
        let rem_start = page.start.saturating_sub(priced_count);
        let rem_end = rem_start + (page.len() - rows.len());
        rows.extend(prints_by_name(
            c,
            cards,
            &unpriced,
            in_stock,
            q.today,
            false,
            rem_start..rem_end,
        ));
    }
    rows
}

fn shop_price_asc_art(
    q: &Q,
    found: &Found,
    area: &Area,
    sort: &Sort,
    arts: Vec<usize>,
    art_shown: &[Option<u32>],
    page: Range<usize>,
) -> Vec<usize> {
    let (c, s) = (q.c, q.s);
    let in_stock = &found.in_stock[..];
    let fitting = found.fitting.as_deref();
    let mut seen_art = vec![0u64; q.loaded.art_keys.div_ceil(64)];
    let mut seen_own = vec![0u64; q.w];
    let mut rows = Vec::with_capacity(page.len());
    let mut tier: Vec<usize> = Vec::new();
    let mut tier_price = -1i64;
    let mut seen_before = 0usize;

    for &l in s.priced_lines {
        let l = l as usize;
        let p = s.stock_printing[l] as usize;
        if !get(in_stock, p) {
            continue;
        }
        if !area.inside[s.stock_shop[l] as usize] {
            continue;
        }
        if let Some(fits) = fitting
            && !get(fits, l)
        {
            continue;
        }
        let pictured = match art_of(c, p) {
            Some(art) => {
                if get(&seen_art, art) {
                    continue;
                }
                set(&mut seen_art, art);
                art_shown[art].unwrap() as usize
            }
            None => {
                if get(&seen_own, p) {
                    continue;
                }
                set(&mut seen_own, p);
                p
            }
        };
        let price = s.stock_price_cents[l];
        if !tier.is_empty()
            && price != tier_price
            && flush_price_tier(sort, &mut tier, &page, &mut seen_before, &mut rows, |i| i)
        {
            return rows;
        }
        tier_price = price;
        tier.push(pictured);
    }
    if flush_price_tier(sort, &mut tier, &page, &mut seen_before, &mut rows, |i| i) {
        return rows;
    }
    if rows.len() < page.len() {
        let rem_start = page.start.saturating_sub(seen_before);
        let rem_end = rem_start + (page.len() - rows.len());
        let unpriced = arts.into_iter().filter(|&i| match art_of(c, i) {
            Some(art) => !get(&seen_art, art),
            None => !get(&seen_own, i),
        });
        rows.extend(sort.page(unpriced, rem_start..rem_end, |_| None));
    }
    rows
}

fn did_you_mean(
    q: &mut Q,
    dym: &Value,
    leaves: &[Leaf],
    allowed: &[u64],
    out: &mut Vec<u8>,
) -> Res<()> {
    if q.clock.expired() {
        return Err(Stop::TimedOut);
    }
    let c = q.c;
    let mut every = allowed.to_vec();
    let mut some_has_all = true;
    for word in need_arr(dym, "words")? {
        if !some_has_all {
            break;
        }
        let leaf = number(Some(word))?;
        if !(0.0..leaves.len() as f64).contains(&leaf) {
            return fail("dym word out of range");
        }
        let holds = leaf_matches(q, leaf as usize, &leaves[leaf as usize].p, &every, true)?;
        bits::and(&mut every, &holds);
        some_has_all = every.iter().any(|&word| word != 0);
    }
    if some_has_all {
        out.extend_from_slice(b",\"dym\":null");
        return Ok(());
    }
    let tris = trigram_set(need_str(dym, "folded")?);
    let names = c.idx_folded_name_ids.len();
    let rows = rows_with(
        c.idx_folded_names_keys,
        c.idx_folded_names_off,
        c.idx_folded_names_items,
        &tris,
        least_of(0.3, tris.len()),
        names,
    );
    let mut passes = Memo::new(q.strings());
    let mut sim = Sim::default();
    for row in rows {
        q.clock.tick()?;
        let id = c.idx_folded_name_ids[row as usize] as usize;
        if f64::from(sim.word_similarity(&tris, q.text(id))) >= 0.3 {
            passes.put(id, true);
        }
    }
    // Each name once, by the lowest printing ID it goes by.
    let mut first_id: BTreeMap<i32, &[u8; 16]> = BTreeMap::new();
    for i in ones(allowed) {
        q.clock.tick()?;
        let (folded, name) = (c.p_folded_name[i], c.p_name[i]);
        if folded >= 0 && name >= 0 && passes.get(folded as usize) == Some(true) {
            let first = first_id.entry(name).or_insert(&c.p_sid[i]);
            *first = (*first).min(&c.p_sid[i]);
        }
    }
    let mut names: Vec<_> = first_id.into_iter().map(|(name, id)| (id, name)).collect();
    names.sort_unstable();
    out.extend_from_slice(b",\"dym\":[");
    for (x, &(_, name)) in names.iter().enumerate() {
        if x > 0 {
            out.push(b',');
        }
        json_out::str(out, q.text(name as usize));
    }
    out.push(b']');
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::builder::order;
    use crate::intern::pool;
    use crate::query::Clock;
    use crate::stock::index_lines;
    use crate::testing::{blank_sections, open};

    /// Randomized property test comparing every `order:name` (`dir:desc`, `unique:prints`)
    /// and `order:shopprice` (`asc` & `desc`, `unique:cards`/`prints`/`art`, `prefer:*`,
    /// ties, unpriced listings, out-of-stock printings, area subsets, copy filters, renamed
    /// printings, and deep pagination) fast path directly against the reference `Sort::page`.
    #[test]
    fn shop_price_and_name_fast_paths_match_sort_page_on_random_snapshots() {
        let mut next = crate::laws::random(0x5097_981CE);
        let mut below = |n: usize| (next() as usize) % n;
        let scale = std::env::var("LCB_PROPERTY_SCALE")
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(1)
            .clamp(1, 20);

        let prefers = [
            Prefer::Best,
            Prefer::Oldest,
            Prefer::Newest,
            Prefer::Promo,
            Prefer::Default,
            Prefer::UsdLow,
            Prefer::UsdHigh,
        ];

        for trial in 0..(12 * scale) {
            let num_cards = 1 + below(45);
            let mut p_card = Vec::new();
            let mut p_name_rank = Vec::new();
            let mut p_released = Vec::new();
            let mut p_price = Vec::new();
            let mut p_is_default = Vec::new();
            let mut p_art_key = Vec::new();
            let mut rank_tail = Vec::new();
            let mut rank_oldest = Vec::new();
            let mut rank_newest = Vec::new();
            let mut rank_promo = Vec::new();
            let mut card_rank: Vec<u32> = (0..num_cards as u32).collect();
            // Shuffle card_rank so tie-breaking on card_rank is non-trivial.
            for k in (1..num_cards).rev() {
                let j = below(k + 1);
                card_rank.swap(k, j);
            }
            // Deliberately create equal name ranks (ties) and renamed printings within cards.
            let name_buckets = (num_cards / 2).max(2);
            let shared_arts = (num_cards / 2).max(2);
            let mut tail_counter = 0u32;
            for card_id in 0..num_cards {
                let copies = 1 + below(5);
                let base_name = below(name_buckets) as u32 * 2;
                let has_rename = copies > 1 && below(4) == 0;
                for copy in 0..copies {
                    p_card.push(card_id as u32);
                    // Sometimes make the renamed printing earlier or later in the card run.
                    let nr = if has_rename && below(2) == 0 {
                        base_name + 1 + below(name_buckets) as u32
                    } else {
                        base_name
                    };
                    p_name_rank.push(nr);
                    p_released.push(95 + below(12) as i32); // today = 100 -> mix of past & future
                    p_price.push(if below(4) == 0 {
                        -1
                    } else {
                        (below(20) * 25) as i64
                    });
                    p_is_default.push(u8::from(copy == 0));
                    p_art_key.push(if below(3) == 0 {
                        -1
                    } else {
                        below(shared_arts) as i32
                    });
                    rank_tail.push(tail_counter);
                    tail_counter += 1;
                    rank_oldest.push(below(1000) as u32);
                    rank_newest.push(below(1000) as u32);
                    rank_promo.push(below(1000) as u32);
                }
            }
            let n = p_card.len();
            let (mut card, mut stock) = blank_sections(n);
            card.p_card = p_card;
            card.p_name_rank = p_name_rank;
            card.p_released = p_released;
            card.p_price = p_price;
            card.p_is_default = p_is_default;
            card.p_art_key = p_art_key;
            card.rank_tail = rank_tail;
            card.rank_oldest = rank_oldest;
            card.rank_newest = rank_newest;
            card.rank_promo = rank_promo;
            card.card_key = (0..num_cards).map(|i| (i as u128).to_be_bytes()).collect();
            card.card_rank = card_rank;
            for col in [
                &mut card.card_prints,
                &mut card.card_paper_prints,
                &mut card.card_sets,
                &mut card.card_paper_sets,
                &mut card.card_illustrations,
            ] {
                col.resize(num_cards, 1);
            }
            card.bits_shown = ones_below(n);
            order::by_name(&mut card);

            // Build shops & stock listings with ties, unpriced (-1), and multiple shops.
            let num_shops = 1 + below(5);
            stock.shop_id = (0..num_shops as i32).map(|k| k + 1).collect();
            stock.shop_listed = (0..num_shops)
                .map(|k| u8::from(k == 0 || below(4) != 0))
                .collect();
            stock.shop_lat = vec![0.0; num_shops];
            stock.shop_lng = vec![0.0; num_shops];
            stock.shop_slug_rank = (0..num_shops as u32).collect();
            (stock.shop_slug_off, stock.shop_slug_bytes) =
                pool((0..num_shops).map(|k| format!("shop-{k}")));
            (stock.shop_name_off, stock.shop_name_bytes) =
                pool((0..num_shops).map(|k| format!("Shop {k}")));
            (stock.stock_langs_off, stock.stock_langs_bytes) = pool(["en"]);

            let price_pool = [-1i64, -1, 0, 25, 25, 50, 50, 100, 250, 250, 1000];
            for p in 0..n {
                if below(3) == 0 {
                    continue; // out of stock printing
                }
                let lines = 1 + below(4);
                for _ in 0..lines {
                    stock.stock_printing.push(p as u32);
                    stock.stock_shop.push(below(num_shops) as u32);
                    stock.stock_finish.push(1);
                    stock.stock_lang.push(0);
                    stock
                        .stock_price_cents
                        .push(price_pool[below(price_pool.len())]);
                }
            }
            index_lines(&mut stock, n).unwrap();
            let (_dir, loaded) = open(card, stock);
            let (c, s) = (loaded.card_view(), loaded.stock());
            let q = Q::new(
                &loaded,
                &c,
                &s,
                &json!({ "today": 100 }),
                Clock::new(Duration::from_secs(30)),
            )
            .unwrap();
            let cards = &loaded.cards;

            // Random matching subset, area subset, and optional copy-filter fitting bitset.
            let mut matching = vec![0u64; q.w];
            for i in 0..n {
                if below(5) != 0 {
                    set(&mut matching, i);
                }
            }
            let area = Area {
                inside: (0..num_shops)
                    .map(|k| {
                        s.shop_listed[k] != 0
                            && (trial % 4 != 3 && below(3) != 0 || k == 0 && trial % 4 == 0)
                    })
                    .collect(),
                miles: vec![f64::NAN; num_shops],
            };
            let use_copy = trial % 3 == 0;
            let found = if use_copy {
                let mut fitting = vec![0u64; loaded.line_words];
                for l in 0..loaded.lines {
                    if area.inside[s.stock_shop[l] as usize] && below(3) != 0 {
                        set(&mut fitting, l);
                    }
                }
                let mut in_stock = loaded.lines_by_printing.printings(&s, &fitting);
                bits::and(&mut in_stock, &matching);
                Found {
                    matching,
                    in_stock,
                    fitting: Some(fitting),
                }
            } else {
                let stocked = area.union(s.stock_shop_printings, || s.stock_with_lines.into());
                Found {
                    in_stock: bits::both(&stocked, &matching),
                    matching,
                    fitting: None,
                }
            };

            let prefer = prefers[trial % prefers.len()];
            let pick = Pick {
                c: &c,
                prefer,
                today: q.today,
            };

            for unstocked in [false, true] {
                let listed = if unstocked {
                    &found.matching[..]
                } else {
                    &found.in_stock[..]
                };
                let in_stock = &found.in_stock[..];
                let shown_for = |first: usize| pick.card(cards, listed, in_stock, first);

                // 1. Unique::Cards — Order::Name (asc & desc) + Order::ShopPrice (asc & desc)
                let (firsts, total_cards) = cards.runs.firsts(listed);
                let lowest_card = |i: usize| {
                    found
                        .lines(&s, &area, loaded.lines_by_printing.of_card(c.p_card[i]))
                        .map(|l| s.stock_price_cents[l])
                        .filter(|&p| p >= 0)
                        .min()
                };
                let page_ranges = [
                    0..total_cards,
                    0..total_cards.min(5),
                    (total_cards / 3)..(total_cards / 3 + 7).min(total_cards),
                    total_cards.saturating_sub(6)..total_cards,
                    (total_cards / 2)..(total_cards / 2 + 1).min(total_cards),
                ];
                for desc in [false, true] {
                    let sort_name = Sort {
                        c: &c,
                        today: q.today,
                        order: Order::Name,
                        desc,
                        in_stock,
                    };
                    let want_name =
                        sort_name.page(ones(&firsts).map(shown_for), 0..total_cards, |_| None);
                    let sort_price = Sort {
                        c: &c,
                        today: q.today,
                        order: Order::ShopPrice,
                        desc,
                        in_stock,
                    };
                    let want_price =
                        sort_price.page(ones(&firsts).map(shown_for), 0..total_cards, lowest_card);
                    for page in page_ranges.iter().filter(|p| !p.is_empty()) {
                        let mut f1 = firsts.clone();
                        let got_name = if desc {
                            by_name_desc(&c, cards, &mut f1, page.clone(), shown_for)
                        } else {
                            by_name(&c, cards, (&mut f1, total_cards), page.clone(), shown_for)
                        };
                        assert_eq!(
                            got_name,
                            want_name[page.clone()],
                            "cards name trial={trial} desc={desc} unstocked={unstocked} page={page:?}"
                        );

                        let mut f2 = firsts.clone();
                        let got_price = if desc {
                            shop_price_desc_cards(
                                &q,
                                &found,
                                &area,
                                &sort_price,
                                (&mut f2, total_cards),
                                page.clone(),
                                shown_for,
                            )
                        } else {
                            shop_price_asc_cards(
                                &q,
                                &found,
                                &area,
                                &sort_price,
                                (&mut f2, total_cards),
                                page.clone(),
                                shown_for,
                            )
                        };
                        assert_eq!(
                            got_price,
                            want_price[page.clone()],
                            "cards shopprice trial={trial} desc={desc} unstocked={unstocked} page={page:?}"
                        );
                    }
                }

                // 2. Unique::Prints — Order::Name (asc & desc) + Order::ShopPrice (asc & desc)
                let total_prints = bits::count(listed);
                let lowest_print = |i: usize| {
                    found
                        .lines(&s, &area, lines_of(&s, i))
                        .map(|l| s.stock_price_cents[l])
                        .filter(|&p| p >= 0)
                        .min()
                };
                let print_pages = [
                    0..total_prints,
                    0..total_prints.min(7),
                    (total_prints / 3)..(total_prints / 3 + 9).min(total_prints),
                    total_prints.saturating_sub(8)..total_prints,
                ];
                for desc in [false, true] {
                    let sort_name = Sort {
                        c: &c,
                        today: q.today,
                        order: Order::Name,
                        desc,
                        in_stock,
                    };
                    let want_name = sort_name.page(ones(listed), 0..total_prints, |_| None);
                    let sort_price = Sort {
                        c: &c,
                        today: q.today,
                        order: Order::ShopPrice,
                        desc,
                        in_stock,
                    };
                    let want_price = sort_price.page(ones(listed), 0..total_prints, lowest_print);
                    for page in print_pages.iter().filter(|p| !p.is_empty()) {
                        let got_name = prints_by_name(
                            &c,
                            cards,
                            listed,
                            in_stock,
                            q.today,
                            desc,
                            page.clone(),
                        );
                        assert_eq!(
                            got_name,
                            want_name[page.clone()],
                            "prints name trial={trial} desc={desc} unstocked={unstocked} page={page:?}"
                        );

                        let got_price = if desc {
                            shop_price_desc_prints(
                                &q,
                                &found,
                                &area,
                                &sort_price,
                                listed,
                                page.clone(),
                            )
                        } else {
                            shop_price_asc_prints(
                                &q,
                                &found,
                                &area,
                                &sort_price,
                                listed,
                                page.clone(),
                            )
                        };
                        assert_eq!(
                            got_price,
                            want_price[page.clone()],
                            "prints shopprice trial={trial} desc={desc} unstocked={unstocked} page={page:?}"
                        );
                    }
                }

                // 3. Unique::Art — Order::ShopPrice (asc)
                let (arts, art_shown) = one_of_each_art_with_map(&q, &pick, listed, in_stock);
                let total_arts = arts.len();
                let sort_art = Sort {
                    c: &c,
                    today: q.today,
                    order: Order::ShopPrice,
                    desc: false,
                    in_stock,
                };
                let want_art = sort_art.page(
                    arts.iter().copied(),
                    0..total_arts,
                    lowest_by_art(&q, &found, &area),
                );
                for page in [
                    0..total_arts,
                    0..total_arts.min(6),
                    (total_arts / 2)..(total_arts / 2 + 6).min(total_arts),
                    total_arts.saturating_sub(5)..total_arts,
                ]
                .into_iter()
                .filter(|p| !p.is_empty())
                {
                    let got_art = shop_price_asc_art(
                        &q,
                        &found,
                        &area,
                        &sort_art,
                        arts.clone(),
                        &art_shown,
                        page.clone(),
                    );
                    assert_eq!(
                        got_art,
                        want_art[page.clone()],
                        "art shopprice trial={trial} unstocked={unstocked} page={page:?}"
                    );
                }
            }
        }
    }
}
