use std::cell::OnceCell;

use memchr::memmem;
use serde_json::Value;

use super::{Clock, Q, Res, Stop, fail, flag, need_str};
use crate::ci_find::{CiFinder, MultiCiFinder};
use crate::layout::{CardView, STR_HOLDS_MINUS, STR_LOWERS_TO_ASCII, STR_NOT_ASCII};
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

struct Prefilter {
    translated: Translated,
    has_words: bool,
    engine: OnceCell<Result<Engine, CompileError>>,
}

struct CompiledRe {
    translated: Translated,
    engine: OnceCell<Result<Engine, CompileError>>,
    twin: Option<(Translated, OnceCell<Result<Engine, CompileError>>)>,
    backref_prefilter: Option<Prefilter>,
    literal: Option<CiFinder>,
    pure: bool,
    alt_finder: Option<MultiCiFinder>,
    alt_pure: bool,
}

pub enum ReFastPath<'a> {
    /// Every branch is `\m<word>\M` or `\y<word>\y` (icase, ASCII alphanumeric).
    ExactWords(Vec<&'a str>),
    /// Every branch is a pure ASCII alphanumeric substring (icase).
    ExactAlnumSubstrs(Vec<&'a str>),
    /// Sound superset prefilter: every match must contain at least one of these
    /// non-empty lowercase ASCII alphanumeric substrings.
    AlnumPrefilter(Vec<String>),
}

pub struct Ilike {
    /// The text to find, in lowercase.
    needle: String,
    minus: bool,
    compiled: OnceCell<Result<CompiledIlike, Stop>>,
}

enum CompiledIlike {
    Ascii(CiFinder),
    Pattern(Engine),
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
            "ilike" => Matcher::Ilike(Box::new(Ilike {
                needle: lowercase(need_str(j, "s")?),
                minus,
                compiled: OnceCell::new(),
            })),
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

    pub fn alnum_fast_path(&self) -> Res<Option<ReFastPath<'_>>> {
        let Matcher::Re(re) = self else {
            return Ok(None);
        };
        re.alnum_fast_path()
    }

    pub fn inc_needle(&self) -> Option<(&[u8], &memmem::Finder<'static>)> {
        let Matcher::Inc(inc) = self else {
            return None;
        };
        Some((&inc.needle, inc.finder()))
    }

    /// The lowercase text this finds in any case, if it's letters and digits alone, so
    /// that it's always part of one word.
    pub fn word_part(&self) -> Option<Vec<u8>> {
        let Matcher::Ilike(like) = self else {
            return None;
        };
        let part = like.needle.as_bytes();
        (!part.is_empty() && part.iter().all(u8::is_ascii_alphanumeric)).then(|| part.to_vec())
    }
}

fn lowercase(text: &str) -> String {
    text.chars().map(regex_engine::lower).collect()
}

fn ci_finder(needle: &[u8]) -> Res<CiFinder> {
    CiFinder::new(needle).map_err(|e| Stop::Fail(format!("pattern doesn't compile: {e}")))
}

fn compiled<'e>(
    cell: &'e OnceCell<Result<Engine, CompileError>>,
    t: &Translated,
    clock: &mut Clock,
) -> Res<&'e Engine> {
    if cell.get().is_none() {
        // A big pattern takes a tenth of a second.
        clock.check()?;
    }
    match cell.get_or_init(|| Engine::compile_within(t, &mut clock.patterns)) {
        Ok(engine) => Ok(engine),
        Err(CompileError::TooBig) => Err(Stop::TimedOut),
        Err(CompileError::Invalid(message)) => fail(format!("pattern doesn't compile: {message}")),
    }
}

impl Re {
    fn compile(&self) -> Res<&CompiledRe> {
        let state = self.compiled.get_or_init(|| {
            let mut raw = regex_engine::translate(&self.source, self.icase)
                .map_err(|problem| Stop::Fail(format!("invalid pattern: {problem}")))?;
            let translated = raw.expanded.take().map(|b| *b).unwrap_or(raw);
            let mut literal = translated.literal.clone().map(String::into_bytes);
            let mut pure = translated.pure;
            let mut alt_finder = None;
            let mut alt_pure = false;
            if let Some(lit) = &self.lit {
                literal = Some(lit.to_ascii_lowercase().into_bytes());
                pure = false;
            } else if literal.is_none()
                && let Some(branches) = &translated.alt_literals
            {
                if branches.len() == 1 {
                    literal = Some(branches[0].text.as_bytes().to_vec());
                    pure = branches[0].exact_substr;
                } else if branches.len() >= 2 {
                    let texts: Vec<&str> = branches.iter().map(|b| b.text.as_str()).collect();
                    let ac = MultiCiFinder::new(&texts)
                        .map_err(|e| Stop::Fail(format!("pattern doesn't compile: {e}")))?;
                    alt_finder = Some(ac);
                    alt_pure = branches.iter().all(|b| b.exact_substr);
                }
            }
            let backref_prefilter =
                translated
                    .backref_prefilter_translated()
                    .map(|(translated, has_words)| Prefilter {
                        translated,
                        has_words,
                        engine: OnceCell::new(),
                    });
            Ok(CompiledRe {
                twin: translated.linear_twin().map(|t| (t, OnceCell::new())),
                backref_prefilter,
                translated,
                engine: OnceCell::new(),
                literal: literal.map(|l| ci_finder(&l)).transpose()?,
                pure,
                alt_finder,
                alt_pure,
            })
        });
        state.as_ref().map_err(Clone::clone)
    }

    pub fn alnum_fast_path(&self) -> Res<Option<ReFastPath<'_>>> {
        if self.lit.is_some() {
            return Ok(None);
        }
        let re = self.compile()?;
        let Some(branches) = re.translated.alt_literals.as_deref() else {
            return Ok(None);
        };
        if branches.is_empty() {
            return Ok(None);
        }
        if branches.iter().all(|b| b.exact_word) {
            return Ok(Some(ReFastPath::ExactWords(
                branches.iter().map(|b| b.text.as_str()).collect(),
            )));
        }
        if branches.iter().all(|b| {
            b.exact_substr
                && !b.text.is_empty()
                && b.text.bytes().all(|c| c.is_ascii_alphanumeric())
        }) {
            return Ok(Some(ReFastPath::ExactAlnumSubstrs(
                branches.iter().map(|b| b.text.as_str()).collect(),
            )));
        }
        // Conservative prefilter: every branch must contain a required ASCII alphanumeric run of
        // length >= 2 (avoiding unselective 1-char literals and preserving BACKTRACK_LIMIT tests).
        let mut runs: Vec<String> = Vec::with_capacity(branches.len());
        for b in branches {
            let best = b
                .text
                .split(|c: char| !c.is_ascii_alphanumeric())
                .filter(|s| s.len() >= 2)
                .max_by_key(|s| s.len());
            let Some(best) = best else {
                return Ok(None);
            };
            let lowered = best.to_ascii_lowercase();
            if !runs.contains(&lowered) {
                runs.push(lowered);
            }
        }
        Ok((!runs.is_empty()).then_some(ReFastPath::AlnumPrefilter(runs)))
    }

    fn test(
        &self,
        clock: &mut Clock,
        text: &[u8],
        ascii: bool,
        lowers_to_ascii: bool,
    ) -> Res<bool> {
        let re = self.compile()?;
        // Not every few texts, as a pattern with many repeats takes a tenth of a second on one.
        clock.check()?;
        if let Some(pre) = &re.backref_prefilter
            && !lowers_to_ascii
            && (ascii || !pre.has_words || !regex_engine::words_differ(text))
            && let Ok(engine) = compiled(&pre.engine, &pre.translated, clock)
            && !engine
                .is_match_by(text, Some(clock.deadline()))
                .map_err(|regex_engine::TooSlow| Stop::TimedOut)?
        {
            return Ok(false);
        }
        let engine = match &re.twin {
            Some((twin, cell)) if ascii || !regex_engine::words_differ(text) => {
                compiled(cell, twin, clock)?
            }
            _ => compiled(&re.engine, &re.translated, clock)?,
        };
        engine
            .is_match_by(text, Some(clock.deadline()))
            .map_err(|regex_engine::TooSlow| Stop::TimedOut)
    }
}

impl Ilike {
    fn compile(&self) -> Res<&CompiledIlike> {
        let state = self.compiled.get_or_init(|| {
            Ok(if self.needle.is_ascii() {
                CompiledIlike::Ascii(ci_finder(self.needle.as_bytes())?)
            } else {
                let pattern = Engine::of_text(&self.needle).map_err(|_| Stop::TimedOut)?;
                CompiledIlike::Pattern(pattern)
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
            let text = text_of(c, scratch, id, re.minus);
            if let Some(literal) = &compiled_re.literal {
                clock.tick()?;
                let found = literal.find(text);
                if !found || compiled_re.pure {
                    return Ok(found);
                }
            } else if let Some(alt) = &compiled_re.alt_finder {
                clock.tick()?;
                let found = alt.is_match(text);
                if !found || compiled_re.alt_pure {
                    return Ok(found);
                }
            }
            let flags = c.str_flags[id];
            re.test(
                clock,
                text,
                flags & STR_NOT_ASCII == 0,
                flags & STR_LOWERS_TO_ASCII != 0,
            )
        }
        Matcher::Ilike(like) => {
            let compiled_like = like.compile()?;
            let text = text_of(c, scratch, id, like.minus);
            clock.tick()?;
            match compiled_like {
                CompiledIlike::Pattern(pattern) => {
                    pattern.is_match(text).map_err(|_| Stop::TimedOut)
                }
                CompiledIlike::Ascii(finder) => Ok(finder.find(text)
                    || c.str_flags[id] & STR_LOWERS_TO_ASCII != 0
                        && lowercase(&String::from_utf8_lossy(text)).contains(&like.needle)),
            }
        }
    }
}

pub fn matches_raw(clock: &mut Clock, m: &Matcher, text: &[u8]) -> Res<bool> {
    match m {
        Matcher::Re(re) => {
            let ascii = text.is_ascii();
            re.test(clock, text, ascii, !ascii)
        }
        Matcher::False => Ok(false),
        _ => fail("matcher can't test a joined text"),
    }
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use serde_json::json;

    use super::*;
    use crate::testing::{blank_sections, open};

    #[test]
    fn a_searchs_patterns_share_a_budget_and_its_clock() {
        let (card, stock) = blank_sections(1);
        let (_dir, loaded) = open(card, stock);
        let (card, stock) = (loaded.card_view(), loaded.stock());
        let clock = || Clock::new(Duration::from_secs(60));
        let q = Q::new(&loaded, &card, &stock, &json!({ "today": 0 }), clock()).unwrap();
        let read = |src: &str| Matcher::read(&q, &json!({ "k": "re", "src": src })).unwrap();
        let big = || read(r"(?in)\w{250}x");
        let answer = |clock: &mut Clock, m: &Matcher| matches_raw(clock, m, b"draw a card");

        let mut first = clock();
        let kept = big();
        assert_eq!(answer(&mut first, &kept), Ok(false));
        assert_eq!(answer(&mut first, &kept), Ok(false));
        assert_eq!(answer(&mut first, &big()), Ok(false));
        assert_eq!(answer(&mut first, &big()), Err(Stop::TimedOut));
        assert_eq!(answer(&mut clock(), &big()), Ok(false));

        let mut expired = Clock::new(Duration::ZERO);
        std::thread::sleep(Duration::from_millis(2));
        assert_eq!(answer(&mut expired, &read("draw")), Err(Stop::TimedOut));
        assert_eq!(answer(&mut expired, &kept), Err(Stop::TimedOut));
    }

    #[test]
    fn ends_one_long_match_at_the_deadline() {
        let m = Matcher::Re(Box::new(Re {
            source: r"(?:(?!zq)[^¬])*(?:[^¬]{0,250}){8}¬".into(),
            icase: true,
            minus: false,
            lit: None,
            compiled: OnceCell::new(),
        }));
        // Compiling the pattern can take longer than the time limit below.
        let mut clock = Clock::new(Duration::from_secs(60));
        assert!(matches!(matches_raw(&mut clock, &m, b"Exile"), Ok(false)));
        let text = "Exile target creature. ".repeat(43);
        let started = Instant::now();
        let mut clock = Clock::new(Duration::from_millis(50));
        let outcome = matches_raw(&mut clock, &m, text.as_bytes());
        assert!(matches!(outcome, Err(Stop::TimedOut)));
        assert!(started.elapsed().as_secs() < 5, "{:?}", started.elapsed());
    }
}
