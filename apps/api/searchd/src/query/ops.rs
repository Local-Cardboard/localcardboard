use std::cmp::Ordering;

use serde_json::Value;

use super::decimal::ExactNumber;
use super::matcher::Matcher;
use super::{Q, Res, Stop, fail, flag, need, need_arr, need_num, need_str, number};
use crate::layout::CardIndex;
use crate::loaded;

#[derive(Clone, Copy, PartialEq)]
pub enum Cmp {
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
}

impl Cmp {
    fn read(v: Option<&Value>) -> Res<Cmp> {
        Ok(match v.and_then(Value::as_str) {
            Some(":" | "=") => Cmp::Eq,
            Some("!=") => Cmp::Ne,
            Some("<") => Cmp::Lt,
            Some("<=") => Cmp::Le,
            Some(">") => Cmp::Gt,
            Some(">=") => Cmp::Ge,
            Some(_) => return fail("unknown comparison"),
            None => return fail("comparison missing"),
        })
    }

    #[inline]
    pub fn test(self, a: f64, b: f64) -> bool {
        match self {
            Cmp::Eq => a == b,
            Cmp::Ne => a != b,
            Cmp::Lt => a < b,
            Cmp::Le => a <= b,
            Cmp::Gt => a > b,
            Cmp::Ge => a >= b,
        }
    }

    #[inline]
    pub fn test_ord(self, ord: Ordering) -> bool {
        match self {
            Cmp::Eq => ord.is_eq(),
            Cmp::Ne => ord.is_ne(),
            Cmp::Lt => ord.is_lt(),
            Cmp::Le => ord.is_le(),
            Cmp::Gt => ord.is_gt(),
            Cmp::Ge => ord.is_ge(),
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Side {
    Pow,
    Tou,
    Loy,
    Mv,
    Pt,
}

impl Side {
    fn read(v: Option<&Value>) -> Res<Side> {
        Ok(match v.and_then(Value::as_str) {
            Some("pow") => Side::Pow,
            Some("tou") => Side::Tou,
            Some("loy") => Side::Loy,
            Some("mv") => Side::Mv,
            Some("pt") => Side::Pt,
            Some(_) => return fail("unknown side"),
            None => return fail("side missing"),
        })
    }
}

#[derive(Clone, Copy)]
pub struct By {
    pub cmp: Cmp,
    pub against: Against,
}

#[derive(Clone, Copy)]
pub enum Against {
    Number(ExactNumber),
    Stat(Side),
}

impl By {
    fn read(j: &Value) -> Res<By> {
        let cmp = Cmp::read(j.get("cmp"))?;
        let against = match j.get("stat").and_then(Value::as_str) {
            Some(_) => Against::Stat(Side::read(j.get("stat"))?),
            None => Against::Number(ExactNumber::read(j.get("n"))?),
        };
        Ok(By { cmp, against })
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum NumCol {
    Artists,
    Year,
    CollectorValue,
    Prints,
    PaperPrints,
    Sets,
    PaperSets,
    Illustrations,
    Edhrec,
}

pub type Table = Box<[bool; 256]>;

pub enum Op<'a> {
    Const(u8),
    Closed(usize),
    NameExact {
        matched: Option<i32>,
        folded: Option<i32>,
    },
    NameQuoted {
        folded: Vec<u8>,
        typed: Vec<u8>,
        trigram: bool,
    },
    NamePlain {
        folded: Vec<u8>,
        matched: Vec<u8>,
        trigram: bool,
        more: bool,
    },
    StrCol {
        col: &'a [i32],
        at: usize,
        m: Matcher,
    },
    Faces {
        col: &'a [i32],
        at: usize,
        m: Matcher,
    },
    FlavorRe(Matcher),
    TypeKnown {
        line: Matcher,
        given: Matcher,
    },
    TupleHas {
        col: &'a [i32],
        at: usize,
        id: Option<i32>,
    },
    /// The colour values a truth table allows.
    Colours(CardIndex, Table),
    Mana {
        cmp: Cmp,
        generic: u128,
        symbols: Vec<(Vec<u8>, i64)>,
    },
    Devotion {
        cmp: Cmp,
        mask: u8,
        count: i64,
    },
    Side {
        side: Side,
        by: By,
    },
    MvParity {
        odd: bool,
        neg: bool,
    },
    Num {
        col: NumCol,
        by: By,
    },
    Date {
        cmp: Cmp,
        first: i32,
        last: i32,
    },
    SetIn(Vec<i32>),
    CardsWhose(Box<Op<'a>>),
    OwnSetIn(Vec<u32>),
    RarityIn {
        rarity: Option<i32>,
        sld: Option<i32>,
        left_out: Vec<u32>,
    },
    Tag {
        art: bool,
        key: Vec<u8>,
    },
    Price {
        col: &'a [i64],
        by: By,
    },
    OracleId(Option<[u8; 16]>),
    Lang(LangFilter),
    PFinish(u8),
    PLang(LangFilter),
    PUsd(By),
    PShopPrice(By),
    PShop(Vec<bool>),
}

#[derive(Clone, Copy, PartialEq)]
pub enum LangFilter {
    Any,
    Known(i32),
    Unknown,
}

impl LangFilter {
    fn read(j: &Value, find: impl FnOnce(&[u8]) -> Option<i32>) -> LangFilter {
        match j.get("code").and_then(Value::as_str) {
            None => LangFilter::Any,
            Some(code) => find(code.as_bytes()).map_or(LangFilter::Unknown, LangFilter::Known),
        }
    }
}

pub const MANA_CAP: u128 = 1 << 120;

pub fn big_of(s: &str) -> u128 {
    let mut v: u128 = 0;
    for d in s.bytes().filter(u8::is_ascii_digit) {
        v = (v * 10 + u128::from(d - b'0')).min(MANA_CAP);
    }
    v
}

fn table(v: Option<&Value>) -> Res<Table> {
    let Some(s) = v.and_then(Value::as_str).filter(|s| s.len() == 256) else {
        return fail("truth table isn't 256 long");
    };
    let mut out = Box::new([false; 256]);
    for (k, c) in s.bytes().enumerate() {
        out[k] = c == b'1';
    }
    Ok(out)
}

fn int(v: f64) -> i64 {
    v as i64
}

pub fn colour_bit(b: u8) -> u8 {
    match b {
        b'W' => 1,
        b'U' => 2,
        b'B' => 4,
        b'R' => 8,
        b'G' => 16,
        _ => 0,
    }
}

fn colour_mask(colours: &str) -> Res<u8> {
    if colours.is_empty() {
        return fail("devotion colours missing");
    }
    colours.bytes().try_fold(0, |mask, c| match colour_bit(c) {
        0 => fail("unknown devotion colour"),
        bit => Ok(mask | bit),
    })
}

fn mask(items: &[Value], size: usize, what: &str) -> Res<Vec<bool>> {
    let mut out = vec![false; size];
    for item in items {
        let at = number(Some(item))?;
        if !(0.0..size as f64).contains(&at) {
            return fail(format!("bad {what} index"));
        }
        out[at as usize] = true;
    }
    Ok(out)
}

fn set_ids(items: &[Value]) -> Res<Vec<u32>> {
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let at = number(Some(item))?;
        if !(0.0..32768.0).contains(&at) {
            return fail("bad set index");
        }
        out.push(at as u32);
    }
    out.sort_unstable();
    out.dedup();
    Ok(out)
}

pub const STR_COLUMNS: usize = 6;
pub const FACE_COLUMNS: usize = 7;
/// Positions of the face text columns in `Op::Faces`.
pub const ORACLE_TEXT: usize = 0;
pub const FULL_ORACLE_TEXT: usize = 1;
pub const TILDE_ORACLE_TEXT: usize = 2;
pub const TILDE_FULL_ORACLE_TEXT: usize = 3;
pub const FLAVOR_TEXT: usize = 4;
/// Where `watermarks` and `games` are among the face columns.
pub const WATERMARKS: usize = 5;
pub const GAMES: usize = 6;
/// Positions among the string columns.
pub const STR_NAME: usize = 0;
pub const STR_TYPE_LINE: usize = 1;
pub const STR_FOLDED_KEYWORDS: usize = 2;
pub const STR_FOLDED_ARTIST: usize = 3;
pub const STR_COLLECTOR_NUMBER: usize = 5;

fn column<'a, const N: usize>(
    cols: [(&str, &'a [i32]); N],
    name: &str,
    unknown: &str,
) -> Res<(&'a [i32], usize)> {
    match cols.iter().position(|&(n, _)| n == name) {
        Some(at) => Ok((cols[at].1, at)),
        None => fail(unknown),
    }
}

impl<'a> Op<'a> {
    pub fn read(q: &Q<'a>, j: &Value) -> Res<Op<'a>> {
        let c = q.c;
        let str_col = |name: &str| {
            let cols: [(&str, &'a [i32]); STR_COLUMNS] = [
                ("name", c.p_name),
                ("typeLine", c.p_type_line),
                ("foldedKeywords", c.p_folded_keywords),
                ("foldedArtist", c.p_folded_artist),
                ("border", c.p_border),
                ("collectorNumber", c.p_collector_number),
            ];
            column(cols, name, "unknown string column")
        };
        let face_col = |name: &str| {
            let cols: [(&str, &'a [i32]); FACE_COLUMNS] = [
                ("fOracle", c.p_f_oracle),
                ("fFull", c.p_f_full),
                ("fTilde", c.p_f_tilde),
                ("fTildeFull", c.p_f_tilde_full),
                ("fFlavor", c.p_f_flavor),
                ("watermarks", c.p_watermarks),
                ("games", c.p_games),
            ];
            column(cols, name, "unknown tuple column")
        };
        let sid = |key: &str| -> Res<Option<i32>> { Ok(q.str_id(need_str(j, key)?.as_bytes())) };
        let k = need_str(j, "op")?;
        Ok(match k {
            "const" => Op::Const(int(need_num(j, "v")?) as u8),
            "closed" => {
                let at = need_num(j, "k")?;
                let terms = c.closed_null_index.len();
                if !(0.0..terms as f64).contains(&at) {
                    return fail("no such closed term");
                }
                Op::Closed(at as usize)
            }
            "nameExact" => Op::NameExact {
                matched: sid("matched")?,
                folded: sid("folded")?,
            },
            "nameQuoted" => Op::NameQuoted {
                folded: need_str(j, "folded")?.as_bytes().to_vec(),
                typed: need_str(j, "typed")?.as_bytes().to_vec(),
                trigram: flag(j, "trigram"),
            },
            "namePlain" => Op::NamePlain {
                folded: need_str(j, "folded")?.as_bytes().to_vec(),
                matched: need_str(j, "matched")?.as_bytes().to_vec(),
                trigram: flag(j, "trigram"),
                more: flag(j, "more"),
            },
            "strcol" => {
                let (col, at) = str_col(need_str(j, "col")?)?;
                Op::StrCol {
                    col,
                    at,
                    m: Matcher::read(q, need(j, "m")?)?,
                }
            }
            "faces" => {
                let (col, at) = face_col(need_str(j, "col")?)?;
                Op::Faces {
                    col,
                    at,
                    m: Matcher::read(q, need(j, "m")?)?,
                }
            }
            "flavorRegex" => Op::FlavorRe(Matcher::read(q, need(j, "m")?)?),
            "typeKnown" => Op::TypeKnown {
                line: Matcher::read(q, need(j, "line")?)?,
                given: Matcher::read(q, need(j, "given")?)?,
            },
            "tupleHas" => {
                let (col, at) = face_col(need_str(j, "col")?)?;
                Op::TupleHas {
                    col,
                    at,
                    id: sid("s")?,
                }
            }
            "colourId" => Op::Colours(CardIndex::Identity, table(j.get("table"))?),
            "colourFaces" => Op::Colours(CardIndex::FaceColours, table(j.get("table"))?),
            "produced" => Op::Colours(CardIndex::Mana, table(j.get("table"))?),
            "mana" => {
                let mut symbols = Vec::new();
                for pair in need_arr(j, "symbols")? {
                    let (Some(sym), Some(count)) =
                        (pair.get(0).and_then(Value::as_str), pair.get(1))
                    else {
                        return fail("bad mana symbol");
                    };
                    if sym.is_empty() {
                        return fail("empty mana symbol");
                    }
                    symbols.push((sym.as_bytes().to_vec(), int(number(Some(count))?)));
                }
                Op::Mana {
                    cmp: Cmp::read(j.get("cmp"))?,
                    generic: big_of(need_str(j, "generic")?),
                    symbols,
                }
            }
            "devotion" => Op::Devotion {
                cmp: Cmp::read(j.get("cmp"))?,
                mask: colour_mask(need_str(j, "colours")?)?,
                count: int(need_num(j, "count")?),
            },
            "side" => Op::Side {
                side: Side::read(j.get("side"))?,
                by: By::read(j)?,
            },
            "mvParity" => Op::MvParity {
                odd: match int(need_num(j, "rem")?) {
                    rest @ 0..=1 => rest == 1,
                    _ => return fail("a mana value is even or odd"),
                },
                neg: flag(j, "neg"),
            },
            "num" => Op::Num {
                col: match need_str(j, "col")? {
                    "artistCount" => NumCol::Artists,
                    "year" => NumCol::Year,
                    "collectorValue" => NumCol::CollectorValue,
                    "printCount" => NumCol::Prints,
                    "paperPrintCount" => NumCol::PaperPrints,
                    "setCount" => NumCol::Sets,
                    "paperSetCount" => NumCol::PaperSets,
                    "illustrationCount" => NumCol::Illustrations,
                    "edhrec" => NumCol::Edhrec,
                    _ => return fail("unknown number column"),
                },
                by: By::read(j)?,
            },
            "date" => Op::Date {
                cmp: Cmp::read(j.get("cmp"))?,
                first: int(number(j.get("first"))?) as i32,
                last: int(number(j.get("last"))?) as i32,
            },
            "setIn" => {
                let mut ids = Vec::new();
                for code in need_arr(j, "codes")? {
                    let Some(code) = code.as_str() else {
                        return fail("set code isn't a string");
                    };
                    ids.extend(q.str_id(code.as_bytes()));
                }
                Op::SetIn(ids)
            }
            "cardsWhose" => Op::CardsWhose(Box::new(Op::read(q, need(j, "sub")?)?)),
            "ownSetIn" => Op::OwnSetIn(set_ids(need_arr(j, "sets")?)?),
            "rarityIn" => Op::RarityIn {
                rarity: sid("rarity")?,
                sld: q.loaded.card_part.sld,
                left_out: set_ids(need_arr(j, "leftOut")?)?,
            },
            "tag" => Op::Tag {
                art: need_str(j, "kind")? != "function",
                key: need_str(j, "key")?.as_bytes().to_vec(),
            },
            "price" => Op::Price {
                col: match need_str(j, "col")? {
                    "price" => c.p_price,
                    "priceFoil" => c.p_price_foil,
                    _ => return fail("unknown column"),
                },
                by: By::read(j)?,
            },
            "oracleId" => {
                let want = need_str(j, "want")?;
                let lower = want.bytes().all(|b| !b.is_ascii_uppercase());
                Op::OracleId(loaded::parse_uuid(want).filter(|_| lower))
            }
            "lang" => match LangFilter::read(j, |code| q.str_id(code)) {
                LangFilter::Any => Op::Const(super::T),
                want => Op::Lang(want),
            },
            "pLang" => Op::PLang(LangFilter::read(j, |code| stock_lang(q, code))),
            "pFinish" => Op::PFinish(int(need_num(j, "bit")?) as u8),
            "pUsd" => Op::PUsd(By::read(j)?),
            "pShopPrice" => Op::PShopPrice(By::read(j)?),
            "pShop" => Op::PShop(mask(need_arr(j, "shops")?, q.s.shop_id.len(), "shop")?),
            _ => return Err(Stop::Fail(format!("unknown op {k}"))),
        })
    }

    pub fn is_pair(&self) -> bool {
        matches!(
            self,
            Op::PFinish(_) | Op::PLang(_) | Op::PUsd(_) | Op::PShopPrice(_) | Op::PShop(_)
        )
    }
}

fn stock_lang(q: &Q, code: &[u8]) -> Option<i32> {
    loaded::pool_find(q.s.stock_langs_off, q.s.stock_langs_bytes, code)
}
