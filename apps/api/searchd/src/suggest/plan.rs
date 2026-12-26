//! What the suggester looks up for a typed text: planOf in src/lib/search/suggest-plan.ts.

use std::collections::HashSet;

use super::index::range_low;
use super::keys::{self, kind};

pub const LIST_SIZE_PREFIX: usize = 64;
pub const LIST_SIZE_WORDS: usize = 64;
pub const LIST_SIZE_OUT_OF_ORDER: usize = 32;
pub const LIST_SIZE_INFIX: usize = 32;
pub const LIST_SIZE_TWO_LETTER_INFIX: usize = 64;
pub const LIST_SIZE_FUZZY_POOL: usize = 64;

const ACRONYM_FEWEST: usize = 3;
const ACRONYM_MOST: usize = 6;
const FUZZY_WORDS: usize = 8;

pub const NO_LIMIT: u32 = 1_000_000;
pub const WHOLE_WORD_STRENGTH: u32 = 100;
pub const COVERED_WORD_BONUS: i64 = 3_200_000;
pub const LAST_WORD_BONUS: i64 = 7_500_000;

const STOPWORDS: [&[u8]; 13] = [
    b"the", b"of", b"to", b"and", b"in", b"at", b"on", b"for", b"a", b"by", b"with", b"from",
    b"into",
];

pub fn is_stopword(word: &[u8]) -> bool {
    STOPWORDS.contains(&word)
}

/// How a word probe finds vocabulary words.
pub mod probe {
    pub const WORD: u8 = 0;
    pub const LONGER: u8 = 1;
    pub const STARTING: u8 = 2;
    pub const KEY: u8 = 3;
}

/// How a whole-name probe finds names.
pub mod name_probe {
    pub const FOLDED: u8 = 0;
    pub const NAME_KEY: u8 = 1;
    pub const WORD: u8 = 2;
    pub const WORD_KEY: u8 = 3;
}

const WEIGHT_FOLDED: i64 = 16_000_000;
const WEIGHT_NAME_DELETE: i64 = 13_000_000;
const WEIGHT_WORD: i64 = 14_000_000;
const WEIGHT_WORD_DELETE: i64 = 12_000_000;
const WEIGHT_DELETE_FOLDED: i64 = 13_000_000;
const WEIGHT_DELETE_NAME_DELETE: i64 = 11_000_000;
const WEIGHT_DELETE_WORD: i64 = 12_000_000;
const WEIGHT_DELETE_WORD_DELETE: i64 = 10_500_000;
const WEIGHT_NAME_PHONETIC: i64 = 11_500_000;
const WEIGHT_WORD_PHONETIC: i64 = 11_000_000;
const WEIGHT_NAME_SKELETON: i64 = 10_500_000;
const WEIGHT_WORD_SKELETON: i64 = 10_000_000;

/// What the daemon was asked: SuggestQuery in suggest-plan.ts.
pub struct Query<'q> {
    pub typed_folded: &'q [u8],
    pub typed_spaced: &'q [u8],
    pub read_words: Vec<&'q [u8]>,
    pub marked_words: Vec<&'q [u8]>,
    pub joined_by_or: bool,
}

pub struct Plan<'q> {
    pub typed_folded: &'q [u8],
    pub typed_spaced: &'q [u8],
    pub words: Vec<&'q [u8]>,
    pub raw_word_count: usize,
    pub read_words: Vec<&'q [u8]>,
    pub marked_words: Vec<&'q [u8]>,
    pub joined_by_or: bool,
    pub acronym: bool,
    pub trigram_keys: Vec<u64>,
}

/// A text a probe looks up, kept in the fuzzy plan's byte store.
#[derive(Clone, Copy)]
pub struct Text {
    at: u32,
    len: u32,
}

#[derive(Clone, Copy)]
pub struct WordProbe {
    pub word: usize,
    pub spelling: usize,
    pub how: u8,
    pub text: Text,
    pub key: u64,
    pub most: u32,
    pub strength: u32,
    pub strong: bool,
    pub unless_word: bool,
    pub strong_below: u32,
    pub stopword: bool,
    pub second: bool,
}

#[derive(Clone, Copy)]
pub struct NameProbe {
    pub how: u8,
    pub text: Text,
    pub key: u64,
    pub most_words: u32,
    pub most_names: u32,
    pub weight: i64,
}

pub struct Fuzzy<'q> {
    pub words: &'q [&'q [u8]],
    pub probes: Vec<WordProbe>,
    pub name_probes: Vec<NameProbe>,
    pub stopped: Vec<bool>,
    pub last_word_prefix: Option<&'q [u8]>,
    bytes: Vec<u8>,
}

impl Fuzzy<'_> {
    pub fn text(&self, text: Text) -> &[u8] {
        &self.bytes[text.at as usize..(text.at + text.len) as usize]
    }
}

/// The lowest key of a kind's range holding the text's key: rangeOf(...)[0] in TS.
fn key_of(kind: u8, text: &[u8]) -> u64 {
    range_low(keys::key(kind, text))
}

/// The typed words, each once, in the order first typed, alongside the raw word count.
fn unique_words(spaced: &[u8]) -> (Vec<&[u8]>, usize) {
    let mut words: Vec<&[u8]> = Vec::new();
    let mut seen: HashSet<&[u8]> = HashSet::new();
    let mut raw_word_count = 0;
    for word in spaced.split(|&b| b == b' ').filter(|w| !w.is_empty()) {
        raw_word_count += 1;
        if seen.insert(word) {
            words.push(word);
        }
    }
    (words, raw_word_count)
}

pub fn plan_of<'q>(query: &Query<'q>) -> Plan<'q> {
    let tf = query.typed_folded;
    let (words, raw_word_count) = unique_words(query.typed_spaced);
    let checks_read_words = query.read_words != words;
    let mut read_words: Vec<&[u8]> = Vec::new();
    if checks_read_words {
        let mut seen: HashSet<&[u8]> = HashSet::new();
        for &word in &query.read_words {
            if !word.is_empty() && seen.insert(word) {
                read_words.push(word);
            }
        }
    }
    let mut trigram_keys = Vec::new();
    let mut seen: HashSet<&[u8]> = HashSet::new();
    for trigram in tf.windows(3) {
        if seen.insert(trigram) {
            trigram_keys.push(key_of(kind::TRIGRAM, trigram));
        }
    }
    Plan {
        typed_folded: tf,
        typed_spaced: query.typed_spaced,
        words,
        raw_word_count,
        read_words,
        marked_words: query.marked_words.clone(),
        joined_by_or: query.joined_by_or,
        acronym: !query.joined_by_or && (ACRONYM_FEWEST..=ACRONYM_MOST).contains(&tf.len()),
        trigram_keys,
    }
}

impl<'q> Plan<'q> {
    pub fn has_fuzzy(&self) -> bool {
        !self.joined_by_or && self.typed_folded.len() >= 2
    }

    /// The words the fuzzy pool and the ranker read: the first eight typed.
    pub fn fuzzy_words(&self) -> &[&'q [u8]] {
        &self.words[..self.words.len().min(FUZZY_WORDS)]
    }

    /// The fuzzy probes, built only when the fuzzy pool runs.
    pub fn fuzzy(&self) -> Fuzzy<'_> {
        let words = self.fuzzy_words();
        let any_non_stop = words.iter().any(|w| !is_stopword(w) && w.len() >= 3);
        let mut fuzzy = Fuzzy {
            words,
            probes: Vec::with_capacity(256),
            name_probes: Vec::new(),
            stopped: words
                .iter()
                .map(|w| is_stopword(w) && any_non_stop)
                .collect(),
            last_word_prefix: match words {
                [_, .., last] if last.len() <= 4 => Some(*last),
                _ => None,
            },
            bytes: Vec::with_capacity(4096),
        };
        let mut british = Vec::new();
        for (w, &word) in words.iter().enumerate() {
            british.clear();
            if keys::british_normalize(word, &mut british) {
                let spelling = british.clone();
                fuzzy.spelling_probes(&spelling, w, 0, words.len(), any_non_stop);
                fuzzy.spelling_probes(word, w, 1, words.len(), any_non_stop);
            } else {
                fuzzy.spelling_probes(word, w, 0, words.len(), any_non_stop);
            }
        }
        // Names are looked up as printed, most in American spelling and a few in British.
        if keys::british_normalize(self.typed_folded, &mut british) {
            fuzzy.name_probes(&british, words.len());
        }
        fuzzy.name_probes(self.typed_folded, words.len());
        fuzzy
    }
}

/// A probe's fields before its text is stored.
struct Probe {
    how: u8,
    strength: u32,
    most: u32,
    strong: bool,
    unless_word: bool,
    strong_below: u32,
}

const PLAIN: Probe = Probe {
    how: probe::KEY,
    strength: 0,
    most: NO_LIMIT,
    strong: false,
    unless_word: false,
    strong_below: 0,
};

impl Fuzzy<'_> {
    fn store(&mut self, text: &[u8]) -> Text {
        let at = self.bytes.len() as u32;
        self.bytes.extend_from_slice(text);
        Text {
            at,
            len: text.len() as u32,
        }
    }

    fn add(&mut self, base: (usize, usize, bool), text: &[u8], key: u64, p: Probe) {
        let (word, spelling, stopword) = base;
        let text = self.store(text);
        self.probes.push(WordProbe {
            word,
            spelling,
            how: p.how,
            text,
            key,
            most: p.most,
            strength: p.strength,
            strong: p.strong,
            unless_word: p.unless_word,
            strong_below: p.strong_below,
            stopword,
            second: spelling == 1,
        });
    }

    fn add_key(&mut self, base: (usize, usize, bool), kind: u8, text: &[u8], p: Probe) {
        self.add(base, text, key_of(kind, text), p);
    }

    fn spelling_probes(
        &mut self,
        text: &[u8],
        word: usize,
        spelling: usize,
        word_count: usize,
        any_non_stop: bool,
    ) {
        let is_last = word + 1 == word_count;
        let base = (word, spelling, is_stopword(text) && any_non_stop);
        let exact = self.store(text);
        self.probes.push(WordProbe {
            word,
            spelling,
            how: probe::WORD,
            text: exact,
            key: 0,
            most: NO_LIMIT,
            strength: WHOLE_WORD_STRENGTH,
            strong: true,
            unless_word: false,
            strong_below: 0,
            stopword: false,
            second: false,
        });
        let l = text.len();
        let strong = |strength| Probe {
            strength,
            strong: true,
            ..PLAIN
        };
        let unless = |strength| Probe {
            strength,
            unless_word: true,
            ..PLAIN
        };
        if l >= 3 {
            let most = if l >= 5 {
                36
            } else if l == 4 {
                24
            } else {
                14
            };
            let longer = Probe {
                how: probe::LONGER,
                strength: 80,
                most,
                ..PLAIN
            };
            self.add(base, text, 0, longer);
            if l >= 8 {
                let starting = Probe {
                    how: probe::STARTING,
                    strength: 72,
                    most: 20,
                    unless_word: true,
                    ..PLAIN
                };
                self.add(base, &text[..7], 0, starting);
            }
            self.add_key(base, kind::WORD_DELETE, text, strong(86));
            keys::for_each_delete1(text, |deleted| {
                let as_word = Probe {
                    how: probe::WORD,
                    ..strong(86)
                };
                self.add(base, deleted, 0, as_word);
                self.add_key(base, kind::WORD_DELETE, deleted, strong(78));
            });
        }
        if l >= 5 {
            let start = if l <= 6 { text } else { &text[..6] };
            let first = Probe {
                unless_word: !is_last,
                ..strong(72)
            };
            self.add_key(base, kind::PREFIX_DELETE, start, first);
            keys::for_each_delete1(start, |deleted| {
                self.add_key(base, kind::PREFIX_DELETE, deleted, unless(68));
            });
        }
        if l >= 3 {
            let mut sound = Vec::new();
            keys::magic_phonetic(text, &mut sound);
            if sound.len() >= 2 {
                self.add_key(base, kind::WORD_PHONETIC, &sound, strong(83));
                if sound.len() >= 4 {
                    keys::for_each_delete1(&sound, |deleted| {
                        self.add_key(base, kind::WORD_PHONETIC, deleted, unless(66));
                    });
                }
            }
            let mut skeleton = Vec::new();
            keys::consonant_skeleton(text, &mut skeleton);
            if skeleton.len() >= 3 {
                self.add_key(base, kind::WORD_SKELETON, &skeleton, strong(74));
                self.add_key(base, kind::SKELETON_DELETE, &skeleton, unless(60));
                if skeleton.len() >= 4 {
                    let strong_below = if word_count == 1 { 0 } else { 6 };
                    keys::for_each_delete1(&skeleton, |deleted| {
                        self.add_key(base, kind::WORD_SKELETON, deleted, unless(60));
                        let p = Probe {
                            strong_below,
                            ..unless(58)
                        };
                        self.add_key(base, kind::SKELETON_DELETE, deleted, p);
                    });
                }
            }
        }
        if (6..=14).contains(&l) {
            keys::for_each_delete2(text, |deleted| {
                let p = Probe {
                    strength: 60,
                    strong_below: 2,
                    ..PLAIN
                };
                self.add_key(base, kind::WORD_DELETE, deleted, p);
            });
        }
    }

    fn name_probe(
        &mut self,
        how: u8,
        text: &[u8],
        kind: Option<u8>,
        most: (u32, u32),
        weight: i64,
    ) {
        let key = kind.map_or(0, |kind| key_of(kind, text));
        let text = self.store(text);
        self.name_probes.push(NameProbe {
            how,
            text,
            key,
            most_words: most.0,
            most_names: most.1,
            weight,
        });
    }

    fn name_probes(&mut self, folded: &[u8], word_count: usize) {
        use name_probe::{FOLDED, NAME_KEY, WORD, WORD_KEY};
        if folded.len() < 4 || folded.len() > 36 {
            return;
        }
        let several = word_count >= 2;
        let all = (NO_LIMIT, NO_LIMIT);
        self.name_probe(FOLDED, folded, None, all, WEIGHT_FOLDED);
        self.name_probe(
            NAME_KEY,
            folded,
            Some(kind::NAME_DELETE),
            all,
            WEIGHT_NAME_DELETE,
        );
        if several && folded.len() <= 24 {
            self.name_probe(WORD, folded, None, all, WEIGHT_WORD);
            let most = (NO_LIMIT, 48);
            self.name_probe(
                WORD_KEY,
                folded,
                Some(kind::WORD_DELETE),
                most,
                WEIGHT_WORD_DELETE,
            );
        }
        if folded.len() <= 20 {
            keys::for_each_delete1(folded, |deleted| {
                self.name_probe(FOLDED, deleted, None, all, WEIGHT_DELETE_FOLDED);
                let name_delete = Some(kind::NAME_DELETE);
                self.name_probe(
                    NAME_KEY,
                    deleted,
                    name_delete,
                    all,
                    WEIGHT_DELETE_NAME_DELETE,
                );
                if several {
                    self.name_probe(WORD, deleted, None, (NO_LIMIT, 32), WEIGHT_DELETE_WORD);
                    let word_delete = Some(kind::WORD_DELETE);
                    let most = (NO_LIMIT, 20);
                    self.name_probe(
                        WORD_KEY,
                        deleted,
                        word_delete,
                        most,
                        WEIGHT_DELETE_WORD_DELETE,
                    );
                }
            });
        }
        let mut sound = Vec::new();
        keys::magic_phonetic(folded, &mut sound);
        if sound.len() >= 3 {
            let most = (NO_LIMIT, 32);
            self.name_probe(
                NAME_KEY,
                &sound,
                Some(kind::NAME_PHONETIC),
                most,
                WEIGHT_NAME_PHONETIC,
            );
            if several {
                let most = (12, 24);
                self.name_probe(
                    WORD_KEY,
                    &sound,
                    Some(kind::WORD_PHONETIC),
                    most,
                    WEIGHT_WORD_PHONETIC,
                );
            }
        }
        let mut skeleton = Vec::new();
        keys::consonant_skeleton(folded, &mut skeleton);
        if skeleton.len() >= 3 {
            let most = (NO_LIMIT, 32);
            let name_skeleton = Some(kind::NAME_SKELETON);
            self.name_probe(
                NAME_KEY,
                &skeleton,
                name_skeleton,
                most,
                WEIGHT_NAME_SKELETON,
            );
            if several {
                let most = (12, 24);
                let word_skeleton = Some(kind::WORD_SKELETON);
                self.name_probe(
                    WORD_KEY,
                    &skeleton,
                    word_skeleton,
                    most,
                    WEIGHT_WORD_SKELETON,
                );
            }
        }
    }
}

/// How many of a word's names a fuzzy word expands to: taken in suggest-candidates.ts.
pub fn postings_taken(strength: u32, doc_freq: usize, stopped: bool) -> usize {
    let whole = strength >= WHOLE_WORD_STRENGTH;
    let most = match (stopped, doc_freq > 1500, whole) {
        (true, _, true) => 40,
        (true, _, false) => 8,
        (false, true, true) => 72,
        (false, true, false) => 16,
        (false, false, true) => 900,
        _ if strength >= 78 => 300,
        _ if strength >= 65 => 96,
        _ => 40,
    };
    most.min(doc_freq)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::suggest::index::key_bits;

    fn query<'q>(folded: &'q str, spaced: &'q str, read: &[&'q str]) -> Query<'q> {
        Query {
            typed_folded: folded.as_bytes(),
            typed_spaced: spaced.as_bytes(),
            read_words: read.iter().map(|w| w.as_bytes()).collect(),
            marked_words: Vec::new(),
            joined_by_or: false,
        }
    }

    #[test]
    fn reads_words_once_and_checks_read_words_only_when_they_differ() {
        let plan = plan_of(&query("solring", "sol ring sol", &["sol", "ring", "sol"]));
        assert_eq!(plan.words, [b"sol".as_slice(), b"ring"]);
        assert_eq!(plan.raw_word_count, 3);
        assert_eq!(plan.read_words, [b"sol".as_slice(), b"ring"]);
        let same = plan_of(&query("solring", "sol ring", &["sol", "ring"]));
        assert!(same.read_words.is_empty());
        assert_eq!(same.trigram_keys.len(), 5);
        assert_eq!(key_bits(kind::TRIGRAM), 56);
    }

    #[test]
    fn takes_fewer_names_for_common_and_stopped_words() {
        assert_eq!(postings_taken(100, 5000, true), 40);
        assert_eq!(postings_taken(80, 5000, false), 16);
        assert_eq!(postings_taken(100, 20, false), 20);
        assert_eq!(postings_taken(70, 1000, false), 96);
    }

    #[test]
    fn deduplicates_many_words_and_trigrams_in_first_seen_order() {
        let plan = plan_of(&query(
            "abcabcabd",
            "b a c a b d",
            &["d", "a", "d", "b", "a"],
        ));
        assert_eq!(
            plan.words,
            [b"b".as_slice(), b"a", b"c", b"d"],
            "words keep first-seen order"
        );
        assert_eq!(plan.raw_word_count, 6);
        assert_eq!(
            plan.read_words,
            [b"d".as_slice(), b"a", b"b"],
            "read_words keep first-seen order"
        );
        assert_eq!(
            plan.trigram_keys,
            [
                key_of(kind::TRIGRAM, b"abc"),
                key_of(kind::TRIGRAM, b"bca"),
                key_of(kind::TRIGRAM, b"cab"),
                key_of(kind::TRIGRAM, b"abd"),
            ],
            "trigram_keys keep first-seen order"
        );

        // Large input that was O(N^2) with Vec::contains.
        let tokens: Vec<String> = (0..2000).map(|i| format!("w{i:04}")).collect();
        let spaced = tokens.join(" ");
        let folded = tokens.join("");
        let mut read: Vec<&str> = tokens.iter().map(String::as_str).collect();
        read.push("extra");
        let large = plan_of(&query(&folded, &spaced, &read));
        assert_eq!(large.words.len(), 2000);
        assert_eq!(large.raw_word_count, 2000);
        assert_eq!(large.read_words.len(), 2001);
        assert_eq!(large.words[0], b"w0000");
        assert_eq!(large.words[1999], b"w1999");
        assert_eq!(large.read_words[2000], b"extra");
        assert!(!large.trigram_keys.is_empty());
    }
}
