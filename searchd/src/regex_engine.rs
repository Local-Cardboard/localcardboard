//! Patterns as PostgreSQL's `~` and `~*` read them (its "advanced" syntax), rewritten for
//! Rust's engines. Only match or no match matters, never where, so greediness doesn't.
//!
//! A pattern runs on `regex`, which takes time linear in the text whatever the pattern,
//! unless it needs what only a backtracking engine has: a back reference, a lookaround,
//! or a word constraint (`\m`, `\M`, `\y`, `\Y`, which become lookarounds). Those run on
//! `fancy_regex` with a cap on backtracking steps, so a catastrophic pattern stops early
//! and the search says it timed out. `regex`'s own word boundaries count a few more
//! characters as word characters than PostgreSQL does (marks that aren't letters, joiners,
//! and connector signs other than `_`), so a pattern whose only lookarounds are word
//! constraints also gets a linear twin with them, exact on any text without those few.
//!
//! The rewriting checks the pattern as PostgreSQL does and fails with PostgreSQL's own
//! words ("brackets [] not balanced"), so a search can say why it ignored one.
//!
//! Classes follow PostgreSQL on glibc's `en_US.UTF-8`: `\w` is a letter (Unicode
//! Alphabetic), a decimal digit or `_`; `\d` is 0-9; `\s` is glibc's whitespace, which
//! leaves out the no-break spaces.

use std::fmt::Write;

/// Backtracking steps one test of one text may take before the search gives up.
pub const BACKTRACK_LIMIT: usize = 50_000;
/// The most a compiled pattern may take; a bigger one counts as too slow to run.
const SIZE_LIMIT: usize = 16 << 20;
/// The lazy DFA's cache, per pattern and thread.
const DFA_SIZE_LIMIT: usize = 4 << 20;

const WORD: &str = r"[\p{Alphabetic}\p{Nd}_]";
const NOT_WORD: &str = r"[^\p{Alphabetic}\p{Nd}_]";
const WORD_BODY: &str = r"\p{Alphabetic}\p{Nd}_";
const SPACE_BODY: &str =
    r"\t\n\x0B\x0C\r \x{1680}\x{2000}-\x{2006}\x{2008}-\x{200A}\x{2028}\x{2029}\x{205F}\x{3000}";
const CASED: &str = r"\p{Lu}\p{Ll}\p{Lt}";
const WORD_START: &str = r"\b{start}";
const WORD_END: &str = r"\b{end}";
/// PostgreSQL's most repetitions in a bound (DUPMAX).
const MOST_REPEATS: u32 = 255;
/// The longest pattern read, in bytes, and the deepest its groups may nest: the reading
/// recurses once a group, so a deeper one could overflow the stack.
const MAX_PATTERN_BYTES: usize = 4096;
const MAX_DEPTH: usize = 64;

/// A pattern rewritten for Rust.
#[derive(Debug, Clone, PartialEq)]
pub struct Translated {
    /// Rust regex syntax, without the case flag.
    pub source: String,
    pub icase: bool,
    /// Needs `fancy_regex`: a back reference or a lookaround.
    pub backtracking: bool,
    /// When word constraints are all that needs `fancy_regex`: the pattern with `regex`'s
    /// word boundaries instead, the same test on a text `words_differ` passes.
    pub linear_words: Option<String>,
    /// ASCII text every match holds, lower-cased when the pattern ignores case.
    pub literal: Option<String>,
    /// The pattern is that text alone, so finding it is the answer.
    pub pure: bool,
}

/// Why PostgreSQL would refuse a pattern, in its words.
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

/// Rewrites a PostgreSQL pattern; `icase` for `~*`. A leading `(?…)` sets options as in
/// PostgreSQL: `i` ignores case, `c` heeds it, `n` (or `m`, `p`, `w`) makes `.`, `[^…]`,
/// `^` and `$` stop at line ends, `s` undoes that, and `q` reads the rest as text.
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
        groups_closed: Vec::new(),
        groups_opened: 0,
        around: 0,
        depth: 0,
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
    if quoted {
        for &c in &chars[parser.at..] {
            parser.literal.char(c);
            push_char(&mut parser.out, c);
        }
    } else {
        parser.alternation()?;
        if parser.at < chars.len() {
            return Err(PARENS);
        }
    }
    let icase = parser.icase;
    let linear_words = parser.linear_words();
    let (literal, pure) = parser.literal.finish(icase);
    Ok(Translated {
        source: parser.out,
        icase,
        backtracking: parser.backtracking,
        linear_words,
        literal,
        pure,
    })
}

/// What an atom was, for the quantifier after it.
#[derive(PartialEq)]
enum Atom {
    /// Something a quantifier may follow.
    Quantifiable,
    /// A constraint (an anchor or a lookaround): a quantifier after it is an error.
    Constraint,
    /// A comment: nothing at all.
    Nothing,
}

/// The longest run of ASCII characters every match holds, among the pattern's top-level
/// characters: a group, a class, an escape (but an escaped sign), an anchor or a
/// non-ASCII character ends a run; a character made optional leaves it; an `|` outside a
/// group gives none.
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

    /// A quantifier after the last character: `+` keeps one, the others none.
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
    /// Needs `fancy_regex` for more than word constraints.
    hard: bool,
    /// Where each word constraint sits in `out`, and its form with `regex`'s boundaries.
    words: Vec<(std::ops::Range<usize>, &'static str)>,
    /// Whether each capturing group (by number, from 1) has closed.
    groups_closed: Vec<bool>,
    groups_opened: usize,
    /// Lookarounds open around this point, where groups don't capture.
    around: usize,
    depth: usize,
    literal: Literal,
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

    /// A word constraint: its lookarounds, and where they sit for the linear twin.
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

    fn alternation(&mut self) -> Result<(), Problem> {
        loop {
            self.branch()?;
            match self.peek() {
                Some('|') => {
                    self.at += 1;
                    self.out.push('|');
                    if self.top() {
                        self.literal.alternated = true;
                    }
                }
                _ => return Ok(()),
            }
        }
    }

    fn branch(&mut self) -> Result<(), Problem> {
        loop {
            match self.peek() {
                None | Some('|') => return Ok(()),
                Some(')') => {
                    if self.depth == 0 {
                        return Err(PARENS);
                    }
                    return Ok(());
                }
                _ => {}
            }
            if self.quantifier_here() {
                return Err(QUANTIFIER);
            }
            let atom = self.atom()?;
            if self.quantifier_here() {
                if atom != Atom::Quantifiable {
                    return Err(QUANTIFIER);
                }
                self.quantifier()?;
                if self.quantifier_here() {
                    return Err(QUANTIFIER);
                }
            }
        }
    }

    /// A `*`, `+`, `?` or bound starts here.
    fn quantifier_here(&self) -> bool {
        match self.peek() {
            Some('*' | '+' | '?') => true,
            Some('{') => self.bound_here(),
            _ => false,
        }
    }

    /// `{` starts a bound when a digit follows it, or a comma and a digit; otherwise it is
    /// the character `{`.
    fn bound_here(&self) -> bool {
        match self.peek_at(1) {
            Some(c) if c.is_ascii_digit() => true,
            Some(',') => self.peek_at(2).is_some_and(|c| c.is_ascii_digit()),
            _ => false,
        }
    }

    fn quantifier(&mut self) -> Result<(), Problem> {
        let c = self.peek().unwrap();
        if c == '{' {
            let (low, high) = self.bound()?;
            if self.top() {
                self.literal.quantified(low >= 1);
            }
            match high {
                Some(high) if high == low => write!(self.out, "{{{low}}}").unwrap(),
                Some(high) => write!(self.out, "{{{low},{high}}}").unwrap(),
                None => write!(self.out, "{{{low},}}").unwrap(),
            }
        } else {
            self.at += 1;
            if self.top() {
                self.literal.quantified(c == '+');
            }
            self.out.push(c);
        }
        if self.peek() == Some('?') {
            self.at += 1;
            self.out.push('?');
        }
        Ok(())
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

    fn bound(&mut self) -> Result<(u32, Option<u32>), Problem> {
        self.at += 1;
        let low = self.number();
        let high = if self.peek() == Some(',') {
            self.at += 1;
            self.number()
        } else {
            Some(low.unwrap_or(0))
        };
        match self.peek() {
            Some('}') => self.at += 1,
            None => return Err(BRACES),
            Some(_) => return Err(REPEATS),
        }
        let low = low.unwrap_or(0);
        if low > MOST_REPEATS || high.is_some_and(|h| h > MOST_REPEATS || h < low) {
            return Err(REPEATS);
        }
        Ok((low, high))
    }

    fn atom(&mut self) -> Result<Atom, Problem> {
        let c = self.peek().unwrap();
        self.at += 1;
        match c {
            '(' => self.group(),
            '.' => {
                self.end_literal();
                self.out
                    .push_str(if self.lines { r"[^\n]" } else { r"(?s:.)" });
                Ok(Atom::Quantifiable)
            }
            '^' => {
                self.end_literal();
                self.out.push_str(if self.lines { "(?m:^)" } else { r"\A" });
                Ok(Atom::Constraint)
            }
            '$' => {
                self.end_literal();
                self.out.push_str(if self.lines { "(?m:$)" } else { r"\z" });
                Ok(Atom::Constraint)
            }
            '[' => self.bracket(),
            '\\' => self.escape(),
            c => {
                self.char(c);
                Ok(Atom::Quantifiable)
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
        push_char(&mut self.out, c);
    }

    fn group(&mut self) -> Result<Atom, Problem> {
        if self.depth >= MAX_DEPTH {
            return Err(COMPLEX);
        }
        self.end_literal();
        let mut atom = Atom::Quantifiable;
        let mut capture = false;
        let mut lookaround = false;
        if self.peek() == Some('?') {
            let rest: String = self.chars[self.at..].iter().take(3).collect();
            let opener = [":", "=", "!", "<=", "<!", "#"]
                .into_iter()
                .find(|o| rest[1..].starts_with(o))
                .ok_or(QUANTIFIER)?;
            self.at += 1 + opener.len();
            if opener == "#" {
                while let Some(c) = self.peek() {
                    self.at += 1;
                    if c == ')' {
                        return Ok(Atom::Nothing);
                    }
                }
                return Err(PARENS);
            }
            if opener != ":" {
                lookaround = true;
                atom = Atom::Constraint;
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
        let number = if capture {
            self.groups_opened += 1;
            self.groups_closed.push(false);
            Some(self.groups_opened)
        } else {
            None
        };
        self.depth += 1;
        self.around += usize::from(lookaround);
        self.alternation()?;
        if self.peek() != Some(')') {
            return Err(PARENS);
        }
        self.at += 1;
        self.depth -= 1;
        self.around -= usize::from(lookaround);
        self.out.push(')');
        if let Some(number) = number {
            self.groups_closed[number - 1] = true;
        }
        Ok(atom)
    }

    fn escape(&mut self) -> Result<Atom, Problem> {
        let Some(c) = self.peek() else {
            return Err(ESCAPE);
        };
        self.at += 1;
        let class = |parser: &mut Parser, class: &str| {
            parser.end_literal();
            parser.out.push_str(class);
            Ok(Atom::Quantifiable)
        };
        let constraint = |parser: &mut Parser, regex: String, ascii: &'static str| {
            parser.end_literal();
            parser.word(&regex, ascii);
            Ok(Atom::Constraint)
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
                Ok(Atom::Constraint)
            }
            'Z' => {
                self.end_literal();
                self.out.push_str(r"\z");
                Ok(Atom::Constraint)
            }
            '1'..='9' => self.backref(c),
            _ => {
                let entry = self.char_entry(c)?;
                if c.is_ascii_alphanumeric() {
                    // A character written as an escape ends a literal run.
                    self.end_literal();
                    push_char(&mut self.out, entry);
                } else {
                    self.char(entry);
                }
                Ok(Atom::Quantifiable)
            }
        }
    }

    /// A back reference `\N`: one digit, or more while they name a closed group.
    fn backref(&mut self, first: char) -> Result<Atom, Problem> {
        let mut number = first.to_digit(10).unwrap() as usize;
        while let Some(d) = self.peek().and_then(|c| c.to_digit(10)) {
            let longer = number * 10 + d as usize;
            if longer > self.groups_opened || !self.groups_closed[longer - 1] {
                break;
            }
            number = longer;
            self.at += 1;
        }
        if self.around > 0 || number > self.groups_opened || !self.groups_closed[number - 1] {
            return Err(BACKREF);
        }
        self.end_literal();
        self.backtracking = true;
        self.hard = true;
        write!(self.out, r"(?:\{number})").unwrap();
        Ok(Atom::Quantifiable)
    }

    /// The character an escape writes (`c` follows the backslash): a character entry
    /// (`\n`, `\x41`, `é`, `\cA`, `\0`, …), or a sign taken as itself.
    fn char_entry(&mut self, c: char) -> Result<char, Problem> {
        let hex = |parser: &mut Parser, most: usize, exact: bool| -> Result<char, Problem> {
            let start = parser.at;
            while parser.at - start < most && parser.peek().is_some_and(|c| c.is_ascii_hexdigit()) {
                parser.at += 1;
            }
            let digits: String = parser.chars[start..parser.at].iter().collect();
            if digits.is_empty() || (exact && digits.len() != most) {
                return Err(ESCAPE);
            }
            let value = u32::from_str_radix(&digits, 16).unwrap_or(u32::MAX);
            Ok(char::from_u32(value).unwrap_or(char::REPLACEMENT_CHARACTER))
        };
        Ok(match c {
            'a' => '\x07',
            'b' => '\x08',
            'B' => '\\',
            'e' => '\x1b',
            'f' => '\x0c',
            'n' => '\n',
            'r' => '\r',
            't' => '\t',
            'v' => '\x0b',
            'c' => {
                let Some(next) = self.peek() else {
                    return Err(ESCAPE);
                };
                self.at += 1;
                char::from_u32(next as u32 & 0x1f).unwrap()
            }
            'x' => hex(self, 8, false)?,
            'u' => hex(self, 4, true)?,
            'U' => hex(self, 8, true)?,
            '0' => {
                let mut value = 0u32;
                for _ in 0..2 {
                    match self.peek().and_then(|c| c.to_digit(8)) {
                        Some(d) => {
                            value = value * 8 + d;
                            self.at += 1;
                        }
                        None => break,
                    }
                }
                char::from_u32(value).unwrap()
            }
            c if c.is_ascii_alphanumeric() => return Err(ESCAPE),
            c => c,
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
        let mut first = true;
        loop {
            let Some(c) = self.peek() else {
                return Err(BRACKETS);
            };
            if c == ']' && !first {
                self.at += 1;
                break;
            }
            first = false;
            let item = self.bracket_item()?;
            let range_follows =
                self.peek() == Some('-') && self.peek_at(1).is_some_and(|c| c != ']');
            match item {
                Item::Char(start) if range_follows => {
                    self.at += 1;
                    let Item::Char(end) = self.bracket_item()? else {
                        return Err(RANGE);
                    };
                    if end < start {
                        return Err(RANGE);
                    }
                    push_char(&mut body, start);
                    body.push('-');
                    push_char(&mut body, end);
                    if self.peek() == Some('-') && self.peek_at(1).is_some_and(|c| c != ']') {
                        return Err(RANGE);
                    }
                }
                Item::Class(_) if range_follows => return Err(RANGE),
                Item::Char(c) => push_char(&mut body, c),
                Item::Class(class) => body.push_str(&class),
            }
        }
        if negated && self.lines {
            body.push_str(r"\n");
        }
        if negated {
            write!(self.out, "[^{body}]").unwrap();
        } else {
            write!(self.out, "[{body}]").unwrap();
        }
        Ok(Atom::Quantifiable)
    }

    fn bracket_item(&mut self) -> Result<Item, Problem> {
        let Some(c) = self.peek() else {
            return Err(BRACKETS);
        };
        self.at += 1;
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
            return match (chars.next(), chars.next()) {
                (Some(c), None) => Ok(Item::Char(c)),
                _ => Err(COLLATING),
            };
        }
        if c != '\\' {
            return Ok(Item::Char(c));
        }
        let Some(next) = self.peek() else {
            return Err(BRACKETS);
        };
        self.at += 1;
        Ok(match next {
            'd' => Item::Class("0-9".into()),
            's' => Item::Class(SPACE_BODY.into()),
            'w' => Item::Class(WORD_BODY.into()),
            'D' | 'S' | 'W' => return Err(ESCAPE),
            next => Item::Char(self.char_entry(next)?),
        })
    }

    fn posix_class(&self, name: &str) -> Result<String, Problem> {
        Ok(match name {
            "alpha" => r"\p{Alphabetic}".into(),
            "digit" => "0-9".into(),
            "alnum" => r"\p{Alphabetic}\p{Nd}".into(),
            "upper" if self.icase => CASED.into(),
            "upper" => r"\p{Lu}".into(),
            "lower" if self.icase => CASED.into(),
            "lower" => r"\p{Ll}".into(),
            "space" => SPACE_BODY.into(),
            "blank" => r" \t".into(),
            "punct" => r"\p{P}\p{S}".into(),
            "xdigit" => "0-9A-Fa-f".into(),
            "cntrl" => r"\p{Cc}".into(),
            "print" => r"[^\p{C}]".into(),
            "graph" => format!(r"[^\p{{C}}{SPACE_BODY}]"),
            "word" => WORD_BODY.into(),
            _ => return Err(CLASS),
        })
    }
}

enum Item {
    Char(char),
    /// A class's body, to go inside `[…]`.
    Class(String),
}

/// Writes one character as Rust regex syntax: a sign the syntax uses gets a backslash,
/// a control character a `\x{…}`.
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
    matches!(
        c,
        '\\' | '.'
            | '+'
            | '*'
            | '?'
            | '('
            | ')'
            | '|'
            | '['
            | ']'
            | '{'
            | '}'
            | '^'
            | '$'
            | '#'
            | '&'
            | '-'
            | '~'
    )
}

impl Translated {
    /// The linear twin, when the pattern has one: right on a text `words_differ` passes.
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

/// Whether a text holds a character `regex` counts as a word character and PostgreSQL
/// doesn't (a mark that isn't a letter, a joiner, a connector sign other than `_`), where
/// their word boundaries can differ. An ASCII text holds none.
pub fn words_differ(text: &[u8]) -> bool {
    static DIFFER: std::sync::LazyLock<regex::bytes::Regex> =
        std::sync::LazyLock::new(|| regex::bytes::Regex::new(&format!(r"[\w--{WORD}]")).unwrap());
    !text.is_ascii() && DIFFER.is_match(text)
}

/// A compiled pattern.
pub enum Engine {
    Linear(regex::bytes::Regex),
    Backtracking(fancy_regex::Regex),
}

/// Why a pattern can't run.
#[derive(Debug, PartialEq)]
pub enum CompileError {
    /// It reads, but compiles past the size limit: too slow to run.
    TooBig,
    /// PostgreSQL would refuse it, or the engine does.
    Invalid(String),
}

/// A test of one text that ran out of backtracking steps.
#[derive(Debug, PartialEq)]
pub struct TooSlow;

impl Engine {
    pub fn compile(t: &Translated) -> Result<Engine, CompileError> {
        let source = if t.icase {
            format!("(?i){}", t.source)
        } else {
            t.source.clone()
        };
        if t.backtracking {
            fancy_regex::RegexBuilder::new(&source)
                .backtrack_limit(BACKTRACK_LIMIT)
                .delegate_size_limit(SIZE_LIMIT)
                .delegate_dfa_size_limit(DFA_SIZE_LIMIT)
                .build()
                .map(Engine::Backtracking)
                .map_err(|e| match e {
                    fancy_regex::Error::CompileError(ref inner)
                        if inner.to_string().contains("size limit") =>
                    {
                        CompileError::TooBig
                    }
                    e => CompileError::Invalid(e.to_string()),
                })
        } else {
            regex::bytes::RegexBuilder::new(&source)
                .size_limit(SIZE_LIMIT)
                .dfa_size_limit(DFA_SIZE_LIMIT)
                .build()
                .map(Engine::Linear)
                .map_err(|e| match e {
                    regex::Error::CompiledTooBig(_) => CompileError::TooBig,
                    e => CompileError::Invalid(e.to_string()),
                })
        }
    }

    /// Whether the pattern matches somewhere in `text` (UTF-8).
    pub fn is_match(&self, text: &[u8]) -> Result<bool, TooSlow> {
        match self {
            Engine::Linear(re) => Ok(re.is_match(text)),
            Engine::Backtracking(re) => {
                let Ok(text) = std::str::from_utf8(text) else {
                    return Ok(false);
                };
                re.is_match(text).map_err(|_| TooSlow)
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
