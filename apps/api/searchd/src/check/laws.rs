//! What `check_order` makes sure of. It compares each row with the next, which must be
//! enough for all of a snapshot.

use super::*;
use crate::laws::cases;
use crate::testing::empty_sections;

/// Every card part of up to four printings of three cards, with names, card ranks and
/// preferences from small sets. One passes only if each card's printings lie together, the
/// cards by their first name and then their rank, and each card's printings by preference.
#[test]
fn a_snapshot_that_passes_is_in_order_as_a_whole() {
    let (mut passed, mut failed) = (0, 0);
    for case in cases(81 * 16 * 27 * 81 * 2, 10_000) {
        let mut rest = case;
        let mut digit = |base: usize| {
            let digit = rest % base;
            rest /= base;
            digit as u32
        };
        let mut four = |base: usize| [(); 4].map(|()| digit(base));
        let (cards, names, tails) = (four(3), four(2), four(3));
        let ranks = [digit(3), digit(3), digit(3)];
        let n = 3 + rest % 2;
        let (mut card, _) = empty_sections();
        card.p_sid = (0..n as u8).map(|i| [i; 16]).collect();
        card.p_card = cards[..n].to_vec();
        card.p_name_rank = names[..n].to_vec();
        card.rank_tail = tails[..n].to_vec();
        card.card_rank = ranks.to_vec();
        let passes = check_order(&card.view()).is_ok();

        let first_name = |id: u32| (0..n).filter(|&i| cards[i] == id).map(|i| names[i]).min();
        let key = |i: usize| (first_name(cards[i]), ranks[cards[i] as usize]);
        let pairs = || (0..n).flat_map(|i| (i + 1..n).map(move |j| (i, j)));
        let in_order = pairs().all(|(i, j)| {
            if cards[i] == cards[j] {
                tails[i] < tails[j] && (i..j).all(|k| cards[k] == cards[i])
            } else {
                key(i) < key(j)
            }
        });
        assert_eq!(passes, in_order, "{cards:?} {names:?} {ranks:?} {tails:?}");
        *if passes { &mut passed } else { &mut failed } += 1;
    }
    assert!(passed > 100 && failed > 100, "{passed} {failed}");
}
