//! Which rows hold each of many terms, worked out when a snapshot is built. A row is a
//! printing or a listing. A term's rows lie in a bitset, or in a sorted list if that
//! takes at most half the room.

use std::borrow::Cow;
use std::ops::Range;

use crate::query::{bits, get, ones, set};
use crate::{Result, bail};

/// The `place` of a term whose rows are a list.
pub const LISTED: u32 = u32::MAX;

/// Terms of several indexes, numbered one index after another.
#[derive(Clone, Copy)]
pub struct Postings<'a> {
    /// How many words a bitset of every row has.
    pub words: usize,
    /// The first term of each index, then the number of terms.
    pub first: &'a [u32],
    /// Which of `bits` a term has, or `LISTED`.
    pub place: &'a [u32],
    pub bits: &'a [u64],
    /// Where each term's list starts in `items`, then where the last one ends.
    pub off: &'a [u32],
    pub items: &'a [u32],
}

impl<'a> Postings<'a> {
    pub fn terms(&self, index: usize) -> Range<usize> {
        self.first[index] as usize..self.first[index + 1] as usize
    }

    fn bitset(&self, term: usize) -> Option<&'a [u64]> {
        let place = self.place[term];
        (place != LISTED).then(|| {
            let from = place as usize * self.words;
            &self.bits[from..from + self.words]
        })
    }

    fn list(&self, term: usize) -> &'a [u32] {
        &self.items[self.off[term] as usize..self.off[term + 1] as usize]
    }

    fn add(&self, term: usize, to: &mut [u64]) {
        match self.bitset(term) {
            Some(rows) => bits::or(to, rows),
            None => self.list(term).iter().for_each(|&i| set(to, i as usize)),
        }
    }

    fn take(&self, term: usize, from: &mut [u64]) {
        match self.bitset(term) {
            Some(rows) => bits::and_not(from, rows),
            None => {
                for &i in self.list(term) {
                    from[i as usize / 64] &= !(1 << (i % 64));
                }
            }
        }
    }

    /// The rows holding any of `terms`.
    pub fn any(&self, terms: impl IntoIterator<Item = usize>) -> Cow<'a, [u64]> {
        let mut terms = terms.into_iter();
        let first = terms.next();
        let mut rows = match first.and_then(|term| self.bitset(term)) {
            Some(rows) => Cow::Borrowed(rows),
            None => {
                let mut rows = vec![0; self.words];
                first.inspect(|&term| self.add(term, &mut rows));
                Cow::Owned(rows)
            }
        };
        terms.for_each(|term| self.add(term, rows.to_mut()));
        rows
    }

    /// The rows of `among` holding none of `terms`.
    pub fn none(&self, terms: impl IntoIterator<Item = usize>, among: &[u64]) -> Vec<u64> {
        let mut rows = among.to_vec();
        terms
            .into_iter()
            .for_each(|term| self.take(term, &mut rows));
        rows
    }

    /// Calls `f` for each row of `term` that `within` holds.
    pub fn for_each_in(&self, term: usize, within: &[u64], mut f: impl FnMut(usize)) {
        match self.bitset(term) {
            Some(rows) => {
                for (w, (&r, &a)) in rows.iter().zip(within).enumerate() {
                    let mut m = r & a;
                    while m != 0 {
                        let i = (w << 6) | m.trailing_zeros() as usize;
                        m &= m - 1;
                        f(i);
                    }
                }
            }
            None => {
                for &i in self.list(term) {
                    let i = i as usize;
                    if get(within, i) {
                        f(i);
                    }
                }
            }
        }
    }
}

/// Collects the postings of rows below `rows`.
pub struct Builder {
    words: usize,
    first: Vec<u32>,
    place: Vec<u32>,
    bits: Vec<u64>,
    off: Vec<u32>,
    items: Vec<u32>,
}

impl Builder {
    pub fn new(rows: usize) -> Builder {
        Builder {
            words: rows.div_ceil(64),
            first: Vec::new(),
            place: Vec::new(),
            bits: Vec::new(),
            off: vec![0],
            items: Vec::new(),
        }
    }

    /// Starts an index. They have to come in the order they're numbered in.
    pub fn start(&mut self, index: usize) {
        assert_eq!(self.first.len(), index, "an index out of order");
        self.first.push(self.place.len() as u32);
    }

    /// Adds a term that `rows` hold, in order.
    pub fn add(&mut self, rows: &[u32]) {
        if rows.len() > self.words {
            let mut bitset = vec![0; self.words];
            rows.iter().for_each(|&i| set(&mut bitset, i as usize));
            self.add_bitset(&bitset);
        } else {
            self.items.extend_from_slice(rows);
            self.end_term(LISTED);
        }
    }

    pub fn add_bitset(&mut self, rows: &[u64]) {
        if bits::count(rows) > self.words {
            let place = self.bits.len() / self.words;
            self.bits.extend_from_slice(rows);
            self.end_term(place as u32);
        } else {
            self.items.extend(ones(rows).map(|i| i as u32));
            self.end_term(LISTED);
        }
    }

    fn end_term(&mut self, place: u32) {
        self.place.push(place);
        self.off.push(self.items.len() as u32);
    }

    /// The sections of `Postings`: `first`, `place`, `bits`, `off` and `items`.
    #[allow(clippy::type_complexity)]
    pub fn finish(mut self) -> Result<(Vec<u32>, Vec<u32>, Vec<u64>, Vec<u32>, Vec<u32>)> {
        if u32::try_from(self.items.len()).is_err() {
            bail!("{} posting items don't fit in 32 bits", self.items.len());
        }
        self.first.push(self.place.len() as u32);
        Ok((self.first, self.place, self.bits, self.off, self.items))
    }
}

/// Adds `row` to a term's rows, unless it was the last one added.
pub fn push_once(rows: &mut Vec<u32>, row: usize) {
    if rows.last() != Some(&(row as u32)) {
        rows.push(row as u32);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::ones_below;

    #[test]
    fn answers_from_lists_and_bitsets_alike() {
        let rows = 300;
        let multiples = |of: usize| (0..rows).filter(move |i| i % of == 0);
        let mut builder = Builder::new(rows);
        builder.start(0);
        builder.add(&[]);
        builder.start(1);
        for of in [1, 2, 3, 100, 299] {
            let listed: Vec<u32> = multiples(of).map(|i| i as u32).collect();
            builder.add(&listed);
        }
        let (first, place, bits, off, items) = builder.finish().unwrap();
        let postings = Postings {
            words: rows.div_ceil(64),
            first: &first,
            place: &place,
            bits: &bits,
            off: &off,
            items: &items,
        };
        assert_eq!((postings.terms(0), postings.terms(1)), (0..1, 1..6));
        assert_eq!(place, [LISTED, 0, 1, 2, LISTED, LISTED]);

        let among = {
            let mut among = ones_below(rows);
            among[1] = 0;
            among
        };
        for (terms, ofs) in [
            (vec![], vec![]),
            (vec![0], vec![]),
            (vec![2], vec![2]),
            (vec![4], vec![100]),
            (vec![0, 5, 3], vec![299, 3]),
            (vec![2, 3, 4], vec![2, 3, 100]),
        ] {
            let held = |i: &usize| ofs.iter().any(|of| i.is_multiple_of(*of));
            let any: Vec<usize> = ones(&postings.any(terms.clone())).collect();
            assert_eq!(any, (0..rows).filter(held).collect::<Vec<_>>());
            let none: Vec<usize> = ones(&postings.none(terms, &among)).collect();
            let want = ones(&among).filter(|i| !held(i));
            assert_eq!(none, want.collect::<Vec<_>>());
        }
    }
}
