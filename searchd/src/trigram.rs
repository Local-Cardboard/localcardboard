//! pg_trgm's trigrams for texts of a-z, 0-9 and spaces, as one integer each: a word is
//! padded with two spaces before and one after, and each run of three bytes `a b c` is
//! `a << 16 | b << 8 | c`.

use crate::{Result, bail};

/// The text's trigrams, in order, repeats kept.
pub fn trigrams(text: &[u8], out: &mut Vec<u32>) {
    out.clear();
    let (mut a, mut b) = (b' ', b' ');
    let mut in_word = false;
    for &c in text.iter().chain(std::iter::once(&b' ')) {
        if c == b' ' {
            if in_word {
                out.push(u32::from(a) << 16 | u32::from(b) << 8 | u32::from(b' '));
                in_word = false;
                (a, b) = (b' ', b' ');
            }
            continue;
        }
        in_word = true;
        out.push(u32::from(a) << 16 | u32::from(b) << 8 | u32::from(c));
        (a, b) = (b, c);
    }
}

/// An inverted index: sorted trigram keys, and for each the rows holding it, ascending.
#[derive(Default)]
pub struct Index {
    pub keys: Vec<u32>,
    pub off: Vec<u32>,
    pub items: Vec<u32>,
}

pub fn index<'a>(texts: impl IntoIterator<Item = &'a [u8]>) -> Result<Index> {
    let mut pairs: Vec<(u32, u32)> = Vec::new();
    let mut found = Vec::new();
    for (row, text) in texts.into_iter().enumerate() {
        if !text
            .iter()
            .all(|&c| c == b' ' || c.is_ascii_lowercase() || c.is_ascii_digit())
        {
            bail!(
                "{:?} isn't a-z, 0-9 and spaces",
                String::from_utf8_lossy(text)
            );
        }
        trigrams(text, &mut found);
        found.sort_unstable();
        found.dedup();
        pairs.extend(found.iter().map(|&t| (t, row as u32)));
    }
    pairs.sort_unstable();
    let mut index = Index {
        off: vec![0],
        ..Index::default()
    };
    for (k, &(t, row)) in pairs.iter().enumerate() {
        if index.keys.last() != Some(&t) {
            if !index.keys.is_empty() {
                index.off.push(k as u32);
            }
            index.keys.push(t);
        }
        index.items.push(row);
    }
    if !pairs.is_empty() {
        index.off.push(pairs.len() as u32);
    }
    Ok(index)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(s: &[u8; 3]) -> u32 {
        u32::from(s[0]) << 16 | u32::from(s[1]) << 8 | u32::from(s[2])
    }

    #[test]
    fn pads_each_word_as_pg_trgm_does() {
        let mut out = Vec::new();
        trigrams(b"ab cd", &mut out);
        assert_eq!(
            out,
            [
                t(b"  a"),
                t(b" ab"),
                t(b"ab "),
                t(b"  c"),
                t(b" cd"),
                t(b"cd ")
            ]
        );
        trigrams(b"", &mut out);
        assert!(out.is_empty());
    }

    #[test]
    fn indexes_rows_by_trigram() {
        let built = index([&b"ab"[..], b"b", b"ab"]).unwrap();
        assert_eq!(built.keys.len() + 1, built.off.len());
        let rows = |key: &[u8; 3]| {
            let at = built.keys.binary_search(&t(key)).unwrap();
            built.items[built.off[at] as usize..built.off[at + 1] as usize].to_vec()
        };
        assert_eq!(rows(b"  a"), [0, 2]);
        assert_eq!(rows(b"  b"), [1]);
        assert!(index([&b"Ab"[..]]).is_err());
    }
}
