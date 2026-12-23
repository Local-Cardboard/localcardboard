//! Finding text: `CiFinder`, the literal a pattern is searched by first, and the linear
//! twin a pattern with word constraints runs as.

use serde_json::json;

use super::{asking, cases, check, digits, joined, random};
use crate::ci_find::CiFinder;
use crate::intern::{Strings, remap};
use crate::query::ops::Op;
use crate::query::similarity::least_of;
use crate::query::tri;
use crate::regex_engine::{Engine, translate, words_differ};
use crate::testing::{blank_sections, open, put_strings};

/// Texts of `length` bytes, by number.
fn text<const N: usize>(case: usize, letters: &[u8]) -> [u8; N] {
    digits::<N>(case, letters.len()).map(|at| letters[at])
}

fn holds(hay: &[u8], needle: &[u8]) -> bool {
    needle.is_empty()
        || hay
            .windows(needle.len())
            .any(|run| run.eq_ignore_ascii_case(needle))
}

/// Every needle of up to three of five bytes, in every text of up to five.
#[test]
fn text_is_found_whatever_its_case_in_every_short_text() {
    let letters = b"aBb1\xc3";
    for size in 1..=3 {
        for case in cases(4usize.pow(size), 64) {
            let needle = &text::<3>(case, &letters[..4])[..size as usize];
            let finder = CiFinder::new(needle).unwrap();
            for length in 0..=5 {
                for case in cases(5usize.pow(length), 200) {
                    let hay = &text::<5>(case, letters)[..length as usize];
                    assert_eq!(finder.find(hay), holds(hay, needle), "{needle:?} {hay:?}");
                }
            }
        }
    }
}

/// Every needle of 5 to 9 letters of two, in every text of up to 12. `CiFinder` looks for
/// the first eight bytes or four letters at once, so only a longer needle has its end
/// compared.
#[test]
fn long_text_is_found_past_the_part_searched_for_first() {
    for (typed, held) in [(["A", "b"], ["a", "B"]), (["a", "1"], ["A", "1"])] {
        let (needles, texts) = (joined(&typed, 9), joined(&held, 12));
        for needle in cases(needles.len(), 100).map(|at| needles[at].as_bytes()) {
            if needle.len() < 5 {
                continue;
            }
            let finder = CiFinder::new(needle).unwrap();
            for hay in cases(texts.len(), 1_000).map(|at| texts[at].as_bytes()) {
                assert_eq!(finder.find(hay), holds(hay, needle), "{needle:?} {hay:?}");
            }
        }
    }
}

/// A pattern whose only lookarounds are word constraints runs on the linear engine unless
/// the text holds a character the two engines class apart, for every character.
#[test]
fn a_text_is_linear_only_if_both_engines_agree_on_its_words() {
    let theirs = regex::bytes::Regex::new(r"\w").unwrap();
    let ours = Engine::compile(&translate(r"\w", false).unwrap()).unwrap();
    let mut utf8 = [0; 4];
    let mut apart = 0;
    for c in super::characters() {
        let text = c.encode_utf8(&mut utf8).as_bytes();
        let differ = theirs.is_match(text) != ours.is_match(text).unwrap();
        assert_eq!(words_differ(text), differ, "{c:?}");
        apart += usize::from(differ);
    }
    assert!(apart > 100);
}

/// Every pattern of up to four of these pieces on every text of up to three of these
/// characters: the search that looks for a literal first, or runs a linear twin, answers
/// as the pattern itself does. The Kelvin sign and the long s are only like a k and an s.
#[test]
fn looking_for_a_literal_first_never_changes_an_answer() {
    const PIECES: [&str; 14] = [
        "a", "k", "s", ".", "(", ")", "|", "?", "*", "{0}", "{2}", r"\m", r"\M", r"\y",
    ];
    let characters = ["a", "k", "S", "\u{212a}", "\u{17f}", " ", "\u{301}"];
    let texts = joined(&characters, 3);
    let n = texts.len();
    let (mut card, stock) = blank_sections(n);
    let mut strings = Strings::default();
    card.p_name = texts.iter().map(|text| strings.intern(text)).collect();
    let new_id = put_strings(&mut card, strings);
    remap(&mut card.p_name, &new_id);
    let (_dir, loaded) = open(card, stock);
    let mut next = random(67);
    let (mut read, mut literal, mut twins) = (0, 0, 0);
    asking(&loaded, |q| {
        for case in cases(2 * 15usize.pow(4), 300) {
            let places: [usize; 4] = digits(case / 2, 15);
            // The last digit stands for nothing there, at the end only.
            let end = places.iter().position(|&at| at == 14).unwrap_or(4);
            if places[end..].iter().any(|&at| at != 14) {
                continue;
            }
            let pattern: String = places[..end].iter().map(|&at| PIECES[at]).collect();
            let icase = case % 2 == 1;
            let Ok(translated) = translate(&pattern, icase) else {
                continue;
            };
            let Ok(engine) = Engine::compile(&translated) else {
                continue;
            };
            read += 1;
            literal += usize::from(translated.literal.is_some());
            twins += usize::from(translated.linear_twin().is_some());
            let answers: Vec<bool> = (texts.iter())
                .map(|text| engine.is_match(text.as_bytes()).unwrap())
                .collect();
            let m = json!({ "k": "re", "src": pattern, "icase": icase, "minus": false });
            let op = Op::read(q, &json!({ "op": "strcol", "col": "name", "m": m })).unwrap();
            check(q, &op, &mut next, |i| tri(answers[i]));
        }
    });
    assert!(
        read > 30 && literal > 10 && twins > 10,
        "{read} {literal} {twins}"
    );
}

/// "Did you mean" leaves out a name that shares too few of the typed runs of three letters
/// before scoring it. No name it leaves out could have scored 0.3, for every number of runs.
#[test]
fn a_name_left_out_unscored_never_scores_enough() {
    for typed in 1..=2_000 {
        for shared in 0..least_of(0.3, typed) {
            // `word_similarity` divides at most the shared runs by at least the typed ones.
            let most = (shared as f64 / typed as f64) as f32;
            assert!(f64::from(most) < 0.3, "{shared} of {typed}");
        }
    }
}
