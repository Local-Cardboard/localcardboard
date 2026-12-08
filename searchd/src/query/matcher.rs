use std::cell::OnceCell;

use memchr::memmem;
use serde_json::Value;

use super::{Clock, Q, Res, Stop, fail, flag, need_str};
use crate::ci_find::CiFinder;
use crate::layout::{CardView, STR_HOLDS_KS, STR_HOLDS_MINUS, STR_NOT_ASCII};
use crate::loaded;
use crate::regex_engine::{self, CompileError, Engine, Translated};

pub enum Matcher {
    False,
    Re(Box<Re>),
    Ilike(Box<Ilike>),
    Inc(Box<memmem::Finder<'static>>),
    Eq(Option<i32>),
    Cn(Vec<u8>),
}

pub struct Re {
    pub translated: Translated,
    engine: OnceCell<Result<Engine, CompileError>>,
    twin: Option<(Translated, OnceCell<Result<Engine, CompileError>>)>,
    minus: bool,
    literal: Option<CiFinder>,
    literal_ks: bool,
    pure: bool,
}

pub struct Ilike {
    finder: Option<CiFinder>,
    minus: bool,
    ks: bool,
    pattern: Option<Engine>,
}

impl Matcher {
    pub fn read(q: &Q, j: &Value) -> Res<Matcher> {
        let minus = flag(j, "minus");
        Ok(match need_str(j, "k")? {
            "false" => Matcher::False,
            "re" => {
                let source = need_str(j, "src")?;
                let translated = regex_engine::translate(source, flag(j, "icase"))
                    .map_err(|problem| Stop::Fail(format!("invalid pattern: {problem}")))?;
                let (mut literal, mut pure) = (
                    translated.literal.clone().map(String::into_bytes),
                    translated.pure,
                );
                if let Some(lit) = j.get("lit").and_then(Value::as_str)
                    && !lit.is_empty()
                    && lit.is_ascii()
                {
                    literal = Some(lit.to_ascii_lowercase().into_bytes());
                    pure = flag(j, "pure") && translated.icase;
                }
                let literal_ks = literal.as_ref().is_some_and(|l| {
                    l.iter()
                        .any(|&c| matches!(c.to_ascii_lowercase(), b'k' | b's'))
                });
                Matcher::Re(Box::new(Re {
                    twin: translated.linear_twin().map(|t| (t, OnceCell::new())),
                    translated,
                    engine: OnceCell::new(),
                    minus,
                    literal: literal.map(|l| ci_finder(&l)).transpose()?,
                    literal_ks,
                    pure,
                }))
            }
            "ilike" => {
                let s = need_str(j, "s")?;
                let ascii = s.is_ascii();
                let ks = ascii
                    && s.bytes()
                        .any(|c| matches!(c.to_ascii_lowercase(), b'k' | b's'));
                let pattern = if !ascii || ks {
                    let t = Translated {
                        source: regex::escape(s),
                        icase: true,
                        backtracking: false,
                        linear_words: None,
                        literal: None,
                        pure: false,
                    };
                    Some(Engine::compile(&t).map_err(|_| Stop::TimedOut)?)
                } else {
                    None
                };
                Matcher::Ilike(Box::new(Ilike {
                    finder: ascii.then(|| ci_finder(s.as_bytes())).transpose()?,
                    minus,
                    ks,
                    pattern,
                }))
            }
            "inc" => Matcher::Inc(Box::new(
                memmem::Finder::new(need_str(j, "s")?.as_bytes()).into_owned(),
            )),
            "eq" => Matcher::Eq(q.str_id(need_str(j, "s")?.as_bytes())),
            "cn" => Matcher::Cn(need_str(j, "s")?.as_bytes().to_vec()),
            _ => return fail("unknown matcher"),
        })
    }
}

fn ci_finder(needle: &[u8]) -> Res<CiFinder> {
    CiFinder::new(needle).map_err(|e| Stop::Fail(format!("pattern doesn't compile: {e}")))
}

fn compiled<'e>(
    cell: &'e OnceCell<Result<Engine, CompileError>>,
    t: &Translated,
) -> Res<&'e Engine> {
    match cell.get_or_init(|| Engine::compile(t)) {
        Ok(engine) => Ok(engine),
        Err(CompileError::TooBig) => Err(Stop::TimedOut),
        Err(CompileError::Invalid(message)) => fail(format!("pattern doesn't compile: {message}")),
    }
}

impl Re {
    fn test(&self, clock: &mut Clock, text: &[u8], ascii: bool) -> Res<bool> {
        clock.tick()?;
        let engine = match &self.twin {
            Some((twin, cell)) if ascii || !regex_engine::words_differ(text) => {
                compiled(cell, twin)?
            }
            _ => compiled(&self.engine, &self.translated)?,
        };
        engine
            .is_match(text)
            .map_err(|regex_engine::TooSlow| Stop::TimedOut)
    }
}

fn text_of<'x>(c: &'x CardView<'x>, scratch: &'x mut Vec<u8>, id: usize, minus: bool) -> &'x [u8] {
    let text = loaded::text(c, id);
    if !minus || c.str_flags[id] & STR_HOLDS_MINUS == 0 {
        return text;
    }
    scratch.clear();
    let mut at = 0;
    while at < text.len() {
        if text[at..].starts_with("−".as_bytes()) {
            scratch.push(b'-');
            at += 3;
        } else {
            scratch.push(text[at]);
            at += 1;
        }
    }
    scratch
}

pub fn matches(
    c: &CardView<'_>,
    clock: &mut Clock,
    scratch: &mut Vec<u8>,
    m: &Matcher,
    id: usize,
) -> Res<bool> {
    match m {
        Matcher::False => Ok(false),
        Matcher::Eq(want) => Ok(want.is_some_and(|want| id == want as usize)),
        Matcher::Inc(finder) => {
            clock.tick()?;
            Ok(finder.needle().is_empty() || finder.find(loaded::text(c, id)).is_some())
        }
        Matcher::Cn(needle) => Ok(match c.cn_ids.binary_search(&(id as u32)) {
            Ok(at) => {
                &c.cn_bytes[c.cn_off[at] as usize..c.cn_off[at + 1] as usize] == needle.as_slice()
            }
            Err(_) => false,
        }),
        Matcher::Re(re) => {
            let ks = c.str_flags[id] & STR_HOLDS_KS != 0;
            let text = text_of(c, scratch, id, re.minus);
            // Only K and ſ fold to ASCII letters, so an ASCII search is exact unless the
            // text holds one of them and the literal a k or s.
            if let Some(literal) = &re.literal
                && !(re.literal_ks && ks)
            {
                clock.tick()?;
                let found = literal.find(text);
                if !found || re.pure {
                    return Ok(found);
                }
            }
            re.test(clock, text, c.str_flags[id] & STR_NOT_ASCII == 0)
        }
        Matcher::Ilike(like) => {
            let ks = c.str_flags[id] & STR_HOLDS_KS != 0;
            let text = text_of(c, scratch, id, like.minus);
            clock.tick()?;
            match (&like.finder, &like.pattern) {
                (Some(finder), _) if !(like.ks && ks) => Ok(finder.find(text)),
                (_, Some(pattern)) => pattern.is_match(text).map_err(|_| Stop::TimedOut),
                (Some(finder), None) => Ok(finder.find(text)),
                (None, None) => Ok(false),
            }
        }
    }
}

pub fn matches_raw(clock: &mut Clock, m: &Matcher, text: &[u8]) -> Res<bool> {
    match m {
        Matcher::Re(re) => re.test(clock, text, text.is_ascii()),
        Matcher::False => Ok(false),
        _ => fail("matcher can't test a joined text"),
    }
}
