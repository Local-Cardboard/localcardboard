use std::collections::BTreeMap;
use std::time::Duration;

use serde_json::Value;

use super::ops::Op;
use super::results::{
    Area, Found, Pick, Prefer, count_arts, lines_by_art, lines_of, lowest_by_art, one_of_each_art,
    ones_of,
};
use super::rows::{PRICES_BYTES, Prices, span};
use super::similarity::{Sim, least_of, rows_with, trigram_set};
use super::sort::{Order, Sort, by_name};
use super::tree::{Leaf, Node, leaf_matches, matches, matching_lines};
use super::{
    Memo, Q, Res, Stop, bits, fail, flag, get, need, need_arr, need_str, number, ones, ones_below,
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
    let (c, s) = (q.c, q.s);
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

    let extras_all = flag(req, "extrasAll");
    let mut allowed = c.bits_shown.to_vec();
    if !extras_all {
        bits::and_not(&mut allowed, c.bits_extra);
    }
    let mut matching = matches(q, &tree, &leaves, &allowed, true)?.into_owned();
    bits::and(&mut matching, &allowed);
    let found = if flag(req, "copy") {
        let in_area = area.union(s.stock_shop_bits, || ones_below(q.loaded.lines));
        let mut fitting = matching_lines(q, &tree, &leaves, &in_area, true)?.into_owned();
        bits::and(&mut fitting, &in_area);
        let mut in_stock = q.loaded.lines_by_printing.printings(s, &fitting);
        bits::and(&mut in_stock, &allowed);
        bits::or(&mut matching, &in_stock);
        Found {
            matching,
            in_stock,
            fitting: Some(fitting),
        }
    } else {
        let mut in_stock = area.union(s.stock_shop_printings, || s.stock_with_lines.to_vec());
        bits::and(&mut in_stock, &matching);
        Found {
            matching,
            in_stock,
            fitting: None,
        }
    };
    q.clock.tick()?;

    let cards = &q.loaded.cards;
    let pick = Pick {
        c,
        prefer,
        today: q.today,
    };
    let (matching, in_stock) = (&found.matching, &found.in_stock);
    let listed = if unstocked { matching } else { in_stock };
    let (mut firsts, mut arts) = (Vec::new(), Vec::new());
    let total;
    match unique {
        Unique::Cards => (firsts, total) = cards.runs.firsts(listed),
        Unique::Prints => total = bits::count(listed),
        Unique::Art => {
            arts = one_of_each_art(q, &pick, listed, in_stock);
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

    // The stock lines a result other than a picture takes its prices from.
    let lines_with = |i: usize| {
        let printings = match unique {
            Unique::Cards => cards.runs.start(i)..=cards.runs.end(i),
            _ => i..=i,
        };
        lines_of(s, printings)
    };
    let page = page.saturating_sub(1).saturating_mul(page_size);
    let page = page..page.saturating_add(page_size).min(total);
    let shown_for = |first: usize| pick.card(cards, listed, in_stock, first);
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
            by_name(c, cards, &mut firsts, page, shown_for)
        }
        Unique::Cards => sort.page(ones(&firsts).map(shown_for), page, lowest),
        Unique::Prints => sort.page(ones(listed), page, lowest),
        Unique::Art if order == Order::ShopPrice => {
            sort.page(arts.into_iter(), page, lowest_by_art(q, &found, &area))
        }
        Unique::Art => sort.page(arts.into_iter(), page, |_| None),
    };

    let row = |i: usize| &c.row_json[span(c.row_off, i)];
    let images = |i: usize| &c.image_json[span(c.image_off, i)];
    out.reserve(
        rows.iter()
            .map(|&i| row(i).len() + PRICES_BYTES + images(i).len())
            .sum(),
    );
    put!(
        out,
        "\"ok\":true,\"total\":{total},\"leftOut\":{left_out},\"rows\":["
    );
    let art_lines = match unique {
        Unique::Art => lines_by_art(q, &found, &area, &rows),
        _ => Vec::new(),
    };
    // `Prices` leaves out the shops outside the area.
    let lines = |i: usize| lines_with(i).filter(|&l| found.counts(s, l));
    let mut prices = Prices::new(&area, s);
    for (x, &i) in rows.iter().enumerate() {
        if x > 0 {
            out.push(b',');
        }
        out.extend_from_slice(row(i));
        out.push(if get(in_stock, i) { b'1' } else { b'0' });
        match art_lines.get(x) {
            Some(lines) => prices.write(s, lines.iter().copied(), out),
            None => prices.write(s, lines(i), out),
        }
        out.push(b']');
    }
    out.push(b']');
    out.extend_from_slice(b",\"images\":[");
    for (x, &i) in rows.iter().enumerate() {
        if x > 0 {
            out.push(b',');
        }
        out.extend_from_slice(images(i));
    }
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
        let suggested = did_you_mean(q, dym, &leaves, &allowed, out);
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
