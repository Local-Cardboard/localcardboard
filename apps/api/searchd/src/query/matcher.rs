use std::cell::OnceCell;
use std::sync::Arc;

use memchr::memmem;
use serde_json::Value;

use super::{Clock, Q, Res, Stop, fail, flag, need_str};
use crate::ci_find::{CiFinder, MultiCiFinder};
use crate::layout::{CardView, STR_HOLDS_MINUS, STR_LOWERS_TO_ASCII, STR_NOT_ASCII};
use crate::loaded;
use crate::regex_engine::{
    self, Budget, CompileError, Engine, ExactNegKind, ExactNegLiteral, StartPrefix, Translated,
};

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

/// An engine a search compiles when it first needs it, or shares with an earlier one.
type EngineCell = OnceCell<Result<Arc<Engine>, CompileError>>;

struct Prefilter {
    translated: Translated,
    has_words: bool,
    engine: EngineCell,
}

struct CompiledNegBypass {
    ascii_words_only: bool,
    pos_ci: Option<CiFinder>,
    pos_t: Translated,
    pos_re: EngineCell,
    neg_ci: Option<CiFinder>,
    neg_t: Translated,
    neg_re: EngineCell,
    exact_literal: Option<ExactNegLiteral>,
}

struct CompiledRe {
    translated: Translated,
    engine: EngineCell,
    twin: Option<(Translated, EngineCell)>,
    /// The pattern for texts of ASCII alone, and its engine if that could be built.
    ascii_twin: Option<(Translated, OnceCell<Option<Arc<Engine>>>)>,
    backref_prefilter: Option<Prefilter>,
    neg_bypass: Option<CompiledNegBypass>,
    literal: Option<CiFinder>,
    pure: bool,
    alt_finder: Option<MultiCiFinder>,
    alt_pure: bool,
    /// The clauses `re_required` gives, empty when the pattern has no usable ones.
    required: Vec<Vec<Vec<u8>>>,
}

/// The fewest bytes a literal from inside a group needs before a text without it is ruled
/// out unmatched. A shorter one, like the `z` of `(.|.)+\1xx?z`, would answer before the
/// pattern runs out of backtracking steps, and that search must time out.
const SHORTEST_REJECTING: usize = 3;

/// The required runs to narrow candidates by: the pattern's own, or else one clause holding
/// the longest run of letters and digits of each branch's literal, which sees through groups.
fn required_clauses(t: &Translated) -> Vec<Vec<Vec<u8>>> {
    if t.has_backref {
        return Vec::new();
    }
    let usable = |clause: &Vec<Vec<u8>>| !clause.is_empty() && clause.iter().all(|l| l.len() >= 2);
    if t.required.iter().any(usable) {
        return t.required.clone();
    }
    let Some(branches) = t.alt_literals.as_deref().filter(|b| !b.is_empty()) else {
        return t.required.clone();
    };
    let mut clause: Vec<Vec<u8>> = Vec::with_capacity(branches.len());
    for branch in branches {
        let run = branch
            .text
            .as_bytes()
            .split(|b| !b.is_ascii_alphanumeric())
            .filter(|run| run.len() >= SHORTEST_REJECTING)
            .max_by_key(|run| run.len());
        let Some(run) = run else {
            return t.required.clone();
        };
        let run = run.to_ascii_lowercase();
        if !clause.contains(&run) {
            clause.push(run);
        }
    }
    vec![clause]
}

pub enum ReFastPath<'a> {
    /// Every branch is `\m<word>\M` or `\y<word>\y` (icase, ASCII alphanumeric).
    ExactWords(Vec<&'a str>),
    /// Every branch is a pure ASCII alphanumeric substring (icase).
    ExactAlnumSubstrs(Vec<&'a str>),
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
    pub needle: Vec<u8>,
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

    /// Required lowercase ASCII alphanumeric CNF clauses for a regex matcher without
    /// backreferences, or `None` if this isn't a regex or has no usable prefilter clauses.
    pub fn re_required(&self) -> Res<Option<&[Vec<Vec<u8>>]>> {
        let Matcher::Re(re) = self else {
            return Ok(None);
        };
        let compiled = re.compile()?;
        if compiled.required.is_empty() {
            return Ok(None);
        }
        Ok(Some(&compiled.required))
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

    /// What every text a pattern matches starts with, if the pattern says and reads each
    /// text as it's stored.
    pub fn start_prefix(&self) -> Res<Option<&StartPrefix>> {
        match self {
            Matcher::Re(re) if !re.minus => Ok(re.compile()?.translated.start_prefix.as_ref()),
            _ => Ok(None),
        }
    }

    /// The lowercase needle of an `Ilike` matcher, if any.
    pub fn ilike_needle(&self) -> Option<&str> {
        match self {
            Matcher::Ilike(like) => Some(&like.needle),
            _ => None,
        }
    }
}

fn lowercase(text: &str) -> String {
    text.chars().map(regex_engine::lower).collect()
}

fn ci_finder(needle: &[u8]) -> Res<CiFinder> {
    CiFinder::new(needle).map_err(|e| Stop::Fail(format!("pattern doesn't compile: {e}")))
}

fn compiled<'e>(cell: &'e EngineCell, t: &Translated, clock: &mut Clock) -> Res<&'e Engine> {
    if cell.get().is_none() {
        // A big pattern takes a tenth of a second.
        clock.check()?;
    }
    match cell.get_or_init(|| Engine::compile_within_shared(t, &mut clock.patterns)) {
        Ok(engine) => Ok(engine),
        Err(CompileError::TooBig) => Err(Stop::TimedOut),
        Err(CompileError::Invalid(message)) => fail(format!("pattern doesn't compile: {message}")),
    }
}

impl Re {
    fn compile(&self) -> Res<&CompiledRe> {
        let state = self.compiled.get_or_init(|| {
            let raw = regex_engine::translate_cached(&self.source, self.icase)
                .map_err(|problem| Stop::Fail(format!("invalid pattern: {problem}")))?;
            let translated = Translated::clone(raw.expanded.as_deref().unwrap_or(&raw));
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
                // A branch that is its literal and nothing else needs no engine, so it can't
                // time out, and a literal of any length answers for it.
                let exact = branches.iter().all(|b| b.exact_substr);
                let long = branches.iter().all(|b| b.text.len() >= SHORTEST_REJECTING);
                match branches.as_slice() {
                    [] => {}
                    _ if !exact && !long => {}
                    [one] => {
                        literal = Some(one.text.as_bytes().to_vec());
                        pure = exact;
                    }
                    many => {
                        let texts: Vec<&str> = many.iter().map(|b| b.text.as_str()).collect();
                        let ac = MultiCiFinder::new(&texts)
                            .map_err(|e| Stop::Fail(format!("pattern doesn't compile: {e}")))?;
                        alt_finder = Some(ac);
                        alt_pure = exact;
                    }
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
            let neg_bypass = translated
                .neg_bypass
                .as_ref()
                .map(|nb| -> Res<CompiledNegBypass> {
                    Ok(CompiledNegBypass {
                        ascii_words_only: nb.ascii_words_only,
                        pos_ci: nb.pos_literal.as_deref().map(ci_finder).transpose()?,
                        pos_t: Translated::linear_of(nb.positive.clone()),
                        pos_re: OnceCell::new(),
                        neg_ci: nb.neg_literal.as_deref().map(ci_finder).transpose()?,
                        neg_t: Translated::linear_of(nb.negative.clone()),
                        neg_re: OnceCell::new(),
                        exact_literal: nb.exact_literal.clone(),
                    })
                })
                .transpose()?;
            Ok(CompiledRe {
                twin: translated.linear_twin().map(|t| (t, OnceCell::new())),
                ascii_twin: translated.ascii_twin().map(|t| (t, OnceCell::new())),
                required: required_clauses(&translated),
                backref_prefilter,
                neg_bypass,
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
        Ok(None)
    }

    fn test(
        &self,
        clock: &mut Clock,
        text: &[u8],
        ascii: bool,
        lowers_to_ascii: bool,
    ) -> Res<bool> {
        let re = self.compile()?;
        // Sound negative-lookaround bypass:
        // 1) If the linear positive skeleton R_pos does NOT match, P cannot match -> false.
        // 2) If R_pos matches and the over-approximate negative detector D_neg does NOT match,
        //    every negative lookaround holds at every position -> true without backtracking.
        // 3) Otherwise fall back to the full backtracking engine.
        if let Some(nb) = &re.neg_bypass
            && (!nb.ascii_words_only || ascii || !regex_engine::words_differ(text))
        {
            clock.tick()?;
            // Exact linear check for single-literal `Y1(?<!X)Y2` / `Y1(?!X)Y2`: scans each
            // occurrence of `Y` with SIMD CiFinder and checks `X` in place, completely avoiding
            // `fancy_regex` even when `X` also appears elsewhere in the text.
            if let (Some(pos_ci), Some(exact)) = (&nb.pos_ci, &nb.exact_literal)
                && (ascii || std::str::from_utf8(text).is_ok())
            {
                let mut from = 0;
                while let Some(pos) = pos_ci.find_from(text, from) {
                    let at = pos + exact.offset;
                    let ok = match exact.kind {
                        ExactNegKind::Lookbehind => {
                            at < exact.forbidden.len()
                                || !text[at - exact.forbidden.len()..at]
                                    .eq_ignore_ascii_case(&exact.forbidden)
                        }
                        ExactNegKind::Lookahead => {
                            at + exact.forbidden.len() > text.len()
                                || !text[at..at + exact.forbidden.len()]
                                    .eq_ignore_ascii_case(&exact.forbidden)
                        }
                    };
                    if ok {
                        return Ok(true);
                    }
                    from = pos + 1;
                }
                return Ok(false);
            }
            let pos_hit = if let Some(ci) = &nb.pos_ci {
                Some(ci.find(text))
            } else {
                match compiled(&nb.pos_re, &nb.pos_t, clock) {
                    Ok(engine) => Some(
                        engine
                            .is_match_by(text, Some(clock.deadline()))
                            .map_err(|regex_engine::TooSlow| Stop::TimedOut)?,
                    ),
                    Err(Stop::TimedOut) => None,
                    Err(e) => return Err(e),
                }
            };
            if pos_hit == Some(false) {
                return Ok(false);
            }
            if pos_hit == Some(true) {
                let neg_hit = if let Some(ci) = &nb.neg_ci {
                    Some(ci.find(text))
                } else {
                    match compiled(&nb.neg_re, &nb.neg_t, clock) {
                        Ok(engine) => Some(
                            engine
                                .is_match_by(text, Some(clock.deadline()))
                                .map_err(|regex_engine::TooSlow| Stop::TimedOut)?,
                        ),
                        Err(Stop::TimedOut) => None,
                        Err(e) => return Err(e),
                    }
                };
                if neg_hit == Some(false) {
                    return Ok(true);
                }
            }
        }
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
            _ => {
                // The pattern's own engine is built first even where its twin runs, so that
                // the search's patterns take what they did and fail where they did.
                let engine = compiled(&re.engine, &re.translated, clock)?;
                match &re.ascii_twin {
                    Some((twin, cell)) if ascii => {
                        let quicker = cell.get_or_init(|| {
                            Engine::compile_within_shared(twin, &mut Budget::default()).ok()
                        });
                        quicker.as_deref().unwrap_or(engine)
                    }
                    _ => engine,
                }
            }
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
            let skip_lit = compiled_re
                .neg_bypass
                .as_ref()
                .is_some_and(|nb| nb.exact_literal.is_some());
            if !skip_lit && let Some(literal) = &compiled_re.literal {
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
    fn back_references_repeat_text_without_rechecking_its_boundaries() {
        let (card, stock) = blank_sections(1);
        let (_dir, loaded) = open(card, stock);
        let (card, stock) = (loaded.card_view(), loaded.stock());
        let clock = || Clock::new(Duration::from_secs(60));
        let q = Q::new(&loaded, &card, &stock, &json!({ "today": 0 }), clock()).unwrap();
        for src in [
            r"(?in)(^b)\1",
            r"(?in)((?:\Ab))\1",
            r"(?in)(\yb)\1",
            r"(?in)(\m)b\1b",
        ] {
            let m = Matcher::read(&q, &json!({ "k": "re", "src": src })).unwrap();
            assert_eq!(matches_raw(&mut clock(), &m, b"bb"), Ok(true), "{src}");
            assert_eq!(matches_raw(&mut clock(), &m, b"ba"), Ok(false), "{src}");
        }
    }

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
