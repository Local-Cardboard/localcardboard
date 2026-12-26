pub mod arts;
pub mod bits;
pub mod decimal;
pub mod eval;
pub mod indexes;
pub mod matcher;
pub mod mem_index;
pub mod name_index;
pub mod ops;
pub mod results;
pub mod rows;
pub mod runs;
pub mod search;
pub mod similarity;
pub mod sort;
pub mod texts;
pub mod tree;

use std::borrow::Cow;
use std::cell::OnceCell;
use std::ops::Range;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::layout::{CardView, StockView};
use crate::loaded::{self, LoadedSnapshot};
use crate::regex_engine::Budget;

pub use crate::layout::{TRI_FALSE as F, TRI_NULL as NUL, TRI_TRUE as T};

pub fn and3(a: u8, b: u8) -> u8 {
    if a == F || b == F {
        F
    } else if a == T && b == T {
        T
    } else {
        NUL
    }
}

pub fn or3(a: u8, b: u8) -> u8 {
    if a == T || b == T {
        T
    } else if a == F && b == F {
        F
    } else {
        NUL
    }
}

pub fn tri(b: bool) -> u8 {
    if b { T } else { F }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Stop {
    Fail(String),
    TimedOut,
}

pub type Res<T> = Result<T, Stop>;

pub fn fail<T>(message: impl Into<String>) -> Res<T> {
    Err(Stop::Fail(message.into()))
}

pub struct Clock {
    deadline: Instant,
    ticks: u32,
    /// What the search's patterns may still take.
    pub patterns: Budget,
}

impl Clock {
    pub fn new(limit: Duration) -> Clock {
        Clock {
            deadline: Instant::now() + limit,
            ticks: 0,
            patterns: Budget::default(),
        }
    }

    pub fn deadline(&self) -> Instant {
        self.deadline
    }

    pub fn capped(&self, limit: Duration) -> Clock {
        Clock {
            deadline: self.deadline.min(Instant::now() + limit),
            ticks: 0,
            patterns: Budget::default(),
        }
    }

    pub fn expired(&self) -> bool {
        Instant::now() > self.deadline
    }

    pub fn check(&self) -> Res<()> {
        if self.expired() {
            return Err(Stop::TimedOut);
        }
        Ok(())
    }

    #[inline]
    pub fn tick(&mut self) -> Res<()> {
        self.ticks = self.ticks.wrapping_add(1);
        if self.ticks & 255 == 0 && Instant::now() > self.deadline {
            return Err(Stop::TimedOut);
        }
        Ok(())
    }
}

pub type Bits = Vec<u64>;

#[inline]
pub fn get(bits: &[u64], i: usize) -> bool {
    (bits[i >> 6] >> (i & 63)) & 1 == 1
}

#[inline]
pub fn set(bits: &mut [u64], i: usize) {
    bits[i >> 6] |= 1 << (i & 63);
}

/// The first of `rows` that `bits` holds.
pub fn first_in(bits: &[u64], rows: Range<usize>) -> Option<usize> {
    let mut w = rows.start / 64;
    let mut word = bits.get(w)? & (!0 << (rows.start % 64));
    while word == 0 && (w + 1) * 64 < rows.end {
        w += 1;
        word = bits[w];
    }
    let row = w * 64 + word.trailing_zeros() as usize;
    (row < rows.end).then_some(row)
}

/// Rows `0..n`.
pub fn ones_below(n: usize) -> Bits {
    let mut all = vec![!0; n.div_ceil(64)];
    if !n.is_multiple_of(64) {
        all[n / 64] = (1 << (n % 64)) - 1;
    }
    all
}

pub fn ones(bits: &[u64]) -> impl Iterator<Item = usize> + '_ {
    bits.iter().enumerate().flat_map(|(w, &word)| {
        let mut m = word;
        std::iter::from_fn(move || {
            if m == 0 {
                return None;
            }
            let b = m.trailing_zeros() as usize;
            m &= m - 1;
            Some(w << 6 | b)
        })
    })
}

pub struct Memo {
    done: Bits,
    val: Bits,
}

impl Memo {
    pub fn new(n: usize) -> Memo {
        Memo {
            done: vec![0; n.div_ceil(64)],
            val: vec![0; n.div_ceil(64)],
        }
    }

    pub fn get(&self, id: usize) -> Option<bool> {
        get(&self.done, id).then(|| get(&self.val, id))
    }

    pub fn put(&mut self, id: usize, v: bool) {
        set(&mut self.done, id);
        if v {
            set(&mut self.val, id);
        }
    }
}

#[derive(Clone, Default)]
pub struct LeafMemo<'a> {
    pub t: Option<(Option<Bits>, Cow<'a, [u64]>)>,
    pub f: Option<(Option<Bits>, Cow<'a, [u64]>)>,
}

enum HiddenSpec {
    Default,
    Only(Vec<u32>),
}

pub struct Q<'a> {
    pub loaded: &'a LoadedSnapshot,
    pub c: &'a CardView<'a>,
    pub s: &'a StockView<'a>,
    pub n: usize,
    pub w: usize,
    pub wl: usize,
    pub today: i32,
    hidden_spec: HiddenSpec,
    hidden: OnceCell<Vec<bool>>,
    pub clock: Clock,
    pub scratch: Vec<u8>,
    pub memo: Vec<Option<LeafMemo<'a>>>,
}

impl<'a> Q<'a> {
    pub fn new(
        loaded: &'a LoadedSnapshot,
        c: &'a CardView<'a>,
        s: &'a StockView<'a>,
        req: &Value,
        clock: Clock,
    ) -> Res<Q<'a>> {
        let hidden_spec = match req.get("hidden").and_then(Value::as_array) {
            Some(named) => {
                let mut ids = Vec::new();
                for id in named.iter().filter_map(Value::as_str) {
                    if let Some(at) =
                        loaded::parse_uuid(id).and_then(|u| c.tag_id.binary_search(&u).ok())
                    {
                        ids.push(at as u32);
                    }
                }
                HiddenSpec::Only(ids)
            }
            None => HiddenSpec::Default,
        };
        Ok(Q {
            loaded,
            c,
            s,
            n: loaded.printings,
            w: loaded.words,
            wl: loaded.line_words,
            today: need_num(req, "today")? as i32,
            hidden_spec,
            hidden: OnceCell::new(),
            clock,
            scratch: Vec::new(),
            memo: Vec::new(),
        })
    }

    pub fn hidden_flags(&self) -> &[bool] {
        self.hidden.get_or_init(|| {
            let mut flags = vec![false; self.c.tag_id.len()];
            let ids = match &self.hidden_spec {
                HiddenSpec::Default => &self.loaded.hidden[..],
                HiddenSpec::Only(ids) => &ids[..],
            };
            for &at in ids {
                flags[at as usize] = true;
            }
            flags
        })
    }

    pub fn zeros(&self) -> Bits {
        vec![0; self.w]
    }

    pub fn line_zeros(&self) -> Bits {
        vec![0; self.wl]
    }

    pub fn all(&self) -> Bits {
        ones_below(self.n)
    }

    pub fn text(&self, id: usize) -> &'a [u8] {
        loaded::text(self.c, id)
    }

    pub fn str_id(&self, bytes: &[u8]) -> Option<i32> {
        loaded::str_id(self.c, bytes)
    }

    pub fn strings(&self) -> usize {
        self.c.str_off.len() - 1
    }

    pub fn tuples(&self) -> usize {
        self.c.tup_off.len() - 1
    }

    pub fn tuple(&self, t: usize) -> &'a [i32] {
        &self.c.tup_items[self.c.tup_off[t] as usize..self.c.tup_off[t + 1] as usize]
    }

    pub fn ntuple(&self, t: i32) -> &'a [f64] {
        if t < 0 {
            return &[];
        }
        let t = t as usize;
        &self.c.ntup_items[self.c.ntup_off[t] as usize..self.c.ntup_off[t + 1] as usize]
    }
}

/// Marks each tag the request names as hidden, or the snapshot's hidden tags when it names none.
pub fn hidden_tags(loaded: &LoadedSnapshot, c: &CardView, req: &Value) -> Vec<bool> {
    let mut hidden = vec![false; c.tag_id.len()];
    match req.get("hidden").and_then(Value::as_array) {
        Some(named) => {
            for id in named.iter().filter_map(Value::as_str) {
                if let Some(at) =
                    loaded::parse_uuid(id).and_then(|u| c.tag_id.binary_search(&u).ok())
                {
                    hidden[at] = true;
                }
            }
        }
        None => {
            for &at in &loaded.hidden {
                hidden[at as usize] = true;
            }
        }
    }
    hidden
}

pub fn need<'v>(o: &'v Value, key: &str) -> Res<&'v Value> {
    match o.get(key) {
        None | Some(Value::Null) => fail(format!("field {key} missing or mistyped")),
        Some(v) => Ok(v),
    }
}

pub fn need_str<'v>(o: &'v Value, key: &str) -> Res<&'v str> {
    need(o, key)?
        .as_str()
        .ok_or_else(|| Stop::Fail(format!("field {key} missing or mistyped")))
}

pub fn need_arr<'v>(o: &'v Value, key: &str) -> Res<&'v Vec<Value>> {
    need(o, key)?
        .as_array()
        .ok_or_else(|| Stop::Fail(format!("field {key} missing or mistyped")))
}

pub fn need_num(o: &Value, key: &str) -> Res<f64> {
    need(o, key)?
        .as_f64()
        .ok_or_else(|| Stop::Fail(format!("field {key} missing or mistyped")))
}

pub fn flag(o: &Value, key: &str) -> bool {
    o.get(key) == Some(&Value::Bool(true))
}

pub fn number(v: Option<&Value>) -> Res<f64> {
    match v {
        Some(Value::Number(n)) => Ok(n.as_f64().unwrap_or(f64::NAN)),
        Some(Value::String(s)) if s == "Infinity" => Ok(f64::INFINITY),
        Some(Value::String(s)) if s == "-Infinity" => Ok(f64::NEG_INFINITY),
        Some(Value::String(s)) if s == "NaN" => Ok(f64::NAN),
        _ => fail("number missing"),
    }
}

#[cfg(test)]
mod fast_path_fuzz;

#[cfg(test)]
mod properties;
