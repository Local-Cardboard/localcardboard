//! The TypeScript suggester has the daemon's steps too, and both must give the same answer
//! to the last bit. This file and test/proofs/suggest-twins.test.ts each run their own
//! language's code on the same texts and mix what it gives into one number for each step.
//! Both compare the numbers with suggest-twins.json, so a change to one language alone
//! fails. After changing both on purpose, copy the numbers a failure prints into the file.

use std::collections::BTreeMap;

use lcb_search::suggest::distance::{
    Trigrams, distances, distances_within, full_distance, steady_ln,
};
use lcb_search::suggest::index::range_low;
use lcb_search::suggest::keys::{
    british_normalize, consonant_skeleton, for_each_delete1, for_each_delete2, key, magic_phonetic,
    skeleton_first_letter, sound_first_letter,
};
use lcb_search::suggest::plan::{Query, plan_of};

const LETTERS: &str = "abcdefghijklmnopqrstuvwxyz0123456789";

struct Mixed(u32);

impl Mixed {
    fn add(&mut self, value: u32) {
        self.0 = (self.0 ^ value).wrapping_mul(0x9e37_79b1);
        self.0 ^= self.0 >> 15;
    }

    fn text(&mut self, text: &[u8]) {
        self.add(text.len() as u32);
        for &byte in text {
            self.add(u32::from(byte));
        }
    }

    fn whole(&mut self, value: u64) {
        self.add((value >> 32) as u32);
        self.add(value as u32);
    }
}

// Numbers that look random, the same in both languages.
struct Picks(u32);

impl Picks {
    fn below(&mut self, most: usize) -> usize {
        self.0 = self.0.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (self.0 >> 16) as usize % most
    }

    fn text(&mut self, letters: &str, length: usize) -> String {
        (0..length)
            .map(|_| char::from(letters.as_bytes()[self.below(letters.len())]))
            .collect()
    }

    fn joined(&mut self, count: usize, between: &str) -> String {
        let parts: Vec<&str> = PARTS.split(' ').collect();
        let picked: Vec<&str> = (0..count).map(|_| parts[self.below(parts.len())]).collect();
        picked.join(between)
    }
}

fn words(letters: &str, most: usize) -> Vec<String> {
    let mut all = Vec::new();
    let mut last = vec![String::new()];
    for _ in 0..most {
        last = last
            .iter()
            .flat_map(|word| letters.chars().map(move |letter| format!("{word}{letter}")))
            .collect();
        all.extend(last.iter().cloned());
    }
    all
}

const PARTS: &str = "armour artefact centre colour defence favour flavour grey harbour honour \
    jewelled manoeuvre plough rumour saviour sceptre spectre theatre valour vigour the of and \
    into a to in x qu kn gh wr ae ph ck sc dg ce ou re ll ey ef light nin bolt sol ring dragon \
    jace 2 10 s e b mm";

fn swap_costs(mixed: &mut Mixed, _: &mut Picks) {
    for a in LETTERS.bytes() {
        for b in LETTERS.bytes() {
            mixed.add(distances(&[a], &[b]).full);
        }
    }
}

fn compare(mixed: &mut Mixed, a: &str, b: &str, most: u32) {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let got = distances_within(a, b, most);
    mixed.add(got.full);
    mixed.add(got.prefix);
    mixed.add(got.prefix_end as u32);
    mixed.add(full_distance(a, b, most));
}

fn short_distances(mixed: &mut Mixed, _: &mut Picks) {
    let typed = words("aesdt", 3);
    for a in &typed {
        for b in &typed {
            for most in [0, 60, 100, 155, 220, 300, 65_535] {
                compare(mixed, a, b, most);
            }
        }
    }
}

fn long_distances(mixed: &mut Mixed, picks: &mut Picks) {
    for i in 0..3_000 {
        let length = picks.below(if i % 50 == 0 { 200 } else { 40 });
        let a = picks.text("abcdeost1", length);
        let at = picks.below(a.len() + 1);
        let put = picks.below(5);
        let put = picks.text("abcdeost1", put);
        let b = format!("{}{put}{}", &a[..at], a.get(at + 2..).unwrap_or(""));
        let most = picks.below(1_500) as u32;
        compare(mixed, &a, &b, most);
        compare(mixed, &b, &a[..a.len().min(60)], 65_535);
    }
    // The dearest texts the 16-bit band takes, and the first past it.
    for (m, n) in [(189, 63), (190, 63), (189, 64), (1, 63), (189, 1)] {
        for most in [0, 18_900, 65_535] {
            compare(mixed, &"bd".repeat(95)[..m], &"x".repeat(n), most);
        }
    }
}

fn logs(mixed: &mut Mixed, _: &mut Picks) {
    for prior in 0..=100_000 {
        mixed.whole(steady_ln(f64::from(prior + 50)).to_bits());
    }
    for bit in 17..31 {
        mixed.whole(steady_ln(f64::from((1 << bit) + 12_345)).to_bits());
    }
}

fn sounds(mixed: &mut Mixed, _: &mut Picks) {
    let mut out = Vec::new();
    let all = [
        vec![String::new()],
        words(LETTERS, 2),
        words("aceghklopqswxyz", 4),
    ]
    .concat();
    for word in &all {
        magic_phonetic(word.as_bytes(), &mut out);
        mixed.text(&out);
        consonant_skeleton(word.as_bytes(), &mut out);
        mixed.text(&out);
    }
}

fn deletes(mixed: &mut Mixed, picks: &mut Picks) {
    for i in 0..400 {
        let length = picks.below(if i % 40 == 0 { 70 } else { 12 });
        let word = picks.text("abc", length);
        for_each_delete1(word.as_bytes(), |text| mixed.text(text));
        for_each_delete2(word.as_bytes(), |text| mixed.text(text));
    }
}

fn hashed_keys(mixed: &mut Mixed, picks: &mut Picks) {
    for kind in 1..=10 {
        for _ in 0..300 {
            let length = picks.below(70);
            let key = key(kind, picks.text(LETTERS, length).as_bytes());
            mixed.whole(key);
            mixed.whole(range_low(key));
        }
    }
}

fn british(mixed: &mut Mixed, picks: &mut Picks) {
    let mut out = Vec::new();
    for _ in 0..4_000 {
        let count = 1 + picks.below(8);
        let found = british_normalize(picks.joined(count, "").as_bytes(), &mut out);
        mixed.add(u32::from(found));
        mixed.text(if found { &out } else { b"" });
    }
}

fn trigram_likeness(mixed: &mut Mixed, picks: &mut Picks) {
    for _ in 0..2_000 {
        let count = 1 + picks.below(4);
        let a = picks.joined(count, " ");
        let count = 1 + picks.below(4);
        let b = picks.joined(count, " ");
        mixed.whole(Trigrams::of(a.as_bytes()).likeness(b.as_bytes()).to_bits());
    }
}

fn plans(mixed: &mut Mixed, picks: &mut Picks) {
    for i in 0..300 {
        let count = 1 + picks.below(if i % 20 == 0 { 11 } else { 4 });
        let typed: Vec<String> = (0..count)
            .map(|_| {
                let parts = 1 + picks.below(3);
                picks.joined(parts, "")
            })
            .collect();
        let (spaced, folded) = (typed.join(" "), typed.concat());
        let read = 1 + picks.below(9);
        let query = Query {
            typed_folded: folded.as_bytes(),
            typed_spaced: spaced.as_bytes(),
            read_words: typed
                .iter()
                .take(read)
                .map(|word| word.as_bytes())
                .collect(),
            marked_words: Vec::new(),
            joined_by_or: picks.below(9) == 0,
        };
        let plan = plan_of(&query);
        for word in plan.words.iter().chain(&plan.read_words) {
            mixed.text(word);
        }
        mixed.add(plan.raw_word_count as u32);
        mixed.add(u32::from(plan.acronym));
        mixed.add(u32::from(plan.has_fuzzy()));
        for &key in &plan.trigram_keys {
            mixed.whole(key);
        }
        if !plan.has_fuzzy() {
            continue;
        }
        let fuzzy = plan.fuzzy();
        for probe in &fuzzy.probes {
            mixed.text(fuzzy.text(probe.text));
            mixed.whole(probe.key);
            for value in [
                probe.word as u32,
                probe.spelling as u32,
                u32::from(probe.how),
                probe.most,
                probe.strength,
                u32::from(probe.strong),
                u32::from(probe.unless_word),
                probe.strong_below,
                u32::from(probe.stopword),
                u32::from(probe.second),
            ] {
                mixed.add(value);
            }
        }
        for probe in &fuzzy.name_probes {
            mixed.text(fuzzy.text(probe.text));
            mixed.whole(probe.key);
            for value in [
                u32::from(probe.how),
                probe.most_words,
                probe.most_names,
                probe.weight as u32,
            ] {
                mixed.add(value);
            }
        }
        for &stopped in &fuzzy.stopped {
            mixed.add(u32::from(stopped));
        }
        mixed.text(fuzzy.last_word_prefix.unwrap_or_default());
    }
}

type Step = fn(&mut Mixed, &mut Picks);

#[test]
fn gives_what_the_typescript_gives_at_each_step() {
    let steps: [(&str, Step); 10] = [
        ("swap costs", swap_costs),
        ("distances of short words", short_distances),
        ("distances of long texts", long_distances),
        ("logs of popularity ranks", logs),
        ("sounds and skeletons", sounds),
        ("dropped letters", deletes),
        ("hashed keys", hashed_keys),
        ("British spellings", british),
        ("trigram likeness", trigram_likeness),
        ("lookup plans", plans),
    ];
    let mixed: BTreeMap<String, u32> = steps
        .into_iter()
        .map(|(name, run)| {
            let mut step = Mixed(0x811c_9dc5);
            run(&mut step, &mut Picks(7));
            (name.to_owned(), step.0)
        })
        .collect();
    let twins: BTreeMap<String, u32> =
        serde_json::from_str(include_str!("../../test/proofs/suggest-twins.json")).unwrap();
    assert_eq!(mixed, twins);
}

// The ranker skips a name whose sound starts with another letter than the typed text's.
// Words starting gh or igh are tried longer, as gh can be silent.
#[test]
fn a_words_first_sound_is_the_letter_the_shortcut_gives() {
    let silent = words("aeiouyghknpwrsxbc", 4);
    let after = |start: &'static str| silent.iter().map(move |word| format!("{start}{word}"));
    let mut out = Vec::new();
    for word in words(LETTERS, 3)
        .into_iter()
        .chain(after("gh"))
        .chain(after("igh"))
    {
        let word = word.as_bytes();
        magic_phonetic(word, &mut out);
        assert_eq!(sound_first_letter(word), out.first().copied());
        consonant_skeleton(word, &mut out);
        assert_eq!(skeleton_first_letter(word), out.first().copied());
    }
}
