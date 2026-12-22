//! Finds the texts of a list that hold some text.

use memchr::memmem::Finder;

use crate::trigram;

/// Texts end to end, each with a NUL after it.
pub struct Texts<'a> {
    /// Where each text starts, then where the last one ends.
    pub off: &'a [u32],
    pub bytes: &'a [u8],
}

impl Texts<'_> {
    pub fn get(&self, k: usize) -> &[u8] {
        &self.bytes[self.off[k] as usize..self.off[k + 1] as usize]
    }

    /// The texts that hold what `finder` finds, in order. It can't find a NUL.
    pub fn holding(&self, finder: &Finder) -> impl Iterator<Item = usize> {
        let mut next = 0;
        std::iter::from_fn(move || {
            let from = self.off[next] as usize;
            let found = (from + finder.find(&self.bytes[from..])?) as u32;
            // Texts are short, so the one that holds it is likely near.
            let mut step = 1;
            while self
                .off
                .get(next + step)
                .is_some_and(|&start| start <= found)
            {
                next += step;
                step *= 2;
            }
            let near = &self.off[next..self.off.len().min(next + step)];
            let text = next + near.partition_point(|&start| start <= found) - 1;
            next = text + 1;
            Some(text)
        })
    }
}

/// The texts that hold each run of three bytes, in order.
pub struct Trigrams<'a> {
    pub keys: &'a [u32],
    pub off: &'a [u32],
    pub items: &'a [u32],
}

impl Trigrams<'_> {
    /// The texts that hold every run of three bytes in `text`, which has at least one.
    pub fn holding(&self, text: &[u8]) -> Vec<u32> {
        let mut lists = Vec::with_capacity(text.len() - 2);
        for run in text.windows(3) {
            let Ok(at) = self.keys.binary_search(&trigram::key(run)) else {
                return Vec::new();
            };
            lists.push(&self.items[self.off[at] as usize..self.off[at + 1] as usize]);
        }
        lists.sort_unstable_by_key(|list| list.len());
        let mut all = lists[0].to_vec();
        for list in &lists[1..] {
            keep_shared(&mut all, list);
        }
        all
    }
}

/// Keeps the items of `items` that `others` has too. Both are in order.
fn keep_shared(items: &mut Vec<u32>, mut others: &[u32]) {
    items.retain(|item| {
        // Gallops to the item, since `others` can be far longer.
        let mut step = 1;
        while others.get(step).is_some_and(|other| other < item) {
            others = &others[step..];
            step *= 2;
        }
        let near = &others[..others.len().min(step + 1)];
        others = &others[near.partition_point(|other| other < item)..];
        others.first() == Some(item)
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::intern::pool;

    #[test]
    fn finds_every_text_once() {
        let words = ["aa", "banana", "", "an", "nab", "ana ana", "b"];
        let (off, bytes) = pool(words.map(|word| format!("{word}\0")));
        let texts = Texts {
            off: &off,
            bytes: &bytes,
        };
        for part in ["a", "an", "ana", "b", "z", "nab", "aa", "a a"] {
            let found: Vec<usize> = texts.holding(&Finder::new(part)).collect();
            let want = (0..words.len()).filter(|&k| words[k].contains(part));
            assert_eq!(found, want.collect::<Vec<_>>(), "{part}");
        }
    }

    #[test]
    fn keeps_what_two_lists_share() {
        let multiples = |of: u32| (0..2_000).filter(|i| i % of == 0).collect::<Vec<_>>();
        for (a, b) in [(1, 1), (7, 3), (3, 7), (500, 1), (1, 500), (1999, 2)] {
            let mut shared = multiples(a);
            keep_shared(&mut shared, &multiples(b));
            let want: Vec<u32> = (multiples(a).into_iter()).filter(|i| i % b == 0).collect();
            assert_eq!(shared, want, "{a} {b}");
        }
        let mut none = multiples(1);
        keep_shared(&mut none, &[]);
        assert!(none.is_empty());
    }
}
