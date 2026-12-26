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
/// The same classes cut down to ASCII, for a pattern that only reads texts of ASCII.
const ASCII_WORD: &str = "[A-Za-z0-9_]";
const ASCII_NOT_WORD: &str = "[^A-Za-z0-9_]";
const ASCII_WORD_BODY: &str = "A-Za-z0-9_";
const ASCII_SPACE_BODY: &str = r"\t\n\x0B\x0C\r ";
const ASCII_NEVER: &str = r"[^\x00-\x7F]";
const ASCII_NOTHING: &str = r"[^\x00-\x7F]?";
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

const MAX_ALT_BRANCHES: usize = 64;
const MAX_FINITE_SET: usize = 32;
const MAX_EXPANDED_CHARS: usize = 2048;

/// A conservative required-literal branch for regex prefiltering.
/// Every match of the pattern must satisfy at least one branch.
#[derive(Debug, Clone, PartialEq)]
pub struct BranchLit {
    pub text: String,
    /// True only if this branch is exactly `text` (no other atoms or constraints) with `icase`.
    pub exact_substr: bool,
    /// True only if this branch is exactly `\m<text>\M` or `\y<text>\y` where `<text>` is
    /// non-empty ASCII alphanumeric, with `icase`.
    pub exact_word: bool,
}

/// A linear `regex::bytes` superset prefilter for patterns with back references.
#[derive(Debug, Clone, PartialEq)]
pub struct BackrefPrefilter {
    pub source: String,
    /// True if word constraints were rewritten to linear `\b`, so the prefilter only runs
    /// when `!words_differ(text)`.
    pub has_words: bool,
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

/// What every text a pattern matches starts with, for a pattern whose every branch is held
/// to the start. It names ASCII bytes alone, so no text that starts otherwise matches.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartPrefix {
    /// Whether a branch is held to the start of a line and not of the text. Then this
    /// says nothing of a text with a line break in it.
    pub line_anchor: bool,
    /// The first 1 to 8 bytes, and whether in any case.
    pub prefix: Option<(Vec<u8>, bool)>,
    /// The first bytes a match may have, one bit for each of the 128.
    pub first_bytes: [u64; 2],
}

fn ascii_char_bits(b: u8, icase: bool) -> [u64; 2] {
    let mut bits = [0u64; 2];
    let mut set = |b: u8| bits[usize::from(b >> 6)] |= 1u64 << (b & 63);
    if icase && b.is_ascii_alphabetic() {
        set(b.to_ascii_lowercase());
        set(b.to_ascii_uppercase());
    } else if b < 128 {
        set(b);
    }
    bits
}

fn union_bits(a: [u64; 2], b: [u64; 2]) -> [u64; 2] {
    [a[0] | b[0], a[1] | b[1]]
}

/// What the atom just read says about how a match starts.
#[derive(Clone, Copy)]
enum StartHint {
    /// One ASCII character.
    Char(u8),
    /// One character of a class that holds ASCII ones alone.
    Class([u64; 2]),
    /// A group, with the bytes each of its branches must start with, if they all say.
    Sub(Option<[u64; 2]>),
    StartAnchor {
        line: bool,
    },
    EndAnchor,
    Other,
}

impl StartHint {
    fn of_char(c: char) -> StartHint {
        if c.is_ascii() {
            StartHint::Char(c as u8)
        } else {
            StartHint::Other
        }
    }
}

enum AnchorState {
    /// Nothing read yet but constraints that take no time to fail.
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

/// How a branch's matches start, worked out as its atoms are read.
struct Lead {
    anchor: AnchorState,
    /// None before the first atom that takes text, then the bytes it may start with, if
    /// it says.
    first: Option<Option<[u64; 2]>>,
}

/// How the matches of a branch or of a group start.
struct Leads {
    start_prefix: Option<StartPrefix>,
    first_bytes: Option<[u64; 2]>,
}

impl Leads {
    const NONE: Leads = Leads {
        start_prefix: None,
        first_bytes: None,
    };

    fn or(self, other: Leads) -> Leads {
        Leads {
            start_prefix: match (self.start_prefix, other.start_prefix) {
                (Some(a), Some(b)) => Some(StartPrefix {
                    line_anchor: a.line_anchor || b.line_anchor,
                    prefix: None,
                    first_bytes: union_bits(a.first_bytes, b.first_bytes),
                }),
                _ => None,
            },
            first_bytes: match (self.first_bytes, other.first_bytes) {
                (Some(a), Some(b)) => Some(union_bits(a, b)),
                _ => None,
            },
        }
    }
}

impl Lead {
    fn new() -> Lead {
        Lead {
            anchor: AnchorState::BeforeAnchor,
            first: None,
        }
    }

    /// Takes a constraint. Only an anchor may come before the prefix: a lookaround there
    /// runs on every text, and may run out of steps on one that the prefix would skip.
    fn constraint(&mut self, hint: &StartHint) {
        match (&mut self.anchor, hint) {
            (AnchorState::BeforeAnchor, &StartHint::StartAnchor { line }) => {
                self.anchor = AnchorState::Anchored { line_anchor: line };
            }
            (AnchorState::Anchored { line_anchor }, &StartHint::StartAnchor { line }) => {
                *line_anchor &= line;
            }
            (AnchorState::BeforeAnchor | AnchorState::Anchored { .. }, _) => {
                self.anchor = AnchorState::None;
            }
            (AnchorState::Prefix { open, .. }, _) => *open = false,
            (AnchorState::FirstSet { .. } | AnchorState::None, _) => {}
        }
    }

    /// Takes an atom that matches text, `low` to `high` times.
    fn item(&mut self, hint: &StartHint, low: u32, high: u32, icase: bool) {
        let first = match *hint {
            _ if low == 0 => None,
            StartHint::Char(b) => Some(ascii_char_bits(b, icase)),
            StartHint::Class(bits) if bits != [0, 0] => Some(bits),
            StartHint::Sub(bits) => bits,
            _ => None,
        };
        if self.first.is_none() {
            self.first = Some(first);
        }
        match &mut self.anchor {
            AnchorState::BeforeAnchor => self.anchor = AnchorState::None,
            &mut AnchorState::Anchored { line_anchor } => {
                self.anchor = match (*hint, first) {
                    (StartHint::Char(b), Some(_)) => AnchorState::Prefix {
                        line_anchor,
                        bytes: vec![b],
                        icase,
                        open: high == 1,
                    },
                    (_, Some(bits)) => AnchorState::FirstSet { line_anchor, bits },
                    (_, None) => AnchorState::None,
                };
            }
            AnchorState::Prefix {
                bytes, icase, open, ..
            } if *open => {
                // Each letter in any case doubles the ranges of texts to read.
                let longest = if *icase { 2 } else { 8 };
                match *hint {
                    StartHint::Char(b) if low >= 1 && bytes.len() < longest => {
                        bytes.push(b);
                        *open = high == 1 && bytes.len() < longest;
                    }
                    _ => *open = false,
                }
            }
            _ => {}
        }
    }

    fn finish(self) -> Leads {
        let start_prefix = match self.anchor {
            AnchorState::Prefix {
                line_anchor,
                bytes,
                icase,
                ..
            } => Some(StartPrefix {
                line_anchor,
                first_bytes: ascii_char_bits(bytes[0], icase),
                prefix: Some((bytes, icase)),
            }),
            AnchorState::FirstSet { line_anchor, bits } => Some(StartPrefix {
                line_anchor,
                prefix: None,
                first_bytes: bits,
            }),
            _ => None,
        };
        Leads {
            start_prefix,
            first_bytes: self.first.flatten(),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Translated {
    pub source: String,
    pub backtracking: bool,
    pub linear_words: Option<String>,
    pub literal: Option<String>,
    pub pure: bool,
    pub alt_literals: Option<Vec<BranchLit>>,
    pub expanded: Option<Box<Translated>>,
    pub backref_prefilter: Option<BackrefPrefilter>,
    /// Conservative CNF of required lowercase ASCII alphanumeric runs `[a-z0-9]+` (AND of ORs).
    /// Empty means no constraint (`Top`).
    pub required: Vec<Vec<Vec<u8>>>,
    /// Whether the pattern contains any backreference.
    pub has_backref: bool,
    /// Sound linear bypass when the pattern's only backtracking features are non-nested
    /// negative lookarounds `(?!X)` / `(?<!X)` (and optional word constraints).
    pub neg_bypass: Option<NegBypass>,
    /// What every text the pattern matches starts with, if all its branches say.
    pub start_prefix: Option<StartPrefix>,
    /// `source` with each class cut down to its ASCII characters, which finds the same in a
    /// text of ASCII alone in as many steps. Only for a pattern with a lookaround or a back
    /// reference, which no linear engine runs, and with no character beyond ASCII.
    pub ascii_source: Option<String>,
    /// Whether `source` is such a pattern, for an engine that reads bytes.
    ascii: bool,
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
    let mut at = 0;
    let mut icase = icase;
    let mut lines = false;
    let mut quoted = false;
    if pattern.starts_with("(?")
        && let Some(close) = chars.iter().position(|&c| c == ')')
        && chars[2..close].iter().all(|c| "bceimnpqstwx".contains(*c))
    {
        for &option in &chars[2..close] {
            match option {
                'i' => icase = true,
                'c' => icase = false,
                'n' | 'm' | 'p' | 'w' => lines = true,
                's' => lines = false,
                'q' => quoted = true,
                _ => {}
            }
        }
        at = close + 1;
    }
    translate_inner(&chars[at..], icase, lines, quoted, true, false)
}

/// `ascii` asks only for the pattern's source for texts of ASCII alone.
fn translate_inner(
    chars: &[char],
    icase: bool,
    lines: bool,
    quoted: bool,
    allow_expand: bool,
    ascii: bool,
) -> Result<Translated, Problem> {
    let mut parser = Parser {
        chars,
        at: 0,
        icase,
        lines,
        out: String::with_capacity(chars.len() * 2),
        backtracking: false,
        hard: false,
        lookarounds: 0,
        has_conditional_backref: false,
        has_positive_lookaround: false,
        has_nested_lookaround: false,
        words: Vec::new(),
        neg_lookarounds: Vec::new(),
        groups: Vec::new(),
        backref_spans: Vec::new(),
        back_references: 0,
        maybe_named: 0,
        unsure: false,
        around: 0,
        depth: 0,
        lit_depth: 0,
        items: 0,
        literal: Literal::default(),
        pos_literal: Literal::default(),
        hint: StartHint::Other,
        ascii,
        wide_classes: false,
        beyond_ascii: false,
    };
    let (req, lit_set, leads) = if quoted {
        let mut req = Req::default();
        let mut run = Vec::new();
        let mut branch = LitBranch::empty();
        for &c in chars {
            parser.char(c);
            branch.push_char(c);
            if c.is_ascii_alphanumeric() {
                run.push(c.to_ascii_lowercase() as u8);
            } else if !run.is_empty() {
                req.and(Req::lit(std::mem::take(&mut run)));
            }
        }
        if !run.is_empty() {
            req.and(Req::lit(run));
        }
        (req, LitSet::single(branch), Leads::NONE)
    } else {
        let (width, _, req, lit_set, _, leads) = parser.alternation()?;
        if parser.at < chars.len() {
            return Err(PARENS);
        }
        // With a back reference, PostgreSQL can miss an empty match at the end of a text.
        parser.unsure |= parser.back_references > 0 && width.least == 0;
        (req, lit_set, leads)
    };
    if parser.unsure {
        return Err(COMPLEX);
    }
    if ascii {
        parser.name_groups();
        let mut twin = Translated::linear_of(parser.out);
        twin.items = parser.items;
        return Ok(twin);
    }
    // Only a pattern no linear engine runs, and only where ASCII's classes are smaller or a
    // back reference compares letters in any case, which takes a call for each otherwise.
    let ascii_source = (parser.hard
        && !parser.beyond_ascii
        && (parser.wide_classes || parser.back_references > 0 && parser.icase))
        .then(|| translate_inner(chars, icase, lines, quoted, false, true).ok())
        .flatten()
        .map(|twin| twin.source);
    let expanded = if allow_expand {
        parser.expand_finite_groups()
    } else {
        None
    };
    let backref_prefilter = if expanded.is_none() {
        parser.backref_prefilter()
    } else {
        None
    };
    parser.name_groups();
    let (icase, items) = (parser.icase, parser.items);
    let has_backref = parser.back_references > 0;
    let linear_words = parser.linear_words();
    let neg_bypass = parser.neg_bypass();
    let (literal, pure) = parser.literal.finish(icase);
    let alt_literals = lit_set.finish(icase);
    Ok(Translated {
        source: parser.out,
        backtracking: parser.backtracking,
        linear_words,
        literal,
        pure,
        alt_literals,
        expanded: expanded.map(Box::new),
        backref_prefilter,
        required: req.clauses,
        has_backref,
        neg_bypass,
        start_prefix: leads.start_prefix,
        ascii_source,
        ascii: false,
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

#[derive(Clone)]
struct Group {
    width: Width,
    holds: Holds,
    /// Where it starts in the result, after its parenthesis.
    start: usize,
    /// Where it ends in the result, before its closing parenthesis.
    end: usize,
    /// Char range in `Parser::chars`, including both parentheses.
    src_start: usize,
    src_end: usize,
    /// Whether a back reference names it.
    named: bool,
    /// True if this group lies inside a quantifier with `(low, high) != (1, 1)`.
    in_quantifier: bool,
    /// True if this group contains any back reference or nested capture group.
    has_backref: bool,
    /// True if this group contains any lookaround.
    has_lookaround: bool,
    /// Finite set of fixed non-empty ASCII printable strings this group matches, if <= 32.
    finite: Option<Vec<String>>,
}

struct BackrefSpan {
    group: usize,
    out: std::ops::Range<usize>,
    src: std::ops::Range<usize>,
}

#[derive(Clone, Debug)]
struct LitBranch {
    best: String,
    run: String,
    pure: bool,
    word_start: bool,
    word_end: bool,
    word_spoiled: bool,
}

impl LitBranch {
    fn empty() -> LitBranch {
        LitBranch {
            best: String::new(),
            run: String::new(),
            pure: true,
            word_start: false,
            word_end: false,
            word_spoiled: false,
        }
    }

    fn spoiled() -> LitBranch {
        LitBranch {
            best: String::new(),
            run: String::new(),
            pure: false,
            word_start: false,
            word_end: false,
            word_spoiled: true,
        }
    }

    fn is_empty_pure(&self) -> bool {
        self.pure
            && self.best.is_empty()
            && self.run.is_empty()
            && !self.word_start
            && !self.word_end
            && !self.word_spoiled
    }

    fn end_run(&mut self) {
        if self.run.len() > self.best.len() {
            self.best = std::mem::take(&mut self.run);
        }
        self.run.clear();
    }

    fn spoil(&mut self) {
        self.pure = false;
        self.word_spoiled = true;
        self.word_end = false;
        self.end_run();
    }

    fn push_char(&mut self, c: char) {
        if self.word_end {
            self.spoil();
        }
        if c.is_ascii_graphic() || c == ' ' {
            self.run.push(c);
            if !c.is_ascii_alphanumeric() {
                self.word_spoiled = true;
            }
        } else {
            self.spoil();
        }
    }

    fn push_word_start(&mut self) {
        self.pure = false;
        if !self.word_spoiled
            && !self.word_start
            && !self.word_end
            && self.best.is_empty()
            && self.run.is_empty()
        {
            self.word_start = true;
        } else {
            self.spoil();
        }
    }

    fn push_word_end(&mut self) {
        self.pure = false;
        if !self.word_spoiled
            && self.word_start
            && !self.word_end
            && self.best.is_empty()
            && !self.run.is_empty()
            && self.run.bytes().all(|b| b.is_ascii_alphanumeric())
        {
            self.word_end = true;
        } else {
            self.spoil();
        }
    }

    fn push_word_any(&mut self) {
        self.pure = false;
        if !self.word_spoiled
            && !self.word_start
            && !self.word_end
            && self.best.is_empty()
            && self.run.is_empty()
        {
            self.word_start = true;
        } else if !self.word_spoiled
            && self.word_start
            && !self.word_end
            && self.best.is_empty()
            && !self.run.is_empty()
            && self.run.bytes().all(|b| b.is_ascii_alphanumeric())
        {
            self.word_end = true;
        } else {
            self.spoil();
        }
    }

    fn concat(&self, rhs: &LitBranch) -> LitBranch {
        if self.is_empty_pure() {
            return rhs.clone();
        }
        if rhs.is_empty_pure() {
            return self.clone();
        }
        if rhs.pure && rhs.best.is_empty() {
            let mut out = self.clone();
            for c in rhs.run.chars() {
                out.push_char(c);
            }
            return out;
        }
        let mut out = self.clone();
        out.spoil();
        if rhs.best.len() > out.best.len() {
            out.best = rhs.best.clone();
        }
        out.run = rhs.run.clone();
        out
    }

    fn min_lit_len(&self) -> usize {
        self.best.len().max(self.run.len())
    }

    fn finish(mut self, icase: bool) -> Option<BranchLit> {
        let exact_substr = self.pure && icase && !self.run.is_empty() && self.best.is_empty();
        let exact_word = !self.word_spoiled
            && self.word_start
            && self.word_end
            && icase
            && self.best.is_empty()
            && !self.run.is_empty()
            && self.run.bytes().all(|b| b.is_ascii_alphanumeric());
        if self.run.len() > self.best.len() {
            self.best = self.run;
        }
        if self.best.is_empty() {
            return None;
        }
        let text = if icase {
            self.best.to_ascii_lowercase()
        } else {
            self.best
        };
        Some(BranchLit {
            text,
            exact_substr,
            exact_word,
        })
    }
}

#[derive(Clone, Debug)]
struct LitSet {
    branches: Vec<LitBranch>,
}

impl LitSet {
    fn single(branch: LitBranch) -> LitSet {
        LitSet {
            branches: vec![branch],
        }
    }

    fn empty() -> LitSet {
        LitSet::single(LitBranch::empty())
    }

    fn spoiled() -> LitSet {
        LitSet::single(LitBranch::spoiled())
    }

    fn min_lit_len(&self) -> usize {
        self.branches
            .iter()
            .map(LitBranch::min_lit_len)
            .min()
            .unwrap_or(0)
    }

    fn spoil_all(&mut self) {
        for b in &mut self.branches {
            b.spoil();
        }
    }

    fn union_with(&mut self, other: LitSet) {
        if self.branches.len() + other.branches.len() > MAX_ALT_BRANCHES {
            *self = LitSet::spoiled();
        } else {
            self.branches.extend(other.branches);
        }
    }

    fn push_atom(&mut self, atom: LitAtom, low: u32, high: u32) {
        if low == 0 {
            self.spoil_all();
            return;
        }
        match atom {
            LitAtom::Char(c) => {
                for b in &mut self.branches {
                    b.push_char(c);
                }
            }
            LitAtom::WordStart => {
                for b in &mut self.branches {
                    b.push_word_start();
                }
            }
            LitAtom::WordEnd => {
                for b in &mut self.branches {
                    b.push_word_end();
                }
            }
            LitAtom::WordAny => {
                for b in &mut self.branches {
                    b.push_word_any();
                }
            }
            LitAtom::Opaque => {
                self.spoil_all();
            }
            LitAtom::Group(group) => {
                if self.branches.len().saturating_mul(group.branches.len()) <= MAX_ALT_BRANCHES {
                    let mut out = Vec::with_capacity(self.branches.len() * group.branches.len());
                    for lhs in &self.branches {
                        for rhs in &group.branches {
                            out.push(lhs.concat(rhs));
                        }
                    }
                    self.branches = out;
                } else if group.min_lit_len() > self.min_lit_len() {
                    *self = group;
                    self.spoil_all();
                } else {
                    self.spoil_all();
                }
            }
        }
        if high > 1 {
            self.spoil_all();
        }
    }

    fn finish(self, icase: bool) -> Option<Vec<BranchLit>> {
        if self.branches.is_empty() {
            return None;
        }
        let mut out = Vec::with_capacity(self.branches.len());
        for b in self.branches {
            out.push(b.finish(icase)?);
        }
        let all_exact = out.iter().all(|b| b.exact_substr) || out.iter().all(|b| b.exact_word);
        let mut deduped: Vec<BranchLit> = Vec::with_capacity(out.len());
        for b in out {
            let dup = if all_exact {
                deduped.iter().any(|e| {
                    e.text == b.text
                        && e.exact_substr == b.exact_substr
                        && e.exact_word == b.exact_word
                })
            } else {
                deduped.iter().any(|e| e.text == b.text)
            };
            if !dup {
                deduped.push(b);
            }
        }
        Some(deduped)
    }
}

enum LitAtom {
    Char(char),
    WordStart,
    WordEnd,
    WordAny,
    Opaque,
    Group(LitSet),
}

type FiniteSet = Option<Vec<String>>;

fn finite_concat(a: FiniteSet, b: FiniteSet) -> FiniteSet {
    let (a, b) = (a?, b?);
    if a.len().saturating_mul(b.len()) > MAX_FINITE_SET {
        return None;
    }
    let mut out = Vec::with_capacity(a.len() * b.len());
    for lhs in &a {
        for rhs in &b {
            let mut s = String::with_capacity(lhs.len() + rhs.len());
            s.push_str(lhs);
            s.push_str(rhs);
            out.push(s);
        }
    }
    out.sort_unstable();
    out.dedup();
    (out.len() <= MAX_FINITE_SET).then_some(out)
}

fn finite_union(a: FiniteSet, b: FiniteSet) -> FiniteSet {
    let (mut a, b) = (a?, b?);
    if a.len().saturating_add(b.len()) > MAX_FINITE_SET * 2 {
        return None;
    }
    a.extend(b);
    a.sort_unstable();
    a.dedup();
    (a.len() <= MAX_FINITE_SET).then_some(a)
}

fn finite_repeat(set: FiniteSet, low: u32, high: u32) -> FiniteSet {
    if (low, high) == (1, 1) {
        return set;
    }
    if low != high || low == 0 {
        return None;
    }
    let base = set?;
    let mut acc = base.clone();
    for _ in 1..low {
        acc = finite_concat(Some(acc), Some(base.clone()))?;
    }
    Some(acc)
}

fn push_pg_literal(out: &mut String, s: &str) {
    out.push_str("(?:");
    for c in s.chars() {
        if r"\.+*?()|[]{}^$".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out.push(')');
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
    lookarounds: usize,
    has_conditional_backref: bool,
    has_positive_lookaround: bool,
    has_nested_lookaround: bool,
    words: Vec<(std::ops::Range<usize>, &'static str)>,
    neg_lookarounds: Vec<NegLookaround>,
    /// The groups opened so far, each None until it closes.
    groups: Vec<Option<Group>>,
    backref_spans: Vec<BackrefSpan>,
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
    /// What the atom just read says about how a match starts.
    hint: StartHint,
    /// Whether to write each class with its ASCII characters alone.
    ascii: bool,
    /// Whether the pattern has a class that is smaller in ASCII.
    wide_classes: bool,
    /// Whether the pattern names a character beyond ASCII.
    beyond_ascii: bool,
}

impl Parser<'_> {
    /// One of two ways to write a class: for any text, or for a text of ASCII alone.
    fn class(&mut self, any: &'static str, ascii: &'static str) -> &'static str {
        self.wide_classes = true;
        if self.ascii { ascii } else { any }
    }

    fn word_class(&mut self) -> &'static str {
        self.class(WORD, ASCII_WORD)
    }

    fn space_body(&mut self) -> &'static str {
        self.class(SPACE_BODY, ASCII_SPACE_BODY)
    }

    /// What matches no character. The usual one names characters beyond ASCII, which an
    /// engine reading bytes refuses.
    fn never(&self) -> &'static str {
        if self.ascii { ASCII_NEVER } else { NEVER }
    }

    fn nothing(&self) -> &'static str {
        if self.ascii { ASCII_NOTHING } else { NOTHING }
    }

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
    /// the text they match settles what each of their items matches, their required runs,
    /// their literals, the texts they match if those are few, and how their matches start.
    fn alternation(&mut self) -> Result<(Width, bool, Req, LitSet, FiniteSet, Leads), Problem> {
        let first = self.groups.len();
        let (mut width, mut settled, mut req, mut lits, mut finite, mut leads) = self.branch()?;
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
            let (bw, _, b_req, blits, bfin, b_leads) = self.branch()?;
            leads = leads.or(b_leads);
            width = width.or(bw);
            req = Req::or(req, b_req);
            settled = false;
            lits.union_with(blits);
            finite = finite_union(finite, bfin);
        }
        Ok((width, settled, req, lits, finite, leads))
    }

    fn branch(&mut self) -> Result<(Width, bool, Req, LitSet, FiniteSet, Leads), Problem> {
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
        let mut lits = LitSet::empty();
        let mut finite: FiniteSet = Some(vec![String::new()]);
        let mut saw_atom = false;
        let mut lead = Lead::new();
        self.items = self.items.saturating_add(1);
        loop {
            self.skip_comments();
            match self.peek() {
                Some(')') if self.depth == 0 => return Err(PARENS),
                None | Some('|' | ')') => {
                    if self.out.len() == from {
                        self.out.push_str(self.nothing());
                    }
                    flush_run(&mut req, &mut run);
                    let finite = if saw_atom {
                        finite.filter(|v| v.iter().all(|s| !s.is_empty()))
                    } else {
                        None
                    };
                    return Ok((width, varied < 2, req, lits, finite, lead.finish()));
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
            let (atom, atom_req, lit_atom, atom_finite) = self.atom()?;
            let hint = std::mem::replace(&mut self.hint, StartHint::Other);
            saw_atom = true;
            let Atom::Item {
                width: mut item,
                names,
            } = atom
            else {
                lead.constraint(&hint);
                lits.push_atom(lit_atom, 1, 1);
                finite = None;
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
            let (mut low, mut high) = (1u32, 1u32);
            if self.quantifier_here() {
                let (w, qlow, qhigh) = self.quantifier(item, &start, names)?;
                item = w;
                low = qlow;
                high = qhigh;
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
            lead.item(&hint, low, high, self.icase);
            lits.push_atom(lit_atom, low, high);
            finite = finite_concat(finite, finite_repeat(atom_finite, low, high));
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
                0 => write!(self.out, "{{0}}{}", self.nothing()).unwrap(),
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
            for span in &mut self.backref_spans {
                if span.out.start >= start.out {
                    span.out = span.out.start + 3..span.out.end + 3;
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
                group.end += 3;
            }
        }
        match names {
            // PostgreSQL fails a back reference to a group that holds nothing even where it
            // may repeat no times. This passes only if the group holds something.
            Some(number) if low == 0 && high > 0 => {
                self.has_conditional_backref = true;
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
            group.in_quantifier = true;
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

    fn atom(&mut self) -> Result<(Atom, AtomReq, LitAtom, FiniteSet), Problem> {
        let src_start = self.at;
        let c = self.peek().unwrap();
        self.at += 1;
        self.hint = StartHint::Other;
        match c {
            '(' => self.group(src_start),
            '.' => {
                self.end_literal();
                self.out
                    .push_str(if self.lines { r"[^\n]" } else { r"(?s:.)" });
                Ok((Atom::CHARACTER, AtomReq::None, LitAtom::Opaque, None))
            }
            '^' => {
                self.end_literal();
                self.out.push_str(if self.lines { "(?m:^)" } else { r"\A" });
                self.hint = StartHint::StartAnchor { line: self.lines };
                Ok((Atom::Constraint, AtomReq::None, LitAtom::Opaque, None))
            }
            '$' => {
                self.end_literal();
                self.out.push_str(if self.lines { "(?m:$)" } else { r"\z" });
                self.hint = StartHint::EndAnchor;
                Ok((Atom::Constraint, AtomReq::None, LitAtom::Opaque, None))
            }
            '[' => {
                let (atom, lit, finite) = self.bracket()?;
                Ok((atom, AtomReq::None, lit, finite))
            }
            '\\' => self.escape(src_start),
            c => {
                self.char(c);
                self.hint = StartHint::of_char(c);
                let ar = if c.is_ascii_alphanumeric() {
                    AtomReq::AsciiAlnum(c.to_ascii_lowercase() as u8)
                } else {
                    AtomReq::None
                };
                Ok((Atom::CHARACTER, ar, LitAtom::Char(c), self.finite_char(c)))
            }
        }
    }

    fn finite_char(&self, c: char) -> FiniteSet {
        if c.is_ascii_graphic() || c == ' ' {
            let c = if self.icase {
                c.to_ascii_lowercase()
            } else {
                c
            };
            Some(vec![c.to_string()])
        } else {
            None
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
                self.beyond_ascii |= !lower.is_ascii() || !upper.is_ascii();
                write!(self.out, "[{lower}{upper}]").unwrap();
            }
            _ => {
                self.beyond_ascii |= !c.is_ascii();
                push_char(&mut self.out, c);
            }
        }
    }

    fn group(&mut self, src_start: usize) -> Result<(Atom, AtomReq, LitAtom, FiniteSet), Problem> {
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
                self.lookarounds += 1;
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
        let br_before = self.back_references;
        let la_before = self.lookarounds;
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
        let (width, settled, inner_req, lits, finite, leads) = self.alternation()?;
        if self.peek() != Some(')') {
            return Err(PARENS);
        }
        self.hint = if lookaround {
            StartHint::Other
        } else {
            StartHint::Sub(leads.first_bytes)
        };
        self.at += 1;
        let inner_end = self.out.len();
        self.depth -= 1;
        self.lit_depth = saved_lit_depth;
        self.around -= usize::from(lookaround);
        let end = self.out.len();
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
        let atom_req = if neg_lookaround.is_some() {
            AtomReq::None
        } else {
            AtomReq::Group(inner_req)
        };
        if capture {
            let has_backref = self.back_references > br_before || self.groups.len() > inner;
            let has_lookaround = self.lookarounds > la_before;
            self.groups[own] = Some(Group {
                width,
                holds: Holds::Text,
                start,
                end,
                src_start,
                src_end: self.at,
                named: false,
                in_quantifier: false,
                has_backref,
                has_lookaround,
                finite,
            });
            return Ok((Atom::item(width), atom_req, LitAtom::Group(lits), None));
        }
        if lookaround {
            Ok((Atom::Constraint, atom_req, LitAtom::Opaque, None))
        } else {
            Ok((Atom::item(width), atom_req, LitAtom::Group(lits), finite))
        }
    }

    fn escape(&mut self, src_start: usize) -> Result<(Atom, AtomReq, LitAtom, FiniteSet), Problem> {
        let Some(c) = self.peek() else {
            return Err(ESCAPE);
        };
        self.at += 1;
        let class = |parser: &mut Parser, class: &str, finite: FiniteSet| {
            parser.end_literal();
            parser.out.push_str(class);
            Ok((Atom::CHARACTER, AtomReq::None, LitAtom::Opaque, finite))
        };
        let constraint = |parser: &mut Parser, regex: String, ascii: &'static str, lit: LitAtom| {
            parser.end_literal();
            parser.word(&regex, ascii);
            Ok((Atom::Constraint, AtomReq::None, lit, None))
        };
        match c {
            'd' => {
                self.hint = StartHint::Class([0x03ff_0000_0000_0000, 0]);
                class(
                    self,
                    "[0-9]",
                    Some(('0'..='9').map(|d| d.to_string()).collect()),
                )
            }
            'D' => class(self, "[^0-9]", None),
            's' => {
                let space = self.space_body();
                class(self, &format!("[{space}]"), None)
            }
            'S' => {
                let space = self.space_body();
                class(self, &format!("[^{space}]"), None)
            }
            'w' => {
                let word = self.word_class();
                class(self, word, None)
            }
            'W' => {
                let not_word = self.class(NOT_WORD, ASCII_NOT_WORD);
                class(self, not_word, None)
            }
            // A constraint keeps its lookarounds for a text of ASCII too, as the engine's
            // own word boundary takes fewer steps, and a match is stopped by their number.
            'y' => {
                let word = self.word_class();
                constraint(
                    self,
                    format!("(?:(?<={word})(?!{word})|(?<!{word})(?={word}))"),
                    r"\b",
                    LitAtom::WordAny,
                )
            }
            'Y' => {
                let word = self.word_class();
                constraint(
                    self,
                    format!("(?:(?<={word})(?={word})|(?<!{word})(?!{word}))"),
                    r"\B",
                    LitAtom::Opaque,
                )
            }
            'm' => {
                let word = self.word_class();
                constraint(
                    self,
                    format!("(?:(?<!{word})(?={word}))"),
                    WORD_START,
                    LitAtom::WordStart,
                )
            }
            'M' => {
                let word = self.word_class();
                constraint(
                    self,
                    format!("(?:(?<={word})(?!{word}))"),
                    WORD_END,
                    LitAtom::WordEnd,
                )
            }
            'A' => {
                self.end_literal();
                self.out.push_str(r"\A");
                self.hint = StartHint::StartAnchor { line: false };
                Ok((Atom::Constraint, AtomReq::None, LitAtom::Opaque, None))
            }
            'Z' => {
                self.end_literal();
                self.out.push_str(r"\z");
                self.hint = StartHint::EndAnchor;
                Ok((Atom::Constraint, AtomReq::None, LitAtom::Opaque, None))
            }
            _ => {
                if let Some(number) = self.named_group(c) {
                    let atom = self.back_reference(number, src_start)?;
                    return Ok((atom, AtomReq::None, LitAtom::Opaque, None));
                }
                match char::from_u32(self.char_entry(c)?) {
                    Some(c) => {
                        self.char(c);
                        self.hint = StartHint::of_char(c);
                        let ar = if c.is_ascii_alphanumeric() {
                            AtomReq::AsciiAlnum(c.to_ascii_lowercase() as u8)
                        } else {
                            AtomReq::None
                        };
                        Ok((Atom::CHARACTER, ar, LitAtom::Char(c), self.finite_char(c)))
                    }
                    None => {
                        self.end_literal();
                        self.out.push_str(self.never());
                        Ok((Atom::CHARACTER, AtomReq::None, LitAtom::Opaque, None))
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

    fn back_reference(&mut self, number: usize, src_start: usize) -> Result<Atom, Problem> {
        let group = self.groups.get_mut(number - 1).and_then(Option::as_mut);
        let Some(group) = group.filter(|_| self.around == 0) else {
            return Err(BACKREF);
        };
        group.named = true;
        let width = group.width;
        let holds = group.holds;
        self.end_literal();
        self.backtracking = true;
        self.hard = true;
        self.back_references += 1;
        match holds {
            Holds::Text => {}
            Holds::MaybeNothing => self.maybe_named = self.maybe_named.max(number),
            Holds::Unsure => self.unsure = true,
        }
        let options = if self.icase { "i" } else { "" };
        let out_start = self.out.len();
        write!(self.out, r"(?{options}:\k<g{number}>)").unwrap();
        let out_end = self.out.len();
        self.backref_spans.push(BackrefSpan {
            group: number - 1,
            out: out_start..out_end,
            src: src_start..self.at,
        });
        Ok(Atom::Item {
            width,
            names: Some(number),
        })
    }

    /// If every referenced capture group matches a small finite set of fixed ASCII strings
    /// (product <= 32) and is not inside a quantifier, expands the pattern into an exact
    /// alternation without back references.
    fn expand_finite_groups(&self) -> Option<Translated> {
        if self.back_references == 0 || self.maybe_named > 0 || self.has_conditional_backref {
            return None;
        }
        let mut named_groups: Vec<(usize, &Group, &[String])> = Vec::new();
        let mut product: usize = 1;
        for (idx, g) in self.groups.iter().enumerate() {
            let Some(g) = g else { continue };
            if !g.named {
                continue;
            }
            if g.holds != Holds::Text || g.in_quantifier || g.has_backref || g.has_lookaround {
                return None;
            }
            let vals = g.finite.as_deref()?;
            if vals.is_empty() {
                return None;
            }
            product = product.checked_mul(vals.len())?;
            if product > MAX_FINITE_SET {
                return None;
            }
            named_groups.push((idx, g, vals));
        }
        if named_groups.is_empty() {
            return None;
        }
        // Build sorted, non-overlapping char replacements: (src_range, named_group_pos).
        let mut patches: Vec<(std::ops::Range<usize>, usize)> = Vec::new();
        for (pos, &(idx, g, _)) in named_groups.iter().enumerate() {
            patches.push((g.src_start..g.src_end, pos));
            for br in &self.backref_spans {
                if br.group == idx {
                    patches.push((br.src.clone(), pos));
                }
            }
        }
        patches.sort_unstable_by_key(|(r, _)| r.start);
        for pair in patches.windows(2) {
            if pair[0].0.end > pair[1].0.start {
                return None;
            }
        }
        let max_val_len: usize = named_groups
            .iter()
            .map(|(_, _, vals)| vals.iter().map(String::len).max().unwrap_or(0))
            .max()
            .unwrap_or(0);
        let est_branch = self.chars.len() + patches.len() * (max_val_len * 2 + 4);
        if est_branch.saturating_mul(product) > MAX_EXPANDED_CHARS {
            return None;
        }
        let mut expanded = String::with_capacity(est_branch * product);
        for combo in 0..product {
            if combo > 0 {
                expanded.push('|');
            }
            let mut rem = combo;
            let mut picks: Vec<&str> = Vec::with_capacity(named_groups.len());
            for &(_, _, vals) in &named_groups {
                picks.push(&vals[rem % vals.len()]);
                rem /= vals.len();
            }
            let mut cursor = 0;
            for (range, pos) in &patches {
                for &c in &self.chars[cursor..range.start] {
                    expanded.push(c);
                }
                push_pg_literal(&mut expanded, picks[*pos]);
                cursor = range.end;
            }
            for &c in &self.chars[cursor..] {
                expanded.push(c);
            }
        }
        if expanded.len() > MAX_PATTERN_BYTES {
            return None;
        }
        let expanded_chars: Vec<char> = expanded.chars().collect();
        translate_inner(&expanded_chars, self.icase, self.lines, false, false, false).ok()
    }

    /// Builds a linear `regex::bytes` superset prefilter by replacing each `\k` with a
    /// non-capturing copy of group `k`'s translated source. Skips patterns whose referenced
    /// groups lie inside a quantifier (so catastrophic backtracking patterns such as
    /// `(.|.)+\1xx?z` still hit `fancy_regex` / `BACKTRACK_LIMIT`).
    fn backref_prefilter(&self) -> Option<BackrefPrefilter> {
        if self.back_references == 0
            || self.lookarounds > 0
            || self.has_conditional_backref
            || self.backref_spans.is_empty()
        {
            return None;
        }
        for g in self.groups.iter().flatten() {
            if g.named && (g.in_quantifier || g.has_backref || g.has_lookaround) {
                return None;
            }
        }
        // Pre-linearize each referenced group's body (turning inner `(` into `(?:` and
        // word constraints into linear `\b`).
        let linearize = |range: std::ops::Range<usize>| -> String {
            enum Edit {
                Open(usize),
                Word(std::ops::Range<usize>, &'static str),
            }
            let mut edits = Vec::new();
            for g in self.groups.iter().flatten() {
                if g.start > range.start && g.start < range.end {
                    edits.push(Edit::Open(g.start));
                }
            }
            for &(ref wr, lin) in &self.words {
                if wr.start >= range.start && wr.end <= range.end {
                    edits.push(Edit::Word(wr.clone(), lin));
                }
            }
            edits.sort_unstable_by_key(|e| match e {
                Edit::Open(at) => *at,
                Edit::Word(r, _) => r.start,
            });
            let mut buf = String::with_capacity(range.len() + 16);
            let mut at = range.start;
            for edit in edits {
                match edit {
                    Edit::Open(pos) => {
                        buf.push_str(&self.out[at..pos]);
                        buf.push_str("?:");
                        at = pos;
                    }
                    Edit::Word(wr, lin) => {
                        buf.push_str(&self.out[at..wr.start]);
                        buf.push_str(lin);
                        at = wr.end;
                    }
                }
            }
            buf.push_str(&self.out[at..range.end]);
            buf
        };
        let mut group_bodies: Vec<Option<String>> = vec![None; self.groups.len()];
        for (idx, g) in self.groups.iter().enumerate() {
            if let Some(g) = g.as_ref().filter(|g| g.named) {
                group_bodies[idx] = Some(linearize(g.start..g.end));
            }
        }
        enum TopEdit<'a> {
            Open(usize),
            Word(std::ops::Range<usize>, &'static str),
            Backref(std::ops::Range<usize>, &'a str),
        }
        let mut edits = Vec::new();
        for g in self.groups.iter().flatten() {
            edits.push(TopEdit::Open(g.start));
        }
        for &(ref wr, lin) in &self.words {
            edits.push(TopEdit::Word(wr.clone(), lin));
        }
        for br in &self.backref_spans {
            let body = group_bodies[br.group].as_deref()?;
            edits.push(TopEdit::Backref(br.out.clone(), body));
        }
        edits.sort_unstable_by_key(|e| match e {
            TopEdit::Open(at) => *at,
            TopEdit::Word(r, _) | TopEdit::Backref(r, _) => r.start,
        });
        let mut out = String::with_capacity(self.out.len() + 64);
        let mut at = 0;
        for edit in edits {
            match edit {
                TopEdit::Open(pos) => {
                    if pos < at {
                        return None;
                    }
                    out.push_str(&self.out[at..pos]);
                    out.push_str("?:");
                    at = pos;
                }
                TopEdit::Word(wr, lin) => {
                    if wr.start < at {
                        return None;
                    }
                    out.push_str(&self.out[at..wr.start]);
                    out.push_str(lin);
                    at = wr.end;
                }
                TopEdit::Backref(br, body) => {
                    if br.start < at {
                        return None;
                    }
                    out.push_str(&self.out[at..br.start]);
                    out.push_str("(?:");
                    out.push_str(body);
                    out.push(')');
                    at = br.end;
                }
            }
            if out.len() > MAX_PATTERN_BYTES {
                return None;
            }
        }
        out.push_str(&self.out[at..]);
        if out.len() > MAX_PATTERN_BYTES {
            return None;
        }
        Some(BackrefPrefilter {
            source: out,
            has_words: !self.words.is_empty(),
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

    fn bracket(&mut self) -> Result<(Atom, LitAtom, FiniteSet), Problem> {
        self.end_literal();
        for (constraint, start, linear, lit) in [
            ("[:<:]]", true, WORD_START, LitAtom::WordStart),
            ("[:>:]]", false, WORD_END, LitAtom::WordEnd),
        ] {
            let ahead: String = self.chars[self.at..]
                .iter()
                .take(constraint.len())
                .collect();
            if ahead == constraint {
                self.at += constraint.len();
                let word = self.word_class();
                let regex = if start {
                    format!("(?:(?<!{word})(?={word}))")
                } else {
                    format!("(?:(?<={word})(?!{word}))")
                };
                self.word(&regex, linear);
                return Ok((Atom::Constraint, lit, None));
            }
        }
        let negated = self.peek() == Some('^');
        if negated {
            self.at += 1;
        }
        let mut body = String::new();
        let mut finite_chars: Option<Vec<char>> = (!negated).then(Vec::new);
        let mut ascii_bits = (!negated).then_some([0u64; 2]);
        let first = self.at;
        while self.peek() != Some(']') || self.at == first {
            match self.bracket_item(self.at == first)? {
                Item::Dash => return Err(RANGE),
                Item::Class(class) => {
                    ascii_bits = None;
                    if class == "0-9" {
                        if let Some(fc) = &mut finite_chars {
                            fc.extend('0'..='9');
                        }
                    } else {
                        finite_chars = None;
                    }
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
                    self.push_range(&mut body, start, end);
                    ascii_bits = ascii_bits.filter(|_| start <= end && end < 128);
                    if let Some(bits) = &mut ascii_bits {
                        for b in start as u8..=end as u8 {
                            *bits = union_bits(*bits, ascii_char_bits(b, self.icase));
                        }
                    }
                    if let Some(fc) = &mut finite_chars {
                        if start >= 0x20 && end <= 0x7e && end - start <= 128 {
                            for code in start..=end {
                                let c = char::from_u32(code).unwrap();
                                fc.push(if self.icase {
                                    c.to_ascii_lowercase()
                                } else {
                                    c
                                });
                            }
                        } else {
                            finite_chars = None;
                        }
                    }
                }
            }
        }
        self.at += 1;
        let not = if negated { "^" } else { "" };
        let line = if negated && self.lines { r"\n" } else { "" };
        write!(self.out, "[{not}{body}{line}]").unwrap();
        let finite = finite_chars.and_then(|mut fc| {
            fc.sort_unstable();
            fc.dedup();
            (!fc.is_empty() && fc.len() <= MAX_FINITE_SET)
                .then(|| fc.into_iter().map(|c| c.to_string()).collect())
        });
        if let Some(bits) = ascii_bits {
            self.hint = StartHint::Class(bits);
        }
        Ok((Atom::CHARACTER, LitAtom::Opaque, finite))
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
            's' => Item::Class(self.space_body().into()),
            'S' => Item::Class(format!("[^{}]", self.space_body())),
            'w' => Item::Class(self.class(WORD_BODY, ASCII_WORD_BODY).into()),
            'W' => Item::Class(self.class(NOT_WORD, ASCII_NOT_WORD).into()),
            next if self.named_group(next).is_some() => return Err(ESCAPE),
            next => Item::Char(self.char_entry(next)?),
        })
    }

    /// Adds the characters from one code to another to a class, and their other cases if the
    /// pattern ignores case.
    fn push_range(&mut self, class: &mut String, start: u32, end: u32) {
        // The codes of surrogates are no characters either.
        let first = char::from_u32(start).or((start < 0xe000).then_some('\u{e000}'));
        let last = char::from_u32(end).unwrap_or(if end < 0xe000 { '\u{d7ff}' } else { char::MAX });
        let Some(first) = first.filter(|&first| first <= last) else {
            self.beyond_ascii = true;
            class.push_str(NEVER);
            return;
        };
        self.beyond_ascii |= !last.is_ascii();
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
                    self.beyond_ascii |= !case.is_ascii();
                    push_char(class, case);
                }
            }
        }
    }

    fn posix_class(&mut self, name: &str) -> Result<String, Problem> {
        // Each class for any text, and the characters of ASCII it holds.
        let (any, ascii): (String, &'static str) = match name {
            "upper" | "lower" if self.icase => (ALPHA_BODY.into(), "A-Za-z"),
            "alpha" => (ALPHA_BODY.into(), "A-Za-z"),
            "digit" => return Ok("0-9".into()),
            "alnum" => (r"\p{Alphabetic}\p{Nd}".into(), "A-Za-z0-9"),
            "upper" => (r"\p{Uppercase}\p{Lt}".into(), "A-Z"),
            "lower" => (r"\p{Lowercase}ǅǈǋǲ".into(), "a-z"),
            "space" => (SPACE_BODY.into(), ASCII_SPACE_BODY),
            "blank" => return Ok(r" \t".into()),
            "punct" => (
                format!(r"[^{PRINT_BODY}{SPACE_BODY}\p{{Alphabetic}}\p{{Nd}}]"),
                r"\x21-\x2F\x3A-\x40\x5B-\x60\x7B-\x7E",
            ),
            "xdigit" => return Ok("0-9A-Fa-f".into()),
            "cntrl" => (r"\p{Cc}".into(), r"\x00-\x1F\x7F"),
            "print" => (format!("[^{PRINT_BODY}]"), r"\x20-\x7E"),
            "graph" => (format!("[^{PRINT_BODY}{SPACE_BODY}]"), r"\x21-\x7E"),
            "word" => (WORD_BODY.into(), ASCII_WORD_BODY),
            "ascii" => return Ok(r"\x00-\x7F".into()),
            _ => return Err(CLASS),
        };
        self.wide_classes = true;
        Ok(if self.ascii { ascii.into() } else { any })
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
            expanded: None,
            backref_prefilter: None,
            neg_bypass: None,
            ascii_source: None,
            ..self.clone()
        })
    }

    /// The pattern for texts of ASCII alone, if it has one.
    pub fn ascii_twin(&self) -> Option<Translated> {
        let source = self.ascii_source.clone()?;
        Some(Translated {
            source,
            backtracking: true,
            ascii: true,
            linear_words: None,
            expanded: None,
            backref_prefilter: None,
            neg_bypass: None,
            ascii_source: None,
            ..self.clone()
        })
    }

    pub fn backref_prefilter_translated(&self) -> Option<(Translated, bool)> {
        let pre = self.backref_prefilter.as_ref()?;
        let mut linear = Translated::linear_of(pre.source.clone());
        linear.items = self.items;
        Some((linear, pre.has_words))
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
            alt_literals: None,
            expanded: None,
            backref_prefilter: None,
            start_prefix: None,
            ascii_source: None,
            ascii: false,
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
    /// The same for texts of ASCII alone, which it reads as bytes.
    AsciiBacktracking(fancy_regex::Regex, u32),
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

/// A text of ASCII alone, where every byte is a character.
struct TimedAscii<'t> {
    bytes: &'t [u8],
    deadline: Option<Instant>,
    every: u32,
    left: Cell<u32>,
}

impl TimedAscii<'_> {
    #[cold]
    fn look_at_the_clock(&self) {
        self.left.set(self.every);
        if self.deadline.is_some_and(|end| Instant::now() > end) {
            resume_unwind(Box::new(TimeUp));
        }
    }
}

impl fancy_regex::Input for TimedAscii<'_> {
    type Match<'m>
        = ()
    where
        Self: 'm;

    fn len(&self) -> usize {
        self.bytes.len()
    }

    #[inline]
    fn as_bytes(&self) -> &[u8] {
        let left = self.left.get() - 1;
        self.left.set(left);
        if left == 0 {
            self.look_at_the_clock();
        }
        self.bytes
    }

    fn is_char_boundary(&self, at: usize) -> bool {
        at <= self.bytes.len()
    }

    fn is_ascii(&self) -> bool {
        true
    }

    fn prev_codepoint_ix(&self, at: usize) -> usize {
        at.saturating_sub(1)
    }

    fn make_match(&self, _: usize, _: usize) {}

    fn advance_position(&self, at: usize) -> usize {
        at + 1
    }
}

/// The most translations kept, each of a pattern no longer than
/// `TRANSLATE_CACHE_MAX_PATTERN_BYTES` that takes no more than `TRANSLATE_CACHE_MAX_BYTES`.
const TRANSLATE_CACHE_CAP: usize = 256;
const TRANSLATE_CACHE_MAX_PATTERN_BYTES: usize = 512;
const TRANSLATE_CACHE_MAX_BYTES: usize = 64 << 10;
/// The most compiled engines kept. Each has at most `ENGINE_CACHE_MAX_ENGINES` of `regex`'s
/// engines, programs of `ENGINE_CACHE_MAX_BYTES` at most, and may keep no more than
/// `ENGINE_CACHE_DFA_SIZE_LIMIT` of what each works out while matching, so the cache stays
/// small whatever patterns arrive.
const ENGINE_CACHE_CAP: usize = 128;
const ENGINE_CACHE_MAX_BYTES: usize = 256 << 10;
const ENGINE_CACHE_MAX_ENGINES: usize = 2;
const ENGINE_CACHE_DFA_SIZE_LIMIT: usize = 512 << 10;

/// Keeps the entries used last. Its keys are patterns alone, so nothing in it changes when
/// a snapshot or its stock does.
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
/// A pattern's source, whether it backtracks, whether it reads only ASCII, and its items.
type EngineKey = (String, bool, bool, u32);

#[derive(Clone)]
struct CachedEngine {
    engine: Arc<Engine>,
    parts: Parts,
}

static TRANSLATE_CACHE: LazyLock<Mutex<LruCache<TranslateKey, TranslateVal>>> =
    LazyLock::new(|| Mutex::new(LruCache::new(TRANSLATE_CACHE_CAP)));

static ENGINE_CACHE: LazyLock<Mutex<LruCache<EngineKey, CachedEngine>>> =
    LazyLock::new(|| Mutex::new(LruCache::new(ENGINE_CACHE_CAP)));

impl Translated {
    /// About how many bytes this keeps on the heap.
    fn heap_bytes(&self) -> usize {
        let text = |s: &Option<String>| s.as_ref().map_or(0, String::len);
        let neg = self.neg_bypass.as_ref().map_or(0, |n| {
            n.positive.len()
                + n.negative.len()
                + n.pos_literal.as_ref().map_or(0, Vec::len)
                + n.neg_literal.as_ref().map_or(0, Vec::len)
                + n.exact_literal.as_ref().map_or(0, |e| e.forbidden.len())
        });
        let literals = self.alt_literals.as_ref().map_or(0, |branches| {
            branches.iter().map(|b| b.text.len() + 32).sum::<usize>()
        });
        let required = self
            .required
            .iter()
            .flatten()
            .map(|run| run.len() + 24)
            .sum::<usize>();
        self.source.len()
            + text(&self.linear_words)
            + text(&self.ascii_source)
            + text(&self.literal)
            + neg
            + literals
            + required
            + self
                .backref_prefilter
                .as_ref()
                .map_or(0, |b| b.source.len())
            + self
                .start_prefix
                .as_ref()
                .map_or(0, |s| 8 + s.prefix.as_ref().map_or(0, |p| p.0.len()))
            + self
                .expanded
                .as_ref()
                .map_or(0, |e| e.heap_bytes() + size_of::<Translated>())
    }
}

/// Translates a pattern as `translate` does, and keeps the result for the next search that
/// has the same one.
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
    if res
        .as_ref()
        .is_ok_and(|t| t.heap_bytes() > TRANSLATE_CACHE_MAX_BYTES)
    {
        return res;
    }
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

    /// Compiles one of the patterns of a search as `compile_within` does, taking as much
    /// from the search's budget, but hands out an engine a `regex_check` or an earlier
    /// search built for the same pattern if one is kept.
    pub fn compile_within_shared(
        t: &Translated,
        budget: &mut Budget,
    ) -> Result<Arc<Engine>, CompileError> {
        let key = (t.source.clone(), t.backtracking, t.ascii, t.items);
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
        let mut builder = fancy_regex::RegexBuilder::new(&t.source);
        builder
            .backtrack_limit(BACKTRACK_LIMIT)
            .delegate_size_limit(size)
            .delegate_dfa_size_limit(dfa_size);
        let every = MOST_ITEMS / t.items.max(1);
        if t.ascii {
            // Letters of ASCII compare in any case without `lower`.
            builder
                .bytes_mode(fancy_regex::BytesMode::Ascii)
                .build()
                .map(|re| Engine::AsciiBacktracking(re, every))
                .map_err(fancy_refused)
        } else {
            builder
                .backref_fold(Some(lower))
                .build()
                .map(|re| Engine::Backtracking(re, every))
                .map_err(fancy_refused)
        }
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
            &Engine::AsciiBacktracking(ref re, every) => {
                debug_assert!(text.is_ascii());
                let text = TimedAscii {
                    bytes: text,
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
