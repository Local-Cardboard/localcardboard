//! Runs of neighbouring rows that belong together: a card's printings, or a printing's
//! listings. Whole-word arithmetic finds the runs a bitset touches.

use std::ops::Range;

use super::{bits, set};
use crate::layout::{CardView, StockView};

/// Rows `0..n` split into runs, by a bit at each run's first row and one at its last.
pub struct Runs {
    first: Vec<u64>,
    last: Vec<u64>,
    /// The words no run ends in.
    open: Vec<usize>,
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
        let open = (0..last.len()).filter(|&w| last[w] == 0).collect();
        Runs { first, last, open }
    }

    /// The first row `rows` holds in each run, and how many runs that is.
    pub fn firsts(&self, rows: &[u64]) -> (Vec<u64>, usize) {
        bits::first_of_runs(rows, &self.first, &self.last, &self.open)
    }

    /// How many runs `rows` touches.
    pub fn count(&self, rows: &[u64]) -> usize {
        self.firsts(rows).1
    }

    /// Every row of every run `rows` touches.
    pub fn spread(&self, rows: &[u64]) -> Vec<u64> {
        let packed = bits::pack_runs(rows, &self.first, &self.last);
        bits::fill_runs(&packed, &self.first, &self.last)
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

    /// Expands one packed bit per run to every row of the picked runs.
    /// `packed` must include two spare trailing words past the run bits.
    pub fn fill(&self, packed: &[u64]) -> Vec<u64> {
        bits::fill_runs(packed, &self.first, &self.last)
    }
}

/// The printings of each card, and the cards that don't sort by one name.
pub struct Cards {
    pub runs: Runs,
    /// Cards whose printings go by more than one name, in name order.
    pub renamed: Vec<Renamed>,
}

pub struct Renamed {
    pub first: usize,
    /// Where the card belongs when it goes by a printing's name: before the card whose
    /// run starts there, which is never before its own. None for the name the card is
    /// filed under.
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
        let place = |k: usize, r: u32| {
            let same = names.partition_point(|&other| other < r)
                ..names.partition_point(|&other| other <= r);
            let before = same.clone().take_while(|&other| rank(other) < rank(k));
            let after = same.start + before.count();
            starts.get(after).copied().unwrap_or(n)
        };
        let renamed: Vec<Renamed> = (0..starts.len())
            .filter(|&k| c.p_name_rank[run(k)].iter().any(|&r| r != names[k]))
            .map(|k| {
                let places: Vec<Option<usize>> = (c.p_name_rank[run(k)].iter())
                    .map(|&r| (r != names[k]).then(|| place(k, r)))
                    .collect();
                Renamed {
                    first: starts[k],
                    places,
                }
            })
            .collect();
        Cards {
            runs: Runs::new(starts.iter().skip(1).copied().chain([n]), n),
            renamed,
        }
    }
}

/// The listings of each printing.
pub struct Lines {
    runs: Runs,
    /// Where each card's listings start and end.
    by_card: Vec<(u32, u32)>,
}

impl Lines {
    pub fn of(s: &StockView, c: &CardView) -> Lines {
        let mut by_card = vec![(0, 0); c.card_rank.len()];
        let mut start = 0;
        for run in c.p_card.chunk_by(|a, b| a == b) {
            let end = start + run.len();
            by_card[run[0] as usize] = (s.stock_line_start[start], s.stock_line_start[end]);
            start = end;
        }
        Lines {
            by_card,
            runs: Runs::new(
                s.stock_line_start.iter().map(|&end| end as usize),
                s.stock_printing.len(),
            ),
        }
    }

    /// The listings of a card.
    #[inline]
    pub fn of_card(&self, card: u32) -> Range<usize> {
        let (start, end) = self.by_card[card as usize];
        start as usize..end as usize
    }

    /// The printings with a listing in `lines`.
    pub fn printings(&self, s: &StockView, lines: &[u64]) -> Vec<u64> {
        let packed = bits::pack_runs(lines, &self.runs.first, &self.runs.last);
        bits::unpack(&packed, s.stock_with_lines)
    }

    /// Every listing of `printings`.
    pub fn lines(&self, s: &StockView, printings: &[u64]) -> Vec<u64> {
        let packed = bits::pack(printings, s.stock_with_lines);
        bits::fill_runs(&packed, &self.runs.first, &self.runs.last)
    }
}

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::{first_in, get, ones};
    use crate::stock::index_lines;
    use crate::testing::empty_sections;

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
                    let first = (start..end).find(|&i| get(&rows, i));
                    assert_eq!(first_in(&rows, start..end), first);
                    want.extend(first);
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
    fn finds_the_printings_of_lines_and_the_lines_of_printings() {
        let mut next = random(11);
        for most in [1, 4, 200] {
            for _ in 0..50 {
                let printings = 700 + next() as usize % 100;
                let ((mut card, mut stock), words) = (empty_sections(), printings.div_ceil(64));
                card.p_card = (0..printings as u32).map(|i| i / 3).collect();
                card.card_rank = vec![0; printings.div_ceil(3)];
                stock.shop_id = vec![1];
                for i in 0..printings {
                    let lines = (next() as usize % 2) * (next() as usize % most + 1);
                    stock.stock_printing.extend(vec![i as u32; lines]);
                }
                stock.stock_shop = vec![0; stock.stock_printing.len()];
                stock.stock_price_cents = vec![100; stock.stock_printing.len()];
                index_lines(&mut stock, printings).unwrap();
                let s = stock.view();
                let by_printing = Lines::of(&s, &card.view());

                let of = &stock.stock_printing;
                for card in 0..printings.div_ceil(3) as u32 {
                    let before = |card| of.partition_point(|&other| other / 3 < card);
                    assert_eq!(by_printing.of_card(card), before(card)..before(card + 1));
                }
                let picked: Vec<u64> = (0..of.len().div_ceil(64))
                    .map(|_| next() & next())
                    .collect();
                let mut want = vec![0; words];
                let mut lines = vec![0; picked.len()];
                for l in (0..of.len()).filter(|&l| get(&picked, l)) {
                    set(&mut lines, l);
                    set(&mut want, of[l] as usize);
                }
                assert_eq!(by_printing.printings(&s, &lines), want);

                let mut every = vec![0; lines.len()];
                for l in (0..of.len()).filter(|&l| get(&want, of[l] as usize)) {
                    set(&mut every, l);
                }
                assert_eq!(by_printing.lines(&s, &want), every);
            }
        }
    }

    #[test]
    fn ignores_empty_runs() {
        let runs = Runs::new([0, 2, 2, 5, 5].into_iter(), 5);
        assert_eq!(runs.firsts(&[0b11110]), (vec![0b00110], 2));
        assert_eq!(runs.spread(&[0b00010]), vec![0b00011]);
        assert_eq!(runs.spread(&[0b01000]), vec![0b11100]);
        assert_eq!(runs.spread(&[0b00000]), vec![0b00000]);
    }

    #[test]
    fn spreads_held_rows_across_their_whole_runs() {
        let mut next = random(19);
        for longest in [1, 3, 70, 400] {
            for _ in 0..40 {
                let mut ends = Vec::new();
                let mut n = 0;
                while n < 1500 {
                    n += 1 + next() as usize % longest;
                    ends.push(n);
                }
                let sparse = next() % 4;
                let mut rows: Vec<u64> = (0..n.div_ceil(64))
                    .map(|_| (0..sparse).fold(next(), |held, _| held & next()))
                    .collect();
                if n % 64 > 0 {
                    *rows.last_mut().unwrap() &= (1 << (n % 64)) - 1;
                }
                let runs = Runs::new(ends.iter().copied(), n);
                let mut want = vec![0u64; rows.len()];
                let mut start = 0;
                for &end in &ends {
                    if (start..end).any(|i| get(&rows, i)) {
                        for i in start..end {
                            set(&mut want, i);
                        }
                    }
                    start = end;
                }
                assert_eq!(runs.spread(&rows), want);
            }
        }
        let empty = Runs::new(std::iter::empty(), 0);
        assert_eq!(empty.spread(&[]), Vec::<u64>::new());
    }
}
