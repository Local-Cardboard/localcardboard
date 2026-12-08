use std::cmp::Ordering;
use std::collections::BinaryHeap;
use std::rc::Rc;
use std::time::Duration;

use bytemuck::Pod;
use memmap2::MmapMut;
use serde_json::Value;

use super::ops::Op;
use super::similarity::{Sim, least_of, rows_with, trigram_set};
use super::tree::{Leaf, Node, eval_pair, eval_part, leaf_tri};
use super::{
    Bits, F, Memo, NUL, Q, Res, Stop, T, fail, flag, get, need, need_arr, need_num, need_str,
    number, ones, set,
};
use crate::geo;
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

#[derive(Clone, Copy, PartialEq)]
enum Prefer {
    Best,
    Oldest,
    Newest,
    Promo,
    Default,
    Atypical,
    Ub,
    NotUb,
    UsdLow,
    UsdHigh,
}

#[derive(Clone, Copy, PartialEq)]
enum Order {
    Name,
    Cmc,
    Released,
    Power,
    Toughness,
    Edhrec,
    Rarity,
    Set,
    Artist,
    Penny,
    Spoiled,
    Color,
    Usd,
    ShopPrice,
}

fn lookup<T: Copy>(v: &str, names: &[(&str, T)], what: &str) -> Res<T> {
    names
        .iter()
        .find(|(name, _)| *name == v)
        .map(|&(_, t)| t)
        .ok_or_else(|| Stop::Fail(format!("unknown {what} {v}")))
}

/// An array of demand-zero pages storing `!value` so untouched entries read as `None`.
/// Only touched keys consume physical memory, and all pages return to the kernel on drop.
struct Slots<T: Pod> {
    map: MmapMut,
    _items: std::marker::PhantomData<T>,
}

impl<T: Pod + std::ops::Not<Output = T> + PartialEq> Slots<T> {
    fn new(n: usize) -> Res<Slots<T>> {
        let map = MmapMut::map_anon(n.max(1) * size_of::<T>())
            .map_err(|e| Stop::Fail(format!("can't map scratch: {e}")))?;
        Ok(Slots {
            map,
            _items: std::marker::PhantomData,
        })
    }

    fn items(&self) -> &[T] {
        bytemuck::cast_slice(&self.map)
    }

    fn get(&self, k: usize) -> Option<T> {
        let v = !self.items()[k];
        (v != !T::zeroed()).then_some(v)
    }

    fn put(&mut self, k: usize, v: T) {
        bytemuck::cast_slice_mut::<u8, T>(&mut self.map)[k] = !v;
    }
}

thread_local! {
    static KEYED: std::cell::RefCell<(Vec<u32>, Vec<usize>)> =
        const { std::cell::RefCell::new((Vec::new(), Vec::new())) };
}

struct Keyed {
    slots: Vec<u32>,
    dirty: Vec<usize>,
    keep: usize,
}

impl Keyed {
    fn take(n: usize, keep: usize) -> Keyed {
        let (mut slots, dirty) = KEYED.with(|k| std::mem::take(&mut *k.borrow_mut()));
        if slots.len() < n {
            slots.resize(n, 0);
        }
        Keyed { slots, dirty, keep }
    }

    #[inline]
    fn get(&self, k: usize) -> Option<u32> {
        self.slots[k].checked_sub(1)
    }

    #[inline]
    fn put(&mut self, k: usize, v: u32) {
        if self.slots[k] == 0 {
            self.dirty.push(k);
        }
        self.slots[k] = v + 1;
    }

    fn clear(&mut self) {
        for &k in &self.dirty {
            self.slots[k] = 0;
        }
        self.dirty.clear();
    }
}

impl Drop for Keyed {
    fn drop(&mut self) {
        if self.slots.len() > self.keep {
            return;
        }
        self.clear();
        let pooled = (
            std::mem::take(&mut self.slots),
            std::mem::take(&mut self.dirty),
        );
        KEYED.with(|k| *k.borrow_mut() = pooled);
    }
}

#[derive(Clone, Copy)]
struct Key {
    k1: f64,
    k2: f64,
    tail: u64,
    i: usize,
}

impl PartialEq for Key {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}

impl Eq for Key {}

impl PartialOrd for Key {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Key {
    fn cmp(&self, other: &Self) -> Ordering {
        let by = |a: f64, b: f64| {
            if a == b {
                Ordering::Equal
            } else if a < b {
                Ordering::Less
            } else {
                Ordering::Greater
            }
        };
        by(self.k1, other.k1)
            .then(by(self.k2, other.k2))
            .then(self.tail.cmp(&other.tail))
    }
}

fn keyed(v: f64, null: bool, desc: bool, nulls_first: bool) -> f64 {
    if null {
        if nulls_first {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        }
    } else if desc {
        -v
    } else {
        v
    }
}

struct Area {
    inside: Vec<bool>,
    miles: Vec<f64>,
}

fn area_of(q: &Q, req: &Value) -> Res<Area> {
    let s = q.s;
    let shops = s.shop_id.len();
    let mut area = Area {
        inside: vec![false; shops],
        miles: vec![f64::NAN; shops],
    };
    if let Some(a) = req.get("area").filter(|a| !a.is_null()) {
        let place = geo::Place {
            lat: need_num(a, "lat")?,
            lng: need_num(a, "lng")?,
        };
        let miles = need_num(a, "miles")?;
        for k in (0..shops).filter(|&k| s.shop_listed[k] != 0) {
            let metres = geo::metres(
                place,
                geo::Place {
                    lat: s.shop_lat[k],
                    lng: s.shop_lng[k],
                },
            );
            if metres <= miles * geo::METRES_PER_MILE {
                area.inside[k] = true;
                area.miles[k] = geo::miles_of(metres);
            }
        }
    } else if let Some(listed) = req.get("shops").and_then(Value::as_array) {
        for e in listed {
            let (Some(k), Some(d)) = (e.get(0).and_then(Value::as_f64), e.get(1)) else {
                return fail("bad area shop");
            };
            if !(0.0..shops as f64).contains(&k) || e.as_array().map(Vec::len) != Some(2) {
                return fail("bad area shop");
            }
            area.inside[k as usize] = true;
            area.miles[k as usize] = d.as_f64().unwrap_or(f64::NAN);
        }
    } else {
        for k in 0..shops {
            area.inside[k] = s.shop_listed[k] != 0;
        }
    }
    Ok(area)
}

pub fn search(q: &mut Q, req: &Value, out: &mut Vec<u8>) -> Res<()> {
    let (c, s) = (q.c, q.s);
    let (n, w, wl) = (q.n, q.w, q.wl);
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
    let area = area_of(q, req)?;

    let allowed: Bits = (0..w)
        .map(|x| {
            if flag(req, "extrasAll") {
                c.bits_shown[x]
            } else {
                c.bits_shown[x] & !c.bits_extra[x]
            }
        })
        .collect();
    let allowed = Rc::new(allowed);
    let printing_side = eval_part(q, &tree, &leaves, &allowed)?;
    let mut matching: Bits = (0..w).map(|x| printing_side.t[x] & allowed[x]).collect();

    let mut line_ok = q.line_zeros();
    for k in (0..area.inside.len()).filter(|&k| area.inside[k]) {
        for (x, word) in line_ok.iter_mut().enumerate() {
            *word |= s.stock_shop_bits[k * wl + x];
        }
    }
    let mut fitting = q.line_zeros();
    let mut in_stock = q.zeros();
    if flag(req, "copy") {
        let mut ldom = q.line_zeros();
        for l in ones(&line_ok) {
            if get(&allowed, s.stock_printing[l] as usize) {
                set(&mut ldom, l);
            }
        }
        if ldom.iter().any(|&x| x != 0) {
            let ldom = Rc::new(ldom);
            let pair = eval_pair(q, &tree, &leaves, &ldom)?;
            for x in 0..wl {
                fitting[x] = ldom[x] & pair.t[x];
            }
            for l in ones(&fitting) {
                let i = s.stock_printing[l] as usize;
                set(&mut matching, i);
                set(&mut in_stock, i);
            }
        }
    } else {
        let count = |bits: &[u64]| bits.iter().map(|x| x.count_ones() as usize).sum::<usize>();
        let area_lines = count(&line_ok);
        if area_lines > 0 && count(&matching) < area_lines {
            for x in 0..w {
                let m = matching[x] & s.stock_with_lines[x];
                for i in ones(std::slice::from_ref(&m)).map(|b| x << 6 | b) {
                    for l in s.stock_line_start[i] as usize..s.stock_line_start[i + 1] as usize {
                        if get(&line_ok, l) {
                            set(&mut fitting, l);
                            set(&mut in_stock, i);
                        }
                    }
                }
            }
        } else if area_lines > 0 {
            for l in ones(&line_ok) {
                let i = s.stock_printing[l] as usize;
                if get(&matching, i) {
                    set(&mut fitting, l);
                    set(&mut in_stock, i);
                }
            }
        }
    }

    let art_keys = q.loaded.art_keys;
    let key_of = |i: usize| -> usize {
        match unique {
            Unique::Cards => c.p_card[i] as usize,
            Unique::Art if c.p_art_key[i] >= 0 => c.p_art_key[i] as usize,
            Unique::Art => art_keys + i,
            Unique::Prints => i,
        }
    };
    let key_space = match unique {
        Unique::Cards => c.card_key.len(),
        Unique::Art => art_keys + n,
        Unique::Prints => n,
    };
    let shared = match unique {
        Unique::Cards => c.card_key.len(),
        Unique::Art => art_keys,
        Unique::Prints => 0,
    };
    let today = q.today;
    let future = |i: usize| u64::from(c.p_released[i] > today);
    let rank = |i: usize| -> u64 {
        let tail = |p: u64| p << 25 | future(i) << 24 | u64::from(c.rank_tail[i]);
        match prefer {
            Prefer::Oldest => u64::from(c.rank_oldest[i]),
            Prefer::Newest => u64::from(c.rank_newest[i]),
            Prefer::Promo => u64::from(c.rank_promo[i]),
            Prefer::Atypical => u64::from(c.rank_atypical[i]),
            Prefer::Default => tail(u64::from(c.p_is_default[i] == 0)),
            Prefer::Ub | Prefer::NotUb => tail(match (c.p_ub[i], prefer == Prefer::Ub) {
                (NUL, _) => 2,
                (T, true) | (F, false) => 0,
                _ => 1,
            }),
            Prefer::UsdLow | Prefer::UsdHigh => {
                let a = c.p_price[i];
                tail(if a < 0 {
                    0xFFFF_FFFF
                } else if prefer == Prefer::UsdHigh {
                    0x7FFF_FFFF_u64.saturating_sub(a as u64)
                } else {
                    (a as u64).min(0xFFFF_FFFE)
                })
            }
            Prefer::Best => tail(0),
        }
    };
    let mut rep_of = Keyed::take(shared, c.card_key.len());
    let mut keys: Vec<u32> = Vec::new();
    let mut own = 0;
    for i in ones(&matching) {
        let key = key_of(i);
        if key >= shared {
            own += 1;
            continue;
        }
        let Some(cur) = rep_of.get(key).map(|v| v as usize) else {
            rep_of.put(key, i as u32);
            keys.push(key as u32);
            continue;
        };
        let (si, sc) = (get(&in_stock, i), get(&in_stock, cur));
        if si != sc {
            if si {
                rep_of.put(key, i as u32);
            }
            continue;
        }
        if rank(i) < rank(cur) {
            rep_of.put(key, i as u32);
        }
    }
    q.clock.tick()?;
    let reps = || {
        keys.iter()
            .map(|&k| rep_of.get(k as usize).unwrap() as usize)
            .chain(ones(&matching).filter(|&i| key_of(i) >= shared))
    };
    let total = reps().filter(|&i| unstocked || get(&in_stock, i)).count();
    let left_out = keys.len() + own - total;

    let low = if order == Order::ShopPrice {
        let mut low = Slots::<u64>::new(key_space)?;
        for l in ones(&fitting) {
            let cents = s.stock_price_cents[l];
            if cents < 0 {
                continue;
            }
            let key = key_of(s.stock_printing[l] as usize);
            if low.get(key).is_none_or(|v| (cents as u64) < v) {
                low.put(key, cents as u64);
            }
        }
        Some(low)
    } else {
        None
    };

    let start_at = (page - 1).saturating_mul(page_size);
    let need_n = start_at.saturating_add(page_size).min(total);
    let mut heap: BinaryHeap<Key> = BinaryHeap::with_capacity(need_n + 1);
    let results = if need_n > 0 { keys.len() + own } else { 0 };
    for i in reps().take(results) {
        let st = get(&in_stock, i);
        if !unstocked && !st {
            continue;
        }
        let int = |v: i32| (f64::from(v), v < 0);
        let (k1, k2) = match order {
            Order::Name => (keyed(f64::from(c.p_name_rank[i]), false, desc, false), 0.0),
            Order::Cmc => (keyed(c.p_mv1[i], c.p_mv1[i].is_nan(), desc, false), 0.0),
            Order::Released => (
                keyed(f64::from(c.p_released[i]), false, desc, false),
                keyed(f64::from(c.p_setnum_rank[i]), false, desc, false),
            ),
            Order::Power => (keyed(c.p_power[i], c.p_power[i].is_nan(), desc, !desc), 0.0),
            Order::Toughness => (
                keyed(c.p_toughness[i], c.p_toughness[i].is_nan(), desc, !desc),
                0.0,
            ),
            Order::Edhrec => {
                let (v, null) = int(c.p_edhrec[i]);
                (keyed(v, null, desc, desc), 0.0)
            }
            Order::Rarity => {
                let (v, null) = int(c.p_rarity_place[i]);
                (keyed(v, null, desc, false), 0.0)
            }
            Order::Set => (
                keyed(f64::from(c.p_setnum_rank[i]), false, desc, false),
                0.0,
            ),
            Order::Artist => {
                let (v, null) = int(c.p_artist_rank[i]);
                (keyed(v, null, desc, false), 0.0)
            }
            Order::Penny => {
                let (v, null) = int(c.p_penny[i]);
                (keyed(v, null, desc, desc), 0.0)
            }
            Order::Spoiled => (keyed(f64::from(c.p_spoiled[i]), false, desc, false), 0.0),
            Order::Color => {
                let (v, null) = int(c.p_colour_place[i]);
                (keyed(v, null, desc, false), 0.0)
            }
            Order::Usd => (
                keyed(c.p_price[i] as f64, c.p_price[i] < 0, desc, !desc),
                0.0,
            ),
            Order::ShopPrice => {
                let lowest = low.as_ref().and_then(|low| low.get(key_of(i)));
                (
                    keyed(lowest.unwrap_or(0) as f64, lowest.is_none(), desc, false),
                    0.0,
                )
            }
        };
        let tail = u64::from(c.p_name_rank[i]) << 44
            | u64::from(c.card_rank[c.p_card[i] as usize]) << 26
            | u64::from(!st) << 25
            | future(i) << 24
            | u64::from(c.rank_tail[i]);
        let key = Key { k1, k2, tail, i };
        if heap.len() < need_n {
            heap.push(key);
        } else if heap.peek().is_some_and(|top| key < *top) {
            heap.pop();
            heap.push(key);
        }
    }
    drop(low);
    let sorted = heap.into_sorted_vec();
    let page_rows = &sorted[start_at.min(sorted.len())..];

    rep_of.clear();
    let mut own_rows: Vec<(usize, u32)> = Vec::new();
    for (x, key) in page_rows.iter().enumerate() {
        match key_of(key.i) {
            k if k < shared => rep_of.put(k, x as u32),
            _ => own_rows.push((key.i, x as u32)),
        }
    }
    own_rows.sort_unstable();
    let row_of = |i: usize| match key_of(i) {
        k if k < shared => rep_of.get(k),
        _ => own_rows
            .binary_search_by_key(&i, |&(p, _)| p)
            .ok()
            .map(|at| own_rows[at].1),
    };
    let shops = s.shop_id.len();
    let mut shop_cents: Vec<Option<i64>> = vec![None; page_rows.len() * shops];
    if !page_rows.is_empty() {
        for l in ones(&fitting) {
            let Some(slot) = row_of(s.stock_printing[l] as usize) else {
                continue;
            };
            let at = slot as usize * shops + s.stock_shop[l] as usize;
            let cents = s.stock_price_cents[l];
            match shop_cents[at] {
                None => shop_cents[at] = Some(cents),
                Some(cur) if cents >= 0 && (cur < 0 || cents < cur) => shop_cents[at] = Some(cents),
                Some(_) => {}
            }
        }
    }

    put!(
        out,
        "\"ok\":true,\"total\":{total},\"leftOut\":{left_out},\"rows\":["
    );
    let text = |id: i32| (id >= 0).then(|| q.text(id as usize));
    let mut order_k: Vec<usize> = Vec::with_capacity(shops);
    for (x, key) in page_rows.iter().enumerate() {
        let i = key.i;
        if x > 0 {
            out.push(b',');
        }
        out.push(b'[');
        json_out::uuid(out, &c.card_key[c.p_card[i] as usize]);
        out.extend_from_slice(if c.p_oracle_null[i] != 0 {
            b",0,"
        } else {
            b",1,"
        });
        json_out::str_or_null(out, text(c.p_name[i]));
        out.push(b',');
        json_out::uuid(out, &c.p_sid[i]);
        out.push(b',');
        json_out::str_or_null(out, text(c.p_set_code[i]));
        out.push(b',');
        json_out::str_or_null(out, text(c.p_collector_number[i]));
        out.push(b',');
        json_out::iso_day(out, c.p_released[i]);
        put!(out, ",{}", u8::from(get(&in_stock, i)));
        order_k.clear();
        order_k.extend((0..shops).filter(|&k| shop_cents[x * shops + k].is_some()));
        order_k.sort_by(|&u, &v| {
            let (du, dv) = (area.miles[u], area.miles[v]);
            if du != dv && !(du.is_nan() && dv.is_nan()) {
                if du.is_nan() {
                    Ordering::Greater
                } else if dv.is_nan() {
                    Ordering::Less
                } else {
                    du.partial_cmp(&dv).unwrap()
                }
            } else {
                s.shop_slug_rank[u].cmp(&s.shop_slug_rank[v])
            }
        });
        for &k in &order_k {
            put!(out, ",{k},");
            json_out::price(out, shop_cents[x * shops + k].unwrap());
        }
        out.push(b']');
    }
    out.push(b']');
    out.extend_from_slice(b",\"areaShops\":[");
    for (z, k) in (0..shops).filter(|&k| area.inside[k]).enumerate() {
        if z > 0 {
            out.push(b',');
        }
        put!(out, "[{k},");
        json_out::float8(out, area.miles[k]);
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
    allowed: &Rc<Bits>,
    out: &mut Vec<u8>,
) -> Res<()> {
    if q.clock.expired() {
        return Err(Stop::TimedOut);
    }
    let c = q.c;
    let mut every = allowed.clone();
    let mut some_has_all = true;
    for word in need_arr(dym, "words")? {
        if !some_has_all {
            break;
        }
        let leaf = number(Some(word))?;
        if !(0.0..leaves.len() as f64).contains(&leaf) {
            return fail("dym word out of range");
        }
        let r = leaf_tri(q, leaf as usize, &leaves[leaf as usize].p, &every)?;
        let next: Bits = every.iter().zip(r.t.iter()).map(|(e, t)| e & t).collect();
        some_has_all = next.iter().any(|&x| x != 0);
        every = Rc::new(next);
    }
    if some_has_all {
        out.extend_from_slice(b",\"dym\":null");
        return Ok(());
    }
    let tris = match dym.get("folded").and_then(Value::as_str) {
        Some(folded) => trigram_set(folded),
        None => {
            let mut tris = need_arr(dym, "foldedTris")?
                .iter()
                .map(|t| number(Some(t)).map(|t| t as i32))
                .collect::<Res<Vec<i32>>>()?;
            tris.sort_unstable();
            tris.dedup();
            tris
        }
    };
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
    let mut named = Memo::new(q.strings());
    out.extend_from_slice(b",\"dym\":[");
    let mut listed = 0;
    for i in 0..q.n {
        q.clock.tick()?;
        let folded = c.p_folded_name[i];
        if folded < 0 || passes.get(folded as usize) != Some(true) || !get(allowed, i) {
            continue;
        }
        let name = c.p_name[i];
        if name < 0 || named.get(name as usize) == Some(true) {
            continue;
        }
        named.put(name as usize, true);
        if listed > 0 {
            out.push(b',');
        }
        listed += 1;
        json_out::str(out, q.text(name as usize));
    }
    out.push(b']');
    Ok(())
}
