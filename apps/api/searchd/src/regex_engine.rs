//! Patterns as PostgreSQL's `~` and `~*` read them (its "advanced" syntax), rewritten for
//! Rust's engines. Only match or no match matters, never where, so greediness doesn't.
//!
//! A pattern runs on `regex`, which takes time linear in the text whatever the pattern,
//! unless it needs what only a backtracking engine has: a back reference, a lookaround,
//! or a word constraint (`\m`, `\M`, `\y`, `\Y`, which become lookarounds). Those run on
//! `fancy_regex` with a cap on backtracking steps, so a catastrophic pattern stops early
//! and the search says it timed out. One step can search the rest of the text, so a match
//! also ends at the search's deadline. `regex`'s own word boundaries count a few more
//! characters as word characters than PostgreSQL does (marks that aren't letters, joiners,
//! and connector signs other than `_`), so a pattern whose only lookarounds are word
//! constraints also gets a linear twin with them, exact on any text without those few.
//!
//! The rewriting checks the pattern as PostgreSQL does and fails with PostgreSQL's own
//! words ("brackets [] not balanced"), so a search can say why it ignored one.
//!
//! Classes follow PostgreSQL on glibc's `C.UTF-8` and `en_US.UTF-8`: `\w` is a letter (Unicode
//! Alphabetic), a decimal digit or `_`; `\d` is 0-9; `\s` is glibc's whitespace, which
//! leaves out the no-break spaces. A pattern that ignores case has each letter written out in
//! both cases, because Rust's own folding also takes the Kelvin sign for a k and `ſ` for an s.
//! One difference is left. In PostgreSQL, what a back reference finds must also match its
//! group's own pattern, so `(k)\1` doesn't match a k and a Kelvin sign. Here it does.
//!
//! PostgreSQL settles what a group holds before it tries what follows, and forgets it when the
//! group's part of the pattern repeats. `fancy_regex` tries every way and forgets nothing, so
//! it could find more. A back reference where that may matter is refused as too complex.

use std::cell::Cell;
use std::fmt::Write;
use std::panic::{AssertUnwindSafe, catch_unwind, resume_unwind};
use std::sync::LazyLock;
use std::time::Instant;

use fancy_regex::CompileError::{DfaBuildError, InnerError};
use fancy_regex::ParseError::RecursionExceeded;

mod budget;

pub use budget::Budget;
use budget::Parts;

pub const BACKTRACK_LIMIT: usize = 50_000;
const SIZE_LIMIT: usize = 16 << 20;
const DFA_SIZE_LIMIT: usize = 4 << 20;
/// The most items (see `Translated`) a backtracking pattern may have. A search by a part of it
/// that needs no backtracking can't be stopped. The slowest found with this many took 0.25 s on
/// 1,000 characters of rules text and 0.4 s on 1,000 that aren't ASCII, in a release build.
/// A smaller pattern may read the text more often between two looks at the clock, in
/// proportion, so it's no later.
const MOST_ITEMS: u32 = 10_000;

const WORD: &str = r"[\p{Alphabetic}\p{Nd}_]";
const NOT_WORD: &str = r"[^\p{Alphabetic}\p{Nd}_]";
const WORD_BODY: &str = r"\p{Alphabetic}\p{Nd}_";
const SPACE_BODY: &str =
    r"\t\n\x0B\x0C\r \x{1680}\x{2000}-\x{2006}\x{2008}-\x{200A}\x{2028}\x{2029}\x{205F}\x{3000}";
/// Whether a character is in `SPACE_BODY`.
pub fn is_space(c: char) -> bool {
    c.is_whitespace() && !matches!(c, '\u{85}' | '\u{a0}' | '\u{2007}' | '\u{202f}')
}
/// glibc's letters: a digit of another script is one, though `0` isn't.
const ALPHA_BODY: &str = r"\p{Alphabetic}[\p{Nd}--0-9]";
const PRINT_BODY: &str = r"\p{Cc}\p{Cn}\x{2028}\x{2029}";
/// A class no character is in, for one PostgreSQL reads that isn't Unicode's.
const NEVER: &str = r"[^\x00-\x{10FFFF}]";
/// Matches the empty text anywhere, but reads the text to do so. It stands in an empty branch
/// and after what repeats no times. `fancy_regex` would pass those without reading the text,
/// which is when a match looks at the clock.
const NOTHING: &str = r"[^\x00-\x{10FFFF}]?";
const WORD_START: &str = r"\b{start}";
const WORD_END: &str = r"\b{end}";
/// PostgreSQL's most repetitions in a bound (DUPMAX).
const MOST_REPEATS: u32 = 255;
const MAX_PATTERN_BYTES: usize = 4096;
const MAX_DEPTH: usize = 64;
/// PostgreSQL's largest character code (CHR_MAX).
const MOST_CODE: u32 = 0x7fff_fffe;

/// PostgreSQL's names for characters, in order from each first one. A `/` parts two names.
pub const CHARACTER_NAMES: [(char, &str); 3] = [
    (
        '\0',
        "NUL SOH STX ETX EOT ENQ ACK BEL/alert BS/backspace HT/tab LF/newline VT/vertical-tab \
         FF/form-feed CR/carriage-return SO SI DLE DC1 DC2 DC3 DC4 NAK SYN ETB CAN EM SUB ESC \
         IS4/FS IS3/GS IS2/RS IS1/US space exclamation-mark quotation-mark number-sign \
         dollar-sign percent-sign ampersand apostrophe left-parenthesis right-parenthesis \
         asterisk plus-sign comma hyphen/hyphen-minus period/full-stop slash/solidus zero one \
         two three four five six seven eight nine colon semicolon less-than-sign equals-sign \
         greater-than-sign question-mark commercial-at",
    ),
    (
        '[',
        "left-square-bracket backslash/reverse-solidus right-square-bracket \
         circumflex/circumflex-accent underscore/low-line grave-accent",
    ),
    (
        '{',
        "left-brace/left-curly-bracket vertical-line right-brace/right-curly-bracket tilde DEL",
    ),
];

fn named_character(name: &str) -> Option<char> {
    CHARACTER_NAMES.iter().find_map(|&(first, names)| {
        let mut names = names.split(' ');
        let at = names.position(|names| names.split('/').any(|each| each == name))?;
        char::from_u32(first as u32 + at as u32)
    })
}

/// A character's lowercase as glibc gives it to PostgreSQL: always one character, so `İ` is
/// an `i`.
pub fn lower(c: char) -> char {
    c.to_lowercase().next().unwrap_or(c)
}

/// A character's uppercase as glibc gives it to PostgreSQL: always one character. Rust gives
/// some letters two or three, of which a few Greek ones have a single one 8 or 9 further on.
fn upper(c: char) -> char {
    let mut upper = c.to_uppercase();
    match (upper.next(), upper.next()) {
        (Some(one), None) => one,
        _ => ([8, 9].into_iter())
            .filter_map(|on| char::from_u32(c as u32 + on))
            .find(|&capital| lower(capital) == c)
            .unwrap_or(c),
    }
}

/// Every character that isn't its own lowercase and uppercase, in order, with both.
static CASED: LazyLock<Vec<(char, [char; 2])>> = LazyLock::new(|| {
    // No letter past this has a case.
    ('\0'..='\u{1ffff}')
        .map(|c| (c, [lower(c), upper(c)]))
        .filter(|&(c, cases)| cases != [c, c])
        .collect()
});

/// The characters whose lowercase is `c`.
pub fn lowering_to(c: char) -> impl Iterator<Item = char> {
    let itself = (lower(c) == c).then_some(c);
    let others = (CASED.iter()).filter(move |&&(other, [lower, _])| other != c && lower == c);
    itself.into_iter().chain(others.map(|&(other, _)| other))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExactNegKind {
    Lookahead,
    Lookbehind,
}

/// Exact linear check for a pattern of the form `Y1(?<!X)Y2` or `Y1(?!X)Y2` where both
/// `Y = Y1 ++ Y2` (non-empty) and `X` are pure case-insensitive ASCII literals.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExactNegLiteral {
    pub kind: ExactNegKind,
    /// Byte length of `Y1` before the negative lookaround inside `Y`.
    pub offset: usize,
    /// Lowercase ASCII bytes of `X`.
    pub forbidden: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NegBypass {
    /// Positive skeleton with every `(?!X)`/`(?<!X)` replaced by `(?:)` and word constraints
    /// rewritten to linear twins.
    pub positive: String,
    /// Over-approximate linear detector `(?:X_1)|(?:X_2)|...` covering every negative lookaround.
    pub negative: String,
    /// True when linear word constraints (`\b`, etc.) were substituted, so the bypass is exact
    /// only when `!words_differ(text)`.
    pub ascii_words_only: bool,
    /// If `positive` is purely a case-insensitive ASCII literal, its lowercase bytes.
    pub pos_literal: Option<Vec<u8>>,
    /// If `negative` is a single pure case-insensitive ASCII literal, its lowercase bytes.
    pub neg_literal: Option<Vec<u8>>,
    /// Exact single-literal negative lookaround fast check when applicable.
    pub exact_literal: Option<ExactNegLiteral>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Translated {
    pub source: String,
    pub backtracking: bool,
    pub linear_words: Option<String>,
    pub literal: Option<String>,
    pub pure: bool,
    /// Conservative CNF of required lowercase ASCII alphanumeric runs `[a-z0-9]+` (AND of ORs).
    /// Empty means no constraint (`Top`).
    pub required: Vec<Vec<Vec<u8>>>,
    /// Whether the pattern contains any backreference.
    pub has_backref: bool,
    /// Sound linear bypass when the pattern's only backtracking features are non-nested
    /// negative lookarounds `(?!X)` / `(?<!X)` (and optional word constraints).
    pub neg_bypass: Option<NegBypass>,
    /// How many characters, constraints, groups and branches the pattern has with its repeats
    /// written out.
    items: u32,
}

pub type Problem = &'static str;

const PARENS: Problem = "parentheses () not balanced";
const BRACKETS: Problem = "brackets [] not balanced";
const BRACES: Problem = "braces {} not balanced";
const ESCAPE: Problem = "invalid escape \\ sequence";
const QUANTIFIER: Problem = "quantifier operand invalid";
const REPEATS: Problem = "invalid repetition count(s)";
const RANGE: Problem = "invalid character range";
const BACKREF: Problem = "invalid backreference number";
const CLASS: Problem = "invalid character class";
const COLLATING: Problem = "invalid collating element";
const COMPLEX: Problem = "regular expression is too complex";

pub fn translate(pattern: &str, icase: bool) -> Result<Translated, Problem> {
    if pattern.len() > MAX_PATTERN_BYTES {
        return Err(COMPLEX);
    }
    let chars: Vec<char> = pattern.chars().collect();
    let mut parser = Parser {
        chars: &chars,
        at: 0,
        icase,
        lines: false,
        out: String::with_capacity(pattern.len() * 2),
        backtracking: false,
        hard: false,
        has_positive_lookaround: false,
        has_nested_lookaround: false,
        words: Vec::new(),
        neg_lookarounds: Vec::new(),
        groups: Vec::new(),
        back_references: 0,
        maybe_named: 0,
        unsure: false,
        around: 0,
        depth: 0,
        lit_depth: 0,
        items: 0,
        literal: Literal::default(),
        pos_literal: Literal::default(),
    };
    let mut quoted = false;
    if pattern.starts_with("(?")
        && let Some(close) = chars.iter().position(|&c| c == ')')
        && chars[2..close].iter().all(|c| "bceimnpqstwx".contains(*c))
    {
        for &option in &chars[2..close] {
            match option {
                'i' => parser.icase = true,
                'c' => parser.icase = false,
                'n' | 'm' | 'p' | 'w' => parser.lines = true,
                's' => parser.lines = false,
                'q' => quoted = true,
                _ => {}
            }
        }
        parser.at = close + 1;
    }
    let req = if quoted {
        let mut req = Req::default();
        let mut run = Vec::new();
        for &c in &chars[parser.at..] {
            parser.char(c);
            if c.is_ascii_alphanumeric() {
                run.push(c.to_ascii_lowercase() as u8);
            } else if !run.is_empty() {
                req.and(Req::lit(std::mem::take(&mut run)));
            }
        }
        if !run.is_empty() {
            req.and(Req::lit(run));
        }
        req
    } else {
        let (width, _, req) = parser.alternation()?;
        if parser.at < chars.len() {
            return Err(PARENS);
        }
        // With a back reference, PostgreSQL can miss an empty match at the end of a text.
        parser.unsure |= parser.back_references > 0 && width.least == 0;
        req
    };
    if parser.unsure {
        return Err(COMPLEX);
    }
    parser.name_groups();
    let (icase, items) = (parser.icase, parser.items);
    let has_backref = parser.back_references > 0;
    let linear_words = parser.linear_words();
    let neg_bypass = parser.neg_bypass();
    let (literal, pure) = parser.literal.finish(icase);
    Ok(Translated {
        source: parser.out,
        backtracking: parser.backtracking,
        linear_words,
        literal,
        pure,
        required: req.clauses,
        has_backref,
        neg_bypass,
        items,
    })
}

/// How many characters an item can match, at least and at most. `u32::MAX` is no limit.
#[derive(Clone, Copy, PartialEq)]
struct Width {
    least: u32,
    most: u32,
}

impl Width {
    const NONE: Width = Width { least: 0, most: 0 };
    const ONE: Width = Width { least: 1, most: 1 };

    fn is_fixed(self) -> bool {
        self.least == self.most
    }

    fn then(self, next: Width) -> Width {
        Width {
            least: self.least.saturating_add(next.least),
            most: self.most.saturating_add(next.most),
        }
    }

    fn or(self, other: Width) -> Width {
        Width {
            least: self.least.min(other.least),
            most: self.most.max(other.most),
        }
    }

    fn times(self, low: u32, high: u32) -> Width {
        Width {
            least: self.least.saturating_mul(low),
            most: self.most.saturating_mul(high),
        }
    }
}

/// What a closed group holds once the pattern gets past it.
#[derive(Clone, Copy, PartialEq)]
enum Holds {
    /// The same text here as in PostgreSQL.
    Text,
    /// The same text, or nothing in both, which no back reference matches.
    MaybeNothing,
    /// Perhaps text PostgreSQL wouldn't have there.
    Unsure,
}

#[derive(Clone, Copy)]
struct Group {
    width: Width,
    holds: Holds,
    /// Where it starts in the result, after its parenthesis.
    start: usize,
    /// Whether a back reference names it.
    named: bool,
}

enum Atom {
    /// Something a quantifier may follow, with the number of the group it names if it's a
    /// back reference.
    Item {
        width: Width,
        names: Option<usize>,
    },
    Constraint,
}

impl Atom {
    const CHARACTER: Atom = Atom::item(Width::ONE);

    const fn item(width: Width) -> Atom {
        Atom::Item { width, names: None }
    }
}

#[derive(Clone, Default)]
struct Literal {
    best: String,
    run: String,
    impure: bool,
    alternated: bool,
}

impl Literal {
    fn char(&mut self, c: char) {
        if c.is_ascii_graphic() || c == ' ' {
            self.run.push(c);
        } else {
            self.end();
        }
    }

    fn end(&mut self) {
        self.impure = true;
        if self.run.len() > self.best.len() {
            self.best = std::mem::take(&mut self.run);
        }
        self.run.clear();
    }

    fn quantified(&mut self, keeps_one: bool) {
        if !keeps_one {
            self.run.pop();
        }
        self.end();
    }

    fn finish(mut self, icase: bool) -> (Option<String>, bool) {
        let whole = !self.impure && !self.alternated;
        let run = std::mem::take(&mut self.run);
        if run.len() > self.best.len() {
            self.best = run;
        }
        if self.alternated || self.best.is_empty() {
            return (None, false);
        }
        let literal = if icase {
            self.best.to_ascii_lowercase()
        } else {
            self.best
        };
        (Some(literal), whole && icase)
    }
}

enum AtomReq {
    None,
    AsciiAlnum(u8),
    Group(Req),
}

#[derive(Clone, Default)]
struct Req {
    clauses: Vec<Vec<Vec<u8>>>,
}

impl Req {
    const MAX_CLAUSES: usize = 8;
    const MAX_DISJUNCTS: usize = 16;

    fn lit(bytes: Vec<u8>) -> Req {
        if bytes.is_empty() {
            Req::default()
        } else {
            Req {
                clauses: vec![vec![bytes]],
            }
        }
    }

    fn min_len(clause: &[Vec<u8>]) -> usize {
        clause.iter().map(Vec::len).min().unwrap_or(0)
    }

    fn and(&mut self, other: Req) {
        for clause in other.clauses {
            if !self.clauses.contains(&clause) {
                self.clauses.push(clause);
            }
        }
        if self.clauses.len() > Self::MAX_CLAUSES {
            self.clauses
                .sort_by_key(|c| std::cmp::Reverse((Self::min_len(c), c.len())));
            self.clauses.truncate(Self::MAX_CLAUSES);
        }
    }

    fn best_clause(clauses: &[Vec<Vec<u8>>]) -> Option<&[Vec<u8>]> {
        clauses
            .iter()
            .max_by_key(|c| (Self::min_len(c), std::cmp::Reverse(c.len())))
            .map(Vec::as_slice)
    }

    fn or(a: Req, b: Req) -> Req {
        if a.clauses.is_empty() || b.clauses.is_empty() {
            return Req::default();
        }
        let merge = |ca: &[Vec<u8>], cb: &[Vec<u8>]| -> Option<Vec<Vec<u8>>> {
            let mut merged: Vec<Vec<u8>> = Vec::with_capacity(ca.len() + cb.len());
            for lit in ca.iter().chain(cb.iter()) {
                if !merged.contains(lit) {
                    merged.push(lit.clone());
                    if merged.len() > Self::MAX_DISJUNCTS {
                        return None;
                    }
                }
            }
            Some(merged)
        };
        if a.clauses.len() * b.clauses.len() <= 4 {
            let mut clauses = Vec::new();
            for ca in &a.clauses {
                for cb in &b.clauses {
                    if let Some(m) = merge(ca, cb)
                        && !clauses.contains(&m)
                    {
                        clauses.push(m);
                    }
                }
            }
            Req { clauses }
        } else {
            let Some(ca) = Self::best_clause(&a.clauses) else {
                return Req::default();
            };
            let Some(cb) = Self::best_clause(&b.clauses) else {
                return Req::default();
            };
            match merge(ca, cb) {
                Some(m) => Req { clauses: vec![m] },
                None => Req::default(),
            }
        }
    }
}

struct NegLookaround {
    full: std::ops::Range<usize>,
    inner: std::ops::Range<usize>,
    kind: ExactNegKind,
    /// If at top-level and `pos_literal` is still pure, how many literal bytes preceded it.
    pos_offset: Option<usize>,
    pure_ci_literal: Option<Vec<u8>>,
}

struct Parser<'p> {
    chars: &'p [char],
    at: usize,
    icase: bool,
    lines: bool,
    out: String,
    backtracking: bool,
    hard: bool,
    has_positive_lookaround: bool,
    has_nested_lookaround: bool,
    words: Vec<(std::ops::Range<usize>, &'static str)>,
    neg_lookarounds: Vec<NegLookaround>,
    /// The groups opened so far, each None until it closes.
    groups: Vec<Option<Group>>,
    back_references: usize,
    /// The latest group a back reference names that may hold nothing, by number.
    maybe_named: usize,
    /// Whether a back reference may find other text than PostgreSQL's would.
    unsure: bool,
    around: usize,
    depth: usize,
    lit_depth: usize,
    items: u32,
    literal: Literal,
    pos_literal: Literal,
}

impl Parser<'_> {
    fn peek(&self) -> Option<char> {
        self.chars.get(self.at).copied()
    }

    fn peek_at(&self, ahead: usize) -> Option<char> {
        self.chars.get(self.at + ahead).copied()
    }

    fn top(&self) -> bool {
        self.depth == self.lit_depth
    }

    fn word(&mut self, regex: &str, linear: &'static str) {
        self.backtracking = true;
        let start = self.out.len();
        self.out.push_str(regex);
        self.words.push((start..self.out.len(), linear));
    }

    fn linear_words(&self) -> Option<String> {
        if self.words.is_empty() || self.hard {
            return None;
        }
        Some(self.rewrite_words(0..self.out.len()))
    }

    fn rewrite_words(&self, range: std::ops::Range<usize>) -> String {
        let mut out = String::with_capacity(range.len());
        let mut at = range.start;
        for (w, linear) in &self.words {
            if w.start < range.start || w.end > range.end {
                continue;
            }
            out.push_str(&self.out[at..w.start]);
            out.push_str(linear);
            at = w.end;
        }
        out.push_str(&self.out[at..range.end]);
        out
    }

    fn neg_bypass(&self) -> Option<NegBypass> {
        const MAX_BYPASS_ITEMS: u32 = 512;
        if self.neg_lookarounds.is_empty()
            || self.back_references > 0
            || self.has_positive_lookaround
            || self.has_nested_lookaround
            || self.items > MAX_BYPASS_ITEMS
        {
            return None;
        }
        let mut positive = String::with_capacity(self.out.len());
        let mut at = 0;
        for nl in &self.neg_lookarounds {
            positive.push_str(&self.rewrite_words(at..nl.full.start));
            positive.push_str("(?:)");
            at = nl.full.end;
        }
        positive.push_str(&self.rewrite_words(at..self.out.len()));

        let mut negative = String::new();
        for (k, nl) in self.neg_lookarounds.iter().enumerate() {
            if k > 0 {
                negative.push('|');
            }
            negative.push_str("(?:");
            negative.push_str(&self.rewrite_words(nl.inner.clone()));
            negative.push(')');
        }
        let (pos_lit, pos_pure) = self.pos_literal.clone().finish(self.icase);
        let pos_literal = (pos_pure && self.words.is_empty())
            .then(|| pos_lit.map(String::into_bytes))
            .flatten();
        let neg_literal = if self.neg_lookarounds.len() == 1 && self.words.is_empty() {
            self.neg_lookarounds[0].pure_ci_literal.clone()
        } else {
            None
        };
        let exact_literal = if self.neg_lookarounds.len() == 1
            && self.words.is_empty()
            && pos_literal.as_ref().is_some_and(|l| !l.is_empty())
            && let Some(offset) = self.neg_lookarounds[0].pos_offset
            && let Some(forbidden) = self.neg_lookarounds[0].pure_ci_literal.clone()
        {
            Some(ExactNegLiteral {
                kind: self.neg_lookarounds[0].kind,
                offset,
                forbidden,
            })
        } else {
            None
        };
        Some(NegBypass {
            positive,
            negative,
            ascii_words_only: !self.words.is_empty(),
            pos_literal,
            neg_literal,
            exact_literal,
        })
    }

    /// Reads branches up to the end of the group they're in. Gives their width, whether
    /// the text they match settles what each of their items matches, and their required runs.
    fn alternation(&mut self) -> Result<(Width, bool, Req), Problem> {
        let first = self.groups.len();
        let (mut width, mut settled, mut req) = self.branch()?;
        while self.peek() == Some('|') {
            self.at += 1;
            self.out.push('|');
            if self.top() {
                self.literal.alternated = true;
                self.pos_literal.alternated = true;
            }
            // Where a later branch matches, the groups of those before it hold nothing.
            for group in self.groups[first..].iter_mut().flatten() {
                if group.holds == Holds::Text {
                    group.holds = Holds::MaybeNothing;
                }
            }
            let (b_width, _, b_req) = self.branch()?;
            width = width.or(b_width);
            req = Req::or(req, b_req);
            settled = false;
        }
        Ok((width, settled, req))
    }

    fn branch(&mut self) -> Result<(Width, bool, Req), Problem> {
        let mut width = Width::NONE;
        let mut varied = 0;
        let mut req = Req::default();
        let mut run: Vec<u8> = Vec::new();
        let flush_run = |req: &mut Req, run: &mut Vec<u8>| {
            if !run.is_empty() {
                req.and(Req::lit(std::mem::take(run)));
            }
        };
        let from = self.out.len();
        self.items = self.items.saturating_add(1);
        loop {
            self.skip_comments();
            match self.peek() {
                Some(')') if self.depth == 0 => return Err(PARENS),
                None | Some('|' | ')') => {
                    if self.out.len() == from {
                        self.out.push_str(NOTHING);
                    }
                    flush_run(&mut req, &mut run);
                    return Ok((width, varied < 2, req));
                }
                _ => {}
            }
            if self.quantifier_here() {
                return Err(QUANTIFIER);
            }
            let start = Start {
                out: self.out.len(),
                groups: self.groups.len(),
                back_references: self.back_references,
                items: self.items,
            };
            self.items = self.items.saturating_add(1);
            let (atom, atom_req) = self.atom()?;
            let Atom::Item {
                width: mut item,
                names,
            } = atom
            else {
                flush_run(&mut req, &mut run);
                if let AtomReq::Group(g) = atom_req {
                    req.and(g);
                }
                continue;
            };
            self.skip_comments();
            // A back reference that doesn't repeat is as long as its group, so it leaves no
            // more ways to split the text.
            let mut follows_group = names.is_some();
            if self.quantifier_here() {
                let (q_width, low, high) = self.quantifier(item, &start, names)?;
                item = q_width;
                follows_group = false;
                if low == 0 {
                    flush_run(&mut req, &mut run);
                } else {
                    match atom_req {
                        AtomReq::AsciiAlnum(b) => {
                            for _ in 0..low.min(16) {
                                run.push(b);
                            }
                            if high != low || low > 16 {
                                flush_run(&mut req, &mut run);
                            }
                        }
                        AtomReq::Group(g) => {
                            flush_run(&mut req, &mut run);
                            req.and(g);
                        }
                        AtomReq::None => flush_run(&mut req, &mut run),
                    }
                }
            } else {
                match atom_req {
                    AtomReq::AsciiAlnum(b) => run.push(b),
                    AtomReq::Group(g) => {
                        flush_run(&mut req, &mut run);
                        req.and(g);
                    }
                    AtomReq::None => flush_run(&mut req, &mut run),
                }
            }
            width = width.then(item);
            varied += usize::from(!item.is_fixed() && !follows_group);
        }
    }

    /// Skips comments, which may stand between an item and its quantifier. One that nothing
    /// closes runs to the end.
    fn skip_comments(&mut self) {
        while self.chars[self.at..].starts_with(&['(', '?', '#']) {
            let rest = &self.chars[self.at..];
            let close = rest.iter().position(|&c| c == ')');
            self.at += close.map_or(rest.len(), |close| close + 1);
        }
    }

    fn quantifier_here(&self) -> bool {
        match self.peek() {
            Some('*' | '+' | '?') => true,
            Some('{') => self.peek_at(1).is_some_and(|c| c.is_ascii_digit()),
            _ => false,
        }
    }

    /// Reads a quantifier and gives the width of the item it repeats, which began at `start`.
    fn quantifier(
        &mut self,
        item: Width,
        start: &Start,
        names: Option<usize>,
    ) -> Result<(Width, u32, u32), Problem> {
        let from = self.at;
        self.at += 1;
        let (low, high) = match self.chars[from] {
            '*' => (0, u32::MAX),
            '+' => (1, u32::MAX),
            '?' => (0, 1),
            _ => self.bound()?,
        };
        if self.peek() == Some('?') {
            self.at += 1;
        }
        if self.top() {
            self.literal.quantified(low >= 1);
            self.pos_literal.quantified(low >= 1);
        }
        self.settle_groups(item, start, low, high);
        if item.most > 0 {
            match high {
                u32::MAX => write!(self.out, "{{{low},}}").unwrap(),
                0 => write!(self.out, "{{0}}{NOTHING}").unwrap(),
                _ => write!(self.out, "{{{low},{high}}}").unwrap(),
            }
            let copies = if high == u32::MAX { low.max(1) } else { high };
            self.items = (self.items - start.items)
                .saturating_mul(copies)
                .saturating_add(start.items);
        } else if low == 0 {
            // `fancy_regex` can't repeat what only ever matches nothing.
            self.out.insert_str(start.out, "(?:");
            self.out.push_str("|)");
            for (range, _) in &mut self.words {
                if range.start >= start.out {
                    *range = range.start + 3..range.end + 3;
                }
            }
            for nl in &mut self.neg_lookarounds {
                if nl.full.start >= start.out {
                    nl.full = nl.full.start + 3..nl.full.end + 3;
                    nl.inner = nl.inner.start + 3..nl.inner.end + 3;
                }
            }
            for group in self.groups[start.groups..].iter_mut().flatten() {
                group.start += 3;
            }
        }
        match names {
            // PostgreSQL fails a back reference to a group that holds nothing even where it
            // may repeat no times. This passes only if the group holds something.
            Some(number) if low == 0 && high > 0 => {
                write!(self.out, "(?(<g{number}>))").unwrap();
            }
            Some(_) => {}
            // It also fails other items with a back reference in them if the last of the
            // repeats they need would match nothing.
            None => {
                let refers = self.back_references > start.back_references;
                self.unsure |= refers && low > 1 && item.least == 0;
            }
        }
        Ok((item.times(low, high), low, high))
    }

    /// Works out what the groups in an item hold once it has repeated.
    fn settle_groups(&mut self, item: Width, start: &Start, low: u32, high: u32) {
        if (low, high) == (1, 1) {
            return;
        }
        if high > 1 && self.maybe_named > start.groups {
            // The back reference is in the item too, and could find text of an earlier repeat.
            self.unsure = true;
        }
        for group in self.groups[start.groups..].iter_mut().flatten() {
            let settled = item.least > 0
                && match high {
                    0 | 1 => group.holds != Holds::Unsure,
                    // Only repeats of one width can divide a text in just one way.
                    _ => group.holds == Holds::Text && item.is_fixed(),
                };
            group.holds = match (settled, low) {
                (false, _) => Holds::Unsure,
                (true, 0) => Holds::MaybeNothing,
                (true, _) => Holds::Text,
            };
        }
    }

    fn number(&mut self) -> Option<u32> {
        let start = self.at;
        let mut value: u32 = 0;
        while let Some(c) = self.peek().filter(char::is_ascii_digit) {
            value = value
                .saturating_mul(10)
                .saturating_add(c.to_digit(10).unwrap());
            self.at += 1;
        }
        (self.at > start).then_some(value)
    }

    fn bound(&mut self) -> Result<(u32, u32), Problem> {
        let low = self.number().unwrap_or(0);
        let high = if self.peek() == Some(',') {
            self.at += 1;
            self.number()
        } else {
            Some(low)
        };
        match self.peek() {
            Some('}') => self.at += 1,
            None => return Err(BRACES),
            Some(_) => return Err(REPEATS),
        }
        if low > MOST_REPEATS || high.is_some_and(|h| h > MOST_REPEATS || h < low) {
            return Err(REPEATS);
        }
        Ok((low, high.unwrap_or(u32::MAX)))
    }

    fn atom(&mut self) -> Result<(Atom, AtomReq), Problem> {
        let c = self.peek().unwrap();
        self.at += 1;
        match c {
            '(' => self.group(),
            '.' => {
                self.end_literal();
                self.out
                    .push_str(if self.lines { r"[^\n]" } else { r"(?s:.)" });
                Ok((Atom::CHARACTER, AtomReq::None))
            }
            '^' => {
                self.end_literal();
                self.out.push_str(if self.lines { "(?m:^)" } else { r"\A" });
                Ok((Atom::Constraint, AtomReq::None))
            }
            '$' => {
                self.end_literal();
                self.out.push_str(if self.lines { "(?m:$)" } else { r"\z" });
                Ok((Atom::Constraint, AtomReq::None))
            }
            '[' => Ok((self.bracket()?, AtomReq::None)),
            '\\' => self.escape(),
            c => {
                self.char(c);
                let ar = if c.is_ascii_alphanumeric() {
                    AtomReq::AsciiAlnum(c.to_ascii_lowercase() as u8)
                } else {
                    AtomReq::None
                };
                Ok((Atom::CHARACTER, ar))
            }
        }
    }

    fn end_literal(&mut self) {
        if self.top() {
            self.literal.end();
            self.pos_literal.end();
        }
    }

    fn char(&mut self, c: char) {
        if self.top() {
            self.literal.char(c);
            self.pos_literal.char(c);
        }
        match [lower(c), upper(c)] {
            [lower, upper] if self.icase && lower != upper => {
                write!(self.out, "[{lower}{upper}]").unwrap();
            }
            _ => push_char(&mut self.out, c),
        }
    }

    fn group(&mut self) -> Result<(Atom, AtomReq), Problem> {
        if self.depth >= MAX_DEPTH {
            return Err(COMPLEX);
        }
        let full_start = self.out.len();
        let mut capture = false;
        let mut lookaround = false;
        let mut neg_lookaround: Option<ExactNegKind> = None;
        if self.peek() == Some('?') {
            let rest: String = self.chars[self.at..].iter().take(3).collect();
            let opener = [":", "=", "!", "<=", "<!"]
                .into_iter()
                .find(|o| rest[1..].starts_with(o))
                .ok_or(QUANTIFIER)?;
            self.at += 1 + opener.len();
            if opener != ":" {
                lookaround = true;
                self.backtracking = true;
                self.hard = true;
                if self.around > 0 {
                    self.has_nested_lookaround = true;
                }
                if opener == "!" {
                    neg_lookaround = Some(ExactNegKind::Lookahead);
                } else if opener == "<!" {
                    neg_lookaround = Some(ExactNegKind::Lookbehind);
                } else {
                    self.has_positive_lookaround = true;
                }
            }
            if neg_lookaround.is_some() {
                if self.top() {
                    self.literal.end();
                }
            } else {
                self.end_literal();
            }
            self.out.push_str("(?");
            self.out.push_str(opener);
        } else if self.around > 0 {
            self.end_literal();
            self.out.push_str("(?:");
        } else {
            self.end_literal();
            capture = true;
            self.out.push('(');
        }
        let start = self.out.len();
        let own = self.groups.len();
        if capture {
            self.groups.push(None);
        }
        let inner = self.groups.len();
        let pos_offset = if neg_lookaround.is_some()
            && self.around == 0
            && self.depth == 0
            && !self.pos_literal.impure
            && !self.pos_literal.alternated
        {
            Some(self.pos_literal.run.len())
        } else {
            None
        };
        self.depth += 1;
        let saved_lit_depth = self.lit_depth;
        let saved_lit = if let Some(kind) = neg_lookaround
            && self.around == 0
        {
            let prev = std::mem::take(&mut self.literal);
            let prev_pos = std::mem::take(&mut self.pos_literal);
            self.lit_depth = self.depth;
            Some((kind, prev, prev_pos))
        } else {
            None
        };
        self.around += usize::from(lookaround);
        let (width, settled, inner_req) = self.alternation()?;
        if self.peek() != Some(')') {
            return Err(PARENS);
        }
        self.at += 1;
        let inner_end = self.out.len();
        self.depth -= 1;
        self.lit_depth = saved_lit_depth;
        self.around -= usize::from(lookaround);
        self.out.push(')');
        let full_end = self.out.len();
        if let Some((kind, prev, prev_pos)) = saved_lit {
            let inner_lit = std::mem::replace(&mut self.literal, prev);
            self.pos_literal = prev_pos;
            let (lit, pure) = inner_lit.finish(self.icase);
            let pure_ci_literal = pure.then(|| lit.map(String::into_bytes)).flatten();
            self.neg_lookarounds.push(NegLookaround {
                full: full_start..full_end,
                inner: start..inner_end,
                kind,
                pos_offset,
                pure_ci_literal,
            });
        }
        if !settled {
            for group in self.groups[inner..].iter_mut().flatten() {
                group.holds = Holds::Unsure;
            }
        }
        if capture {
            self.groups[own] = Some(Group {
                width,
                holds: Holds::Text,
                start,
                named: false,
            });
        }
        let atom_req = if neg_lookaround.is_some() {
            AtomReq::None
        } else {
            AtomReq::Group(inner_req)
        };
        Ok((
            if lookaround {
                Atom::Constraint
            } else {
                Atom::item(width)
            },
            atom_req,
        ))
    }

    fn escape(&mut self) -> Result<(Atom, AtomReq), Problem> {
        let Some(c) = self.peek() else {
            return Err(ESCAPE);
        };
        self.at += 1;
        let class = |parser: &mut Parser, class: &str| {
            parser.end_literal();
            parser.out.push_str(class);
            Ok((Atom::CHARACTER, AtomReq::None))
        };
        let constraint = |parser: &mut Parser, regex: String, ascii: &'static str| {
            parser.end_literal();
            parser.word(&regex, ascii);
            Ok((Atom::Constraint, AtomReq::None))
        };
        match c {
            'd' => class(self, "[0-9]"),
            'D' => class(self, "[^0-9]"),
            's' => class(self, &format!("[{SPACE_BODY}]")),
            'S' => class(self, &format!("[^{SPACE_BODY}]")),
            'w' => class(self, WORD),
            'W' => class(self, NOT_WORD),
            'y' => constraint(
                self,
                format!("(?:(?<={WORD})(?!{WORD})|(?<!{WORD})(?={WORD}))"),
                r"\b",
            ),
            'Y' => constraint(
                self,
                format!("(?:(?<={WORD})(?={WORD})|(?<!{WORD})(?!{WORD}))"),
                r"\B",
            ),
            'm' => constraint(self, format!("(?:(?<!{WORD})(?={WORD}))"), WORD_START),
            'M' => constraint(self, format!("(?:(?<={WORD})(?!{WORD}))"), WORD_END),
            'A' => {
                self.end_literal();
                self.out.push_str(r"\A");
                Ok((Atom::Constraint, AtomReq::None))
            }
            'Z' => {
                self.end_literal();
                self.out.push_str(r"\z");
                Ok((Atom::Constraint, AtomReq::None))
            }
            _ => {
                if let Some(number) = self.named_group(c) {
                    return Ok((self.back_reference(number)?, AtomReq::None));
                }
                match char::from_u32(self.char_entry(c)?) {
                    Some(c) => {
                        self.char(c);
                        let ar = if c.is_ascii_alphanumeric() {
                            AtomReq::AsciiAlnum(c.to_ascii_lowercase() as u8)
                        } else {
                            AtomReq::None
                        };
                        Ok((Atom::CHARACTER, ar))
                    }
                    None => {
                        self.end_literal();
                        self.out.push_str(NEVER);
                        Ok((Atom::CHARACTER, AtomReq::None))
                    }
                }
            }
        }
    }

    /// The group a back reference names, given its first digit, or None if this is another
    /// escape. As in PostgreSQL, one digit always names a group, and more do if that many
    /// groups have opened. Otherwise they're a character in octal.
    fn named_group(&mut self, first: char) -> Option<usize> {
        if !('1'..='9').contains(&first) {
            return None;
        }
        let after_first = self.at;
        self.at -= 1;
        let number = self.digits(10, 1, 255).ok()? as usize;
        if self.at == after_first || (1..=self.groups.len()).contains(&number) {
            return Some(number);
        }
        self.at = after_first;
        None
    }

    fn back_reference(&mut self, number: usize) -> Result<Atom, Problem> {
        let group = self.groups.get_mut(number - 1).and_then(Option::as_mut);
        let Some(group) = group.filter(|_| self.around == 0) else {
            return Err(BACKREF);
        };
        group.named = true;
        let group = *group;
        self.end_literal();
        self.backtracking = true;
        self.hard = true;
        self.back_references += 1;
        match group.holds {
            Holds::Text => {}
            Holds::MaybeNothing => self.maybe_named = self.maybe_named.max(number),
            Holds::Unsure => self.unsure = true,
        }
        let options = if self.icase { "i" } else { "" };
        write!(self.out, r"(?{options}:\k<g{number}>)").unwrap();
        Ok(Atom::Item {
            width: group.width,
            names: Some(number),
        })
    }

    /// Names each group a back reference names, and makes the others plain. An engine keeps
    /// room in every state for each group it has, which takes gigabytes for a few hundred.
    fn name_groups(&mut self) {
        for (k, group) in self.groups.iter().enumerate().rev() {
            let Some(group) = group else { continue };
            let opener = if group.named {
                format!("?<g{}>", k + 1)
            } else {
                "?:".to_string()
            };
            self.out.insert_str(group.start, &opener);
            for (range, _) in &mut self.words {
                if range.start >= group.start {
                    *range = range.start + opener.len()..range.end + opener.len();
                }
            }
            for nl in &mut self.neg_lookarounds {
                if nl.full.start >= group.start {
                    nl.full = nl.full.start + opener.len()..nl.full.end + opener.len();
                    nl.inner = nl.inner.start + opener.len()..nl.inner.end + opener.len();
                }
            }
        }
    }

    /// Reads digits as PostgreSQL does, which lets a long number wrap around.
    fn digits(&mut self, base: u32, least: usize, most: usize) -> Result<u32, Problem> {
        let start = self.at;
        let mut value = 0u32;
        while self.at - start < most
            && let Some(digit) = self.peek().and_then(|c| c.to_digit(base))
        {
            value = value.wrapping_mul(base).wrapping_add(digit);
            self.at += 1;
        }
        if self.at - start < least {
            return Err(ESCAPE);
        }
        Ok(value)
    }

    /// The code of the character an escape stands for, which may be past Unicode's last.
    fn char_entry(&mut self, c: char) -> Result<u32, Problem> {
        let hex = |parser: &mut Parser, least: usize, most: usize| {
            let code = parser.digits(16, least, most)?;
            if code <= MOST_CODE {
                Ok(code)
            } else {
                Err(ESCAPE)
            }
        };
        Ok(match c {
            'a' => 0x07,
            'b' => 0x08,
            'B' => u32::from('\\'),
            'e' => 0x1b,
            'f' => 0x0c,
            'n' => u32::from('\n'),
            'r' => u32::from('\r'),
            't' => u32::from('\t'),
            'v' => 0x0b,
            'c' => {
                let Some(next) = self.peek() else {
                    return Err(ESCAPE);
                };
                self.at += 1;
                u32::from(next) & 0x1f
            }
            'x' => hex(self, 1, 255)?,
            'u' => hex(self, 4, 4)?,
            'U' => hex(self, 8, 8)?,
            '0'..='9' => {
                self.at -= 1;
                let code = self.digits(8, 1, 3)?;
                if code > 0xff {
                    self.at -= 1;
                    code >> 3
                } else {
                    code
                }
            }
            c if c.is_ascii_alphanumeric() => return Err(ESCAPE),
            c => u32::from(c),
        })
    }

    fn bracket(&mut self) -> Result<Atom, Problem> {
        self.end_literal();
        for (constraint, regex, linear) in [
            ("[:<:]]", format!("(?:(?<!{WORD})(?={WORD}))"), WORD_START),
            ("[:>:]]", format!("(?:(?<={WORD})(?!{WORD}))"), WORD_END),
        ] {
            let ahead: String = self.chars[self.at..]
                .iter()
                .take(constraint.len())
                .collect();
            if ahead == constraint {
                self.at += constraint.len();
                self.word(&regex, linear);
                return Ok(Atom::Constraint);
            }
        }
        let negated = self.peek() == Some('^');
        if negated {
            self.at += 1;
        }
        let mut body = String::new();
        let first = self.at;
        while self.peek() != Some(']') || self.at == first {
            match self.bracket_item(self.at == first)? {
                Item::Dash => return Err(RANGE),
                Item::Class(class) => body.push_str(&class),
                Item::Char(start) => {
                    let mut end = start;
                    if self.dash_here() {
                        self.at += 1;
                        // A class can't end a range, even one that has a fault of its own.
                        if self.peek() == Some('[') && matches!(self.peek_at(1), Some(':' | '=')) {
                            return Err(RANGE);
                        }
                        end = match self.bracket_item(false)? {
                            Item::Char(end) => end,
                            Item::Dash => u32::from('-'),
                            Item::Class(_) => return Err(RANGE),
                        };
                        if end < start {
                            return Err(RANGE);
                        }
                    }
                    self.push_range(&mut body, start, end);
                }
            }
        }
        self.at += 1;
        let not = if negated { "^" } else { "" };
        let line = if negated && self.lines { r"\n" } else { "" };
        write!(self.out, "[{not}{body}{line}]").unwrap();
        Ok(Atom::CHARACTER)
    }

    /// Whether a `-` here is a range's, and not the last character in the brackets.
    fn dash_here(&self) -> bool {
        self.peek() == Some('-') && self.peek_at(1) != Some(']')
    }

    fn bracket_item(&mut self, first: bool) -> Result<Item, Problem> {
        let dash = self.dash_here() && !first;
        let Some(c) = self.peek() else {
            return Err(BRACKETS);
        };
        self.at += 1;
        if dash {
            return Ok(Item::Dash);
        }
        if c == '[' && matches!(self.peek(), Some(':' | '.' | '=')) {
            let kind = self.peek().unwrap();
            self.at += 1;
            let start = self.at;
            loop {
                match (self.peek(), self.peek_at(1)) {
                    (Some(k), Some(']')) if k == kind => break,
                    (None, _) => return Err(BRACKETS),
                    _ => self.at += 1,
                }
            }
            let name: String = self.chars[start..self.at].iter().collect();
            self.at += 2;
            if kind == ':' {
                return self.posix_class(&name).map(Item::Class);
            }
            let mut chars = name.chars();
            let code = match (chars.next(), chars.next()) {
                (Some(c), None) => u32::from(c),
                _ => named_character(&name).ok_or(COLLATING)?.into(),
            };
            if kind == '.' {
                return Ok(Item::Char(code));
            }
            // Unlike a character, an equivalence class can't start or end a range.
            let mut class = String::new();
            self.push_range(&mut class, code, code);
            return Ok(Item::Class(class));
        }
        if c != '\\' {
            return Ok(Item::Char(c.into()));
        }
        let Some(next) = self.peek() else {
            return Err(ESCAPE);
        };
        self.at += 1;
        Ok(match next {
            'd' => Item::Class("0-9".into()),
            'D' => Item::Class("[^0-9]".into()),
            's' => Item::Class(SPACE_BODY.into()),
            'S' => Item::Class(format!("[^{SPACE_BODY}]")),
            'w' => Item::Class(WORD_BODY.into()),
            'W' => Item::Class(NOT_WORD.into()),
            next if self.named_group(next).is_some() => return Err(ESCAPE),
            next => Item::Char(self.char_entry(next)?),
        })
    }

    /// Adds the characters from one code to another to a class, and their other cases if the
    /// pattern ignores case.
    fn push_range(&self, class: &mut String, start: u32, end: u32) {
        // The codes of surrogates are no characters either.
        let first = char::from_u32(start).or((start < 0xe000).then_some('\u{e000}'));
        let last = char::from_u32(end).unwrap_or(if end < 0xe000 { '\u{d7ff}' } else { char::MAX });
        let Some(first) = first.filter(|&first| first <= last) else {
            class.push_str(NEVER);
            return;
        };
        push_char(class, first);
        if first < last {
            class.push('-');
            push_char(class, last);
        }
        if self.icase {
            let from = CASED.partition_point(|&(c, _)| c < first);
            let cased = CASED[from..].iter().take_while(|&&(c, _)| c <= last);
            for case in cased.flat_map(|&(_, cases)| cases) {
                if !(first..=last).contains(&case) {
                    push_char(class, case);
                }
            }
        }
    }

    fn posix_class(&self, name: &str) -> Result<String, Problem> {
        Ok(match name {
            "upper" | "lower" if self.icase => ALPHA_BODY.into(),
            "alpha" => ALPHA_BODY.into(),
            "digit" => "0-9".into(),
            "alnum" => r"\p{Alphabetic}\p{Nd}".into(),
            "upper" => r"\p{Uppercase}\p{Lt}".into(),
            "lower" => r"\p{Lowercase}ǅǈǋǲ".into(),
            "space" => SPACE_BODY.into(),
            "blank" => r" \t".into(),
            "punct" => format!(r"[^{PRINT_BODY}{SPACE_BODY}\p{{Alphabetic}}\p{{Nd}}]"),
            "xdigit" => "0-9A-Fa-f".into(),
            "cntrl" => r"\p{Cc}".into(),
            "print" => format!("[^{PRINT_BODY}]"),
            "graph" => format!("[^{PRINT_BODY}{SPACE_BODY}]"),
            "word" => WORD_BODY.into(),
            "ascii" => r"\x00-\x7F".into(),
            _ => return Err(CLASS),
        })
    }
}

/// Where an item began, and what came before it.
struct Start {
    out: usize,
    groups: usize,
    back_references: usize,
    items: u32,
}

enum Item {
    /// A character's code.
    Char(u32),
    Class(String),
    /// A `-` with no character before it to start a range.
    Dash,
}

fn push_char(out: &mut String, c: char) {
    if regex_syntax_meta(c) {
        out.push('\\');
        out.push(c);
    } else if c.is_control() {
        write!(out, r"\x{{{:x}}}", c as u32).unwrap();
    } else {
        out.push(c);
    }
}

fn regex_syntax_meta(c: char) -> bool {
    r"\.+*?()|[]{}^$#&-~".contains(c)
}

impl Translated {
    pub fn linear_twin(&self) -> Option<Translated> {
        let source = self.linear_words.clone()?;
        Some(Translated {
            source,
            backtracking: false,
            linear_words: None,
            neg_bypass: None,
            ..self.clone()
        })
    }

    pub fn linear_of(source: String) -> Translated {
        Translated {
            source,
            backtracking: false,
            linear_words: None,
            literal: None,
            pure: false,
            required: Vec::new(),
            has_backref: false,
            neg_bypass: None,
            items: 0,
        }
    }
}

pub fn words_differ(text: &[u8]) -> bool {
    static DIFFER: std::sync::LazyLock<regex::bytes::Regex> =
        std::sync::LazyLock::new(|| regex::bytes::Regex::new(&format!(r"[\w--{WORD}]")).unwrap());
    !text.is_ascii() && DIFFER.is_match(text)
}

pub enum Engine {
    Linear(regex::bytes::Regex),
    /// With how many times a match may read the text between two looks at the clock.
    Backtracking(fancy_regex::Regex, u32),
}

#[derive(Debug, PartialEq)]
pub enum CompileError {
    TooBig,
    Invalid(String),
}

#[derive(Debug, PartialEq)]
pub struct TooSlow;

/// A text that ends the match reading it once the time is up. `fancy_regex` has no way to stop
/// a match, so this unwinds out of it.
struct Timed<'t> {
    text: &'t str,
    deadline: Option<Instant>,
    /// How many times to read the text between two looks at the clock.
    every: u32,
    left: Cell<u32>,
}

struct TimeUp;

impl Timed<'_> {
    #[cold]
    fn look_at_the_clock(&self) {
        self.left.set(self.every);
        if self.deadline.is_some_and(|end| Instant::now() > end) {
            resume_unwind(Box::new(TimeUp));
        }
    }
}

impl fancy_regex::Input for Timed<'_> {
    type Match<'m>
        = ()
    where
        Self: 'm;

    fn len(&self) -> usize {
        self.text.len()
    }

    #[inline]
    fn as_bytes(&self) -> &[u8] {
        let left = self.left.get() - 1;
        self.left.set(left);
        if left == 0 {
            self.look_at_the_clock();
        }
        self.text.as_bytes()
    }

    fn is_char_boundary(&self, at: usize) -> bool {
        self.text.is_char_boundary(at)
    }

    fn is_ascii(&self) -> bool {
        self.text.is_ascii()
    }

    fn prev_codepoint_ix(&self, at: usize) -> usize {
        fancy_regex::Input::prev_codepoint_ix(self.text, at)
    }

    fn make_match(&self, _: usize, _: usize) {}

    fn advance_position(&self, at: usize) -> usize {
        fancy_regex::Input::advance_position(self.text, at)
    }
}

impl Engine {
    pub fn compile(t: &Translated) -> Result<Engine, CompileError> {
        Engine::compile_within(t, &mut Budget::default())
    }

    /// Compiles one of the patterns of a search, which share a budget.
    pub fn compile_within(t: &Translated, budget: &mut Budget) -> Result<Engine, CompileError> {
        if !t.backtracking {
            let limits = budget.take(Parts::linear(&t.source))?;
            return Engine::linear(&t.source, limits.size, limits.dfa_size);
        }
        if t.items > MOST_ITEMS {
            return Err(CompileError::TooBig);
        }
        let refused = |e| match e {
            fancy_regex::Error::CompileError(ref inner)
                if matches!(&**inner, InnerError(e) if e.size_limit().is_some())
                    || matches!(**inner, DfaBuildError(..)) =>
            {
                CompileError::TooBig
            }
            fancy_regex::Error::ParseError(_, RecursionExceeded) => {
                CompileError::Invalid(COMPLEX.into())
            }
            e => CompileError::Invalid(e.to_string()),
        };
        let limits = budget.take(Parts::backtracking(&t.source).map_err(refused)?)?;
        fancy_regex::RegexBuilder::new(&t.source)
            .backref_fold(Some(lower))
            .backtrack_limit(BACKTRACK_LIMIT)
            .delegate_size_limit(limits.size)
            .delegate_dfa_size_limit(limits.dfa_size)
            .build()
            .map(|re| Engine::Backtracking(re, MOST_ITEMS / t.items.max(1)))
            .map_err(refused)
    }

    fn linear(source: &str, size: usize, dfa_size: usize) -> Result<Engine, CompileError> {
        regex::bytes::RegexBuilder::new(source)
            .size_limit(size)
            .dfa_size_limit(dfa_size)
            .build()
            .map(Engine::Linear)
            .map_err(|e| match e {
                regex::Error::CompiledTooBig(_) => CompileError::TooBig,
                e => CompileError::Invalid(e.to_string()),
            })
    }

    /// Finds a text as PostgreSQL's ILIKE does, which compares lowercase with lowercase.
    pub fn of_text(text: &str) -> Result<Engine, CompileError> {
        let mut source = String::new();
        for c in text.chars().map(lower) {
            source.push('[');
            lowering_to(c).for_each(|c| push_char(&mut source, c));
            source.push(']');
        }
        Engine::linear(&source, SIZE_LIMIT, DFA_SIZE_LIMIT)
    }

    /// For a linear pattern, or where time doesn't matter.
    pub fn is_match(&self, text: &[u8]) -> Result<bool, TooSlow> {
        self.is_match_by(text, None)
    }

    /// Whether the pattern matches a text. A backtracking one gives up soon after the deadline.
    pub fn is_match_by(&self, text: &[u8], deadline: Option<Instant>) -> Result<bool, TooSlow> {
        match self {
            Engine::Linear(re) => Ok(re.is_match(text)),
            &Engine::Backtracking(ref re, every) => {
                let Ok(text) = std::str::from_utf8(text) else {
                    return Ok(false);
                };
                let text = Timed {
                    text,
                    deadline,
                    every,
                    left: Cell::new(every),
                };
                match catch_unwind(AssertUnwindSafe(|| re.is_match(&text))) {
                    Ok(found) => found.map_err(|_| TooSlow),
                    Err(panic) if panic.is::<TimeUp>() => Err(TooSlow),
                    Err(panic) => resume_unwind(panic),
                }
            }
        }
    }
}

/// What PostgreSQL would say is wrong with a pattern, if anything. A pattern too big to
/// compile here is one PostgreSQL reads, so it passes.
pub fn problem(pattern: &str) -> Option<String> {
    match translate(pattern, false) {
        Err(problem) => Some(problem.to_string()),
        Ok(t) => match Engine::compile(&t) {
            Ok(_) | Err(CompileError::TooBig) => None,
            Err(CompileError::Invalid(message)) => Some(message),
        },
    }
}

#[cfg(test)]
mod tests;
