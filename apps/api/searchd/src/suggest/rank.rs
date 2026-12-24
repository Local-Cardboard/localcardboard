//! Ranks the names the daemon fetched for a suggest plan, with the same steps as
//! src/lib/search/suggest-rank.ts. Both must give the same answer, so each sort here is
//! stable like JavaScript's, and each number is computed in the same order there.

use std::cmp::Ordering;

use crate::query::{Clock, Res};

use super::distance::{
    NOT_WITHIN, Trigrams, distances, distances_within, full_distance, steady_ln,
};
use super::keys::{
    british_normalize, consonant_skeleton, magic_phonetic, skeleton_first_letter,
    sound_first_letter,
};
use super::plan::is_stopword;

mod dedup;
mod finish;
mod fuzzy;

use dedup::{Deduped, KeySet};

pub const MOST_NAMES: usize = 10;
const FUZZY_KEEP: usize = 32;
const UNRANKED: f64 = 40_000.0;
const WHOLE_FLOOR: f64 = 0.4;
const CONFIDENT_LETTERS: usize = 3;
const PREFIX_CARDS: usize = 16;
const WORD_CARDS: usize = 16;
const FUZZY_TOP: usize = 14;
const ACRONYM_PROMOTE_MOST_PRIOR: i64 = 350;
const ACRONYM_PROMOTE_FEWEST_PREFIX_PRIOR: i64 = 2000;
const ACRONYM_CONFIDENT_MOST_PRIOR: i64 = 2000;
const ACRONYM_CONFIDENT_LEAD: i64 = 5;
const NO_PRIOR: i64 = 2_147_483_647;
const MOST_COUNTED: i64 = 65_535;
const MOST_TYPED_WORDS: usize = 8;
const NAME_WORDS: usize = 12;

pub const ROW_KIND_CARD: u8 = 0;
pub const ROW_KIND_FACE: u8 = 1;
pub const ROW_KIND_FLAVOR_NAME: u8 = 2;
pub const ROW_KIND_PRINTED_NAME: u8 = 3;

pub const WORD_LIST_ONE: u8 = 0;
pub const WORD_LIST_WORD: u8 = 1;
pub const WORD_LIST_PART: u8 = 2;
pub const WORD_LIST_OUT_OF_ORDER: u8 = 3;

// Lower is better. The wire tier each maps to is in wire_tier.
mod tier {
    pub const EXACT: u8 = 1;
    pub const THE_EXACT: u8 = 2;
    pub const ACRONYM_TOP: u8 = 3;
    pub const PREFIX: u8 = 4;
    pub const ALIAS_THE_EXACT: u8 = 5;
    pub const WORD: u8 = 6;
    pub const ACRONYM: u8 = 7;
    pub const INFIX: u8 = 8;
    pub const OUT_OF_ORDER_ALL: u8 = 9;
    pub const OUT_OF_ORDER: u8 = 10;
    pub const WORD_PART: u8 = 11;
    pub const FUZZY: u8 = 12;
}

use tier::*;

/// One card name row. Copy, so lists and placed rows hold it by value.
#[derive(Clone, Copy)]
pub struct NameRow<'a> {
    /// named_rank. Unique per row, so it is also the row's identity (TS rowId).
    pub rank: u16,
    /// The card's index. Two rows share a card exactly when they share cardKey.
    pub card: u32,
    /// UTF-8.
    pub name: &'a [u8],
    /// UTF-8.
    pub face: &'a [u8],
    /// a-z and 0-9.
    pub folded: &'a [u8],
    /// a-z, 0-9 and spaces.
    pub spaced: &'a [u8],
    pub prior: Option<i32>,
    pub row_kind: u8,
    pub face_place: Option<i32>,
    pub face_length: i32,
    pub is_front: bool,
    pub sets: i32,
    pub game_changer: bool,
    pub word_count: i32,
}

#[derive(Clone, Copy)]
pub struct FirstWord {
    pub first_count: u32,
    pub first_min_prior: u32,
}

#[derive(Clone, Copy)]
pub struct Acronym<'a> {
    pub row: NameRow<'a>,
    pub spoken: bool,
}

#[derive(Clone, Copy)]
pub struct WordHit<'a> {
    pub row: NameRow<'a>,
    pub list: u8,
    pub whole: bool,
}

#[derive(Clone, Copy)]
pub struct PoolHit<'a> {
    pub row: NameRow<'a>,
    pub score: f64,
    pub first_word: Option<FirstWord>,
}

/// Each list is in named_rank order, except pool, which is best score first.
#[derive(Default)]
pub struct Candidates<'a> {
    pub exact: Vec<NameRow<'a>>,
    pub prefix: Vec<NameRow<'a>>,
    pub shared_faces: Vec<NameRow<'a>>,
    pub the_stripped: Vec<NameRow<'a>>,
    pub spaced_prefix: bool,
    pub acronyms: Vec<Acronym<'a>>,
    pub words: Vec<WordHit<'a>>,
    pub infix: Vec<NameRow<'a>>,
    pub pool: Vec<PoolHit<'a>>,
}

/// What the ranker reads of a plan (TS SuggestPlan).
pub struct RankPlan<'p> {
    pub typed_folded: &'p [u8],
    pub typed_spaced: &'p [u8],
    /// plan.words.length
    pub word_count: usize,
    /// plan.rawWordCount
    pub raw_word_count: usize,
    pub joined_by_or: bool,
    /// plan.markedWords.length > 0
    pub marked: bool,
    /// plan.fuzzy?.words. None when plan.fuzzy is null.
    pub fuzzy_words: Option<&'p [&'p [u8]]>,
}

pub struct Suggestion<'a> {
    pub row: NameRow<'a>,
    /// "exact", "prefix", "word", "infix" or "fuzzy".
    pub tier: &'static str,
}

pub struct Ranked<'a> {
    pub syntax: bool,
    pub names: Vec<Suggestion<'a>>,
    pub confident: bool,
    /// Card indexes, each once, in the order TS's Set first sees them.
    pub read_keys: Vec<u32>,
}

#[derive(Clone, Copy, Default)]
struct FuzzyMeta {
    qual: f64,
    word_match: f64,
    rank_key: f64,
    folded_cost: u32,
    folded_likeness: f64,
    all_words_covered: bool,
    all_words_exact: bool,
    sounds_like_first_word: bool,
    matched_first_word: bool,
    matched_first_word_start: bool,
    best_single_cost: u32,
    name_word_count: usize,
    whole_folded_match: bool,
    has_extra_words: bool,
    has_extra_non_stop: bool,
    most_short_word_cost: u32,
    first_word: Option<FirstWord>,
}

// A fuzzy fit's meta is its index in Ranking::metas.
#[derive(Clone, Copy)]
struct Placed<'c, 'a> {
    row: &'c NameRow<'a>,
    tier: u8,
    listed_key: Option<f64>,
    shared: bool,
    meta: Option<usize>,
    whole: bool,
}

fn is_alias(row: &NameRow) -> bool {
    row.row_kind >= ROW_KIND_FLAVOR_NAME
}

// TS faceKey: two rows share a face key when both or neither are aliases and the faces match.
fn same_face(a: &NameRow, b: &NameRow) -> bool {
    is_alias(a) == is_alias(b) && a.face == b.face
}

fn prior_or_none(row: &NameRow) -> i64 {
    row.prior.map_or(NO_PRIOR, i64::from)
}

// Math.sign as an order. NaN counts as equal, as `||` passes over it in TS.
fn sign(d: f64) -> Ordering {
    if d < 0.0 {
        Ordering::Less
    } else if d > 0.0 {
        Ordering::Greater
    } else {
        Ordering::Equal
    }
}

fn nulls_last(a: Option<i32>, b: Option<i32>) -> Ordering {
    match (a, b) {
        (Some(a), Some(b)) => a.cmp(&b),
        _ => a.is_none().cmp(&b.is_none()),
    }
}

fn higher_first(a: Option<f64>, b: Option<f64>) -> Ordering {
    match (a, b) {
        (Some(a), Some(b)) => sign(b - a),
        _ => a.is_none().cmp(&b.is_none()),
    }
}

// Which of one card's names to list: its own name before an alias, a shorter face, then
// the earlier face.
fn preferred(a: &NameRow, b: &NameRow) -> Ordering {
    is_alias(a)
        .cmp(&is_alias(b))
        .then(a.face_length.cmp(&b.face_length))
        .then(a.row_kind.cmp(&b.row_kind))
        .then_with(|| nulls_last(a.face_place, b.face_place))
}

fn card_order(a: &Placed, b: &Placed) -> Ordering {
    a.tier
        .cmp(&b.tier)
        .then_with(|| higher_first(a.listed_key, b.listed_key))
        .then_with(|| preferred(a.row, b.row))
        .then(a.row.rank.cmp(&b.row.rank))
}

fn face_order(a: &Placed, b: &Placed) -> Ordering {
    a.row
        .row_kind
        .cmp(&b.row.row_kind)
        .then(b.row.is_front.cmp(&a.row.is_front))
        .then_with(|| nulls_last(a.row.prior, b.row.prior))
        .then(a.row.rank.cmp(&b.row.rank))
}

fn list_order(a: &Placed, b: &Placed) -> Ordering {
    a.tier
        .cmp(&b.tier)
        .then_with(|| higher_first(a.listed_key, b.listed_key))
        .then(a.row.rank.cmp(&b.row.rank))
}

/// The first k cards of a list in rank order, each by its preferred name. A card's later,
/// more preferred name takes its place, and a whole-word fit of the same card marks it.
struct TopCards<'c, 'a> {
    top: Vec<(&'c NameRow<'a>, bool)>,
    k: usize,
}

impl<'c, 'a> TopCards<'c, 'a> {
    fn new(k: usize) -> Self {
        TopCards {
            top: Vec::with_capacity(k),
            k,
        }
    }

    /// Takes the next item. True once it holds k cards.
    fn offer(&mut self, row: &'c NameRow<'a>, whole: bool) -> bool {
        if let Some(held) = self.top.iter_mut().find(|(held, _)| held.card == row.card) {
            if preferred(row, held.0) == Ordering::Less {
                *held = (row, whole);
            } else if whole {
                held.1 = true;
            }
            return false;
        }
        self.top.push((row, whole));
        self.top.len() == self.k
    }
}

fn top_cards<'c, 'a>(
    items: impl Iterator<Item = (&'c NameRow<'a>, bool)>,
    k: usize,
) -> Vec<(&'c NameRow<'a>, bool)> {
    let mut top = TopCards::new(k);
    for (row, whole) in items {
        if top.offer(row, whole) {
            break;
        }
    }
    top.top
}

fn fit<'c, 'a>(row: &'c NameRow<'a>, tier: u8) -> Placed<'c, 'a> {
    Placed {
        row,
        tier,
        listed_key: None,
        shared: false,
        meta: None,
        whole: false,
    }
}

// Rarer acronyms first: a card printed in many sets is better known.
fn acronym_key(row: &NameRow, spoken: bool) -> f64 {
    let prior = row.prior.map_or(UNRANKED, |prior| f64::from(prior) + 1.0);
    let sets = f64::from(row.sets.max(1));
    -(prior / (sets * sets * sets.sqrt()) + if spoken { 1e9 } else { 0.0 })
}

struct Ranking<'r, 'c, 'a> {
    plan: &'r RankPlan<'r>,
    c: &'c Candidates<'a>,
    every: bool,
    metas: Vec<FuzzyMeta>,
}

/// Ranks the fetched lists into the names to list and whether the first is surely meant.
pub fn rank<'a>(
    plan: &RankPlan<'_>,
    candidates: &Candidates<'a>,
    every: bool,
    clock: &Clock,
) -> Res<Ranked<'a>> {
    let tf = plan.typed_folded;
    if tf.len() < 2 {
        return Ok(Ranked::nothing(false, Vec::new()));
    }
    clock.check()?;
    let mut ranking = Ranking {
        plan,
        c: candidates,
        every,
        metas: Vec::new(),
    };
    let c = candidates;
    let mut rows: Vec<Placed> = Vec::with_capacity(64);
    let no_marks = !plan.marked;
    if no_marks && c.exact.len() + c.prefix.len() > 0 {
        ranking.folded_prefix(&mut rows);
        rows.extend(the_stripped(c));
        let early = dedup::dedup(&rows);
        if !every && early.lit_faces >= MOST_NAMES && !ranking.could_promote_acronym(&early.placed)
        {
            return Ok(ranking.finish(early, &[]));
        }
    } else {
        rows.extend(c.exact.iter().map(|row| fit(row, EXACT)));
        rows.extend(c.prefix.iter().map(|row| fit(row, PREFIX)));
        rows.extend(the_stripped(c));
    }
    let mut strong_count = rows.len();
    strong_count += ranking.word_fits(&mut rows);
    if strong_count < 12 {
        ranking.infix_fits(&mut rows, strong_count);
    }
    if !plan.joined_by_or && no_marks && plan.raw_word_count == 1 {
        ranking.acronym_fits(&mut rows);
    }
    let literal = dedup::dedup(&rows);
    if plan.joined_by_or {
        if literal.lit_faces == 0 {
            return Ok(Ranked::nothing(true, Vec::new()));
        }
        return Ok(ranking.finish(literal, &[]));
    }
    let exact_or_spaced = c.spaced_prefix
        || literal.placed.iter().any(|p| {
            matches!(
                p.tier,
                EXACT | THE_EXACT | ALIAS_THE_EXACT | ACRONYM_TOP | OUT_OF_ORDER_ALL
            )
        });
    let skips_fuzzy = no_marks
        && (exact_or_spaced
            || (literal.lit_faces >= MOST_NAMES && (literal.strong_anchor || tf.len() <= 4)));
    if skips_fuzzy && !every {
        return Ok(ranking.finish(literal, &[]));
    }
    clock.check()?;
    let fuzzy = ranking.fuzzy_fits(clock)?;
    rows.extend_from_slice(&fuzzy);
    let deduped = dedup::dedup(&rows);
    Ok(ranking.finish(deduped, &fuzzy))
}

impl<'a> Ranked<'a> {
    fn nothing(syntax: bool, read_keys: Vec<u32>) -> Self {
        Ranked {
            syntax,
            names: Vec::new(),
            confident: false,
            read_keys,
        }
    }
}

fn the_stripped<'c, 'a>(c: &'c Candidates<'a>) -> impl Iterator<Item = Placed<'c, 'a>> {
    c.the_stripped.iter().map(|row| {
        let tier = if is_alias(row) {
            ALIAS_THE_EXACT
        } else {
            THE_EXACT
        };
        fit(row, tier)
    })
}

impl<'r, 'c, 'a> Ranking<'r, 'c, 'a> {
    fn folded_prefix(&self, rows: &mut Vec<Placed<'c, 'a>>) {
        let (plan, c) = (self.plan, self.c);
        rows.extend(c.exact.iter().map(|row| fit(row, EXACT)));
        if c.prefix.is_empty() {
            return;
        }
        if plan.joined_by_or || c.prefix.len() <= PREFIX_CARDS * 2 {
            rows.extend(c.prefix.iter().map(|row| fit(row, PREFIX)));
            return;
        }
        let top = top_cards(c.prefix.iter().map(|row| (row, false)), PREFIX_CARDS);
        let mut held = KeySet::with_room(rows.len() + top.len() + c.shared_faces.len());
        for p in rows.iter() {
            held.insert(u32::from(p.row.rank));
        }
        for &(row, _) in &top {
            if held.insert(u32::from(row.rank)) {
                rows.push(fit(row, PREFIX));
            }
        }
        // TS groups shared_faces by face key; scanning them in order for each row gives
        // the same rows in the same order.
        for i in 0..rows.len() {
            let row = rows[i].row;
            for other in c.shared_faces.iter().filter(|other| same_face(other, row)) {
                if !held.insert(u32::from(other.rank)) {
                    continue;
                }
                let tier = if other.folded.len() == plan.typed_folded.len() {
                    EXACT
                } else {
                    PREFIX
                };
                rows.push(fit(other, tier));
            }
        }
    }

    // A three-letter acronym of a popular card can go before prefix fits that are few and rare.
    fn could_promote_acronym(&self, placed: &[Placed]) -> bool {
        let (plan, c) = (self.plan, self.c);
        !plan.joined_by_or
            && plan.word_count == 1
            && plan.typed_folded.len() == 3
            && !c.acronyms.is_empty()
            && !placed
                .iter()
                .any(|p| p.tier == EXACT || p.tier == THE_EXACT)
            && placed
                .iter()
                .filter(|p| p.tier == PREFIX && !is_alias(p.row))
                .count()
                < MOST_NAMES
    }

    fn word_fits(&self, rows: &mut Vec<Placed<'c, 'a>>) -> usize {
        let (plan, c) = (self.plan, self.c);
        let mut held = KeySet::with_room(rows.len());
        for p in rows.iter() {
            held.insert(u32::from(p.row.rank));
        }
        let fresh = c
            .words
            .iter()
            .filter(|hit| !held.contains(u32::from(hit.row.rank)));
        if plan.word_count == 1 {
            let top = top_cards(fresh.map(|hit| (&hit.row, hit.whole)), WORD_CARDS);
            rows.extend(top.iter().map(|&(row, whole)| Placed {
                whole,
                ..fit(row, WORD)
            }));
            return top.len();
        }
        let mut top = TopCards::new(WORD_CARDS);
        for hit in fresh {
            let row = &hit.row;
            if hit.list == WORD_LIST_WORD {
                if top.offer(row, hit.whole) {
                    break;
                }
            } else if hit.list == WORD_LIST_PART {
                rows.push(fit(row, WORD_PART));
            } else if !plan.joined_by_or {
                let all = i64::from(row.word_count) == plan.word_count as i64;
                rows.push(fit(row, if all { OUT_OF_ORDER_ALL } else { OUT_OF_ORDER }));
            }
        }
        rows.extend(top.top.iter().map(|&(row, whole)| Placed {
            whole,
            ..fit(row, WORD)
        }));
        top.top.len()
    }

    fn infix_fits(&self, rows: &mut Vec<Placed<'c, 'a>>, strong_count: usize) {
        let (plan, c) = (self.plan, self.c);
        let mut held = KeySet::with_room(rows.len());
        for p in rows.iter().filter(|p| p.tier <= INFIX) {
            held.insert(u32::from(p.row.rank));
        }
        let fresh = c
            .infix
            .iter()
            .filter(|row| !held.contains(u32::from(row.rank)));
        if plan.typed_folded.len() >= 3 {
            let mut added = 0;
            for row in fresh {
                rows.push(fit(row, INFIX));
                added += 1;
                if strong_count + added >= 20 {
                    break;
                }
            }
            return;
        }
        let most = 20usize.saturating_sub(strong_count).max(1);
        let top = top_cards(fresh.map(|row| (row, false)), most);
        rows.extend(top.iter().map(|&(row, _)| fit(row, INFIX)));
    }

    fn acronym_fits(&self, rows: &mut Vec<Placed<'c, 'a>>) {
        let c = self.c;
        let tf = self.plan.typed_folded;
        if c.acronyms.is_empty() {
            return;
        }
        let has_exact = rows.iter().any(|p| p.tier == EXACT || p.tier == THE_EXACT);
        let mut prefix_count = 0;
        let mut best_prefix_prior = NO_PRIOR;
        for p in rows.iter() {
            if p.tier != PREFIX || is_alias(p.row) {
                continue;
            }
            prefix_count += 1;
            if let Some(prior) = p.row.prior {
                best_prefix_prior = best_prefix_prior.min(i64::from(prior));
            }
        }
        let can_promote =
            !has_exact && prefix_count > 0 && prefix_count < MOST_NAMES && tf.len() == 3;
        for acronym in &c.acronyms {
            let row = &acronym.row;
            let prior = prior_or_none(row);
            let promote = can_promote
                && ((prior <= ACRONYM_PROMOTE_MOST_PRIOR
                    && best_prefix_prior >= ACRONYM_PROMOTE_FEWEST_PREFIX_PRIOR)
                    || (row.game_changer && prior < best_prefix_prior));
            let tier = if promote { ACRONYM_TOP } else { ACRONYM };
            rows.push(Placed {
                listed_key: Some(acronym_key(row, acronym.spoken)),
                ..fit(row, tier)
            });
        }
    }
}

#[cfg(kani)]
mod proofs;
