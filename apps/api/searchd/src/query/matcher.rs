use std::cell::OnceCell;

use memchr::memmem;
use serde_json::Value;

use super::{Clock, Q, Res, Stop, fail, flag, need_str};
use crate::ci_find::CiFinder;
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

struct CompiledRe {
    translated: Translated,
    engine: OnceCell<Result<Engine, CompileError>>,
    twin: Option<(Translated, OnceCell<Result<Engine, CompileError>>)>,
    ascii_twin: Option<(Translated, OnceCell<Result<Engine, CompileError>>)>,
    literals: Vec<CiFinder>,
    pure: bool,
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

    /// The lowercase text this finds in any case, if it's letters and digits alone, so
    /// that it's always part of one word.
    pub fn word_part(&self) -> Option<Vec<u8>> {
        let Matcher::Ilike(like) = self else {
            return None;
        };
        let part = like.needle.as_bytes();
        (!part.is_empty() && part.iter().all(u8::is_ascii_alphanumeric)).then(|| part.to_vec())
    }

    /// Lowercase ASCII alphanumeric words (length >= 3) that every matching text must hold,
    /// longest first, for prefiltering with `CardIndex::Oracle`.
    pub fn oracle_required_words(&self) -> Res<Vec<Vec<u8>>> {
        let Matcher::Re(re) = self else {
            return Ok(Vec::new());
        };
        let compiled = re.compile()?;
        let mut words: Vec<Vec<u8>> = Vec::new();
        let push_words = |text: &[u8], out: &mut Vec<Vec<u8>>| {
            for part in text.split(|&b| !b.is_ascii_alphanumeric()) {
                if part.len() >= 3 {
                    out.push(part.to_ascii_lowercase());
                }
            }
        };
        if let Some(lit) = &re.lit {
            push_words(lit.as_bytes(), &mut words);
        }
        for lit in &compiled.translated.required {
            push_words(lit.as_bytes(), &mut words);
        }
        words.sort_unstable_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
        words.dedup();
        let mut kept: Vec<Vec<u8>> = Vec::new();
        for w in words {
            if kept
                .iter()
                .any(|existing| memmem::find(existing, &w).is_some())
            {
                continue;
            }
            kept.push(w);
            if kept.len() == 6 {
                break;
            }
        }
        Ok(kept)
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
            let translated = regex_engine::translate(&self.source, self.icase)
                .map_err(|problem| Stop::Fail(format!("invalid pattern: {problem}")))?;
            let (raw_literals, pure) = if let Some(lit) = &self.lit {
                (vec![lit.to_ascii_lowercase().into_bytes()], false)
            } else if translated.pure {
                (
                    translated
                        .literal
                        .iter()
                        .map(|l| l.as_bytes().to_vec())
                        .collect(),
                    true,
                )
            } else {
                // Keep the primary top-level literal (same as before) plus any longer
                // required literals (>= 3 bytes) from positive lookarounds/groups. Short
                // 1-2 byte trailing literals filter little and would change backtrack-limit
                // behavior on pathological patterns.
                let mut lits: Vec<Vec<u8>> = translated
                    .required
                    .iter()
                    .filter(|l| l.len() >= 3)
                    .map(|l| l.as_bytes().to_vec())
                    .collect();
                if let Some(primary) = &translated.literal {
                    let bytes = primary.to_ascii_lowercase().into_bytes();
                    if !lits
                        .iter()
                        .any(|existing| memmem::find(existing, &bytes).is_some())
                    {
                        lits.push(bytes);
                    }
                }
                (lits, false)
            };
            let literals = raw_literals
                .iter()
                .map(|l| ci_finder(l))
                .collect::<Res<Vec<_>>>()?;
            Ok(CompiledRe {
                twin: translated.linear_twin().map(|t| (t, OnceCell::new())),
                ascii_twin: translated.ascii_twin().map(|t| (t, OnceCell::new())),
                translated,
                engine: OnceCell::new(),
                literals,
                pure,
            })
        });
        state.as_ref().map_err(Clone::clone)
    }

    fn test(&self, clock: &mut Clock, text: &[u8], ascii: bool) -> Res<bool> {
        let re = self.compile()?;
        // Not every few texts, as a pattern with many repeats takes a tenth of a second on one.
        clock.check()?;
        let engine = match (&re.twin, &re.ascii_twin) {
            (Some((twin, cell)), _) if ascii || !regex_engine::words_differ(text) => {
                compiled(cell, twin, clock)?
            }
            (_, Some((twin, cell))) if ascii => compiled(cell, twin, clock)?,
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
            if !compiled_re.literals.is_empty() {
                clock.tick()?;
                let found = compiled_re.literals.iter().all(|lit| lit.find(text));
                if !found || compiled_re.pure {
                    return Ok(found);
                }
            }
            re.test(clock, text, c.str_flags[id] & STR_NOT_ASCII == 0)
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
        Matcher::Re(re) => re.test(clock, text, text.is_ascii()),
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
