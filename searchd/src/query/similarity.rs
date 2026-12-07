//! pg_trgm's similarity and word_similarity over the ASCII trigrams of spaced names, in
//! float4 steps as Postgres works them out, and V8's Math.log for the suggest ranking.

/// pg_trgm's trigrams of a text as integers, repeats kept: a word is padded with two
/// spaces before and one after, and each run `a b c` is `a << 16 | b << 8 | c`. Units are
/// bytes for snapshot text and UTF-16 code units for typed text, as the client's
/// `charCodeAt` reads them.
pub fn trigrams(units: impl Iterator<Item = u32>, out: &mut Vec<i32>) {
    out.clear();
    let (mut a, mut b) = (32i32, 32i32);
    let mut in_word = false;
    for c in units.chain(std::iter::once(32)) {
        let c = c as i32;
        if c == 32 {
            if in_word {
                out.push(a << 16 | b << 8 | 32);
                in_word = false;
                (a, b) = (32, 32);
            }
            continue;
        }
        in_word = true;
        out.push(a << 16 | b << 8 | c);
        (a, b) = (b, c);
    }
}

/// A typed text's trigrams, sorted and without repeats.
pub fn trigram_set(text: &str) -> Vec<i32> {
    let mut out = Vec::new();
    trigrams(text.encode_utf16().map(u32::from), &mut out);
    out.sort_unstable();
    out.dedup();
    out
}

/// Scratch for the similarity functions, kept across calls.
#[derive(Default)]
pub struct Sim {
    list: Vec<i32>,
    index: Vec<usize>,
    others: Vec<i32>,
    last: Vec<isize>,
}

impl Sim {
    /// word_similarity(a, text) for a's sorted unique trigrams (trgm_op.c's
    /// calc_word_similarity without its flags).
    pub fn word_similarity(&mut self, a: &[i32], text: &[u8]) -> f32 {
        trigrams(text.iter().map(|&b| u32::from(b)), &mut self.list);
        let (ulen1, len2) = (a.len(), self.list.len());
        if ulen1 == 0 || len2 == 0 {
            return 0.0;
        }
        self.index.clear();
        self.others.clear();
        for &t in &self.list {
            let at = match a.binary_search(&t) {
                Ok(at) => at,
                Err(_) => {
                    let k = match self.others.iter().position(|&o| o == t) {
                        Some(k) => k,
                        None => {
                            self.others.push(t);
                            self.others.len() - 1
                        }
                    };
                    ulen1 + k
                }
            };
            self.index.push(at);
        }
        let total = ulen1 + self.others.len();
        self.last.clear();
        self.last.resize(total, -1);
        let (mut ulen2, mut count) = (0usize, 0usize);
        let mut lower = -1isize;
        let mut upper: isize;
        let mut best: f32 = 0.0;
        let ratio =
            |count: usize, ulen2: usize| (count as f64 / (ulen1 + ulen2 - count) as f64) as f32;
        for i in 0..len2 {
            let trg = self.index[i];
            let found = trg < ulen1;
            if lower >= 0 || found {
                if self.last[trg] < 0 {
                    ulen2 += 1;
                    if found {
                        count += 1;
                    }
                }
                self.last[trg] = i as isize;
            }
            if found {
                upper = i as isize;
                if lower == -1 {
                    lower = i as isize;
                    ulen2 = 1;
                }
                let mut current = ratio(count, ulen2);
                let (mut tmp_count, mut tmp_ulen2, prev_lower) = (count, ulen2, lower);
                // over the window as it stands now; `lower` moves inside, as in trgm_op.c
                for tmp_lower in prev_lower..=upper {
                    let tmp = ratio(tmp_count, tmp_ulen2);
                    if tmp > current {
                        current = tmp;
                        ulen2 = tmp_ulen2;
                        lower = tmp_lower;
                        count = tmp_count;
                    }
                    let tmp_trg = self.index[tmp_lower as usize];
                    if self.last[tmp_trg] == tmp_lower {
                        tmp_ulen2 -= 1;
                        if tmp_trg < ulen1 {
                            tmp_count -= 1;
                        }
                    }
                }
                if current > best {
                    best = current;
                }
                for tmp_lower in prev_lower..lower {
                    let tmp_trg = self.index[tmp_lower as usize];
                    if self.last[tmp_trg] == tmp_lower {
                        self.last[tmp_trg] = -1;
                    }
                }
            }
        }
        best
    }

    /// similarity(a, text) for a's sorted unique trigrams.
    pub fn similarity(&mut self, a: &[i32], text: &[u8]) -> f32 {
        trigrams(text.iter().map(|&b| u32::from(b)), &mut self.list);
        self.list.sort_unstable();
        self.list.dedup();
        let (na, nb) = (a.len(), self.list.len());
        if na == 0 || nb == 0 {
            return 0.0;
        }
        let (mut i, mut j, mut count) = (0, 0, 0usize);
        while i < na && j < nb {
            match a[i].cmp(&self.list[j]) {
                std::cmp::Ordering::Equal => {
                    count += 1;
                    i += 1;
                    j += 1;
                }
                std::cmp::Ordering::Less => i += 1,
                std::cmp::Ordering::Greater => j += 1,
            }
        }
        (count as f64 / (na + nb - count) as f64) as f32
    }
}

/// Rows of a trigram index holding at least `least` of the trigrams, in the order they
/// reach `least` (trgm.ts rowsWithInts).
pub fn rows_with(
    keys: &[u32],
    off: &[u32],
    items: &[u32],
    tris: &[i32],
    least: usize,
    rows: usize,
) -> Vec<u32> {
    let mut hits = vec![0u32; rows];
    let mut out = Vec::new();
    for &t in tris {
        let Ok(at) = u32::try_from(t)
            .map_err(|_| ())
            .and_then(|t| keys.binary_search(&t).map_err(|_| ()))
        else {
            continue;
        };
        for &row in &items[off[at] as usize..off[at + 1] as usize] {
            hits[row as usize] += 1;
            if hits[row as usize] as usize == least {
                out.push(row);
            }
        }
    }
    out
}

/// The fewest trigrams a row must share: `ceil(share * n)`, at least 1.
pub fn least_of(share: f64, n: usize) -> usize {
    ((share * n as f64 - 1e-9).ceil() as usize).max(1)
}

/// V8's Math.log (fdlibm e_log.c), so typo keys round as the TypeScript ranking's do.
#[allow(clippy::excessive_precision)]
pub fn fdlibm_log(x: f64) -> f64 {
    const LN2_HI: f64 = 6.93147180369123816490e-01;
    const LN2_LO: f64 = 1.90821492927058770002e-10;
    const TWO54: f64 = 1.80143985094819840000e+16;
    const LG1: f64 = 6.666666666666735130e-01;
    const LG2: f64 = 3.999999999940941908e-01;
    const LG3: f64 = 2.857142874366239149e-01;
    const LG4: f64 = 2.222219843214978396e-01;
    const LG5: f64 = 1.818357216161805012e-01;
    const LG6: f64 = 1.531383769920937332e-01;
    const LG7: f64 = 1.479819860511658591e-01;
    let mut x = x;
    let mut bits = x.to_bits();
    let mut hx = (bits >> 32) as i32;
    let lx = bits as u32;
    let mut k: i32 = 0;
    if hx < 0x0010_0000 {
        if ((hx & 0x7fff_ffff) as u32 | lx) == 0 {
            return f64::NEG_INFINITY;
        }
        if hx < 0 {
            return f64::NAN;
        }
        k -= 54;
        x *= TWO54;
        bits = x.to_bits();
        hx = (bits >> 32) as i32;
    }
    if hx >= 0x7ff0_0000 {
        return x + x;
    }
    k += (hx >> 20) - 1023;
    hx &= 0x000f_ffff;
    let i = (hx + 0x95f64) & 0x0010_0000;
    bits = (u64::from((hx | (i ^ 0x3ff0_0000)) as u32) << 32) | (x.to_bits() & 0xffff_ffff);
    x = f64::from_bits(bits);
    k += i >> 20;
    let f = x - 1.0;
    if (0x000f_ffff & (2 + hx)) < 3 {
        if f == 0.0 {
            if k == 0 {
                return 0.0;
            }
            let dk = f64::from(k);
            return dk * LN2_HI + dk * LN2_LO;
        }
        let r = f * f * (0.5 - 0.333_333_333_333_333_33 * f);
        if k == 0 {
            return f - r;
        }
        let dk = f64::from(k);
        return dk * LN2_HI - ((r - dk * LN2_LO) - f);
    }
    let s = f / (2.0 + f);
    let dk = f64::from(k);
    let z = s * s;
    let mut i = hx - 0x6147a;
    let w = z * z;
    let j = 0x6b851 - hx;
    let t1 = w * (LG2 + w * (LG4 + w * LG6));
    let t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
    i |= j;
    let r = t2 + t1;
    if i > 0 {
        let hfsq = 0.5 * f * f;
        if k == 0 {
            return f - (hfsq - s * (hfsq + r));
        }
        return dk * LN2_HI - ((hfsq - (s * (hfsq + r) + dk * LN2_LO)) - f);
    }
    if k == 0 {
        return f - s * (f - r);
    }
    dk * LN2_HI - ((s * (f - r) - dk * LN2_LO) - f)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logs_as_v8_does() {
        for x in [1.0, 2.0, 40001.0, 1234.5, 1e-300, 0.5, 7.0, 101.0] {
            let diff = (fdlibm_log(x) - x.ln()).abs();
            assert!(diff <= f64::EPSILON * x.ln().abs().max(1.0), "{x}");
        }
        assert_eq!(fdlibm_log(1.0), 0.0);
        assert_eq!(fdlibm_log(0.0), f64::NEG_INFINITY);
    }

    #[test]
    fn scores_as_pg_trgm_does() {
        let mut sim = Sim::default();
        let typed = trigram_set("lightning bolt");
        assert_eq!(sim.similarity(&typed, b"lightning bolt"), 1.0);
        assert_eq!(sim.word_similarity(&typed, b"lightning bolt"), 1.0);
        let typed = trigram_set("bolt");
        assert_eq!(sim.word_similarity(&typed, b"lightning bolt"), 1.0);
        assert!(sim.similarity(&typed, b"lightning bolt") < 0.5);
        let typed = trigram_set("lightnig");
        let w = sim.word_similarity(&typed, b"lightning bolt");
        assert!(w > 0.5 && w < 1.0, "{w}");
    }
}
