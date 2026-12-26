use std::fmt::Write;

pub struct CiFinder {
    needle: Vec<u8>,
    how: Finding,
}

enum Finding {
    Empty,
    Packed(aho_corasick::packed::Searcher, usize),
    Regex(regex::bytes::Regex),
}

impl CiFinder {
    pub fn new(needle: &[u8]) -> Result<CiFinder, regex::Error> {
        let how = if needle.is_empty() {
            Finding::Empty
        } else if let Some(packed) = CiFinder::packed(needle) {
            packed
        } else {
            let mut source = String::from("(?i-u)");
            for &b in needle {
                write!(source, r"\x{b:02x}").unwrap();
            }
            Finding::Regex(regex::bytes::Regex::new(&source)?)
        };
        Ok(CiFinder {
            needle: needle.to_ascii_lowercase(),
            how,
        })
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
        self.find_from(hay, 0).is_some()
    }

    /// The byte offset of the first ASCII case-insensitive match at or after `from`.
    pub fn find_from(&self, hay: &[u8], mut from: usize) -> Option<usize> {
        match &self.how {
            Finding::Empty => (from <= hay.len()).then_some(from),
            Finding::Regex(re) => re.find_at(hay, from).map(|m| m.start()),
            Finding::Packed(searcher, prefix) => {
                let n = self.needle.len();
                while from + n <= hay.len() {
                    let span = aho_corasick::Span::from(from..hay.len());
                    let found = searcher.find_in(hay, span)?;
                    let at = found.start();
                    if at + n <= hay.len()
                        && hay[at + prefix..at + n].eq_ignore_ascii_case(&self.needle[*prefix..])
                    {
                        return Some(at);
                    }
                    from = at + 1;
                }
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_ascii_text_whatever_its_case() {
        let ci_find = |hay: &[u8], needle: &[u8]| CiFinder::new(needle).unwrap().find(hay);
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
