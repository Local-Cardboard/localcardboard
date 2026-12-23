//! Scores the fuzzy pool: each typed word against each name word, and the whole folded name.

use super::*;

fn alpha_mask(text: &[u8]) -> u32 {
    let mut mask = 0;
    for &c in text {
        if c.is_ascii_lowercase() {
            mask |= 1 << (c - b'a');
        }
    }
    mask
}

fn prior_penalty(row: &NameRow) -> f64 {
    let raw = row.prior.map_or(UNRANKED, f64::from);
    let prior = if is_alias(row) {
        raw.max(10_000.0)
    } else {
        raw
    };
    0.0065 * steady_ln(prior + 50.0)
}

// Where a text sits in a buffer of texts.
#[derive(Clone, Copy, Default)]
struct Span {
    start: usize,
    end: usize,
}

fn keep(text: &mut Vec<u8>, letters: &[u8]) -> Span {
    let start = text.len();
    text.extend_from_slice(letters);
    Span {
        start,
        end: text.len(),
    }
}

// What the ranker compares of a typed text in one spelling. Most names are printed in
// American spelling and a few in British, so a name is compared with both spellings.
#[derive(Clone, Copy, Default)]
struct Spelling {
    text: Span,
    cost: u32,
    mask: u32,
    sound: Span,
    sound_mask: u32,
    skeleton: Span,
}

const BRITISH_COST: u32 = 5;

#[derive(Clone, Copy, Default)]
struct Spellings {
    typed: Spelling,
    american: Option<Spelling>,
}

impl Spellings {
    fn iter(&self) -> impl Iterator<Item = &Spelling> {
        [&self.typed].into_iter().chain(&self.american)
    }
}

fn spellings(typed: &[u8], most: usize, text: &mut Vec<u8>, letters: &mut Vec<u8>) -> Spellings {
    let mut read = |spelled: &[u8], cost: u32| {
        let spelled = &spelled[..spelled.len().min(most)];
        let kept = keep(text, spelled);
        magic_phonetic(spelled, letters);
        let sound = keep(text, letters);
        let sound_mask = alpha_mask(letters);
        consonant_skeleton(spelled, letters);
        Spelling {
            text: kept,
            cost,
            mask: alpha_mask(spelled),
            sound,
            sound_mask,
            skeleton: keep(text, letters),
        }
    };
    let mut american = Vec::new();
    Spellings {
        typed: read(typed, 0),
        american: british_normalize(typed, &mut american).then(|| read(&american, BRITISH_COST)),
    }
}

struct TypedWords<'p> {
    tf: &'p [u8],
    whole: Spellings,
    words: &'p [&'p [u8]],
    // Only the first MOST_TYPED_WORDS are read.
    spelled: [Spellings; MOST_TYPED_WORDS],
    total_weight: usize,
    text: Vec<u8>,
}

impl TypedWords<'_> {
    fn at(&self, span: Span) -> &[u8] {
        &self.text[span.start..span.end]
    }
}

fn typed_words<'p>(tf: &'p [u8], words: &'p [&'p [u8]]) -> TypedWords<'p> {
    let mut text = Vec::with_capacity(256);
    let mut letters = Vec::with_capacity(64);
    let whole = spellings(tf, 48, &mut text, &mut letters);
    let mut spelled = [Spellings::default(); MOST_TYPED_WORDS];
    for (each, word) in spelled.iter_mut().zip(words) {
        *each = spellings(word, usize::MAX, &mut text, &mut letters);
    }
    TypedWords {
        tf,
        whole,
        words,
        spelled,
        total_weight: words.iter().map(|word| word.len() + 1).sum(),
        text,
    }
}

#[derive(Clone, Copy)]
struct WordPair {
    sim: f64,
    cost: u32,
    typed: usize,
    named: usize,
    start: bool,
    sound: bool,
}

// Buffers score_fuzzy reuses from one name to the next.
struct Scratch {
    pairs: Vec<WordPair>,
    text: Vec<u8>,
    sounds: [Option<(Span, u32)>; NAME_WORDS],
    skeletons: [Option<Span>; NAME_WORDS],
    letters: Vec<u8>,
}

impl Scratch {
    fn new() -> Self {
        Scratch {
            pairs: Vec::with_capacity(MOST_TYPED_WORDS * NAME_WORDS),
            text: Vec::with_capacity(256),
            sounds: [None; NAME_WORDS],
            skeletons: [None; NAME_WORDS],
            letters: Vec::with_capacity(64),
        }
    }

    fn reset(&mut self) {
        self.pairs.clear();
        self.text.clear();
        self.sounds = [None; NAME_WORDS];
        self.skeletons = [None; NAME_WORDS];
    }

    // A name word's magicPhonetic and its letters, worked out once per name.
    fn sound(&mut self, cj: usize, word: &[u8]) -> (Span, u32) {
        if let Some(held) = self.sounds[cj] {
            return held;
        }
        magic_phonetic(word, &mut self.letters);
        let held = (
            keep(&mut self.text, &self.letters),
            alpha_mask(&self.letters),
        );
        self.sounds[cj] = Some(held);
        held
    }

    fn skeleton(&mut self, cj: usize, word: &[u8]) -> Span {
        if let Some(held) = self.skeletons[cj] {
            return held;
        }
        consonant_skeleton(word, &mut self.letters);
        let held = keep(&mut self.text, &self.letters);
        self.skeletons[cj] = Some(held);
        held
    }

    fn at(&self, span: Span) -> &[u8] {
        &self.text[span.start..span.end]
    }
}

impl<'c, 'a> Ranking<'_, 'c, 'a> {
    pub(super) fn fuzzy_fits(&mut self, clock: &Clock) -> Res<Vec<Placed<'c, 'a>>> {
        let (plan, c) = (self.plan, self.c);
        let Some(words) = plan.fuzzy_words else {
            return Ok(Vec::new());
        };
        if c.pool.is_empty() {
            return Ok(Vec::new());
        }
        let typed = typed_words(plan.typed_folded, words);
        let tf = plan.typed_folded;
        let qual_min = if tf.len() >= 10 { 0.44 } else { 0.48 };
        let mut found: Vec<Placed<'c, 'a>> = Vec::new();
        let mut scratch = Scratch::new();
        for (i, hit) in c.pool.iter().enumerate() {
            if i & 31 == 0 {
                clock.check()?;
            }
            let row = &hit.row;
            let penalty = prior_penalty(row);
            let bonus = (if row.is_front { 0.006 } else { 0.0 })
                + (if row.row_kind == ROW_KIND_CARD {
                    0.007
                } else {
                    0.0
                });
            let needed = qual_min - bonus - 1e-4;
            let mut meta = score_fuzzy(row, &typed, needed, penalty, bonus, &mut scratch);
            if meta.qual < qual_min {
                continue;
            }
            meta.first_word = hit.first_word;
            found.push(Placed {
                listed_key: Some(meta.rank_key),
                meta: Some(self.metas.len()),
                ..fit(row, FUZZY)
            });
            self.metas.push(meta);
        }
        found.sort_by(|a, b| {
            higher_first(a.listed_key, b.listed_key).then(a.row.rank.cmp(&b.row.rank))
        });
        Ok(found)
    }
}

fn most_confident_word_cost(length: usize) -> u32 {
    if length <= 2 {
        return 60;
    }
    if length <= 4 {
        return 100;
    }
    if length <= 6 {
        return 160;
    }
    if length <= 9 {
        return 210;
    }
    260
}

fn score_fuzzy(
    row: &NameRow,
    typed: &TypedWords,
    needed: f64,
    penalty: f64,
    bonus: f64,
    s: &mut Scratch,
) -> FuzzyMeta {
    let cf = &row.folded[..row.folded.len().min(60)];
    let tfc = &typed.tf[..typed.tf.len().min(48)];
    let q_words = typed.words;
    let q_len = q_words.len().min(MOST_TYPED_WORDS);
    let len_diff = tfc.len().abs_diff(cf.len());
    let folded_always = q_len == 1 || len_diff <= 4;
    let folded_if_good =
        folded_always || len_diff <= 8 || (cf.len() > tfc.len() && tfc.len() <= 14);

    let mut c_words: [&[u8]; NAME_WORDS] = [&[]; NAME_WORDS];
    let mut c_len = 0;
    for word in row
        .spaced
        .split(|&b| b == b' ')
        .filter(|word| !word.is_empty())
    {
        if c_len == NAME_WORDS {
            break;
        }
        c_words[c_len] = word;
        c_len += 1;
    }
    let mut q_used = [false; MOST_TYPED_WORDS];
    let mut c_used = [false; NAME_WORDS];
    let mut q_match: [Option<usize>; MOST_TYPED_WORDS] = [None; MOST_TYPED_WORDS];
    let mut q_sim = [0.0f64; MOST_TYPED_WORDS];
    let mut q_cost = [9999u32; MOST_TYPED_WORDS];
    let mut q_start = [false; MOST_TYPED_WORDS];
    let mut q_sound = [false; MOST_TYPED_WORDS];
    let mut unmatched_q = q_len;
    let mut unmatched_c = c_len;
    for cj in 0..c_len {
        for qi in 0..q_len {
            if !q_used[qi] && q_words[qi] == c_words[cj] {
                q_used[qi] = true;
                c_used[cj] = true;
                q_match[qi] = Some(cj);
                q_sim[qi] = 1.0;
                q_cost[qi] = 0;
                unmatched_q -= 1;
                unmatched_c -= 1;
                break;
            }
        }
    }

    if unmatched_q > 0 && unmatched_c > 0 {
        s.reset();
        let mut c_masks = [0u32; NAME_WORDS];
        for (mask, word) in c_masks.iter_mut().zip(&c_words[..c_len]) {
            *mask = alpha_mask(word);
        }
        let mut most_sum = typed.total_weight as f64;
        for qi in 0..q_len {
            if q_used[qi] {
                continue;
            }
            let is_last = qi + 1 == q_len;
            let mut q_best = 0.0f64;
            for spelling in typed.spelled[qi].iter() {
                let qw = typed.at(spelling.text);
                let british_cost = spelling.cost;
                let qm = spelling.mask;
                let q_sound_text = typed.at(spelling.sound);
                let q_sound_mask = spelling.sound_mask;
                let q_skeleton = typed.at(spelling.skeleton);
                for cj in 0..c_len {
                    if c_used[cj] {
                        continue;
                    }
                    let cw = c_words[cj];
                    let cm = c_masks[cj];
                    // The word as typed was matched above, so this is its American spelling.
                    if qw == cw {
                        s.pairs.push(WordPair {
                            sim: 0.99,
                            cost: british_cost,
                            typed: qi,
                            named: cj,
                            start: false,
                            sound: false,
                        });
                        q_best = q_best.max(0.99);
                        continue;
                    }
                    if qw.len() <= 2 && is_last && cw.starts_with(qw) {
                        let tail = ((cw.len() - qw.len()) as f64 * 0.01).min(0.08);
                        let sim = 0.92 - tail;
                        s.pairs.push(WordPair {
                            sim,
                            cost: 12,
                            typed: qi,
                            named: cj,
                            start: true,
                            sound: false,
                        });
                        q_best = q_best.max(sim);
                        continue;
                    }
                    let shared = (qm & cm).count_ones() as usize;
                    if shared == 0 && qw.len() >= 2 && cw.len() >= 2 {
                        continue;
                    }
                    if q_len > 1 && qw.len() >= 4 && cw.len() >= 4 {
                        let fewest = qw.len().min(cw.len());
                        if !is_last {
                            if qw.len() > cw.len() + 4 || cw.len() > qw.len() + 5 {
                                continue;
                            }
                            if shared * 3 < fewest {
                                continue;
                            }
                        } else if qw.len() > cw.len() + 4 || shared * 3 < fewest {
                            continue;
                        }
                    }
                    let word_bound = (qw.len().max(cw.len()) * 78 + 80).min(800) as u32;
                    let exact_start = qw.len() < cw.len() && cw.starts_with(qw);
                    let needs_start = !exact_start
                        && qw.len() < cw.len()
                        && (is_last || q_len == 1)
                        && qw.len() >= 3;
                    let (fd, pd, start_end) = if exact_start {
                        let mut d = 0;
                        for k in qw.len()..cw.len() {
                            d += if k > 0 && cw[k] == cw[k - 1] { 40 } else { 100 };
                        }
                        let fd = if d <= word_bound { d } else { NOT_WITHIN };
                        (fd, 0, qw.len())
                    } else if needs_start {
                        let got = distances_within(qw, cw, word_bound);
                        (got.full, got.prefix, got.prefix_end)
                    } else {
                        let skip_full =
                            (qm & !cm).count_ones().max((cm & !qm).count_ones()) * 40 > word_bound;
                        let fd = if skip_full {
                            NOT_WITHIN
                        } else {
                            full_distance(qw, cw, word_bound)
                        };
                        (fd, NOT_WITHIN, 0)
                    };
                    let mut full_cost = if fd < NOT_WITHIN {
                        fd + british_cost
                    } else {
                        NOT_WITHIN
                    };
                    let start_cost = if pd < NOT_WITHIN {
                        pd + british_cost
                    } else {
                        NOT_WITHIN
                    };

                    let mut sound_exact = false;
                    let mut best_full_cost = full_cost;
                    if full_cost > 35
                        && qw.len() >= 3
                        && cw.len() >= 3
                        && qw.len().abs_diff(cw.len()) <= 4
                    {
                        let can_sound_equal = !q_sound_text.is_empty()
                            && sound_first_letter(cw) == Some(q_sound_text[0]);
                        let can_sound_near =
                            can_sound_equal && full_cost > 120 && qw.len() >= 4 && cw.len() >= 4;
                        if can_sound_equal || can_sound_near {
                            let (sound, sound_mask) = s.sound(cj, cw);
                            let c_sound = s.at(sound);
                            if can_sound_equal && q_sound_text == c_sound {
                                sound_exact = true;
                                if full_cost >= NOT_WITHIN {
                                    full_cost = distances(qw, cw).full + british_cost;
                                }
                                best_full_cost = best_full_cost.min(35 + full_cost / 6);
                            } else if can_sound_near
                                && q_sound_text.len().abs_diff(c_sound.len()) <= 2
                                && (q_sound_mask & !sound_mask).count_ones() <= 3
                                && (sound_mask & !q_sound_mask).count_ones() <= 3
                            {
                                let sound_cost = full_distance(q_sound_text, c_sound, 150);
                                if sound_cost <= 150 {
                                    best_full_cost = best_full_cost.min(65 + sound_cost);
                                }
                            }
                        }
                        if !sound_exact
                            && q_skeleton.len() >= 3
                            && skeleton_first_letter(cw) == Some(q_skeleton[0])
                        {
                            let skeleton = s.skeleton(cj, cw);
                            if q_skeleton == s.at(skeleton) {
                                if full_cost >= NOT_WITHIN {
                                    full_cost = distances(qw, cw).full + british_cost;
                                }
                                best_full_cost = best_full_cost.min(55 + full_cost / 3);
                            }
                        }
                    }

                    let full_denom = qw.len().max(cw.len()).max(2);
                    let full_sim = if best_full_cost < NOT_WITHIN {
                        (1.0 - f64::from(best_full_cost) / 100.0 / full_denom as f64).max(0.0)
                    } else {
                        0.0
                    };
                    let mut best_sim = full_sim;
                    let mut best_cost = best_full_cost;
                    let mut used_start = false;
                    if qw.len() < cw.len() {
                        if exact_start {
                            let start_price: u32 = if is_last || q_len == 1 { 12 } else { 24 };
                            let tail = ((cw.len() - qw.len()) as f64 * 0.01).min(0.08);
                            let sim = (1.0
                                - f64::from(start_price) / 100.0 / qw.len().max(2) as f64
                                - tail)
                                .max(0.0);
                            if sim > best_sim {
                                best_sim = sim;
                                best_cost = start_price;
                                used_start = true;
                            }
                        } else if needs_start && start_end >= 3 && start_cost < NOT_WITHIN {
                            let start_price = start_cost + 45;
                            let denom = qw.len().max(start_end).max(3);
                            let tail =
                                (cw.len().saturating_sub(start_end) as f64 * 0.016).min(0.09);
                            let sim = (1.0 - f64::from(start_price) / 100.0 / denom as f64 - tail)
                                .max(0.0);
                            if sim > best_sim {
                                best_sim = sim;
                                best_cost = start_price;
                                used_start = true;
                            }
                        }
                    }
                    if best_sim > 0.15 {
                        s.pairs.push(WordPair {
                            sim: best_sim,
                            cost: best_cost,
                            typed: qi,
                            named: cj,
                            start: used_start,
                            sound: sound_exact,
                        });
                        if best_sim > q_best {
                            q_best = best_sim;
                        }
                    }
                }
            }
            if q_len >= 2 && needed > 0.0 {
                most_sum -= (q_words[qi].len() + 1) as f64 * (1.0 - q_best);
                let most_word_qual = most_sum / typed.total_weight as f64 + 0.075;
                let folded_ruled_out = !folded_if_good || (!folded_always && most_word_qual < 0.45);
                if folded_ruled_out && 0.97 * most_word_qual < needed {
                    return FuzzyMeta::default();
                }
            }
        }
        s.pairs.sort_by(|a, b| {
            sign(b.sim - a.sim)
                .then(a.cost.cmp(&b.cost))
                .then(a.named.cmp(&b.named))
                .then(a.typed.cmp(&b.typed))
        });
        for pair in &s.pairs {
            if q_used[pair.typed] || c_used[pair.named] {
                continue;
            }
            q_used[pair.typed] = true;
            c_used[pair.named] = true;
            q_match[pair.typed] = Some(pair.named);
            q_sim[pair.typed] = pair.sim;
            q_cost[pair.typed] = pair.cost;
            q_start[pair.typed] = pair.start;
            q_sound[pair.typed] = pair.sound;
        }
    }

    let mut weighted_sum = 0.0;
    let mut total_weight = 0;
    let mut all_covered = true;
    let mut all_exact = q_len > 0;
    let mut most_short_word_cost = 0;
    for qi in 0..q_len {
        let length = q_words[qi].len();
        let weight = length + 1;
        total_weight += weight;
        weighted_sum += weight as f64 * q_sim[qi];
        let most = most_confident_word_cost(length);
        if length >= 3 {
            if q_sim[qi] < 0.6 || (q_cost[qi] > most && !q_sound[qi]) {
                all_covered = false;
            }
        } else if length == 2 && q_cost[qi] > 65 {
            all_covered = false;
        }
        if length <= 4 && q_cost[qi] > most_short_word_cost {
            most_short_word_cost = q_cost[qi];
        }
        if q_cost[qi] > 0 || q_start[qi] {
            all_exact = false;
        }
    }
    let word_match = if total_weight > 0 {
        weighted_sum / total_weight as f64
    } else {
        0.0
    };

    let mut extra_penalty = 0.0;
    let mut has_extra_words = false;
    for cj in 0..c_len {
        if c_used[cj] {
            continue;
        }
        has_extra_words = true;
        extra_penalty += if is_stopword(c_words[cj]) {
            0.002
        } else {
            0.008
        };
    }
    let mut word_qual = (word_match - f64::min(extra_penalty, 0.036)).max(0.0);
    if q_len > 0 && q_match[0] == Some(0) && q_sim[0] >= 0.55 {
        word_qual += 0.05;
    }
    if q_len >= 2 {
        let mut in_order = true;
        let mut previous = 0;
        let mut seen_any = false;
        for &cj in &q_match[..q_len] {
            let Some(cj) = cj else {
                continue;
            };
            if seen_any && cj <= previous {
                in_order = false;
                break;
            }
            previous = cj;
            seen_any = true;
        }
        if in_order && seen_any {
            word_qual += 0.025;
        }
    }

    let fold = FoldedInput {
        cf,
        tfc,
        q_len,
        word_qual,
        needed,
        folded_always,
        folded_if_good,
    };
    let mut folded = folded_score(&fold, typed, &typed.whole.typed, s);
    if let Some(american) = &typed.whole.american {
        let score = folded_score(&fold, typed, american, s);
        if score.qual > folded.qual {
            folded = score;
        }
    }
    let folded_qual = folded.qual;
    let (primary, secondary) = if word_qual >= folded_qual {
        (word_qual, folded_qual)
    } else {
        (folded_qual, word_qual)
    };
    let secondary_weight = if folded.likeness >= 0.7 { 0.14 } else { 0.03 };
    let qual =
        ((1.0 - secondary_weight) * primary + secondary_weight * secondary + 0.04 * secondary)
            .min(1.08)
            + bonus;

    let mut sounds_like_first_word = false;
    let mut matched_first_word = false;
    let mut matched_first_word_start = false;
    let mut best_single_cost = folded.full_cost;
    if q_len == 1
        && let Some(cj) = q_match[0]
    {
        best_single_cost = best_single_cost.min(q_cost[0]);
        if cj == 0 {
            matched_first_word = true;
            matched_first_word_start = q_start[0];
            if q_sound[0] {
                sounds_like_first_word = true;
            }
        }
    }
    let whole_folded_match = if q_len >= 2 {
        folded.likeness >= 0.8 && (folded.full_cost <= 120 || folded.sound_exact)
    } else {
        folded.likeness >= 0.76
            && (folded.full_cost <= 210
                || (tfc.len() >= 10 && folded.full_cost <= 300)
                || folded.sound_exact)
    };

    FuzzyMeta {
        qual,
        word_match,
        rank_key: qual - penalty,
        folded_cost: folded.full_cost,
        folded_likeness: folded.likeness,
        all_words_covered: all_covered,
        all_words_exact: all_exact,
        sounds_like_first_word,
        matched_first_word,
        matched_first_word_start,
        best_single_cost,
        name_word_count: c_len,
        whole_folded_match,
        has_extra_words,
        most_short_word_cost,
        first_word: None,
    }
}

struct FoldedScore {
    full_cost: u32,
    likeness: f64,
    sound_exact: bool,
    qual: f64,
}

struct FoldedInput<'x> {
    cf: &'x [u8],
    tfc: &'x [u8],
    q_len: usize,
    word_qual: f64,
    needed: f64,
    folded_always: bool,
    folded_if_good: bool,
}

fn folded_score(
    input: &FoldedInput,
    typed: &TypedWords,
    spelling: &Spelling,
    s: &mut Scratch,
) -> FoldedScore {
    let &FoldedInput {
        cf,
        tfc,
        q_len,
        word_qual,
        needed,
        folded_always,
        folded_if_good,
    } = input;
    let tf_eval = typed.at(spelling.text);
    let british_cost = spelling.cost;
    let mut out = FoldedScore {
        full_cost: NOT_WITHIN,
        likeness: 0.0,
        sound_exact: false,
        qual: 0.0,
    };
    if !(folded_always || (word_qual >= 0.65 && folded_if_good)) {
        return out;
    }
    let max_length = tf_eval.len().max(cf.len()).max(1);
    let per_letter = if q_len >= 2 { 58 } else { 68 };
    let mut bound = (max_length * per_letter + 120).min(1200) as u32;
    if 1.04 * word_qual < needed {
        let least = f64::min(
            (needed - 0.07 * word_qual) / 0.97,
            (needed - 0.18 * word_qual) / 0.86,
        );
        if least > 1.045 {
            return out;
        }
        let needed_sim = (least - 0.045).max(0.0);
        let dynamic = ((1.0 - needed_sim).max(0.0) * max_length as f64 * 100.0).ceil() + 5.0;
        if dynamic < f64::from(bound) {
            bound = dynamic as u32;
        }
    }
    let cf_mask = alpha_mask(cf);
    let missing_typed = (spelling.mask & !cf_mask).count_ones() as usize;
    let shorter = tf_eval.len().saturating_sub(cf.len());
    let use_full = q_len >= 2 && (cf.len() <= tf_eval.len() + 2 || word_qual >= 0.55);
    let mut fd = NOT_WITHIN;
    let mut fp = NOT_WITHIN;
    let mut fj = 0;
    if missing_typed.max(shorter) * 40 > bound as usize {
        // Too many letters differ for any distance within the bound.
    } else if use_full {
        let missing_name = (cf_mask & !spelling.mask).count_ones();
        fd = if missing_name * 40 > bound {
            NOT_WITHIN
        } else {
            full_distance(tf_eval, cf, bound)
        };
    } else {
        let got = distances_within(tf_eval, cf, bound);
        fd = got.full;
        fp = got.prefix;
        fj = got.prefix_end;
    }
    out.full_cost = if fd < NOT_WITHIN {
        fd + british_cost
    } else {
        NOT_WITHIN
    };
    let prefix_cost = if fp < NOT_WITHIN {
        fp + british_cost
    } else {
        NOT_WITHIN
    };
    out.likeness = if out.full_cost < NOT_WITHIN {
        (1.0 - f64::from(out.full_cost) / 100.0 / max_length as f64).max(0.0)
    } else {
        0.0
    };
    if out.full_cost > 60 && tf_eval.len() >= 4 && tf_eval.len().abs_diff(cf.len()) <= 8 {
        let mut matched_sound = false;
        let sound = typed.at(spelling.sound);
        if !sound.is_empty() && sound_first_letter(cf) == Some(sound[0]) {
            magic_phonetic(cf, &mut s.letters);
            if sound == s.letters.as_slice() {
                matched_sound = true;
                out.sound_exact = true;
                if out.full_cost >= NOT_WITHIN {
                    out.full_cost = distances(tf_eval, cf).full + british_cost;
                }
                let sound_sim = (0.91 - 0.015 * (f64::from(out.full_cost) / 100.0)).max(0.84);
                if sound_sim > out.likeness {
                    out.likeness = sound_sim;
                }
            }
        }
        let skeleton = typed.at(spelling.skeleton);
        if !matched_sound
            && skeleton.len() >= 4
            && skeleton_first_letter(cf) == Some(skeleton[0])
            && {
                consonant_skeleton(cf, &mut s.letters);
                skeleton == s.letters.as_slice()
            }
        {
            if out.full_cost >= NOT_WITHIN {
                out.full_cost = distances(tf_eval, cf).full + british_cost;
            }
            let discounted = (55 + out.full_cost / 3).min(out.full_cost);
            let skeleton_sim = (1.0 - f64::from(discounted) / 100.0 / max_length as f64).max(0.0);
            if skeleton_sim > out.likeness {
                out.likeness = skeleton_sim;
            }
        }
    }
    let mut start_sim = 0.0;
    if tfc.len() >= 3 && fj >= 3 && prefix_cost < NOT_WITHIN {
        let raw = (1.0 - f64::from(prefix_cost) / 100.0 / tfc.len().max(fj) as f64).max(0.0);
        start_sim = (raw - (0.01 * cf.len().saturating_sub(fj) as f64).min(0.11)).max(0.0);
    }
    let whole_bonus = if out.likeness >= 0.8 { 0.045 } else { 0.0 };
    out.qual = (out.likeness + whole_bonus).max(start_sim);
    out
}
