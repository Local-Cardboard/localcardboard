use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;
use std::time::Duration;

use serde_json::Value;

use super::ops::Op;
use super::results::{
    Area, Found, Pick, Prefer, count_arts, lines_by_art, lines_of, lowest_by_art, one_of_each_art,
    ones_of,
};
use super::rows::{self, Page};
use super::similarity::{Sim, least_of, rows_with, trigram_set};
use super::sort::{Order, Sort, SortedOrder, by_name, by_name_desc, prints_by_name};
use super::tree::{Leaf, Node, leaf_matches, matches, matching_lines};
use super::{
    Q, Res, Stop, bits, fail, first_in, flag, get, need, need_arr, need_str, number, ones,
    ones_below,
};
use crate::json_out;
use crate::layout::CardIndex;

/// As long as Postgres gives a did-you-mean (SUGGESTION_TIME_LIMIT_MS in names.ts).
const DYM_TIME_LIMIT: Duration = Duration::from_secs(1);

macro_rules! put {
    ($out:expr, $($arg:tt)*) => {
        std::io::Write::write_fmt($out, format_args!($($arg)*)).unwrap()
    };
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Unique {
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
        &loaded.card_part.shown_by_default
    };
    let mut matching = bits::both(&matches(q, &tree, &leaves, allowed, true)?, allowed);
    let found = if flag(req, "copy") {
        let every = || Cow::Owned(ones_below(loaded.lines));
        let in_area = area.union_disjoint(s.stock_shop_bits, every);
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

    let cards = &loaded.card_part.cards;
    let pick = Pick {
        c,
        prefer,
        today: q.today,
    };
    let (matching, in_stock) = (&found.matching[..], &found.in_stock[..]);
    let listed = if unstocked { matching } else { in_stock };
    let page_start = page.saturating_sub(1).saturating_mul(page_size);
    let page_req = page_start..page_start.saturating_add(page_size);
    let (mut firsts, mut arts, mut art_name_rows) = (Vec::new(), Vec::new(), None);
    let static_order_idx = order.static_index();
    let total;
    let mut use_art_fast = false;
    match unique {
        Unique::Cards => (firsts, total) = cards.runs.firsts(listed),
        Unique::Prints => total = bits::count(listed),
        Unique::Art if order == Order::Name && !desc => {
            let (rows, count) =
                loaded
                    .card_part
                    .arts
                    .by_name(c, cards, &pick, listed, in_stock, page_req.clone());
            art_name_rows = Some(rows);
            total = count;
        }
        Unique::Art => {
            if static_order_idx.is_some() || order == Order::ShopPrice {
                total = count_arts(q, listed);
                use_art_fast = true;
            } else {
                arts = one_of_each_art(q, &pick, listed, in_stock);
                total = arts.len();
            }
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
    let page = page_req.start..page_req.end.min(total);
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
    // Use precomputed static order when early exit beats scanning `total` results.
    let worth_static_order = !page.is_empty()
        && total > page.end
        && (total as u64).saturating_mul(total as u64)
            >= (loaded.printings as u64).saturating_mul(page.end as u64) / 2;
    let rows = match unique {
        _ if page.is_empty() => Vec::new(),
        Unique::Cards if order == Order::Name && !desc => {
            by_name(c, cards, (&mut firsts, total), page, shown_for)
        }
        Unique::Cards if order == Order::Name => {
            by_name_desc(c, cards, &mut firsts, page, shown_for)
        }
        Unique::Prints if order == Order::Name => {
            prints_by_name(c, cards, listed, in_stock, q.today, desc, page)
        }
        _ if order == Order::ShopPrice
            && (unique == Unique::Art || (total > page.end && !s.priced_lines.is_empty())) =>
        {
            shop_price_page(
                q, &sort, unique, &found, &area, listed, in_stock, &firsts, &pick, page,
            )
        }
        _ if let Some(idx) = static_order_idx
            && (use_art_fast || worth_static_order) =>
        {
            let so = loaded.card_part.sort_orders[idx].get_or_init(|| SortedOrder::build(c, order));
            if so.fallback {
                match unique {
                    Unique::Cards => sort.page(ones(&firsts).map(shown_for), page, lowest),
                    Unique::Prints => sort.page(ones(listed), page, lowest),
                    Unique::Art => {
                        let arts = one_of_each_art(q, &pick, listed, in_stock);
                        sort.page(arts.into_iter(), page, |_| None)
                    }
                }
            } else if unique == Unique::Art && !worth_static_order {
                let arts = one_of_each_art(q, &pick, listed, in_stock);
                sort.page(arts.into_iter(), page, |_| None)
            } else {
                match unique {
                    Unique::Prints => sort.page_ordered(so, page, |i| get(listed, i)),
                    Unique::Cards => {
                        let mut shown_cache: HashMap<u32, u32> = HashMap::new();
                        let n = c.p_card.len();
                        sort.page_ordered(so, page, |i| {
                            if !get(listed, i) {
                                return false;
                            }
                            let card = c.p_card[i];
                            if (i == 0 || c.p_card[i - 1] != card)
                                && (i + 1 == n || c.p_card[i + 1] != card)
                            {
                                return true;
                            }
                            if pick.prefer == Prefer::Best
                                && get(&firsts, i)
                                && get(in_stock, i)
                                && c.p_released[i] <= q.today
                            {
                                return true;
                            }
                            let shown = *shown_cache.entry(card).or_insert_with(|| {
                                let start = cards.runs.start(i);
                                let end = cards.runs.end(i);
                                let first = first_in(listed, start..end + 1).unwrap();
                                pick.card(cards, listed, in_stock, first) as u32
                            });
                            shown == i as u32
                        })
                    }
                    Unique::Art => {
                        let mut shown_cache: HashMap<u32, u32> = HashMap::new();
                        sort.page_ordered(so, page, |i| {
                            if !get(listed, i) {
                                return false;
                            }
                            let Some((art, members)) = loaded.card_part.arts.sharing(i) else {
                                return true;
                            };
                            let shown = *shown_cache.entry(art).or_insert_with(|| {
                                members
                                    .iter()
                                    .copied()
                                    .map(|p| p as usize)
                                    .filter(|&p| get(listed, p))
                                    .min_by_key(|&p| (!get(in_stock, p), pick.rank(p)))
                                    .unwrap() as u32
                            });
                            shown == i as u32
                        })
                    }
                }
            }
        }
        Unique::Cards => sort.page(ones(&firsts).map(shown_for), page, lowest),
        Unique::Prints => sort.page(ones(listed), page, lowest),
        Unique::Art if order == Order::Name && !desc => art_name_rows.unwrap_or_default(),
        Unique::Art if order == Order::ShopPrice => {
            let arts = if use_art_fast {
                one_of_each_art(q, &pick, listed, in_stock)
            } else {
                arts
            };
            sort.page(arts.into_iter(), page, lowest_by_art(q, &found, &area))
        }
        Unique::Art => {
            let arts = if use_art_fast {
                one_of_each_art(q, &pick, listed, in_stock)
            } else {
                arts
            };
            sort.page(arts.into_iter(), page, |_| None)
        }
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
        let mut last = (usize::MAX, false);
        let counts = |i: usize, line: usize| {
            if i != last.0 {
                last = (i, get(in_stock, i));
            }
            last.1 && get(fitting, line)
        };
        page.add_rows(&rows, lines_with, counts);
    } else {
        let mut last = (usize::MAX, false);
        page.add_rows(&rows, lines_with, |i, _| {
            if i != last.0 {
                last = (i, get(in_stock, i));
            }
            last.1
        });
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

pub(crate) fn did_you_mean(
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
    let postings = c.postings();
    let first_name_term = postings.terms(CardIndex::Names as usize).start;
    let mut sim = Sim::default();
    // Each name once, by the lowest printing ID it goes by.
    let mut first_id: BTreeMap<i32, &[u8; 16]> = BTreeMap::new();
    for row in rows {
        q.clock.tick()?;
        let id = c.idx_folded_name_ids[row as usize] as usize;
        if f64::from(sim.word_similarity(&tris, q.text(id))) >= 0.3 {
            postings.for_each_in(first_name_term + row as usize, allowed, |i| {
                let name = c.p_name[i];
                if name >= 0 {
                    let first = first_id.entry(name).or_insert(&c.p_sid[i]);
                    *first = (*first).min(&c.p_sid[i]);
                }
            });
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

/// Walks `s.priced_lines` in price order (`asc` low-to-high, `desc` high-to-low) with exact
/// minimum-price verification, price-tier tie-breaking, and unpriced-tail fallback.
#[allow(clippy::too_many_arguments)]
pub(crate) fn shop_price_page(
    q: &Q,
    sort: &Sort,
    unique: Unique,
    found: &Found,
    area: &Area,
    listed: &[u64],
    in_stock: &[u64],
    firsts: &[u64],
    pick: &Pick,
    page: Range<usize>,
) -> Vec<usize> {
    let (loaded, c, s) = (q.loaded, q.c, q.s);
    let cards = &loaded.card_part.cards;
    let mut rows = Vec::with_capacity(page.len());
    let mut tier: Vec<usize> = Vec::new();
    let mut seen: HashSet<i32> = HashSet::new();
    let mut current_price: Option<i64> = None;
    let mut emitted = 0usize;

    let flush = |tier: &mut Vec<usize>, emitted: &mut usize, rows: &mut Vec<usize>| {
        let len = tier.len();
        if len == 0 {
            return;
        }
        if *emitted + len <= page.start {
            *emitted += len;
            tier.clear();
            return;
        }
        if len > 1 {
            tier.sort_unstable_by_key(|&i| sort.tail(i));
        }
        let from = page.start.saturating_sub(*emitted);
        let to = len.min(page.end.saturating_sub(*emitted));
        if from < to {
            rows.extend_from_slice(&tier[from..to]);
        }
        *emitted += len;
        tier.clear();
    };

    let has_cheaper_in = |range: Range<usize>, p: i64| -> bool {
        for l in range {
            let price = s.stock_price_cents[l];
            if price >= 0
                && price < p
                && area.inside[s.stock_shop[l] as usize]
                && found.counts(s.stock_printing[l] as usize, l)
            {
                return true;
            }
        }
        false
    };

    let priced = s.priced_lines;
    let total_priced = priced.len();
    for step in 0..total_priced {
        let l = if sort.desc {
            priced[total_priced - 1 - step] as usize
        } else {
            priced[step] as usize
        };
        let p = s.stock_price_cents[l];
        if current_price != Some(p) {
            flush(&mut tier, &mut emitted, &mut rows);
            if emitted >= page.end {
                return rows;
            }
            current_price = Some(p);
        }
        if !area.inside[s.stock_shop[l] as usize] {
            continue;
        }
        let i = s.stock_printing[l] as usize;
        if !found.counts(i, l) {
            continue;
        }
        match unique {
            Unique::Prints => {
                let key = i as i32;
                if seen.contains(&key) {
                    continue;
                }
                if sort.desc && has_cheaper_in(lines_of(s, i), p) {
                    continue;
                }
                seen.insert(key);
                tier.push(i);
            }
            Unique::Cards => {
                let card = c.p_card[i];
                let key = card as i32;
                if seen.contains(&key) {
                    continue;
                }
                if sort.desc && has_cheaper_in(loaded.lines_by_printing.of_card(card), p) {
                    continue;
                }
                seen.insert(key);
                let start = cards.runs.start(i);
                let end = cards.runs.end(i);
                let first = first_in(listed, start..end + 1).unwrap();
                tier.push(pick.card(cards, listed, in_stock, first));
            }
            Unique::Art => {
                let shared = loaded.card_part.arts.sharing(i);
                let key = match shared {
                    None => -(i as i32) - 1,
                    Some((art, _)) => art as i32,
                };
                if seen.contains(&key) {
                    continue;
                }
                if sort.desc {
                    let cheaper = match shared {
                        None => has_cheaper_in(lines_of(s, i), p),
                        Some((_, members)) => members
                            .iter()
                            .any(|&m| has_cheaper_in(lines_of(s, m as usize), p)),
                    };
                    if cheaper {
                        continue;
                    }
                }
                seen.insert(key);
                let shown = match shared {
                    None => i,
                    Some((_, members)) => members
                        .iter()
                        .copied()
                        .map(|m| m as usize)
                        .filter(|&m| get(listed, m))
                        .min_by_key(|&m| (!get(in_stock, m), pick.rank(m)))
                        .unwrap(),
                };
                tier.push(shown);
            }
        }
    }
    flush(&mut tier, &mut emitted, &mut rows);
    if emitted >= page.end {
        return rows;
    }

    // Unpriced tail fallback: all remaining listed results have `lowest == None` (sorted last).
    let rem_start = page.start.saturating_sub(emitted);
    let rem_end = page.end - emitted;
    let rem = rem_start..rem_end;
    let tail = match unique {
        Unique::Prints => sort.page(
            ones(listed).filter(|&i| !seen.contains(&(i as i32))),
            rem,
            |_| None,
        ),
        Unique::Cards => sort.page(
            ones(firsts)
                .filter(|&f| !seen.contains(&(c.p_card[f] as i32)))
                .map(|f| pick.card(cards, listed, in_stock, f)),
            rem,
            |_| None,
        ),
        Unique::Art => {
            let unpriced = one_of_each_art(q, pick, listed, in_stock)
                .into_iter()
                .filter(|&i| {
                    let key = match loaded.card_part.arts.sharing(i) {
                        None => -(i as i32) - 1,
                        Some((art, _)) => art as i32,
                    };
                    !seen.contains(&key)
                });
            sort.page(unpriced, rem, |_| None)
        }
    };
    rows.extend(tail);
    rows
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::builder::order;
    use crate::intern::pool;
    use crate::query::{Clock, set};
    use crate::stock::index_lines;
    use crate::testing::{blank_sections, open};

    /// Compares each `order:name` page (`dir:desc`, `unique:prints`) and each
    /// `order:shopprice` page with `Sort::page` on random snapshots: ties, unpriced and
    /// out-of-stock listings, areas, copy filters, renamed printings and deep pages.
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
            let cards = &loaded.card_part.cards;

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

                        if total_cards <= page.end || s.priced_lines.is_empty() {
                            continue;
                        }
                        let got_price = shop_price_page(
                            &q,
                            &sort_price,
                            Unique::Cards,
                            &found,
                            &area,
                            listed,
                            in_stock,
                            &firsts,
                            &pick,
                            page.clone(),
                        );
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

                        if total_prints <= page.end || s.priced_lines.is_empty() {
                            continue;
                        }
                        let got_price = shop_price_page(
                            &q,
                            &sort_price,
                            Unique::Prints,
                            &found,
                            &area,
                            listed,
                            in_stock,
                            &firsts,
                            &pick,
                            page.clone(),
                        );
                        assert_eq!(
                            got_price,
                            want_price[page.clone()],
                            "prints shopprice trial={trial} desc={desc} unstocked={unstocked} page={page:?}"
                        );
                    }
                }

                // 3. Unique::Art — Order::ShopPrice (asc & desc)
                let arts = one_of_each_art(&q, &pick, listed, in_stock);
                let total_arts = arts.len();
                for desc in [false, true] {
                    let sort_art = Sort {
                        c: &c,
                        today: q.today,
                        order: Order::ShopPrice,
                        desc,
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
                        let got_art = shop_price_page(
                            &q,
                            &sort_art,
                            Unique::Art,
                            &found,
                            &area,
                            listed,
                            in_stock,
                            &firsts,
                            &pick,
                            page.clone(),
                        );
                        assert_eq!(
                            got_art,
                            want_art[page.clone()],
                            "art shopprice trial={trial} desc={desc} unstocked={unstocked} page={page:?}"
                        );
                    }
                }
            }
        }
    }
}
