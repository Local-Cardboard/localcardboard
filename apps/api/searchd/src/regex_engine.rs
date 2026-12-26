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
use std::collections::HashMap;
use std::fmt::Write;
use std::hash::Hash;
use std::panic::{AssertUnwindSafe, catch_unwind, resume_unwind};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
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

/// Conservative requirement on an ASCII-alphanumeric word in `CardIndex::Oracle`.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub enum WordMatch {
    Exact(Vec<u8>),
    Prefix(Vec<u8>),
    Suffix(Vec<u8>),
    Contains(Vec<u8>),
}

impl WordMatch {
    pub fn bytes(&self) -> &[u8] {
        match self {
            WordMatch::Exact(b)
            | WordMatch::Prefix(b)
            | WordMatch::Suffix(b)
            | WordMatch::Contains(b) => b,
        }
    }

    fn downgrade_edge(self) -> WordMatch {
        match self {
            WordMatch::Exact(b) => WordMatch::Exact(b),
            WordMatch::Prefix(b) | WordMatch::Suffix(b) | WordMatch::Contains(b) => {
                WordMatch::Contains(b)
            }
        }
    }

    fn strength_key(&self) -> (u8, usize) {
        let kind = match self {
            WordMatch::Exact(_) => 0,
            WordMatch::Prefix(_) => 1,
            WordMatch::Suffix(_) => 2,
            WordMatch::Contains(_) => 3,
        };
        (kind, usize::MAX - self.bytes().len())
    }
}

/// Conjunction (AND) of disjunctions (OR) of required oracle word matches.
/// Empty `clauses` means no restriction (always satisfied).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OracleReq {
    pub clauses: Vec<Vec<WordMatch>>,
}

const MAX_REQ_CLAUSES: usize = 8;
const MAX_OR_TERMS: usize = 16;

impl OracleReq {
    pub fn is_empty(&self) -> bool {
        self.clauses.is_empty()
    }

    fn push_clause(&mut self, mut clause: Vec<WordMatch>) {
        if clause.is_empty() || clause.len() > MAX_OR_TERMS {
            return;
        }
        clause.sort();
        clause.dedup();
        if self.clauses.contains(&clause) {
            return;
        }
        if self.clauses.len() < MAX_REQ_CLAUSES {
            self.clauses.push(clause);
        }
    }

    fn and_with(&mut self, other: OracleReq) {
        for clause in other.clauses {
            self.push_clause(clause);
        }
    }

    fn best_clause(&self) -> Option<&[WordMatch]> {
        self.clauses
            .iter()
            .min_by_key(|c| {
                let worst = c.iter().map(WordMatch::strength_key).max();
                (c.len(), worst)
            })
            .map(Vec::as_slice)
    }

    fn or_all(branches: &[OracleReq]) -> OracleReq {
        if branches.is_empty() || branches.iter().any(OracleReq::is_empty) {
            return OracleReq::default();
        }
        if branches.len() == 1 {
            return branches[0].clone();
        }
        let mut combined = Vec::new();
        for branch in branches {
            let Some(best) = branch.best_clause() else {
                return OracleReq::default();
            };
            combined.extend(best.iter().cloned());
            if combined.len() > MAX_OR_TERMS {
                return OracleReq::default();
            }
        }
        let mut out = OracleReq::default();
        out.push_clause(combined);
        out
    }

    fn downgrade_edges(mut self) -> OracleReq {
        for clause in &mut self.clauses {
            for word in clause.iter_mut() {
                let taken = std::mem::replace(word, WordMatch::Contains(Vec::new()));
                *word = taken.downgrade_edge();
            }
            clause.sort();
            clause.dedup();
        }
        self
    }

    /// Extracts required oracle word tokens from a lowered `Ilike` literal string.
    pub fn from_ilike(needle: &str) -> OracleReq {
        let mut req = OracleReq::default();
        let bytes = needle.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if !bytes[i].is_ascii_alphanumeric() {
                i += 1;
                continue;
            }
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_alphanumeric() {
                i += 1;
            }
            let left_delim = start > 0;
            let right_delim = i < bytes.len();
            let tok: Vec<u8> = bytes[start..i].iter().map(u8::to_ascii_lowercase).collect();
            let wm = match (left_delim, right_delim) {
                (true, true) => WordMatch::Exact(tok),
                (true, false) => WordMatch::Prefix(tok),
                (false, true) => WordMatch::Suffix(tok),
                (false, false) => WordMatch::Contains(tok),
            };
            req.push_clause(vec![wm]);
        }
        req
    }
}

/// Conservative constraint on the first ASCII byte(s) of any matching string, when every
/// branch of a pattern is anchored at the start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartPrefix {
    /// True if any branch used multiline `^` (only valid on strings with no `\n`).
    pub line_anchor: bool,
    /// Optional 1..=8 byte ASCII prefix and whether case-insensitive.
    pub prefix: Option<(Vec<u8>, bool)>,
    /// Allowed ASCII first bytes (bits 0..128); no byte >= 128 can start a match.
    pub first_bytes: [u64; 2],
}

fn set_ascii_bit(bits: &mut [u64; 2], b: u8) {
    if b < 128 {
        bits[(b >> 6) as usize] |= 1u64 << (b & 63);
    }
}

fn ascii_char_bits(b: u8, icase: bool) -> [u64; 2] {
    let mut bits = [0u64; 2];
    if icase && b.is_ascii_alphabetic() {
        set_ascii_bit(&mut bits, b.to_ascii_lowercase());
        set_ascii_bit(&mut bits, b.to_ascii_uppercase());
    } else {
        set_ascii_bit(&mut bits, b);
    }
    bits
}

fn union_bits(a: [u64; 2], b: [u64; 2]) -> [u64; 2] {
    [a[0] | b[0], a[1] | b[1]]
}

#[derive(Debug, Clone, PartialEq)]
pub struct Translated {
    pub source: String,
    pub backtracking: bool,
    pub linear_words: Option<String>,
    pub literal: Option<String>,
    pub pure: bool,
    pub oracle_req: OracleReq,
    pub start_prefix: Option<StartPrefix>,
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
        words: Vec::new(),
        groups: Vec::new(),
        back_references: 0,
        maybe_named: 0,
        unsure: false,
        around: 0,
        depth: 0,
        items: 0,
        literal: Literal::default(),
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
    let (oracle_req, start_prefix) = if quoted {
        for &c in &chars[parser.at..] {
            parser.char(c);
        }
        let lowered: String = chars[parser.at..].iter().copied().map(lower).collect();
        (OracleReq::from_ilike(&lowered), None)
    } else {
        let alt = parser.alternation()?;
        if parser.at < chars.len() {
            return Err(PARENS);
        }
        // With a back reference, PostgreSQL can miss an empty match at the end of a text.
        parser.unsure |= parser.back_references > 0 && alt.width.least == 0;
        (alt.oracle_req, alt.start_prefix)
    };
    if parser.unsure {
        return Err(COMPLEX);
    }
    parser.name_groups();
    let (icase, items) = (parser.icase, parser.items);
    let linear_words = parser.linear_words();
    let (literal, pure) = parser.literal.finish(icase);
    Ok(Translated {
        source: parser.out,
        backtracking: parser.backtracking,
        linear_words,
        literal,
        pure,
        oracle_req,
        start_prefix,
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

#[derive(Default)]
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

struct Parser<'p> {
    chars: &'p [char],
    at: usize,
    icase: bool,
    lines: bool,
    out: String,
    backtracking: bool,
    hard: bool,
    words: Vec<(std::ops::Range<usize>, &'static str)>,
    /// The groups opened so far, each None until it closes.
    groups: Vec<Option<Group>>,
    back_references: usize,
    /// The latest group a back reference names that may hold nothing, by number.
    maybe_named: usize,
    /// Whether a back reference may find other text than PostgreSQL's would.
    unsure: bool,
    around: usize,
    depth: usize,
    items: u32,
    literal: Literal,
}

enum AtomHint {
    Alnum {
        raw: u8,
        lower: u8,
    },
    DelimAscii(u8),
    DelimChar,
    StartAnchor {
        line: bool,
    },
    EndAnchor,
    LeftBoundary,
    RightBoundary,
    WordBoundary,
    AsciiClass([u64; 2]),
    Sub {
        req: OracleReq,
        first_bytes: Option<[u64; 2]>,
    },
    Other,
}

struct AltResult {
    width: Width,
    settled: bool,
    oracle_req: OracleReq,
    start_prefix: Option<StartPrefix>,
    first_bytes: Option<[u64; 2]>,
}

enum AnchorState {
    BeforeAnchor,
    Anchored {
        line_anchor: bool,
    },
    Prefix {
        line_anchor: bool,
        bytes: Vec<u8>,
        icase: bool,
        open: bool,
    },
    FirstSet {
        line_anchor: bool,
        bits: [u64; 2],
    },
    None,
}

impl AnchorState {
    fn into_start_prefix(self) -> Option<StartPrefix> {
        match self {
            AnchorState::Prefix {
                line_anchor,
                bytes,
                icase,
                ..
            } if !bytes.is_empty() => Some(StartPrefix {
                line_anchor,
                first_bytes: ascii_char_bits(bytes[0], icase),
                prefix: Some((bytes, icase)),
            }),
            AnchorState::FirstSet { line_anchor, bits } if bits != [0, 0] => Some(StartPrefix {
                line_anchor,
                prefix: None,
                first_bytes: bits,
            }),
            _ => None,
        }
    }
}

fn hint_for_char(c: char) -> AtomHint {
    if c.is_ascii_alphanumeric() {
        let raw = c as u8;
        AtomHint::Alnum {
            raw,
            lower: raw.to_ascii_lowercase(),
        }
    } else if c.is_ascii() {
        AtomHint::DelimAscii(c as u8)
    } else {
        AtomHint::Other
    }
}

fn flush_oracle_run(
    req: &mut OracleReq,
    run: &mut Vec<u8>,
    left_delim: &mut bool,
    right_delim: bool,
) {
    if run.is_empty() {
        return;
    }
    let tok = std::mem::take(run);
    let wm = match (*left_delim, right_delim) {
        (true, true) => WordMatch::Exact(tok),
        (true, false) => WordMatch::Prefix(tok),
        (false, true) => WordMatch::Suffix(tok),
        (false, false) => WordMatch::Contains(tok),
    };
    *left_delim = false;
    req.push_clause(vec![wm]);
}

impl Parser<'_> {
    fn peek(&self) -> Option<char> {
        self.chars.get(self.at).copied()
    }

    fn peek_at(&self, ahead: usize) -> Option<char> {
        self.chars.get(self.at + ahead).copied()
    }

    fn top(&self) -> bool {
        self.depth == 0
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
        let mut out = String::with_capacity(self.out.len());
        let mut at = 0;
        for (range, linear) in &self.words {
            out.push_str(&self.out[at..range.start]);
            out.push_str(linear);
            at = range.end;
        }
        out.push_str(&self.out[at..]);
        Some(out)
    }

    /// Reads branches up to the end of the group they're in. Gives their width, and whether
    /// the text they match settles what each of their items matches.
    fn alternation(&mut self) -> Result<AltResult, Problem> {
        let first = self.groups.len();
        let first_branch = self.branch()?;
        let mut width = first_branch.width;
        let mut settled = first_branch.settled;
        let mut branch_reqs = vec![first_branch.oracle_req];
        let mut start_prefix = first_branch.start_prefix;
        let mut first_bytes = first_branch.first_bytes;
        while self.peek() == Some('|') {
            self.at += 1;
            self.out.push('|');
            if self.top() {
                self.literal.alternated = true;
            }
            // Where a later branch matches, the groups of those before it hold nothing.
            for group in self.groups[first..].iter_mut().flatten() {
                if group.holds == Holds::Text {
                    group.holds = Holds::MaybeNothing;
                }
            }
            let next = self.branch()?;
            width = width.or(next.width);
            settled = false;
            branch_reqs.push(next.oracle_req);
            start_prefix = match (start_prefix, next.start_prefix) {
                (Some(a), Some(b)) => Some(StartPrefix {
                    line_anchor: a.line_anchor || b.line_anchor,
                    prefix: None,
                    first_bytes: union_bits(a.first_bytes, b.first_bytes),
                }),
                _ => None,
            };
            first_bytes = match (first_bytes, next.first_bytes) {
                (Some(a), Some(b)) => Some(union_bits(a, b)),
                _ => None,
            };
        }
        Ok(AltResult {
            width,
            settled,
            oracle_req: OracleReq::or_all(&branch_reqs),
            start_prefix,
            first_bytes,
        })
    }

    fn branch(&mut self) -> Result<AltResult, Problem> {
        let mut width = Width::NONE;
        let mut varied = 0;
        let from = self.out.len();
        self.items = self.items.saturating_add(1);
        let mut oracle_req = OracleReq::default();
        let mut run = Vec::new();
        let mut run_left_delim = false;
        let mut prev_delim = false;
        let mut anchor = AnchorState::BeforeAnchor;
        // None => undecided (no consuming atom yet), Some(None) => unconstrained, Some(Some(bits)) => ASCII first bytes.
        let mut first_bytes: Option<Option<[u64; 2]>> = None;
        loop {
            self.skip_comments();
            match self.peek() {
                Some(')') if self.depth == 0 => return Err(PARENS),
                None | Some('|' | ')') => {
                    if self.out.len() == from {
                        self.out.push_str(NOTHING);
                    }
                    flush_oracle_run(&mut oracle_req, &mut run, &mut run_left_delim, false);
                    return Ok(AltResult {
                        width,
                        settled: varied < 2,
                        oracle_req,
                        start_prefix: anchor.into_start_prefix(),
                        first_bytes: first_bytes.flatten(),
                    });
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
            let (atom, hint) = self.atom()?;
            let (is_constraint, low, high) = match atom {
                Atom::Constraint => (true, 1u32, 1u32),
                Atom::Item {
                    width: mut item,
                    names,
                } => {
                    self.skip_comments();
                    // A back reference that doesn't repeat is as long as its group, so it leaves no
                    // more ways to split the text.
                    let mut follows_group = names.is_some();
                    let (low, high) = if self.quantifier_here() {
                        let (w, low, high) = self.quantifier(item, &start, names)?;
                        item = w;
                        follows_group = false;
                        (low, high)
                    } else {
                        (1, 1)
                    };
                    width = width.then(item);
                    varied += usize::from(!item.is_fixed() && !follows_group);
                    (false, low, high)
                }
            };

            // Update StartPrefix & unanchored first_bytes.
            if is_constraint {
                match hint {
                    AtomHint::StartAnchor { line } => match &mut anchor {
                        AnchorState::BeforeAnchor => {
                            anchor = AnchorState::Anchored { line_anchor: line };
                        }
                        AnchorState::Anchored { line_anchor } => {
                            *line_anchor &= line;
                        }
                        AnchorState::Prefix { open, .. } => *open = false,
                        _ => {}
                    },
                    AtomHint::EndAnchor => match &mut anchor {
                        AnchorState::BeforeAnchor | AnchorState::Anchored { .. } => {
                            anchor = AnchorState::None;
                        }
                        AnchorState::Prefix { open, .. } => *open = false,
                        _ => {}
                    },
                    _ => {
                        if let AnchorState::Prefix { open, .. } = &mut anchor {
                            *open = false;
                        }
                    }
                }
            } else {
                let atom_first = if low == 0 {
                    None
                } else {
                    match &hint {
                        AtomHint::Alnum { raw, .. } => Some(ascii_char_bits(*raw, self.icase)),
                        AtomHint::DelimAscii(b) => Some(ascii_char_bits(*b, false)),
                        AtomHint::AsciiClass(bits) if *bits != [0, 0] => Some(*bits),
                        AtomHint::Sub {
                            first_bytes: Some(bits),
                            ..
                        } => Some(*bits),
                        _ => None,
                    }
                };
                if first_bytes.is_none() {
                    first_bytes = Some(atom_first);
                }
                match &mut anchor {
                    AnchorState::BeforeAnchor => {
                        anchor = AnchorState::None;
                    }
                    AnchorState::Anchored { line_anchor } => {
                        let la = *line_anchor;
                        if low == 0 {
                            anchor = AnchorState::None;
                        } else {
                            anchor = match &hint {
                                AtomHint::Alnum { raw, .. } => AnchorState::Prefix {
                                    line_anchor: la,
                                    bytes: vec![*raw],
                                    icase: self.icase,
                                    open: high == 1,
                                },
                                AtomHint::DelimAscii(b) => AnchorState::Prefix {
                                    line_anchor: la,
                                    bytes: vec![*b],
                                    icase: self.icase,
                                    open: high == 1,
                                },
                                AtomHint::AsciiClass(bits) if *bits != [0, 0] => {
                                    AnchorState::FirstSet {
                                        line_anchor: la,
                                        bits: *bits,
                                    }
                                }
                                AtomHint::Sub {
                                    first_bytes: Some(bits),
                                    ..
                                } => AnchorState::FirstSet {
                                    line_anchor: la,
                                    bits: *bits,
                                },
                                _ => AnchorState::None,
                            };
                        }
                    }
                    AnchorState::Prefix {
                        bytes, icase, open, ..
                    } if *open => {
                        let max_len = if *icase { 2 } else { 8 };
                        if low >= 1
                            && let Some(b) = match &hint {
                                AtomHint::Alnum { raw, .. } => Some(*raw),
                                AtomHint::DelimAscii(b) => Some(*b),
                                _ => None,
                            }
                            && bytes.len() < max_len
                        {
                            bytes.push(b);
                            if high > 1 || bytes.len() >= max_len {
                                *open = false;
                            }
                        } else {
                            *open = false;
                        }
                    }
                    _ => {}
                }
            }

            // Update OracleReq.
            if low == 0 {
                flush_oracle_run(&mut oracle_req, &mut run, &mut run_left_delim, false);
                prev_delim = false;
            } else if high == 1 {
                match hint {
                    AtomHint::Alnum { lower, .. } => {
                        if run.is_empty() {
                            run_left_delim = prev_delim;
                        }
                        run.push(lower);
                        prev_delim = false;
                    }
                    AtomHint::DelimAscii(_) | AtomHint::DelimChar => {
                        flush_oracle_run(&mut oracle_req, &mut run, &mut run_left_delim, true);
                        prev_delim = true;
                    }
                    AtomHint::StartAnchor { .. } | AtomHint::LeftBoundary => {
                        flush_oracle_run(&mut oracle_req, &mut run, &mut run_left_delim, false);
                        prev_delim = true;
                    }
                    AtomHint::EndAnchor | AtomHint::RightBoundary => {
                        flush_oracle_run(&mut oracle_req, &mut run, &mut run_left_delim, true);
                        prev_delim = false;
                    }
                    AtomHint::WordBoundary => {
                        if !run.is_empty() {
                            flush_oracle_run(&mut oracle_req, &mut run, &mut run_left_delim, true);
                            prev_delim = false;
                        } else {
                            prev_delim = true;
                        }
                    }
                    AtomHint::Sub { req, .. } => {
                        flush_oracle_run(&mut oracle_req, &mut run, &mut run_left_delim, false);
                        prev_delim = false;
                        oracle_req.and_with(req);
                    }
                    AtomHint::AsciiClass(_) | AtomHint::Other => {
                        flush_oracle_run(&mut oracle_req, &mut run, &mut run_left_delim, false);
                        prev_delim = false;
                    }
                }
            } else {
                // low >= 1 && high > 1 (e.g. +, {1,5}, {2,})
                match hint {
                    AtomHint::Alnum { lower, .. } => {
                        if run.is_empty() {
                            run_left_delim = prev_delim;
                        }
                        run.push(lower);
                        flush_oracle_run(&mut oracle_req, &mut run, &mut run_left_delim, false);
                        prev_delim = false;
                    }
                    AtomHint::DelimAscii(_) | AtomHint::DelimChar => {
                        flush_oracle_run(&mut oracle_req, &mut run, &mut run_left_delim, true);
                        prev_delim = true;
                    }
                    AtomHint::Sub { req, .. } => {
                        flush_oracle_run(&mut oracle_req, &mut run, &mut run_left_delim, false);
                        prev_delim = false;
                        oracle_req.and_with(req.downgrade_edges());
                    }
                    _ => {
                        flush_oracle_run(&mut oracle_req, &mut run, &mut run_left_delim, false);
                        prev_delim = false;
                    }
                }
            }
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

    fn atom(&mut self) -> Result<(Atom, AtomHint), Problem> {
        let c = self.peek().unwrap();
        self.at += 1;
        match c {
            '(' => self.group(),
            '.' => {
                self.end_literal();
                self.out
                    .push_str(if self.lines { r"[^\n]" } else { r"(?s:.)" });
                Ok((Atom::CHARACTER, AtomHint::Other))
            }
            '^' => {
                self.end_literal();
                self.out.push_str(if self.lines { "(?m:^)" } else { r"\A" });
                Ok((Atom::Constraint, AtomHint::StartAnchor { line: self.lines }))
            }
            '$' => {
                self.end_literal();
                self.out.push_str(if self.lines { "(?m:$)" } else { r"\z" });
                Ok((Atom::Constraint, AtomHint::EndAnchor))
            }
            '[' => self.bracket(),
            '\\' => self.escape(),
            c => {
                self.char(c);
                Ok((Atom::CHARACTER, hint_for_char(c)))
            }
        }
    }

    fn end_literal(&mut self) {
        if self.top() {
            self.literal.end();
        }
    }

    fn char(&mut self, c: char) {
        if self.top() {
            self.literal.char(c);
        }
        match [lower(c), upper(c)] {
            [lower, upper] if self.icase && lower != upper => {
                write!(self.out, "[{lower}{upper}]").unwrap();
            }
            _ => push_char(&mut self.out, c),
        }
    }

    fn group(&mut self) -> Result<(Atom, AtomHint), Problem> {
        if self.depth >= MAX_DEPTH {
            return Err(COMPLEX);
        }
        self.end_literal();
        let mut capture = false;
        let mut lookaround = false;
        let mut positive_lookaround = false;
        if self.peek() == Some('?') {
            let rest: String = self.chars[self.at..].iter().take(3).collect();
            let opener = [":", "=", "!", "<=", "<!"]
                .into_iter()
                .find(|o| rest[1..].starts_with(o))
                .ok_or(QUANTIFIER)?;
            self.at += 1 + opener.len();
            if opener != ":" {
                lookaround = true;
                positive_lookaround = matches!(opener, "=" | "<=");
                self.backtracking = true;
                self.hard = true;
            }
            self.out.push_str("(?");
            self.out.push_str(opener);
        } else if self.around > 0 {
            self.out.push_str("(?:");
        } else {
            capture = true;
            self.out.push('(');
        }
        let start = self.out.len();
        let own = self.groups.len();
        if capture {
            self.groups.push(None);
        }
        let inner = self.groups.len();
        self.depth += 1;
        self.around += usize::from(lookaround);
        let alt = self.alternation()?;
        if self.peek() != Some(')') {
            return Err(PARENS);
        }
        self.at += 1;
        self.depth -= 1;
        self.around -= usize::from(lookaround);
        self.out.push(')');
        if !alt.settled {
            for group in self.groups[inner..].iter_mut().flatten() {
                group.holds = Holds::Unsure;
            }
        }
        if capture {
            self.groups[own] = Some(Group {
                width: alt.width,
                holds: Holds::Text,
                start,
                named: false,
            });
        }
        if lookaround {
            let hint = if positive_lookaround {
                AtomHint::Sub {
                    req: alt.oracle_req,
                    first_bytes: None,
                }
            } else {
                AtomHint::Other
            };
            Ok((Atom::Constraint, hint))
        } else {
            Ok((
                Atom::item(alt.width),
                AtomHint::Sub {
                    req: alt.oracle_req,
                    first_bytes: alt.first_bytes,
                },
            ))
        }
    }

    fn escape(&mut self) -> Result<(Atom, AtomHint), Problem> {
        let Some(c) = self.peek() else {
            return Err(ESCAPE);
        };
        self.at += 1;
        let class = |parser: &mut Parser, class: &str, hint: AtomHint| {
            parser.end_literal();
            parser.out.push_str(class);
            Ok((Atom::CHARACTER, hint))
        };
        let constraint =
            |parser: &mut Parser, regex: String, ascii: &'static str, hint: AtomHint| {
                parser.end_literal();
                parser.word(&regex, ascii);
                Ok((Atom::Constraint, hint))
            };
        match c {
            'd' => class(
                self,
                "[0-9]",
                AtomHint::AsciiClass([0x03ff_0000_0000_0000, 0]),
            ),
            'D' => class(self, "[^0-9]", AtomHint::Other),
            's' => class(self, &format!("[{SPACE_BODY}]"), AtomHint::DelimChar),
            'S' => class(self, &format!("[^{SPACE_BODY}]"), AtomHint::Other),
            'w' => class(self, WORD, AtomHint::Other),
            'W' => class(self, NOT_WORD, AtomHint::DelimChar),
            'y' => constraint(
                self,
                format!("(?:(?<={WORD})(?!{WORD})|(?<!{WORD})(?={WORD}))"),
                r"\b",
                AtomHint::WordBoundary,
            ),
            'Y' => constraint(
                self,
                format!("(?:(?<={WORD})(?={WORD})|(?<!{WORD})(?!{WORD}))"),
                r"\B",
                AtomHint::Other,
            ),
            'm' => constraint(
                self,
                format!("(?:(?<!{WORD})(?={WORD}))"),
                WORD_START,
                AtomHint::LeftBoundary,
            ),
            'M' => constraint(
                self,
                format!("(?:(?<={WORD})(?!{WORD}))"),
                WORD_END,
                AtomHint::RightBoundary,
            ),
            'A' => {
                self.end_literal();
                self.out.push_str(r"\A");
                Ok((Atom::Constraint, AtomHint::StartAnchor { line: false }))
            }
            'Z' => {
                self.end_literal();
                self.out.push_str(r"\z");
                Ok((Atom::Constraint, AtomHint::EndAnchor))
            }
            _ => {
                if let Some(number) = self.named_group(c) {
                    return self.back_reference(number).map(|a| (a, AtomHint::Other));
                }
                let hint = match char::from_u32(self.char_entry(c)?) {
                    Some(c) => {
                        self.char(c);
                        hint_for_char(c)
                    }
                    None => {
                        self.end_literal();
                        self.out.push_str(NEVER);
                        AtomHint::Other
                    }
                };
                Ok((Atom::CHARACTER, hint))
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

    fn bracket(&mut self) -> Result<(Atom, AtomHint), Problem> {
        self.end_literal();
        for (constraint, regex, linear, hint) in [
            (
                "[:<:]]",
                format!("(?:(?<!{WORD})(?={WORD}))"),
                WORD_START,
                AtomHint::LeftBoundary,
            ),
            (
                "[:>:]]",
                format!("(?:(?<={WORD})(?!{WORD}))"),
                WORD_END,
                AtomHint::RightBoundary,
            ),
        ] {
            let ahead: String = self.chars[self.at..]
                .iter()
                .take(constraint.len())
                .collect();
            if ahead == constraint {
                self.at += constraint.len();
                self.word(&regex, linear);
                return Ok((Atom::Constraint, hint));
            }
        }
        let negated = self.peek() == Some('^');
        if negated {
            self.at += 1;
        }
        let mut body = String::new();
        let mut ascii_only = !negated;
        let mut ascii_bits = [0u64; 2];
        let first = self.at;
        while self.peek() != Some(']') || self.at == first {
            match self.bracket_item(self.at == first)? {
                Item::Dash => return Err(RANGE),
                Item::Class(class) => {
                    ascii_only = false;
                    body.push_str(&class);
                }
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
                    if ascii_only && start <= 0x7f && end <= 0x7f {
                        for b in start as u8..=end as u8 {
                            ascii_bits = union_bits(ascii_bits, ascii_char_bits(b, self.icase));
                        }
                    } else {
                        ascii_only = false;
                    }
                    self.push_range(&mut body, start, end);
                }
            }
        }
        self.at += 1;
        let not = if negated { "^" } else { "" };
        let line = if negated && self.lines { r"\n" } else { "" };
        write!(self.out, "[{not}{body}{line}]").unwrap();
        let hint = if ascii_only && ascii_bits != [0, 0] {
            AtomHint::AsciiClass(ascii_bits)
        } else {
            AtomHint::Other
        };
        Ok((Atom::CHARACTER, hint))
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
            ..self.clone()
        })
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

const TRANSLATE_CACHE_CAP: usize = 256;
const TRANSLATE_CACHE_MAX_PATTERN_BYTES: usize = 512;
const ENGINE_CACHE_CAP: usize = 128;
/// Cap on estimated program bytes, sub-engine count, and lazy DFA size for a compiled engine
/// kept in the shared LRU cache, keeping worst-case cache memory strictly bounded on 8 GiB hosts.
const ENGINE_CACHE_MAX_BYTES: usize = 256 << 10;
const ENGINE_CACHE_MAX_ENGINES: usize = 2;
const ENGINE_CACHE_DFA_SIZE_LIMIT: usize = 512 << 10;

struct LruCache<K, V> {
    cap: usize,
    tick: u64,
    entries: HashMap<K, (V, u64)>,
}

impl<K: Eq + Hash, V: Clone> LruCache<K, V> {
    fn new(cap: usize) -> Self {
        Self {
            cap,
            tick: 0,
            entries: HashMap::with_capacity(cap),
        }
    }

    fn get(&mut self, key: &K) -> Option<V> {
        let entry = self.entries.get_mut(key)?;
        self.tick = self.tick.wrapping_add(1);
        entry.1 = self.tick;
        Some(entry.0.clone())
    }

    fn insert(&mut self, key: K, value: V) {
        self.tick = self.tick.wrapping_add(1);
        let stamp = self.tick;
        if let Some(existing) = self.entries.get_mut(&key) {
            existing.0 = value;
            existing.1 = stamp;
            return;
        }
        if self.entries.len() >= self.cap
            && let Some(oldest) = self.entries.values().map(|(_, t)| *t).min()
        {
            self.entries.retain(|_, (_, t)| *t != oldest);
        }
        self.entries.insert(key, (value, stamp));
    }
}

type TranslateKey = (String, bool);
type TranslateVal = Result<Arc<Translated>, Problem>;
type EngineKey = (String, bool, u32);

#[derive(Clone)]
struct CachedEngine {
    engine: Arc<Engine>,
    parts: Parts,
}

static TRANSLATE_CACHE: LazyLock<Mutex<LruCache<TranslateKey, TranslateVal>>> =
    LazyLock::new(|| Mutex::new(LruCache::new(TRANSLATE_CACHE_CAP)));

static ENGINE_CACHE: LazyLock<Mutex<LruCache<EngineKey, CachedEngine>>> =
    LazyLock::new(|| Mutex::new(LruCache::new(ENGINE_CACHE_CAP)));

/// Translates `pattern`, reusing a bounded process-wide LRU cache.
pub fn translate_cached(pattern: &str, icase: bool) -> Result<Arc<Translated>, Problem> {
    if pattern.len() > MAX_PATTERN_BYTES {
        return Err(COMPLEX);
    }
    if pattern.len() > TRANSLATE_CACHE_MAX_PATTERN_BYTES {
        return translate(pattern, icase).map(Arc::new);
    }
    let key = (pattern.to_owned(), icase);
    {
        let mut cache = TRANSLATE_CACHE
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(hit) = cache.get(&key) {
            return hit;
        }
    }
    let res = translate(pattern, icase).map(Arc::new);
    let mut cache = TRANSLATE_CACHE
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    cache.insert(key, res.clone());
    res
}

fn fancy_refused(e: fancy_regex::Error) -> CompileError {
    match e {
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
    }
}

impl Engine {
    pub fn compile(t: &Translated) -> Result<Engine, CompileError> {
        Engine::compile_within(t, &mut Budget::default())
    }

    /// Compiles one of the patterns of a search, which share a budget.
    pub fn compile_within(t: &Translated, budget: &mut Budget) -> Result<Engine, CompileError> {
        let parts = Self::parts_of(t)?;
        let limits = budget.take(parts)?;
        Self::build(t, limits.size, limits.dfa_size)
    }

    /// Compiles one of the patterns of a search, sharing bounded compiled engines across
    /// `regex_check` and `search` while still accounting for the search's own `budget`.
    pub fn compile_within_shared(
        t: &Translated,
        budget: &mut Budget,
    ) -> Result<Arc<Engine>, CompileError> {
        let key = (t.source.clone(), t.backtracking, t.items);
        let hit = {
            let mut cache = ENGINE_CACHE.lock().unwrap_or_else(PoisonError::into_inner);
            cache.get(&key)
        };
        if let Some(cached) = hit {
            let limits = budget.take(cached.parts)?;
            if limits.size == SIZE_LIMIT {
                return Ok(cached.engine);
            }
            return Self::build(t, limits.size, limits.dfa_size).map(Arc::new);
        }
        let parts = Self::parts_of(t)?;
        let cacheable = parts.engines.len() <= ENGINE_CACHE_MAX_ENGINES
            && parts.estimated_bytes() <= ENGINE_CACHE_MAX_BYTES;
        let limits = budget.take(parts.clone())?;
        let dfa_size = if cacheable && limits.size == SIZE_LIMIT {
            limits.dfa_size.min(ENGINE_CACHE_DFA_SIZE_LIMIT)
        } else {
            limits.dfa_size
        };
        let engine = Arc::new(Self::build(t, limits.size, dfa_size)?);
        if cacheable && limits.size == SIZE_LIMIT {
            let mut cache = ENGINE_CACHE.lock().unwrap_or_else(PoisonError::into_inner);
            cache.insert(
                key,
                CachedEngine {
                    engine: Arc::clone(&engine),
                    parts,
                },
            );
        }
        Ok(engine)
    }

    fn parts_of(t: &Translated) -> Result<Parts, CompileError> {
        if !t.backtracking {
            return Ok(Parts::linear(&t.source));
        }
        if t.items > MOST_ITEMS {
            return Err(CompileError::TooBig);
        }
        Parts::backtracking(&t.source).map_err(fancy_refused)
    }

    fn build(t: &Translated, size: usize, dfa_size: usize) -> Result<Engine, CompileError> {
        if !t.backtracking {
            return Engine::linear(&t.source, size, dfa_size);
        }
        fancy_regex::RegexBuilder::new(&t.source)
            .backref_fold(Some(lower))
            .backtrack_limit(BACKTRACK_LIMIT)
            .delegate_size_limit(size)
            .delegate_dfa_size_limit(dfa_size)
            .build()
            .map(|re| Engine::Backtracking(re, MOST_ITEMS / t.items.max(1)))
            .map_err(fancy_refused)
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
    match translate_cached(pattern, false) {
        Err(problem) => Some(problem.to_string()),
        Ok(t) => match Engine::compile_within_shared(&t, &mut Budget::default()) {
            Ok(_) | Err(CompileError::TooBig) => None,
            Err(CompileError::Invalid(message)) => Some(message),
        },
    }
}

#[cfg(test)]
mod tests;
