//! Case-insensitive search for an ASCII needle in bytes: the prefilter for text matchers.

use std::fmt::Write;

/// ASCII case-insensitive substring search for an ASCII needle. Each case of its first
/// few bytes (up to 16 of them) goes to aho-corasick's packed searcher, which uses the
/// vector instructions the CPU has (picked when it runs), and each place one starts is
/// checked in full. Where that searcher can't run, `regex` does the search.
pub struct CiFinder {
    needle: Vec<u8>,
    how: Finding,
}

enum Finding {
    Empty,
    /// Finds a case of the needle's first `usize` bytes.
    Packed(aho_corasick::packed::Searcher, usize),
    Regex(regex::bytes::Regex),
}

impl CiFinder {
    pub fn new(needle: &[u8]) -> CiFinder {
        let how = if needle.is_empty() {
            Finding::Empty
        } else {
            CiFinder::packed(needle).unwrap_or_else(|| {
                let mut source = String::from("(?i-u)");
                for &b in needle {
                    write!(source, r"\x{b:02x}").unwrap();
                }
                // A needle of bytes as escapes always compiles, far under the size limit.
                Finding::Regex(regex::bytes::Regex::new(&source).unwrap())
            })
        };
        CiFinder {
            needle: needle.to_ascii_lowercase(),
            how,
        }
    }

    fn packed(needle: &[u8]) -> Option<Finding> {
        let (mut prefix, mut letters) = (0, 0);
        while prefix < needle.len() && prefix < 8 {
            let letter = u32::from(needle[prefix].is_ascii_alphabetic());
            if letters + letter > 4 {
                break;
            }
            letters += letter;
            prefix += 1;
        }
        let mut cases = vec![Vec::new()];
        for &b in &needle[..prefix] {
            cases = cases
                .into_iter()
                .flat_map(|case: Vec<u8>| {
                    let lower = [case.as_slice(), &[b.to_ascii_lowercase()]].concat();
                    let upper = [case.as_slice(), &[b.to_ascii_uppercase()]].concat();
                    if lower == upper {
                        vec![lower]
                    } else {
                        vec![lower, upper]
                    }
                })
                .collect();
        }
        let mut builder = aho_corasick::packed::Config::new().builder();
        for case in &cases {
            builder.add(case);
        }
        builder
            .build()
            .map(|searcher| Finding::Packed(searcher, prefix))
    }

    pub fn find(&self, hay: &[u8]) -> bool {
        match &self.how {
            Finding::Empty => true,
            Finding::Regex(re) => re.is_match(hay),
            Finding::Packed(searcher, prefix) => {
                let n = self.needle.len();
                let mut from = 0;
                while from + n <= hay.len() {
                    let span = aho_corasick::Span::from(from..hay.len());
                    let Some(found) = searcher.find_in(hay, span) else {
                        return false;
                    };
                    let at = found.start();
                    if at + n <= hay.len()
                        && hay[at + prefix..at + n].eq_ignore_ascii_case(&self.needle[*prefix..])
                    {
                        return true;
                    }
                    from = at + 1;
                }
                false
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_ascii_text_whatever_its_case() {
        let ci_find = |hay: &[u8], needle: &[u8]| CiFinder::new(needle).find(hay);
        // the packed searcher on short and long texts, and needles of signs and digits
        assert!(ci_find(b"DrAw", b"draw"));
        assert!(ci_find(b"{T}: Add {G}.", b"{g}"));
        assert!(ci_find(b"costs {2} less", b"{2}"));
        assert!(!ci_find(b"Dra", b"draw"));
        assert!(ci_find(
            &[b"x".repeat(300), b"SACRIFICE A Creature".to_vec()].concat(),
            b"sacrifice a creature"
        ));
        assert!(!ci_find(
            &[b"sacrifice a creatur".repeat(30)].concat(),
            b"sacrifice a creature"
        ));
        assert!(ci_find(b"Draw a card", b"draw"));
        assert!(ci_find(b"you DRAW", b"draw"));
        assert!(!ci_find(b"drew", b"draw"));
        assert!(ci_find(b"x", b""));
        assert!(!ci_find(b"ab", b"abc"));
        let long = format!("{}Sacrifice a creature{}", "x".repeat(70), "y".repeat(40));
        assert!(ci_find(long.as_bytes(), b"sacrifice a creature"));
        assert!(!ci_find(long.as_bytes(), b"sacrifice a creaturex"));
        assert!(ci_find(b"[1]", b"[1]"));
        assert!(ci_find(b"a-b", b"a-b"));
    }
}
