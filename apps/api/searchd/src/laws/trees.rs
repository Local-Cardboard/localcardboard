//! Searches as trees of conditions: `tree::matches`, what a search remembers of its
//! conditions, and `Op::CardsWhose`.

use serde_json::json;

use super::{asking, cases, check, digits, random, rows_where};
use crate::intern::{Strings, remap};
use crate::query::ops::Op;
use crate::query::tree::{Leaf, Node, matches};
use crate::query::{F, NUL, T, ones_below};
use crate::testing::{blank_sections, open, put_strings};

const LEAVES: usize = 3;
/// Every way three conditions can answer.
const VALUATIONS: usize = 27;
/// A condition, or one that must not hold.
const SINGLES: usize = 2 * LEAVES;
/// A group of one, two or three of those, joined by "and" or "or", negated or not.
const GROUPS: usize = 4 * (SINGLES + SINGLES * SINGLES + SINGLES * SINGLES * SINGLES);
const SMALL: usize = SINGLES + GROUPS;
/// A group of one or two of any of those.
const TREES: usize = SMALL + 4 * (SMALL + SMALL * SMALL);

fn single(case: usize) -> Node {
    Node::Leaf {
        index: case / 2,
        neg: case % 2 == 1,
    }
}

fn group(kind: usize, kids: Vec<Node>) -> Node {
    Node::Group {
        and: kind.is_multiple_of(2),
        neg: kind / 2 == 1,
        kids,
    }
}

fn small(case: usize) -> Node {
    let Some(case) = case.checked_sub(SINGLES) else {
        return single(case);
    };
    let (kind, mut kids) = (case % 4, case / 4);
    let mut size = 1;
    while kids >= SINGLES.pow(size) {
        kids -= SINGLES.pow(size);
        size += 1;
    }
    let kids = (0..size).map(|at| single(kids / SINGLES.pow(at) % SINGLES));
    group(kind, kids.collect())
}

fn tree(case: usize) -> Node {
    let Some(case) = case.checked_sub(SMALL) else {
        return small(case);
    };
    let (kind, kids) = (case % 4, case / 4);
    group(
        kind,
        match kids.checked_sub(SMALL) {
            None => vec![small(kids)],
            Some(kids) => vec![small(kids % SMALL), small(kids / SMALL)],
        },
    )
}

/// The rows for which a tree is true and those for which it's false, by Kleene's logic, as
/// SQL's AND, OR and NOT have it.
fn truth(n: &Node, leaves: &[(u64, u64); LEAVES]) -> (u64, u64) {
    let ((yes, no), neg) = match n {
        Node::Leaf { index, neg } => (leaves[*index], neg),
        Node::Group { and, neg, kids } => {
            let kids = kids.iter().map(|kid| truth(kid, leaves));
            let joined = if *and {
                kids.fold((!0, 0), |(t, f), kid| (t & kid.0, f | kid.1))
            } else {
                kids.fold((0, !0), |(t, f), kid| (t | kid.0, f & kid.1))
            };
            (joined, neg)
        }
    };
    if *neg { (no, yes) } else { (yes, no) }
}

/// Every tree two groups deep over three conditions, on every way the conditions can
/// answer. What a search remembers is kept from one tree and set of printings to the next,
/// so an answer remembered for too few of them would show.
#[test]
fn every_small_tree_answers_as_sql_does() {
    let values: Vec<[usize; LEAVES]> = (0..VALUATIONS).map(|case| digits(case, 3)).collect();
    let rows = |leaf: usize, value: usize| rows_where(VALUATIONS, |i| values[i][leaf] == value);
    let (mut card, stock) = blank_sections(VALUATIONS);
    let mut strings = Strings::default();
    for (i, value) in values.iter().enumerate() {
        card.p_color_identity[i] = [0, 8, -1][value[0]];
        card.p_produced_mana[i] = [4, 8, -1][value[1]];
        card.p_type_line[i] = strings.opt([Some("Elf"), Some("Orc"), None][value[2]]);
    }
    let new_id = put_strings(&mut card, strings);
    remap(&mut card.p_type_line, &new_id);
    let (_dir, loaded) = open(card, stock);
    let truths: [(u64, u64); LEAVES] =
        std::array::from_fn(|leaf| (rows(leaf, 1)[0], rows(leaf, 0)[0]));
    let red: String = (0..256)
        .map(|v| if v & 8 == 0 { '0' } else { '1' })
        .collect();
    let ops = [
        json!({ "op": "colourId", "table": red }),
        json!({ "op": "produced", "table": red }),
        json!({ "op": "strcol", "col": "typeLine", "m": { "k": "ilike", "s": "orc" } }),
    ];
    let mut next = random(17);
    asking(&loaded, |q| {
        let leaves = ops.map(|op| Leaf {
            p: Op::read(q, &op).unwrap(),
            q: None,
        });
        for (seen, case) in cases(TREES, 15_000).enumerate() {
            // Forgetting now and then lets every condition be asked first of few printings.
            if seen % 8 == 0 {
                q.memo.clear();
            }
            let tree = tree(case);
            let (yes, no) = truth(&tree, &truths);
            let every = ones_below(VALUATIONS)[0];
            for dom in [next() & every, every] {
                for (want, right) in [(true, yes), (false, no)] {
                    let found = matches(q, &tree, &leaves, &[dom], want).unwrap()[0];
                    assert_eq!(found & dom, right & dom, "tree {case} {want}");
                }
            }
        }
    });
}

/// Every card of three printings, each shown or not and with each answer to a condition:
/// the card passes when a printing shown does, and is never unknown. One condition answers
/// only for the printings it's asked about. The other lends the snapshot's own rows, which
/// mark printings not shown too.
#[test]
fn a_count_over_a_card_reads_every_printing_shown_and_no_other() {
    let cards: Vec<[usize; 3]> = (0..216).map(|case| digits(case, 6)).collect();
    let of = |i: usize| cards[i / 3][i % 3];
    let n = 3 * cards.len();
    let (mut card, stock) = blank_sections(n);
    card.p_card = (0..n as u32).map(|i| i / 3).collect();
    card.card_key = (0..cards.len() as u128).map(u128::to_be_bytes).collect();
    card.card_rank = (0..cards.len() as u32).collect();
    for counts in [
        &mut card.card_prints,
        &mut card.card_paper_prints,
        &mut card.card_sets,
        &mut card.card_paper_sets,
        &mut card.card_illustrations,
    ] {
        counts.resize(cards.len(), 0);
    }
    card.bits_shown = rows_where(n, |i| of(i) >= 3);
    let mut strings = Strings::default();
    let lines = [Some("Elf"), Some("Orc"), None];
    card.p_type_line = (0..n).map(|i| strings.opt(lines[of(i) % 3])).collect();
    // Rules text that gives no type, so the type line alone answers.
    (card.tup_items, card.tup_off) = (vec![strings.intern("")], vec![0, 1]);
    card.p_f_tilde = vec![0; n];
    let new_id = put_strings(&mut card, strings);
    remap(&mut card.p_type_line, &new_id);
    remap(&mut card.tup_items, &new_id);
    let (_dir, loaded) = open(card, stock);
    let holds_orc = json!({ "op": "strcol", "col": "typeLine", "m": { "k": "ilike", "s": "orc" } });
    let line = r"(^|\s)(orc)(\s|$)";
    let given = r"(^|\n)~ is also an? ([^.\n]*[ ,])?(orc)([ ,.\n]|$)";
    let is_orc = json!({
        "op": "typeKnown",
        "line": { "k": "re", "src": line, "icase": true, "minus": false },
        "given": { "k": "re", "src": given, "icase": true, "minus": false },
    });
    let mut next = random(23);
    asking(&loaded, |q| {
        for (sub, lends) in [(holds_orc, false), (is_orc, true)] {
            let op = Op::read(q, &sub).unwrap();
            let borrowed = check(q, &op, &mut next, |i| [F, T, NUL][of(i) % 3]);
            assert_eq!(borrowed > 0, lends);
            let op = Op::read(q, &json!({ "op": "cardsWhose", "sub": sub })).unwrap();
            check(q, &op, &mut next, |i| {
                if cards[i / 3].contains(&4) { T } else { F }
            });
        }
    });
}
