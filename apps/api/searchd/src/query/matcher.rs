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
    Inc(Box<Inc>),
    Eq(Option<i32>),
    Cn(Vec<u8>),
}

pub struct Re {
    source: String,
    icase: bool,
    minus: bool,
    lit: Option<String>,
    compiled: OnceCell<Result<CompiledRe, Stop>>,
}

struct CompiledRe {
    translated: Translated,
    engine: OnceCell<Result<Engine, CompileError>>,
    twin: Option<(Translated, OnceCell<Result<Engine, CompileError>>)>,
    literal: Option<CiFinder>,
    literal_ks: bool,
    pure: bool,
}

pub struct Ilike {
    needle: String,
    minus: bool,
    ascii: bool,
    ks: bool,
    compiled: OnceCell<Result<CompiledIlike, Stop>>,
}

struct CompiledIlike {
    finder: Option<CiFinder>,
    pattern: Option<Engine>,
}

pub struct Inc {
    needle: Vec<u8>,
    finder: OnceCell<memmem::Finder<'static>>,
}

impl Matcher {
    pub fn read(q: &Q, j: &Value) -> Res<Matcher> {
        let minus = flag(j, "minus");
        Ok(match need_str(j, "k")? {
            "false" => Matcher::False,
            "re" => {
                let source = need_str(j, "src")?.to_owned();
                let icase = flag(j, "icase");
                let lit = j
                    .get("lit")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty() && s.is_ascii())
                    .map(str::to_owned);
                Matcher::Re(Box::new(Re {
                    source,
                    icase,
                    minus,
                    lit,
                    compiled: OnceCell::new(),
                }))
            }
            "ilike" => {
                let needle = need_str(j, "s")?.to_owned();
                let ascii = needle.is_ascii();
                let ks = ascii
                    && needle
                        .bytes()
                        .any(|c| matches!(c.to_ascii_lowercase(), b'k' | b's'));
                Matcher::Ilike(Box::new(Ilike {
                    needle,
                    minus,
                    ascii,
                    ks,
                    compiled: OnceCell::new(),
                }))
            }
            "inc" => Matcher::Inc(Box::new(Inc {
                needle: need_str(j, "s")?.as_bytes().to_vec(),
                finder: OnceCell::new(),
            })),
            "eq" => Matcher::Eq(q.str_id(need_str(j, "s")?.as_bytes())),
            "cn" => Matcher::Cn(need_str(j, "s")?.as_bytes().to_vec()),
            _ => return fail("unknown matcher"),
        })
    }

    pub fn re_parts(&self) -> Option<(&str, bool, bool)> {
        match self {
            Matcher::Re(re) => Some((&re.source, re.icase, re.minus)),
            _ => None,
        }
    }

    /// The lowercase text this finds in any case, if it's letters and digits alone, so
    /// that it's always part of one word.
    pub fn word_part(&self) -> Option<Vec<u8>> {
        let Matcher::Ilike(like) = self else {
            return None;
        };
        let part = like.needle.to_ascii_lowercase().into_bytes();
        (!part.is_empty() && part.iter().all(u8::is_ascii_alphanumeric)).then_some(part)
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
    fn compile(&self) -> Res<&CompiledRe> {
        let state = self.compiled.get_or_init(|| {
            let translated = regex_engine::translate(&self.source, self.icase)
                .map_err(|problem| Stop::Fail(format!("invalid pattern: {problem}")))?;
            let mut literal = translated.literal.clone().map(String::into_bytes);
            let mut pure = translated.pure;
            if let Some(lit) = &self.lit {
                literal = Some(lit.to_ascii_lowercase().into_bytes());
                pure = false;
            }
            let literal_ks = literal.as_ref().is_some_and(|l| {
                l.iter()
                    .any(|&c| matches!(c.to_ascii_lowercase(), b'k' | b's'))
            });
            Ok(CompiledRe {
                twin: translated.linear_twin().map(|t| (t, OnceCell::new())),
                translated,
                engine: OnceCell::new(),
                literal: literal.map(|l| ci_finder(&l)).transpose()?,
                literal_ks,
                pure,
            })
        });
        state.as_ref().map_err(Clone::clone)
    }

    fn test(&self, clock: &mut Clock, text: &[u8], ascii: bool) -> Res<bool> {
        let re = self.compile()?;
        clock.tick()?;
        let engine = match &re.twin {
            Some((twin, cell)) if ascii || !regex_engine::words_differ(text) => {
                compiled(cell, twin)?
            }
            _ => compiled(&re.engine, &re.translated)?,
        };
        engine
            .is_match(text)
            .map_err(|regex_engine::TooSlow| Stop::TimedOut)
    }
}

impl Ilike {
    fn compile(&self) -> Res<&CompiledIlike> {
        let state = self.compiled.get_or_init(|| {
            let pattern = if !self.ascii || self.ks {
                let t = Translated {
                    source: regex::escape(&self.needle),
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
            Ok(CompiledIlike {
                finder: self
                    .ascii
                    .then(|| ci_finder(self.needle.as_bytes()))
                    .transpose()?,
                pattern,
            })
        });
        state.as_ref().map_err(Clone::clone)
    }
}

impl Inc {
    fn finder(&self) -> &memmem::Finder<'static> {
        self.finder
            .get_or_init(|| memmem::Finder::new(&self.needle).into_owned())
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
        Matcher::Inc(inc) => {
            clock.tick()?;
            Ok(inc.needle.is_empty() || inc.finder().find(loaded::text(c, id)).is_some())
        }
        Matcher::Cn(needle) => Ok(match c.cn_ids.binary_search(&(id as u32)) {
            Ok(at) => {
                &c.cn_bytes[c.cn_off[at] as usize..c.cn_off[at + 1] as usize] == needle.as_slice()
            }
            Err(_) => false,
        }),
        Matcher::Re(re) => {
            let compiled_re = re.compile()?;
            let ks = c.str_flags[id] & STR_HOLDS_KS != 0;
            let text = text_of(c, scratch, id, re.minus);
            // Only K and ſ fold to ASCII letters, so an ASCII search is exact unless the
            // text holds one of them and the literal a k or s.
            if let Some(literal) = &compiled_re.literal
                && !(compiled_re.literal_ks && ks)
            {
                clock.tick()?;
                let found = literal.find(text);
                if !found || compiled_re.pure {
                    return Ok(found);
                }
            }
            re.test(clock, text, c.str_flags[id] & STR_NOT_ASCII == 0)
        }
        Matcher::Ilike(like) => {
            let compiled_like = like.compile()?;
            let ks = c.str_flags[id] & STR_HOLDS_KS != 0;
            let text = text_of(c, scratch, id, like.minus);
            clock.tick()?;
            match (&compiled_like.finder, &compiled_like.pattern) {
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
