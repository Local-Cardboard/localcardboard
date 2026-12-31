//! Arithmetic on whole bitsets. Each kernel is compiled twice, plainly and for a CPU with
//! AVX2 and BMI2, and the CPU it runs on picks one. Both give the same bits.

use std::sync::LazyLock;

use super::decimal::F64Test;

/// Moves scattered bits together and back, as `pext` and `pdep` do.
trait Cpu {
    /// The bits of `x` under `mask`, packed from bit 0.
    fn gather(x: u64, mask: u64) -> u64;
    /// The low bits of `x`, one to each bit of `mask`.
    fn scatter(x: u64, mask: u64) -> u64;
}

struct Any;

impl Cpu for Any {
    #[inline(always)]
    fn gather(x: u64, mut mask: u64) -> u64 {
        let (mut out, mut bit) = (0, 1);
        while mask != 0 {
            if x & mask.isolate_lowest_one() != 0 {
                out |= bit;
            }
            mask &= mask - 1;
            bit <<= 1;
        }
        out
    }

    #[inline(always)]
    fn scatter(mut x: u64, mut mask: u64) -> u64 {
        let mut out = 0;
        while mask != 0 {
            if x & 1 != 0 {
                out |= mask.isolate_lowest_one();
            }
            mask &= mask - 1;
            x >>= 1;
        }
        out
    }
}

#[cfg(target_arch = "x86_64")]
struct Wide;

#[cfg(target_arch = "x86_64")]
impl Cpu for Wide {
    #[inline(always)]
    fn gather(x: u64, mask: u64) -> u64 {
        // SAFETY: only kernels compiled for BMI2 use `Wide`, and `wide` checks for it first.
        unsafe { std::arch::x86_64::_pext_u64(x, mask) }
    }

    #[inline(always)]
    fn scatter(x: u64, mask: u64) -> u64 {
        // SAFETY: as in `gather`.
        unsafe { std::arch::x86_64::_pdep_u64(x, mask) }
    }
}

#[cfg(target_arch = "x86_64")]
fn wide() -> bool {
    static WIDE: LazyLock<bool> = LazyLock::new(|| {
        is_x86_feature_detected!("avx2")
            && is_x86_feature_detected!("bmi1")
            && is_x86_feature_detected!("bmi2")
            && is_x86_feature_detected!("popcnt")
    });
    *WIDE
}

macro_rules! kernels {
    ($(
        $(#[$doc:meta])*
        pub fn $name:ident<$cpu:ident>($($arg:ident: $ty:ty),* $(,)?) $(-> $ret:ty)? $body:block
    )*) => {
        $(
            $(#[$doc])*
            pub fn $name($($arg: $ty),*) $(-> $ret)? {
                #[inline(always)]
                fn kernel<$cpu: Cpu>($($arg: $ty),*) $(-> $ret)? $body

                #[cfg(target_arch = "x86_64")]
                {
                    #[target_feature(enable = "avx2,bmi1,bmi2,popcnt")]
                    fn wide_kernel($($arg: $ty),*) $(-> $ret)? {
                        kernel::<Wide>($($arg),*)
                    }
                    if wide() {
                        // SAFETY: `wide` found the features this kernel is compiled for.
                        return unsafe { wide_kernel($($arg),*) };
                    }
                }
                kernel::<Any>($($arg),*)
            }
        )*
    };
}

kernels! {
    pub fn count<C>(bits: &[u64]) -> usize {
        bits.iter().map(|word| word.count_ones() as usize).sum()
    }

    /// How many words from the first it takes to hold `least` bits, or None if all of them
    /// hold fewer.
    pub fn words_with<C>(bits: &[u64], least: usize) -> Option<usize> {
        let mut held = 0;
        let last = bits.iter().position(|word| {
            held += word.count_ones() as usize;
            held >= least
        });
        last.map(|w| w + 1)
    }

    /// The bits `a` and `b` both have.
    pub fn both<C>(a: &[u64], b: &[u64]) -> Vec<u64> {
        a.iter().zip(b).map(|(a, b)| a & b).collect()
    }

    /// Keeps the bits of `bits` that `with` has too.
    pub fn and<C>(bits: &mut [u64], with: &[u64]) {
        for (word, with) in bits.iter_mut().zip(with) {
            *word &= with;
        }
    }

    /// Drops the bits of `bits` that `without` has.
    pub fn and_not<C>(bits: &mut [u64], without: &[u64]) {
        for (word, without) in bits.iter_mut().zip(without) {
            *word &= !without;
        }
    }

    /// The rows whose value is from `from` up to, but not including, `to`.
    pub fn within<C>(values: &[i64], from: i64, to: i64) -> Vec<u64> {
        rows_within(values, from, to)
    }

    /// `within` for a column of smaller numbers.
    pub fn small_within<C>(values: &[i32], from: i64, to: i64) -> Vec<u64> {
        rows_within(values, from, to)
    }

    /// The rows whose `i32` value equals `target`.
    pub fn small_eq<C>(values: &[i32], target: i32) -> Vec<u64> {
        rows_where_i32(values, |v| v == target)
    }

    /// The rows whose `i32` value is non-negative and not equal to `unwanted`.
    pub fn small_ne_nonneg<C>(values: &[i32], unwanted: i32) -> Vec<u64> {
        rows_where_i32(values, |v| (v >= 0) & (v != unwanted))
    }

    /// The rows whose `f64` value satisfies `test`.
    pub fn f64_matching<C>(values: &[f64], test: F64Test) -> Vec<u64> {
        match test {
            F64Test::Never => vec![0; values.len().div_ceil(64)],
            F64Test::NotNan => rows_where_f64(values, |v| !v.is_nan()),
            F64Test::Eq(f) => rows_where_f64(values, |v| v == f),
            F64Test::Ne(f) => rows_where_f64(values, |v| (v < f) | (v > f)),
            F64Test::Lt(f) => rows_where_f64(values, |v| v < f),
            F64Test::Le(f) => rows_where_f64(values, |v| v <= f),
            F64Test::Gt(f) => rows_where_f64(values, |v| v > f),
            F64Test::Ge(f) => rows_where_f64(values, |v| v >= f),
        }
    }

    /// Adds the bits of `with` to `bits`.
    pub fn or<C>(bits: &mut [u64], with: &[u64]) {
        for (word, with) in bits.iter_mut().zip(with) {
            *word |= with;
        }
    }

    /// The first row `rows` holds in each run, and how many runs that is. `open` lists the
    /// words no run ends in.
    ///
    /// Adding a run's first row to the rows it doesn't hold carries up to the first row it
    /// does. A run's last row counts as held, which stops the carry there. Each word is
    /// added on its own, then takes the carry of the word before.
    pub fn first_of_runs<C>(
        rows: &[u64],
        first: &[u64],
        last: &[u64],
        open: &[usize],
    ) -> (Vec<u64>, usize) {
        let mut firsts = vec![0; rows.len()];
        // Each word's carry, one place along.
        let mut carries = vec![0; rows.len() + 1];
        for ((((sum, carry), &held), &first), &last) in (firsts.iter_mut())
            .zip(&mut carries[1..])
            .zip(rows)
            .zip(first)
            .zip(last)
        {
            let free = !(held | last);
            *sum = free.wrapping_add(first);
            *carry = (free & !*sum) >> 63;
        }
        for &w in open {
            if firsts[w] == !0 {
                carries[w + 1] = carries[w];
            }
        }
        let mut count = 0;
        for ((sum, &carry), &held) in firsts.iter_mut().zip(&carries).zip(rows) {
            *sum = sum.wrapping_add(carry) & held;
            count += u64::from(sum.count_ones());
        }
        (firsts, count as usize)
    }

    /// For each word, the bits of `bits` at `held`, packed one word after another.
    pub fn pack<C>(bits: &[u64], held: &[u64]) -> Vec<u64> {
        let mut packed = Packed::new(bits.len());
        for (&word, &held) in bits.iter().zip(held) {
            packed.push(C::gather(word, held), held.count_ones());
        }
        packed.bits
    }

    /// Undoes `pack`: puts packed bits back at `held`.
    pub fn unpack<C>(packed: &[u64], held: &[u64]) -> Vec<u64> {
        let mut at = 0;
        held.iter()
            .map(|&held| {
                let word = C::scatter(from(packed, at), held);
                at += held.count_ones() as usize;
                word
            })
            .collect()
    }

    /// The rows of each run `packed` picks, given the last row of every run and one packed
    /// bit per run at its `first` row.
    ///
    /// Adding a picked run's first row to the rows before its last carries through them all
    /// and stops at the last. That leaves the run looking like `last`, and any other run
    /// looking like its opposite.
    pub fn fill_runs<C>(packed: &[u64], first: &[u64], last: &[u64]) -> Vec<u64> {
        let (mut at, mut carry) = (0, false);
        first
            .iter()
            .zip(last)
            .map(|(&first, &last)| {
                let picked = C::scatter(from(packed, at), first);
                at += first.count_ones() as usize;
                let sum;
                (sum, carry) = (!last).carrying_add(picked, carry);
                !(sum ^ last)
            })
            .collect()
    }

    /// One packed bit per run: whether `rows` holds any of it.
    pub fn pack_runs<C>(rows: &[u64], first: &[u64], last: &[u64]) -> Vec<u64> {
        let mut packed = Packed::new(rows.len());
        let mut carry = false;
        for ((&held, &first), &last) in rows.iter().zip(first).zip(last) {
            let sum;
            // As in `first_of_runs`. The carry reaches a run's last row unless a row before
            // it is held.
            (sum, carry) = (!(held | last)).carrying_add(first, carry);
            packed.push(C::gather(!sum | held, last), last.count_ones());
        }
        packed.bits
    }
}

#[inline(always)]
fn rows_within<V: Copy + Into<i64>>(values: &[V], from: i64, to: i64) -> Vec<u64> {
    let mut rows = vec![0; values.len().div_ceil(64)];
    for (row, values) in rows.iter_mut().zip(values.chunks(64)) {
        let mut held = [0; 64];
        for (held, &value) in held.iter_mut().zip(values) {
            let value = value.into();
            *held = u8::from((value >= from) & (value < to));
        }
        for (at, &eight) in held.as_chunks().0.iter().enumerate() {
            // Multiplying gathers the eight bytes' low bits in the highest byte.
            let bits = u64::from_le_bytes(eight).wrapping_mul(0x0102_0408_1020_4080) >> 56;
            *row |= bits << (8 * at);
        }
    }
    rows
}

#[inline(always)]
fn rows_where_i32(values: &[i32], pred: impl Fn(i32) -> bool) -> Vec<u64> {
    let mut rows = vec![0; values.len().div_ceil(64)];
    for (row, values) in rows.iter_mut().zip(values.chunks(64)) {
        let mut held = [0u8; 64];
        for (held, &value) in held.iter_mut().zip(values) {
            *held = u8::from(pred(value));
        }
        for (at, &eight) in held.as_chunks().0.iter().enumerate() {
            let bits = u64::from_le_bytes(eight).wrapping_mul(0x0102_0408_1020_4080) >> 56;
            *row |= bits << (8 * at);
        }
    }
    rows
}

#[inline(always)]
fn rows_where_f64(values: &[f64], pred: impl Fn(f64) -> bool) -> Vec<u64> {
    let mut rows = vec![0; values.len().div_ceil(64)];
    for (row, values) in rows.iter_mut().zip(values.chunks(64)) {
        let mut held = [0u8; 64];
        for (held, &value) in held.iter_mut().zip(values) {
            *held = u8::from(pred(value));
        }
        for (at, &eight) in held.as_chunks().0.iter().enumerate() {
            let bits = u64::from_le_bytes(eight).wrapping_mul(0x0102_0408_1020_4080) >> 56;
            *row |= bits << (8 * at);
        }
    }
    rows
}

struct Packed {
    bits: Vec<u64>,
    at: usize,
}

impl Packed {
    fn new(words: usize) -> Packed {
        Packed {
            bits: vec![0; words + 2],
            at: 0,
        }
    }

    /// Adds the low `count` bits of `bits`, where every higher bit is 0.
    #[inline(always)]
    fn push(&mut self, bits: u64, count: u32) {
        let (word, shift) = (self.at / 64, self.at % 64);
        self.bits[word] |= bits << shift;
        self.bits[word + 1] |= bits >> 1 >> (63 - shift);
        self.at += count as usize;
    }
}

/// The 64 bits from bit `at` on, of bits with a spare word at the end.
#[inline(always)]
fn from(bits: &[u64], at: usize) -> u64 {
    let (word, shift) = (at / 64, at % 64);
    let words = &bits[word..word + 2];
    words[0] >> shift | words[1] << 1 << (63 - shift)
}

#[cfg(test)]
mod laws;

#[cfg(kani)]
pub(super) mod proofs;
