//! Kani proofs of the suggester's keys (keys.rs), for every byte in words of the lengths
//! each harness names.

use super::*;

fn without(word: &[u8], at: usize, k: usize) -> u8 {
    word[if k < at { k } else { k + 1 }]
}

#[kani::proof]
#[kani::unwind(8)]
fn delete1_drops_the_first_letter_of_each_run_once() {
    const N: usize = 6;
    let word: [u8; N] = kani::any();
    let starts_run = |at: usize| at == 0 || word[at] != word[at - 1];
    let mut at = 0;
    let k: usize = kani::any();
    kani::assume(k < N - 1);
    for_each_delete1(&word, |text| {
        while !starts_run(at) {
            at += 1;
        }
        assert_eq!(text.len(), N - 1);
        assert_eq!(text[k], without(&word, at, k));
        at += 1;
    });
    assert!((at..N).all(|at| !starts_run(at)));
}

// So deletes from the first letters of two runs differ, and any other delete repeats one.
#[kani::proof]
#[kani::unwind(9)]
fn two_deletes_match_only_within_a_run() {
    const N: usize = 8;
    let word: [u8; N] = kani::any();
    let (i, j): (usize, usize) = (kani::any(), kani::any());
    kani::assume(i < j && j < N);
    let same = (0..N - 1).all(|k| without(&word, i, k) == without(&word, j, k));
    assert_eq!(same, (i..j).all(|k| word[k] == word[k + 1]));
}

#[kani::proof]
#[kani::unwind(7)]
fn delete2_drops_a_letter_from_each_delete1() {
    const N: usize = 5;
    let word: [u8; N] = kani::any();
    // Any two places. Their text is among those given, by the runs they fall in.
    let (i, j): (usize, usize) = (kani::any(), kani::any());
    kani::assume(i < j && j < N);
    let want = |k: usize| {
        let k = if k < i { k } else { k + 1 };
        word[if k < j { k } else { k + 1 }]
    };
    let mut found = false;
    for_each_delete2(&word, |text| {
        assert_eq!(text.len(), N - 2);
        found |= (0..N - 2).all(|k| text[k] == want(k));
    });
    assert!(found);
}

// replace_all works in place, so a longer new text would overwrite letters not yet read.
#[kani::proof]
#[kani::unwind(17)]
fn no_american_spelling_is_longer() {
    for group in &BRITISH_SPELLINGS {
        for (british, american) in group.spellings {
            assert!(!british.is_empty() && american.len() <= british.len());
        }
    }
}

#[kani::proof]
#[kani::unwind(8)]
fn replace_all_replaces_from_the_left() {
    const N: usize = 6;
    let text: [u8; N] = kani::any();
    let old: [u8; 2] = kani::any();
    let new: [u8; 2] = kani::any();
    let shorter: usize = kani::any();
    kani::assume(shorter <= new.len());
    let new = &new[..shorter];
    let mut want = Vec::with_capacity(N);
    let mut at = 0;
    while at < N {
        if text[at..].starts_with(&old) {
            want.extend_from_slice(new);
            at += old.len();
        } else {
            want.push(text[at]);
            at += 1;
        }
    }
    let mut got = Vec::with_capacity(N);
    got.extend_from_slice(&text);
    replace_all(&mut got, &old, new);
    assert_eq!(got.len(), want.len());
    let k: usize = kani::any();
    kani::assume(k < want.len());
    assert_eq!(got[k], want[k]);
}
