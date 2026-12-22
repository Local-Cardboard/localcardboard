//! Puts a snapshot's printings in name order, a card's together and in the order searches
//! prefer them. A card is then one run of bits, so a search counts cards with whole-word
//! arithmetic, and a page of results reads neighbouring rows.

use crate::layout::{CardSections, is_printing_column};
use crate::query::{ones, set};
use crate::{Result, bail, json_out};

/// Reorders every section that holds or names printings, and gives each printing's new
/// place by its old one.
pub fn by_name(c: &mut CardSections) -> Vec<u32> {
    let n = c.p_sid.len();
    // Some printings of a card go by another name. The card goes by its first.
    let mut card_name = vec![u32::MAX; c.card_rank.len()];
    for (&card, &rank) in c.p_card.iter().zip(&c.p_name_rank) {
        let first = &mut card_name[card as usize];
        *first = rank.min(*first);
    }
    let mut order: Vec<u32> = (0..n as u32).collect();
    order.sort_unstable_by_key(|&i| {
        let card = c.p_card[i as usize] as usize;
        (card_name[card], c.card_rank[card], c.rank_tail[i as usize])
    });
    let mut place = vec![0u32; n];
    for (at, &i) in order.iter().enumerate() {
        place[i as usize] = at as u32;
    }

    c.permute_rows(is_printing_column, &order);
    let words = n.div_ceil(64);
    for bits in [
        &mut c.bits_shown,
        &mut c.bits_extra,
        &mut c.bits_also_a,
        &mut c.closed_true,
        &mut c.closed_null,
    ] {
        *bits = bits
            .chunks(words.max(1))
            .flat_map(|row| {
                let mut moved = vec![0; words];
                for i in ones(row) {
                    set(&mut moved, place[i] as usize);
                }
                moved
            })
            .collect();
    }
    (c.p_illus_off, c.p_illus_items) = regroup(&c.p_illus_off, &c.p_illus_items, &order);
    for group in c.illus_print_off.windows(2) {
        let printings = &mut c.illus_print_items[group[0] as usize..group[1] as usize];
        for i in printings.iter_mut() {
            *i = place[*i as usize];
        }
        printings.sort_unstable();
    }
    (c.image_off, c.image_json) = regroup(&c.image_off, &c.image_json, &order);
    place
}

/// Writes the part of each printing's row that every search gives alike.
pub fn render_rows(c: &mut CardSections) -> Result<()> {
    let (mut off, mut json) = (vec![0], Vec::new());
    for i in 0..c.p_sid.len() {
        write_row(c, i, &mut json);
        let Ok(end) = u32::try_from(json.len()) else {
            bail!("printing rows exceed the 32-bit snapshot offset");
        };
        off.push(end);
    }
    (c.row_off, c.row_json) = (off, json);
    Ok(())
}

fn write_row(c: &CardSections, i: usize, out: &mut Vec<u8>) {
    let text = |id: i32| {
        let id = usize::try_from(id).ok()?;
        Some(&c.str_bytes[c.str_off[id] as usize..c.str_off[id + 1] as usize])
    };
    out.push(b'[');
    json_out::uuid(out, &c.card_key[c.p_card[i] as usize]);
    out.extend_from_slice(if c.p_oracle_null[i] != 0 {
        b",0,"
    } else {
        b",1,"
    });
    json_out::str_or_null(out, text(c.p_name[i]));
    out.push(b',');
    json_out::uuid(out, &c.p_sid[i]);
    out.push(b',');
    json_out::str_or_null(out, text(c.p_set_code[i]));
    out.push(b',');
    json_out::str_or_null(out, text(c.p_collector_number[i]));
    out.push(b',');
    json_out::iso_day(out, c.p_released[i]);
    out.push(b',');
}

fn regroup<T: Copy>(off: &[u32], items: &[T], order: &[u32]) -> (Vec<u32>, Vec<T>) {
    let mut moved_off = vec![0];
    let mut moved = Vec::with_capacity(items.len());
    for &i in order {
        let i = i as usize;
        moved.extend_from_slice(&items[off[i] as usize..off[i + 1] as usize]);
        moved_off.push(moved.len() as u32);
    }
    (moved_off, moved)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::empty_sections;

    #[test]
    fn keeps_every_row_with_its_printing() {
        let (mut c, _) = empty_sections();
        // Card 0 goes by names 7 and 2, card 1 by 3, and card 2 shares its name with card 1.
        c.card_rank = vec![1, 2, 0];
        c.p_sid = (0..6).map(|i| [i; 16]).collect();
        c.p_card = vec![0, 1, 0, 2, 1, 0];
        c.p_name_rank = vec![7, 3, 2, 3, 3, 7];
        c.rank_tail = vec![4, 5, 3, 0, 1, 2];
        c.bits_shown = vec![0b100110];
        c.closed_true = vec![0b000001, 0b010010];
        c.p_illus_off = vec![0, 1, 1, 3, 3, 4, 4];
        c.p_illus_items = vec![0, 0, 1, 1];
        c.illus_print_off = vec![0, 2, 4];
        c.illus_print_items = vec![0, 2, 2, 4];
        c.image_off = vec![0, 1, 2, 4, 5, 6, 7];
        c.image_json = b"abccdef".to_vec();
        c.fill_empty(is_printing_column, 6);

        let place = by_name(&mut c);

        assert_eq!(place, [2, 5, 1, 3, 4, 0]);
        let ids: Vec<u8> = c.p_sid.iter().map(|id| id[0]).collect();
        assert_eq!(ids, [5, 2, 0, 3, 4, 1]);
        assert_eq!(c.p_card, [0, 0, 0, 2, 1, 1]);
        assert_eq!(c.rank_tail, [2, 3, 4, 0, 1, 5]);
        assert_eq!(c.bits_shown, [0b100011]);
        assert_eq!(c.closed_true, [0b000100, 0b110000]);
        assert_eq!(c.p_illus_off, [0, 0, 2, 3, 3, 4, 4]);
        assert_eq!(c.p_illus_items, [0, 1, 0, 1]);
        assert_eq!(c.illus_print_items, [1, 2, 1, 4]);
        assert_eq!(c.image_off, [0, 1, 3, 4, 5, 6, 7]);
        assert_eq!(c.image_json, b"fccadeb");
    }
}
