//! Kani proofs of the suggest lists' small steps (lists.rs).

use super::*;

// From any state earlier requests can leave: no stamp is newer than now.
#[kani::proof]
#[kani::unwind(5)]
fn fresh_marks_hold_nothing_from_before() {
    let (stamp, now) = (kani::any(), kani::any());
    kani::assume(stamp <= now);
    let mut marks = Marks {
        stamp: vec![stamp],
        now,
    };
    let size: usize = kani::any();
    kani::assume(size <= 2);
    marks.fresh(size);
    let (at, put): (usize, usize) = (kani::any(), kani::any());
    kani::assume(at < size && put < size);
    assert!(!marks.has(at));
    assert!(marks.insert(put));
    assert!(!marks.insert(put));
    assert_eq!(marks.has(at), at == put);
    // The state this leaves is one the next request may start from.
    assert!(marks.stamp[at] <= marks.now);
}

#[kani::proof]
#[kani::unwind(5)]
fn most_keeps_the_highest_value_of_this_round() {
    let (old, first, second): (i64, i64, i64) = (kani::any(), kani::any(), kani::any());
    let now = kani::any();
    let stamp = kani::any();
    kani::assume(stamp <= now);
    let mut most = Most {
        marks: Marks {
            stamp: vec![stamp],
            now,
        },
        value: vec![old],
        touched: vec![0],
    };
    most.fresh(1);
    assert!(most.touched.is_empty());
    most.raise(0, first);
    most.raise(0, second);
    assert_eq!(most.value[0], first.max(second));
    assert_eq!(most.touched.len(), 1);
}

const NAME: usize = 7;

fn spaced() -> [u8; NAME] {
    let text: [u8; NAME] = kani::any();
    for i in 0..NAME {
        kani::assume(text[i] == b' ' || text[i] == b'a' || text[i] == b'b');
        kani::assume(text[i] != b' ' || (i > 0 && i < NAME - 1 && text[i - 1] != b' '));
    }
    text
}

fn word<const N: usize>() -> [u8; N] {
    let word: [u8; N] = kani::any();
    for letter in word {
        kani::assume(letter == b'a' || letter == b'b');
    }
    word
}

// A name of 7 letters and spaces, and typed words of one and two letters, either first.
// LIKE fits when some place for each word does: after a space, past the word before it.
fn in_order_reads_like_a_pattern(first: &[u8], second: &[u8]) {
    let name = spaced();
    let starts =
        |at: usize, word: &[u8]| (at == 0 || name[at - 1] == b' ') && name[at..].starts_with(word);
    let mut fits = false;
    for at in 0..NAME {
        for next in at + first.len() + 1..NAME {
            fits |= starts(at, first) && starts(next, second);
        }
    }
    assert_eq!(in_order(&name, &[first, second]), fits);
}

#[kani::proof]
#[kani::unwind(10)]
fn in_order_reads_like_a_pattern_short_word_first() {
    in_order_reads_like_a_pattern(&word::<1>(), &word::<2>());
}

#[kani::proof]
#[kani::unwind(10)]
fn in_order_reads_like_a_pattern_long_word_first() {
    in_order_reads_like_a_pattern(&word::<2>(), &word::<1>());
}
