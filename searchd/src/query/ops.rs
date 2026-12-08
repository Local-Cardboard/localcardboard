//! Leaf ops: the client compiles each search term into one, as JSON; these read them.

use serde_json::Value;

use super::matcher::Matcher;
use super::{Q, Res, Stop, fail, flag, need, need_arr, need_num, need_str, number};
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
}

#[derive(Clone, Copy, PartialEq)]
pub enum Side {
    Pow,
    Tou,
    Loy,
    Mv,
    /// Power plus toughness.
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

/// A comparison with a number, or with another side of the same card (`pow>tou`).
#[derive(Clone, Copy)]
pub struct By {
    pub cmp: Cmp,
    pub against: Against,
}

#[derive(Clone, Copy)]
pub enum Against {
    Number(f64),
    Stat(Side),
}

impl By {
    fn read(j: &Value) -> Res<By> {
        let cmp = Cmp::read(j.get("cmp"))?;
        let against = match j.get("stat").and_then(Value::as_str) {
            Some(_) => Against::Stat(Side::read(j.get("stat"))?),
            None => Against::Number(number(j.get("n"))?),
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
}

/// A colour (or produced mana) truth table: entry `bits` says whether a value holding
/// those colour bits passes.
pub type Table = Box<[bool; 256]>;

pub enum Op<'a> {
    Const(u8),
    Closed(usize),
    NameExact {
        matched: i64,
        folded: i64,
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
    /// `at` is the column's place in TEXT_COLUMNS.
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
        id: i64,
    },
    ColourId(Table),
    ColourFaces(Table),
    Produced(Table),
    Mana {
        cmp: Cmp,
        generic: u128,
        symbols: Vec<(Vec<u8>, i64)>,
    },
    Side {
        side: Side,
        by: By,
    },
    MvParity {
        rem: f64,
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
    OwnSetIn(Vec<bool>),
    RarityIn {
        rarity: i64,
        sld: i64,
        left_out: Vec<bool>,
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
    /// None: any language.
    Lang(Option<i64>),
    // The pair side of copy words, over stock lines.
    PFinish(u8),
    /// An id into stock.langs (-3 for one the stock doesn't have); None: any language.
    PLang(Option<i64>),
    PUsd(By),
    PShopPrice(By),
    PShop(Vec<bool>),
}

/// The highest a mana count goes before it stops counting.
const MANA_CAP: u128 = 1 << 120;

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

/// The columns a text op reads, by name; a column's place here keys its marks in
/// `LoadedSnapshot::marks`.
pub const TEXT_COLUMNS: [&str; 13] = [
    "name",
    "typeLine",
    "foldedKeywords",
    "foldedArtist",
    "border",
    "collectorNumber",
    "fOracle",
    "fFull",
    "fTilde",
    "fTildeFull",
    "fFlavor",
    "watermarks",
    "games",
];

impl<'a> Op<'a> {
    pub fn read(q: &Q<'a>, j: &Value) -> Res<Op<'a>> {
        let c = q.c;
        let at_of = |name: &str| TEXT_COLUMNS.iter().position(|&n| n == name).unwrap_or(0);
        let str_col = |name: &str| -> Res<&'a [i32]> {
            Ok(match name {
                "name" => c.p_name,
                "typeLine" => c.p_type_line,
                "foldedKeywords" => c.p_folded_keywords,
                "foldedArtist" => c.p_folded_artist,
                "border" => c.p_border,
                "collectorNumber" => c.p_collector_number,
                _ => return fail("unknown string column"),
            })
        };
        let tup_col = |name: &str| -> Res<&'a [i32]> {
            Ok(match name {
                "fOracle" => c.p_f_oracle,
                "fFull" => c.p_f_full,
                "fTilde" => c.p_f_tilde,
                "fTildeFull" => c.p_f_tilde_full,
                "fFlavor" => c.p_f_flavor,
                "watermarks" => c.p_watermarks,
                "games" => c.p_games,
                _ => return fail("unknown tuple column"),
            })
        };
        let sid = |key: &str| -> Res<i64> { Ok(q.str_id(need_str(j, key)?.as_bytes())) };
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
                matched: Some(sid("matched")?).filter(|&id| id >= 0).unwrap_or(-2),
                folded: Some(sid("folded")?).filter(|&id| id >= 0).unwrap_or(-2),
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
            "strcol" => Op::StrCol {
                col: str_col(need_str(j, "col")?)?,
                at: at_of(need_str(j, "col")?),
                m: Matcher::read(q, need(j, "m")?)?,
            },
            "faces" => Op::Faces {
                col: tup_col(need_str(j, "col")?)?,
                at: at_of(need_str(j, "col")?),
                m: Matcher::read(q, need(j, "m")?)?,
            },
            "flavorRegex" => Op::FlavorRe(Matcher::read(q, need(j, "m")?)?),
            "typeKnown" => Op::TypeKnown {
                line: Matcher::read(q, need(j, "line")?)?,
                given: Matcher::read(q, need(j, "given")?)?,
            },
            "tupleHas" => Op::TupleHas {
                col: tup_col(need_str(j, "col")?)?,
                id: sid("s")?,
            },
            "colourId" => Op::ColourId(table(j.get("table"))?),
            "colourFaces" => Op::ColourFaces(table(j.get("table"))?),
            "produced" => Op::Produced(table(j.get("table"))?),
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
            "side" => Op::Side {
                side: Side::read(j.get("side"))?,
                by: By::read(j)?,
            },
            "mvParity" => Op::MvParity {
                rem: int(need_num(j, "rem")?) as f64,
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
                    let id = q.str_id(code.as_bytes());
                    if id >= 0 {
                        ids.push(id as i32);
                    }
                }
                Op::SetIn(ids)
            }
            "cardsWhose" => Op::CardsWhose(Box::new(Op::read(q, need(j, "sub")?)?)),
            "ownSetIn" => Op::OwnSetIn(mask(need_arr(j, "sets")?, 32768, "set")?),
            "rarityIn" => Op::RarityIn {
                rarity: sid("rarity")?,
                sld: q.loaded.sld,
                left_out: mask(need_arr(j, "leftOut")?, 32768, "set")?,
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
            "lang" => Op::Lang(j.get("code").and_then(Value::as_str).map(|code| {
                Some(q.str_id(code.as_bytes()))
                    .filter(|&id| id >= 0)
                    .unwrap_or(-3)
            })),
            "pLang" => Op::PLang(
                j.get("code")
                    .and_then(Value::as_str)
                    .map(|code| stock_lang(q, code.as_bytes())),
            ),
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

/// A language's id in the stock's own language strings; -3 when the stock has none.
fn stock_lang(q: &Q, code: &[u8]) -> i64 {
    let s = q.s;
    let langs = s.stock_langs_off.len().saturating_sub(1);
    let text = |k: usize| {
        &s.stock_langs_bytes[s.stock_langs_off[k] as usize..s.stock_langs_off[k + 1] as usize]
    };
    let (mut lo, mut hi) = (0, langs);
    while lo < hi {
        let mid = (lo + hi) / 2;
        match text(mid).cmp(code) {
            std::cmp::Ordering::Equal => return mid as i64,
            std::cmp::Ordering::Less => lo = mid + 1,
            std::cmp::Ordering::Greater => hi = mid,
        }
    }
    -3
}
