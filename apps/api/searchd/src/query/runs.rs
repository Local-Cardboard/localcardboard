//! Runs of neighbouring rows that belong together: a card's printings, or a printing's
//! stock lines. Whole-word arithmetic finds the runs a bitset touches.

use super::{ones, set};
use crate::layout::{CardView, StockView};

/// Rows `0..n` split into runs, by a bit at each run's first row and one at its last.
pub struct Runs {
    first: Vec<u64>,
    last: Vec<u64>,
}

impl Runs {
    pub fn new(ends: impl Iterator<Item = usize>, n: usize) -> Runs {
        let (mut first, mut last) = (vec![0; n.div_ceil(64)], vec![0; n.div_ceil(64)]);
        let mut start = 0;
        for end in ends.filter(|&end| end > 0) {
            if start < end {
                set(&mut first, start);
                set(&mut last, end - 1);
            }
            start = end;
        }
        Runs { first, last }
    }

    /// Calls `each` with every word of the first row `rows` holds in each run.
    ///
    /// Adding a bit at a run's start to the rows it doesn't hold carries up to the first
    /// row it does. A run's last row counts as held, which stops the carry there.
    #[inline]
    fn first_words(&self, rows: &[u64], mut each: impl FnMut(usize, u64)) {
        let mut carry = false;
        for (w, ((&held, &first), &last)) in
            rows.iter().zip(&self.first).zip(&self.last).enumerate()
        {
            let sum;
            (sum, carry) = (!(held | last)).carrying_add(first, carry);
            each(w, sum & held);
        }
    }

    /// How many runs `rows` touches.
    pub fn count(&self, rows: &[u64]) -> usize {
        let mut count = 0;
        self.first_words(rows, |_, word| count += word.count_ones() as usize);
        count
    }

    /// The first row `rows` holds in each run, and how many there are.
    pub fn firsts(&self, rows: &[u64]) -> (Vec<u64>, usize) {
        let (mut firsts, mut count) = (Vec::with_capacity(rows.len()), 0);
        self.first_words(rows, |_, word| {
            count += word.count_ones() as usize;
            firsts.push(word);
        });
        (firsts, count)
    }

    /// The first row of the run holding `row`.
    pub fn start(&self, row: usize) -> usize {
        let mut w = row / 64;
        let mut word = self.first[w] & (!0 >> (63 - row % 64));
        while word == 0 {
            w -= 1;
            word = self.first[w];
        }
        w * 64 + 63 - word.leading_zeros() as usize
    }

    /// The last row of the run holding `row`.
    pub fn end(&self, row: usize) -> usize {
        let mut w = row / 64;
        let mut word = self.last[w] & (!0 << (row % 64));
        while word == 0 {
            w += 1;
            word = self.last[w];
        }
        w * 64 + word.trailing_zeros() as usize
    }
}

/// The printings of each card, and the cards that don't sort by one name.
pub struct Cards {
    pub runs: Runs,
    /// Cards whose printings go by more than one name.
    pub renamed: Vec<Renamed>,
}

pub struct Renamed {
    pub first: usize,
    /// Where the card belongs when it goes by a printing's name: before the card whose
    /// run starts there. None for the name the card is filed under.
    pub places: Vec<Option<usize>>,
}

impl Cards {
    pub fn of(c: &CardView) -> Cards {
        let n = c.p_card.len();
        let mut starts = Vec::new();
        for i in 0..n {
            if i == 0 || c.p_card[i] != c.p_card[i - 1] {
                starts.push(i);
            }
        }
        let run = |k: usize| starts[k]..starts.get(k + 1).copied().unwrap_or(n);
        let name = |k: usize| c.p_name_rank[run(k)].iter().copied().min().unwrap_or(0);
        let rank = |k: usize| c.card_rank[c.p_card[starts[k]] as usize];
        let names: Vec<u32> = (0..starts.len()).map(name).collect();
        let renamed = (0..starts.len())
            .filter(|&k| c.p_name_rank[run(k)].iter().any(|&r| r != names[k]))
            .map(|k| Renamed {
                first: starts[k],
                places: c.p_name_rank[run(k)]
                    .iter()
                    .map(|&r| {
                        (r != names[k]).then(|| {
                            let after = names.partition_point(|&other| other < r)
                                + (names.partition_point(|&other| other < r)
                                    ..names.partition_point(|&other| other <= r))
                                    .take_while(|&other| rank(other) < rank(k))
                                    .count();
                            starts.get(after).copied().unwrap_or(n)
                        })
                    })
                    .collect(),
            })
            .collect();
        Cards {
            runs: Runs::new(starts.iter().skip(1).copied().chain([n]), n),
            renamed,
        }
    }
}

/// The stock lines of each printing.
pub struct Lines {
    runs: Runs,
}

impl Lines {
    pub fn of(s: &StockView) -> Lines {
        Lines {
            runs: Runs::new(
                s.stock_line_start.iter().map(|&end| end as usize),
                s.stock_printing.len(),
            ),
        }
    }

    /// The printings with a line in `lines`.
    pub fn printings(&self, s: &StockView, lines: &[u64], words: usize) -> Vec<u64> {
        let mut printings = vec![0; words];
        self.runs.first_words(lines, |w, word| {
            for l in ones(&[word]) {
                set(&mut printings, s.stock_printing[w * 64 + l] as usize);
            }
        });
        printings
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::get;

    /// A repeatable stream of random numbers.
    fn random(mut seed: u64) -> impl FnMut() -> u64 {
        move || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        }
    }

    #[test]
    fn finds_the_first_held_row_of_each_run() {
        let mut next = random(7);
        for longest in [1, 3, 70, 400] {
            for _ in 0..50 {
                let mut ends = Vec::new();
                let mut n = 0;
                while n < 1500 {
                    n += 1 + next() as usize % longest;
                    ends.push(n);
                }
                let sparse = next() % 3;
                let mut rows: Vec<u64> = (0..n.div_ceil(64))
                    .map(|_| (0..sparse).fold(next(), |held, _| held & next()))
                    .collect();
                if n % 64 > 0 {
                    *rows.last_mut().unwrap() &= (1 << (n % 64)) - 1;
                }
                let runs = Runs::new(ends.iter().copied(), n);
                let mut want = Vec::new();
                let mut start = 0;
                for &end in &ends {
                    want.extend((start..end).find(|&i| get(&rows, i)));
                    assert!((start..end).all(|i| (runs.start(i), runs.end(i)) == (start, end - 1)));
                    start = end;
                }
                let (firsts, count) = runs.firsts(&rows);
                assert_eq!(ones(&firsts).collect::<Vec<_>>(), want);
                assert_eq!((count, runs.count(&rows)), (want.len(), want.len()));
            }
        }
    }

    #[test]
    fn ignores_empty_runs() {
        let runs = Runs::new([0, 2, 2, 5, 5].into_iter(), 5);
        assert_eq!(runs.firsts(&[0b11110]), (vec![0b00110], 2));
    }
}
