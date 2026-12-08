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

pub fn trigram_set(text: &str) -> Vec<i32> {
    let mut out = Vec::new();
    trigrams(text.encode_utf16().map(u32::from), &mut out);
    out.sort_unstable();
    out.dedup();
    out
}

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

pub fn least_of(share: f64, n: usize) -> usize {
    ((share * n as f64 - 1e-9).ceil() as usize).max(1)
}

#[cfg(test)]
mod tests {
    use super::*;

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
