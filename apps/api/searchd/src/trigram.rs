use crate::{Result, bail};

/// pg_trgm's trigrams of each space-separated word, padded with two spaces before and
/// one after. Units are bytes or UTF-16 code units.
pub fn trigrams(units: impl Iterator<Item = u32>, out: &mut Vec<u32>) {
    const SPACE: u32 = b' ' as u32;
    out.clear();
    let (mut a, mut b) = (SPACE, SPACE);
    let mut in_word = false;
    for c in units.chain(std::iter::once(SPACE)) {
        if c == SPACE {
            if in_word {
                out.push(a << 16 | b << 8 | SPACE);
                in_word = false;
                (a, b) = (SPACE, SPACE);
            }
            continue;
        }
        in_word = true;
        out.push(a << 16 | b << 8 | c);
        (a, b) = (b, c);
    }
}

pub fn byte_units(text: &[u8]) -> impl Iterator<Item = u32> + '_ {
    text.iter().map(|&b| u32::from(b))
}

/// The key of three bytes.
pub fn key(run: &[u8]) -> u32 {
    u32::from(run[0]) << 16 | u32::from(run[1]) << 8 | u32::from(run[2])
}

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
        trigrams(byte_units(text), &mut found);
        found.sort_unstable();
        found.dedup();
        pairs.extend(found.iter().map(|&t| (t, row as u32)));
    }
    pairs.sort_unstable();
    Ok(group(&pairs))
}

/// Groups sorted (key, item) pairs: each key once, with its items at `off[k]..off[k + 1]`.
pub fn group(pairs: &[(u32, u32)]) -> Index {
    let mut index = Index {
        off: vec![0],
        ..Index::default()
    };
    for (k, &(key, item)) in pairs.iter().enumerate() {
        if index.keys.last() != Some(&key) {
            if !index.keys.is_empty() {
                index.off.push(k as u32);
            }
            index.keys.push(key);
        }
        index.items.push(item);
    }
    if !pairs.is_empty() {
        index.off.push(pairs.len() as u32);
    }
    index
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
        trigrams(byte_units(b"ab cd"), &mut out);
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
        trigrams(byte_units(b""), &mut out);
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
