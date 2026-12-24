//! Edit distances, trigram likeness and a logarithm for the name suggester. Each gives
//! the same numbers as src/lib/search/suggest-distance.ts to the last bit, so each step
//! here runs in the same order there. Costs are in hundredths of an edit.
//!
//! Texts are folded or spaced names: a-z, 0-9 and spaces. Other bytes never panic.

use std::f64::consts::LN_2;

use crate::trigram::{byte_units, trigrams};

/// What a bounded distance gives when the cost is over its bound.
pub const NOT_WITHIN: u32 = 9999;

// More than any cost in the band's table, which holds at most 189 edits of 100.
const INF: u16 = 20_000;
const LETTERS: usize = 37;
// Rows for words under 24 letters, the common case, and for the rest of the band.
const SHORT_ROW: usize = 24;
const MOST_BANDED: usize = 64;
// A bound at or over this means no bound.
const UNBOUNDED: u32 = 65_535;

// Index 0 to 25 for a to z, 26 to 35 for the digits, 36 for anything else.
static LETTER_INDEX: [u8; 256] = letter_indexes();
// The cost to swap one letter for another, by letter index.
static SWAP_COST: [[u8; LETTERS]; LETTERS] = swap_costs();

const fn letter_indexes() -> [u8; 256] {
    let mut index = [36u8; 256];
    let mut i = 0;
    while i < 26 {
        index[b'a' as usize + i] = i as u8;
        i += 1;
    }
    let mut d = 0;
    while d < 10 {
        index[b'0' as usize + d] = 26 + d as u8;
        d += 1;
    }
    index
}

// Each letter's neighbours on a QWERTY keyboard.
const QWERTY_NEIGHBOURS: [&[u8]; 26] = [
    b"qwsz",   // a
    b"ghvn",   // b
    b"dfxv",   // c
    b"ersfxc", // d
    b"wrsd",   // e
    b"rtdgcv", // f
    b"tyfhvb", // g
    b"yugjbn", // h
    b"uojk",   // i
    b"uihknm", // j
    b"iojlm",  // k
    b"opk",    // l
    b"jkn",    // m
    b"hjbm",   // n
    b"ipkl",   // o
    b"ol",     // p
    b"wa",     // q
    b"etdf",   // r
    b"weadzx", // s
    b"ryfg",   // t
    b"yihj",   // u
    b"fgcb",   // v
    b"qeas",   // w
    b"sdzc",   // x
    b"tugh",   // y
    b"asx",    // z
];

const fn holds(letters: &[u8], letter: u8) -> bool {
    let mut i = 0;
    while i < letters.len() {
        if letters[i] == letter {
            return true;
        }
        i += 1;
    }
    false
}

const fn swap_costs() -> [[u8; LETTERS]; LETTERS] {
    let mut costs = [[100u8; LETTERS]; LETTERS];
    let mut i = 0;
    while i < 36 {
        costs[i][i] = 0;
        i += 1;
    }
    let mut a = 0;
    while a < 26 {
        let mut b = 0;
        while b < 26 {
            if a != b {
                let (x, y) = if a < b { (a, b) } else { (b, a) };
                let (x, y) = (b'a' + x as u8, b'a' + y as u8);
                let vowels = holds(b"aeiouy", x) && holds(b"aeiouy", y);
                let sound_alike = matches!(
                    (x, y),
                    (b'c', b'k')
                        | (b'c', b's')
                        | (b'c', b'q')
                        | (b'k', b'q')
                        | (b's', b'z')
                        | (b'f', b'v')
                        | (b'g', b'j')
                );
                costs[a][b] = if vowels || sound_alike {
                    40
                } else if matches!((x, y), (b'd', b't') | (b'b', b'p')) {
                    55
                } else if holds(QWERTY_NEIGHBOURS[a], b'a' + b as u8) {
                    60
                } else {
                    100
                };
            }
            b += 1;
        }
        a += 1;
    }
    costs
}

fn letter_index(letter: u8) -> u8 {
    LETTER_INDEX[usize::from(letter)]
}

// The costs to swap this letter for each letter index.
fn swap_row(letter: u8) -> &'static [u8; LETTERS] {
    &SWAP_COST[usize::from(letter_index(letter))]
}

// Doubled letters cost less to add or drop.
fn step_cost(letter: u8, before: u8) -> u16 {
    if letter == before { 40 } else { 100 }
}

/// The cost to turn all of a into b, the least cost to turn a into a start of b, and
/// where in b that start ends.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Distances {
    pub full: u32,
    pub prefix: u32,
    pub prefix_end: usize,
}

const NONE_WITHIN: Distances = Distances {
    full: NOT_WITHIN,
    prefix: NOT_WITHIN,
    prefix_end: 0,
};

// The band's rows hold 16-bit costs. Texts this short keep each cost under INF.
fn fits_band(m: usize, n: usize) -> bool {
    n < MOST_BANDED && m < 190
}

// The full cost in a band around the diagonal (fullWithinBand). It stops once neither
// this row nor a swap jumping from the previous row can stay within most. a and b hold
// at least one letter, and b fewer than ROW.
fn full_within_band<const ROW: usize>(a: &[u8], b: &[u8], most: u32) -> u32 {
    let (m, n) = (a.len(), b.len());
    let diff = m.abs_diff(n);
    let budget = (most / 40) as usize;
    if diff > budget {
        return NOT_WITHIN;
    }
    let slack = (budget - diff) / 2;
    let lo_margin = if m > n { diff + slack } else { slack };
    let hi_margin = if n > m { diff + slack } else { slack };
    let mut b_index = [0u8; ROW];
    let mut insert_cost = [100u16; ROW];
    let (mut r0, mut r1, mut r2) = ([INF; ROW], [INF; ROW], [INF; ROW]);
    let (mut p2, mut p1, mut cur) = (&mut r0, &mut r1, &mut r2);
    p1[0] = 0;
    b_index[1] = letter_index(b[0]);
    let init_hi = hi_margin.min(n);
    if init_hi >= 1 {
        p1[1] = 100;
    }
    for j in 2..=n {
        b_index[j] = letter_index(b[j - 1]);
        insert_cost[j] = step_cost(b[j - 1], b[j - 2]);
        if j <= init_hi {
            p1[j] = p1[j - 1] + insert_cost[j];
        }
    }
    let mut prev_row_min = 0u16;
    {
        let swap = swap_row(a[0]);
        cur[0] = 100;
        let j_hi = (1 + hi_margin).min(n);
        let mut row_min = 100;
        for j in 1..=j_hi {
            let v = (p1[j] + 100)
                .min(cur[j - 1] + insert_cost[j])
                .min(p1[j - 1] + u16::from(swap[usize::from(b_index[j])]));
            cur[j] = v;
            row_min = row_min.min(v);
        }
        if j_hi < n {
            cur[j_hi + 1] = INF;
        }
        if u32::from(row_min) > most && u32::from(prev_row_min) + 60 > most {
            return NOT_WITHIN;
        }
        prev_row_min = row_min;
        (p2, p1, cur) = (p1, cur, p2);
    }
    for i in 2..=m {
        let (ai, prev_a) = (a[i - 1], a[i - 2]);
        let swap = swap_row(ai);
        let delete_cost = step_cost(ai, prev_a);
        let j_lo = i.saturating_sub(lo_margin).max(1);
        let j_hi = (i + hi_margin).min(n);
        if j_lo == 1 {
            cur[0] = p1[0] + delete_cost;
        } else {
            cur[j_lo - 1] = INF;
        }
        if j_hi < n {
            cur[j_hi + 1] = INF;
        }
        let mut row_min = if j_lo == 1 { cur[0] } else { INF };
        let mut j = j_lo;
        if j == 1 {
            let v = (p1[1] + delete_cost)
                .min(cur[0] + 100)
                .min(p1[0] + u16::from(swap[usize::from(b_index[1])]));
            cur[1] = v;
            row_min = row_min.min(v);
            j = 2;
        }
        while j <= j_hi {
            let mut best = (p1[j] + delete_cost)
                .min(cur[j - 1] + insert_cost[j])
                .min(p1[j - 1] + u16::from(swap[usize::from(b_index[j])]));
            if ai == b[j - 2] && prev_a == b[j - 1] {
                best = best.min(p2[j - 2] + 60);
            }
            cur[j] = best;
            row_min = row_min.min(best);
            j += 1;
        }
        if u32::from(row_min) > most && u32::from(prev_row_min) + 60 > most {
            return NOT_WITHIN;
        }
        prev_row_min = row_min;
        (p2, p1, cur) = (p1, cur, p2);
    }
    let full = u32::from(p1[n]);
    if full <= most { full } else { NOT_WITHIN }
}

// The full and start costs in a band around the diagonal (boundedWithinBand). a and b
// hold at least one letter, and b fewer than ROW.
fn bounded_within_band<const ROW: usize>(a: &[u8], b: &[u8], most: u32) -> Distances {
    let (m, n) = (a.len(), b.len());
    let check_bound = most < u32::from(INF);
    if check_bound && m > n && (m - n) * 40 > most as usize {
        return NONE_WITHIN;
    }
    let band = if check_bound {
        (most / 40) as usize + 1
    } else {
        m.max(n)
    };
    let n_eff = n.min(m + band);
    let mut b_index = [0u8; ROW];
    let mut insert_cost = [100u16; ROW];
    let (mut r0, mut r1, mut r2) = ([INF; ROW], [INF; ROW], [INF; ROW]);
    let (mut p2, mut p1, mut cur) = (&mut r0, &mut r1, &mut r2);
    p1[0] = 0;
    b_index[1] = letter_index(b[0]);
    p1[1] = 100;
    let init_hi = n_eff.min(band);
    for j in 2..=n_eff {
        b_index[j] = letter_index(b[j - 1]);
        insert_cost[j] = step_cost(b[j - 1], b[j - 2]);
        if j <= init_hi {
            p1[j] = p1[j - 1] + insert_cost[j];
        }
    }
    let mut prev_row_min = 100u16;
    {
        let swap = swap_row(a[0]);
        cur[0] = 100;
        let j_hi = (1 + band).min(n_eff);
        for j in 1..=j_hi {
            let v = (p1[j] + 100)
                .min(cur[j - 1] + insert_cost[j])
                .min(p1[j - 1] + u16::from(swap[usize::from(b_index[j])]));
            cur[j] = v;
            prev_row_min = prev_row_min.min(v);
        }
        if j_hi < n_eff {
            cur[j_hi + 1] = INF;
        }
        (p2, p1, cur) = (p1, cur, p2);
    }
    for i in 2..=m {
        let (ai, prev_a) = (a[i - 1], a[i - 2]);
        let swap = swap_row(ai);
        let delete_cost = step_cost(ai, prev_a);
        let j_lo = i.saturating_sub(band).max(1);
        let j_hi = (i + band).min(n_eff);
        if j_lo == 1 {
            cur[0] = p1[0] + delete_cost;
        } else {
            cur[j_lo - 1] = INF;
        }
        if j_hi < n_eff {
            cur[j_hi + 1] = INF;
        }
        let mut row_min = if j_lo == 1 { cur[0] } else { INF };
        let mut j = j_lo;
        if j == 1 {
            let v = (p1[1] + delete_cost)
                .min(cur[0] + 100)
                .min(p1[0] + u16::from(swap[usize::from(b_index[1])]));
            cur[1] = v;
            row_min = row_min.min(v);
            j = 2;
        }
        while j <= j_hi {
            let mut best = (p1[j] + delete_cost)
                .min(cur[j - 1] + insert_cost[j])
                .min(p1[j - 1] + u16::from(swap[usize::from(b_index[j])]));
            if ai == b[j - 2] && prev_a == b[j - 1] {
                best = best.min(p2[j - 2] + 60);
            }
            cur[j] = best;
            row_min = row_min.min(best);
            j += 1;
        }
        if check_bound && u32::from(row_min) > most && u32::from(prev_row_min) + 60 > most {
            return NONE_WITHIN;
        }
        prev_row_min = row_min;
        (p2, p1, cur) = (p1, cur, p2);
    }
    let within = |cost: u16| u32::from(cost) <= most && cost < INF;
    let full = if n <= n_eff && within(p1[n]) {
        u32::from(p1[n])
    } else {
        NOT_WITHIN
    };
    let (mut prefix, mut prefix_end) = (p1[n_eff], n_eff);
    for (j, &v) in p1
        .iter()
        .enumerate()
        .take(n_eff + 1)
        .skip(m.saturating_sub(band).max(1))
    {
        if v < prefix || (v == prefix && j > prefix_end) {
            (prefix, prefix_end) = (v, j);
        }
    }
    Distances {
        full,
        prefix: if within(prefix) {
            u32::from(prefix)
        } else {
            NOT_WITHIN
        },
        prefix_end,
    }
}

// The whole table, for texts too long for the band's fixed rows. a and b hold at least
// one letter.
fn whole_table(a: &[u8], b: &[u8]) -> Distances {
    let (m, n) = (a.len(), b.len());
    let mut prev2 = vec![0u32; n + 1];
    let mut prev1 = vec![0u32; n + 1];
    let mut cur = vec![0u32; n + 1];
    let insert_cost = |j: usize| {
        if j >= 2 && b[j - 1] == b[j - 2] {
            40
        } else {
            100
        }
    };
    for j in 1..=n {
        prev1[j] = prev1[j - 1] + insert_cost(j);
    }
    for i in 1..=m {
        let ai = a[i - 1];
        let swap = swap_row(ai);
        let delete_cost = if i >= 2 && ai == a[i - 2] { 40 } else { 100 };
        cur[0] = prev1[0] + delete_cost;
        for j in 1..=n {
            let bj = b[j - 1];
            let mut best = (prev1[j] + delete_cost)
                .min(cur[j - 1] + insert_cost(j))
                .min(prev1[j - 1] + u32::from(swap[usize::from(letter_index(bj))]));
            if i > 1 && j > 1 && ai == b[j - 2] && a[i - 2] == bj {
                best = best.min(prev2[j - 2] + 60);
            }
            cur[j] = best;
        }
        (prev2, prev1, cur) = (prev1, cur, prev2);
    }
    let full = prev1[n];
    let (mut prefix, mut prefix_end) = (full, n);
    for (j, &v) in prev1.iter().enumerate().skip(1) {
        if v < prefix || (v == prefix && j > prefix_end) {
            (prefix, prefix_end) = (v, j);
        }
    }
    Distances {
        full,
        prefix,
        prefix_end,
    }
}

/// distancesWithin: the cost to turn all of a into all of b, and into the start of b, when
/// each is at most `most`. A cost over `most` is NOT_WITHIN. When a or b is empty, or the
/// texts are too long for the band, the costs come back whole, with no bound.
pub fn distances_within(a: &[u8], b: &[u8], most: u32) -> Distances {
    let (m, n) = (a.len(), b.len());
    if m == 0 {
        return Distances {
            full: n as u32 * 100,
            prefix: 0,
            prefix_end: 0,
        };
    }
    if n == 0 {
        let cost = m as u32 * 100;
        return Distances {
            full: cost,
            prefix: cost,
            prefix_end: 0,
        };
    }
    if !fits_band(m, n) {
        whole_table(a, b)
    } else if n < SHORT_ROW {
        bounded_within_band::<SHORT_ROW>(a, b, most)
    } else {
        bounded_within_band::<MOST_BANDED>(a, b, most)
    }
}

/// distances: distances_within with no bound.
pub fn distances(a: &[u8], b: &[u8]) -> Distances {
    distances_within(a, b, UNBOUNDED)
}

/// fullDistance: the cost to turn all of a into all of b, or NOT_WITHIN when it is more
/// than `most`.
pub fn full_distance(a: &[u8], b: &[u8], most: u32) -> u32 {
    let (m, n) = (a.len(), b.len());
    if a == b {
        return 0;
    }
    if m == 0 || n == 0 {
        let cost = (m + n) as u32 * 100;
        return if cost <= most { cost } else { NOT_WITHIN };
    }
    if !fits_band(m, n) {
        let full = whole_table(a, b).full;
        return if full <= most { full } else { NOT_WITHIN };
    }
    if n < SHORT_ROW {
        full_within_band::<SHORT_ROW>(a, b, most)
    } else {
        full_within_band::<MOST_BANDED>(a, b, most)
    }
}

/// A text's trigrams as pg_trgm makes them, sorted and each once (trigramSet).
pub struct Trigrams {
    sorted: Vec<u32>,
}

impl Trigrams {
    /// trigramSet: each word padded with two spaces before and one after.
    pub fn of(text: &[u8]) -> Self {
        let mut sorted = Vec::new();
        trigrams(byte_units(text), &mut sorted);
        sorted.sort_unstable();
        sorted.dedup();
        Trigrams { sorted }
    }

    /// likeness: pg_trgm's similarity, the trigrams both share over the trigrams either has.
    pub fn likeness(&self, text: &[u8]) -> f64 {
        let other = Trigrams::of(text).sorted;
        let typed = &self.sorted;
        if typed.is_empty() || other.is_empty() {
            return 0.0;
        }
        let (mut i, mut j, mut shared) = (0, 0, 0);
        while i < typed.len() && j < other.len() {
            if typed[i] == other[j] {
                shared += 1;
                i += 1;
                j += 1;
            } else if typed[i] < other[j] {
                i += 1;
            } else {
                j += 1;
            }
        }
        shared as f64 / (typed.len() + other.len() - shared) as f64
    }
}

const LN_TERMS: u32 = 41;

/// steadyLn: the natural log by a fixed series of adds, multiplies and divides, so it
/// gives the same bits as the TypeScript. f64::ln may not.
/// The TypeScript never returns for 0, a negative number or infinity. Here 0 gives
/// minus infinity, a negative number NaN and infinity itself.
pub fn steady_ln(x: f64) -> f64 {
    if x == 0.0 {
        return f64::NEG_INFINITY;
    }
    if x < 0.0 {
        return f64::NAN;
    }
    if x == f64::INFINITY {
        return x;
    }
    let mut twos = 0i32;
    let mut m = x;
    while m >= 2.0 {
        m /= 2.0;
        twos += 1;
    }
    while m < 1.0 {
        m *= 2.0;
        twos -= 1;
    }
    let z = (m - 1.0) / (m + 1.0);
    let z2 = z * z;
    let mut power = z;
    let mut sum = 0.0;
    for k in (1..=LN_TERMS).step_by(2) {
        sum += power / f64::from(k);
        power *= z2;
    }
    f64::from(twos) * LN_2 + 2.0 * sum
}

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod tests {
    use super::*;

    fn triple(d: Distances) -> (u32, u32, usize) {
        (d.full, d.prefix, d.prefix_end)
    }

    #[test]
    fn gives_the_typescript_distances() {
        // distancesWithin, fullDistance and distances from suggest-distance.ts.
        let within = |a: &[u8], b: &[u8], most| triple(distances_within(a, b, most));
        assert_eq!(within(b"bolt", b"bolt", 65_535), (0, 0, 4));
        assert_eq!(within(b"lightnig", b"lightning", 800), (100, 100, 9));
        assert_eq!(
            within(b"snapcaster", b"snapcastermage", 300),
            (NOT_WITHIN, 0, 10)
        );
        assert_eq!(
            within(b"bolt", b"counterspell", 100),
            (NOT_WITHIN, NOT_WITHIN, 0)
        );
        assert_eq!(within(b"", b"bolt", 0), (400, 0, 0));
        assert_eq!(
            triple(distances(b"snapcaster", b"snapcastermage")),
            (400, 0, 10)
        );
        assert_eq!(triple(distances(b"bolt", b"counterspell")), (940, 300, 5));
        // Too long for the band, so the whole table.
        let (a, b) = ([b'a'; 70], b"ab".repeat(33));
        assert_eq!(triple(distances(&a, &b)), (3460, 2760, 1));
        assert_eq!(full_distance(&a, &b, 3459), NOT_WITHIN);
        assert_eq!(full_distance(b"thoughtsieze", b"thoughtseize", 400), 60);
        assert_eq!(full_distance(b"", b"bolt", 0), NOT_WITHIN);
        // Tight bounds that only a swap can meet: row i rises above most before row i+1 swaps.
        assert_eq!(full_distance(b"brainstrom", b"brainstorm", 60), 60);
        assert_eq!(full_distance(b"brainstrom", b"brainstorm", 59), NOT_WITHIN);
        assert_eq!(within(b"brainstrom", b"brainstorm", 60), (60, 60, 10));
        assert_eq!(within(b"brianstrom", b"brainstorm", 150), (120, 120, 10));
        assert_eq!(full_distance(b"brianstrom", b"brainstorm", 120), 120);
        assert_eq!(full_distance(b"brianstrom", b"brainstorm", 119), NOT_WITHIN);
        assert_eq!(full_distance(b"ab", b"ba", 60), 60);
        assert_eq!(full_distance(b"ab", b"ba", 59), NOT_WITHIN);
    }

    #[test]
    fn gives_the_typescript_likeness_and_log() {
        let typed = Trigrams::of(b"lightnig bolt");
        assert_eq!(typed.likeness(b"lightning bolt"), 0.705_882_352_941_176_5);
        assert_eq!(
            Trigrams::of(b"sol").likeness(b"sol ring"),
            0.444_444_444_444_444_4
        );
        assert_eq!(Trigrams::of(b"").likeness(b"sol"), 0.0);
        assert_eq!(steady_ln(50.0), 3.912_023_005_428_146);
        assert_eq!(steady_ln(7493.0), 8.921_724_530_364_31);
        assert_eq!(steady_ln(70_050.0), 11.156_964_551_765_153);
        assert_eq!(steady_ln(0.0), f64::NEG_INFINITY);
    }
}
