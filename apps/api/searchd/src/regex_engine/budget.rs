//! What the patterns of one search may take together once compiled.
//!
//! `fancy_regex` builds one of `regex`'s engines for each part of a pattern that needs no
//! backtracking, and limits each engine alone. It builds a lookbehind of no fixed length twice
//! if it has a lookaround in it, so a short pattern can ask for any number of engines. This
//! counts them before any is built, going through `fancy_regex`'s own reading of the pattern
//! as its compiler does, and gives them limits that keep them within one budget.
//!
//! `fancy_regex::internal` can change in any release. The test
//! `counts_every_engine_a_pattern_needs` compares this count with what's built.

use std::slice;

use fancy_regex::internal::{AnalyzeContext, Info, OptimizeOptions, analyze, optimize};
use fancy_regex::{Expr, LookAround};

use super::{CompileError, DFA_SIZE_LIMIT, SIZE_LIMIT};

/// The most all the patterns of a search may take.
const SEARCH_SIZE_LIMIT: usize = 2 * SIZE_LIMIT;
/// The most the engines of a search may keep of what they work out while matching, besides
/// `LEAST_DFA_SIZE` each.
const SEARCH_DFA_SIZE_LIMIT: usize = 16 * DFA_SIZE_LIMIT;
/// What an engine may keep once little is left. With less it matches far more slowly.
const LEAST_DFA_SIZE: usize = 64 << 10;
/// What an engine takes however small its part of the pattern is.
const ENGINE_SIZE: usize = 12 << 10;
/// What an item takes in `fancy_regex`'s own program, besides the class it may hold.
const ITEM_SIZE: usize = 256;
/// More than any class takes for one of Unicode's properties.
const PROPERTY_SIZE: usize = 56 << 10;
/// The most of a table `regex` adds to a small program with a group or a word boundary.
const TABLE_SIZE: usize = 1 << 20;

/// What the patterns of a search may still take.
pub struct Budget {
    size: usize,
    dfa_size: usize,
}

impl Default for Budget {
    fn default() -> Budget {
        Budget {
            size: SEARCH_SIZE_LIMIT,
            dfa_size: SEARCH_DFA_SIZE_LIMIT,
        }
    }
}

/// The limits for each engine of a pattern.
pub struct Limits {
    pub size: usize,
    pub dfa_size: usize,
}

impl Budget {
    /// Takes what a pattern's parts may need. If that's more than is left, each engine gets
    /// an even share of what the smaller ones leave.
    pub fn take(&mut self, mut parts: Parts) -> Result<Limits, CompileError> {
        let budget = self.size.min(SIZE_LIMIT);
        let fixed = (parts.engines.len() * ENGINE_SIZE).saturating_add(parts.rest);
        let mut left = budget.checked_sub(fixed).ok_or(CompileError::TooBig)?;
        let mut size = SIZE_LIMIT;
        parts.engines.sort_unstable();
        for (k, &most) in parts.engines.iter().enumerate() {
            let share = left / (parts.engines.len() - k);
            if most > share {
                size = share;
                left = 0;
                break;
            }
            left -= most;
        }
        self.size -= budget - left;
        // A pattern gets at most half of what's left, so later ones get some too.
        let engines = parts.engines.len().max(1);
        let dfa_size = (self.dfa_size / 2 / engines).clamp(LEAST_DFA_SIZE, DFA_SIZE_LIMIT);
        self.dfa_size = self.dfa_size.saturating_sub(dfa_size * engines);
        Ok(Limits { size, dfa_size })
    }
}

/// What's built for a pattern, never less than it will be.
#[derive(Clone)]
pub struct Parts {
    /// The most each engine's program can take, and as much again for its reverse.
    pub engines: Vec<usize>,
    /// The most anything else can take.
    rest: usize,
}

impl Parts {
    pub fn estimated_bytes(&self) -> usize {
        self.engines.iter().fold(self.rest, |acc, &sz| {
            acc.saturating_add(sz).saturating_add(ENGINE_SIZE)
        })
    }

    pub fn linear(source: &str) -> Parts {
        // A pattern can be nested too deep for `fancy_regex` to read and not for `regex`.
        let size = Expr::parse_tree(source).map_or(usize::MAX, |tree| size(&tree.expr));
        let bounded = source.contains(r"\b") || source.contains(r"\B");
        Parts {
            engines: vec![size],
            rest: if bounded { table_size(size) } else { 0 },
        }
    }

    pub fn backtracking(source: &str) -> fancy_regex::Result<Parts> {
        let mut tree = Expr::parse_tree(source)?;
        let find_not_empty = false;
        let explicit_capture_group_0 = optimize(&mut tree, OptimizeOptions { find_not_empty });
        let context = AnalyzeContext {
            explicit_capture_group_0,
            ..Default::default()
        };
        let info = analyze(&tree, context)?;
        let mut parts = Parts {
            engines: Vec::new(),
            rest: ENGINE_SIZE,
        };
        if !info.hard {
            parts.rest += table_size(size(&tree.expr));
        }
        parts.visit(&info, false);
        Ok(parts)
    }

    /// Adds what's built for an expression. `split` is whether each item in it that can match
    /// in more than one way must be tried apart.
    fn visit(&mut self, info: &Info, split: bool) {
        if self.engines.len() > SIZE_LIMIT / ENGINE_SIZE {
            return; // Too many already, and nested lookbehinds could go on without end.
        }
        self.rest = self.rest.saturating_add(ITEM_SIZE);
        if info.children.is_empty() || !split && !info.hard {
            return self.run(slice::from_ref(info));
        }
        match *info.expr {
            Expr::Concat(_) => {
                let parts = &info.children;
                let first = (parts.iter())
                    .take_while(|part| part.const_size && !part.hard)
                    .count();
                let last = (parts[first..].iter().rev())
                    .take_while(|part| !part.hard && (part.const_size || !split))
                    .count();
                let last = parts.len() - last;
                self.run(&parts[..first]);
                (parts[first..last].iter()).for_each(|part| self.visit(part, true));
                self.run(&parts[last..]);
            }
            Expr::LookAround(_, LookAround::LookBehind | LookAround::LookBehindNeg) => {
                let inner = &info.children[0];
                if matches!(inner.expr, Expr::Alt(_)) && inner.hard && !inner.const_size {
                    (inner.children.iter()).for_each(|branch| self.lookbehind(branch));
                } else {
                    self.lookbehind(inner);
                }
            }
            Expr::LookAround(..) => self.visit(&info.children[0], false),
            Expr::Repeat { lo, hi, .. } => {
                let split = split || info.hard && (lo, hi) != (0, 1);
                self.visit(&info.children[0], split);
            }
            _ => (info.children.iter()).for_each(|part| self.visit(part, split)),
        }
    }

    fn lookbehind(&mut self, inner: &Info) {
        if inner.const_size {
            return self.visit(inner, false);
        }
        self.engine(slice::from_ref(inner));
        if !inner.hard {
            return;
        }
        if matches!(inner.expr, Expr::Concat(_)) {
            for part in &inner.children {
                if part.hard {
                    self.visit(part, false);
                } else {
                    self.engine(slice::from_ref(part));
                }
            }
        }
        self.visit(inner, true);
    }

    /// Adds items in a row that are matched together.
    fn run(&mut self, parts: &[Info]) {
        let single = |part: &Info| {
            matches!(
                part.expr,
                Expr::Empty | Expr::Literal { .. } | Expr::Any { .. } | Expr::Delegate { .. }
            )
        };
        if parts.iter().all(|part| part.hard || single(part)) {
            let own = parts.iter().map(|part| ITEM_SIZE + size(part.expr) / 8);
            self.rest = own.fold(self.rest, usize::saturating_add);
        } else {
            self.engine(parts);
        }
    }

    fn engine(&mut self, parts: &[Info]) {
        let sizes = parts.iter().map(|part| size(part.expr));
        self.engines.push(sizes.fold(0, usize::saturating_add));
    }
}

fn table_size(program: usize) -> usize {
    program.saturating_mul(16).min(TABLE_SIZE)
}

/// The most an expression can take in an engine's program, which leaves out lookarounds.
fn size(expr: &Expr) -> usize {
    let own = match expr {
        Expr::LookAround(..) => return 0,
        Expr::Any { .. } => 1_200,
        Expr::Literal { val, .. } => 64 + 64 * val.len(),
        Expr::Delegate { inner, .. } => {
            let properties = inner.matches(r"\p{").count() - inner.matches(r"\p{nd}").count();
            let wide = !inner.is_ascii() || inner.contains("[^");
            64 + inner.len() * if wide { 350 } else { 32 } + properties * PROPERTY_SIZE
        }
        _ => 64,
    };
    let once = expr
        .children_iter()
        .map(size)
        .fold(own, usize::saturating_add);
    match *expr {
        Expr::Repeat { lo, hi, .. } => {
            let times = if hi == usize::MAX { lo } else { hi };
            once.saturating_mul(times.max(1))
        }
        _ => once,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_what_all_the_engines_of_a_search_keep_together() {
        for engines in [1, 3, 40] {
            let mut budget = Budget::default();
            let (mut count, mut kept) = (0, 0);
            let parts = || Parts {
                engines: vec![0; engines],
                rest: 0,
            };
            while let Ok(limits) = budget.take(parts()) {
                assert!(limits.dfa_size >= LEAST_DFA_SIZE);
                count += engines;
                kept += engines * limits.dfa_size;
            }
            assert!(count > 1_000, "{count}");
            assert!(kept <= SEARCH_DFA_SIZE_LIMIT + count * LEAST_DFA_SIZE);
        }
    }
}
