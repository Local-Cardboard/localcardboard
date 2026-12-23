//! The lists a suggest plan names, read from the snapshot's suggest index. Postgres reads
//! the same lists in one statement (src/db/search/suggest-candidates.ts). Each list is
//! "the first N names in popularity order that pass a test", so the two give the same
//! names whichever way each finds them.

use std::cell::RefCell;
use std::cmp::Reverse;
use std::collections::BinaryHeap;

use super::index::{names_under, names_with_run, range_low, words_under};
use super::keys::{self, kind};
use super::plan::{self, Fuzzy, Plan, name_probe, postings_taken, probe};
use super::prefixes::{self, Prefixes};
use super::rank::{
    Acronym, Candidates, FirstWord, NameRow, PoolHit, ROW_KIND_FLAVOR_NAME, WORD_LIST_ONE,
    WORD_LIST_OUT_OF_ORDER, WORD_LIST_PART, WORD_LIST_WORD, WordHit,
};
use crate::layout::CardView;
use crate::loaded;
use crate::query::{Clock, Res};

const LETTERS_AND_DIGITS: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";

/// Marks over places or word ids. A new stamp clears them all at once.
#[derive(Default)]
struct Marks {
    stamp: Vec<u32>,
    now: u32,
}

impl Marks {
    fn fresh(&mut self, size: usize) {
        if self.stamp.len() < size {
            self.stamp.resize(size, 0);
        }
        self.now = self.now.wrapping_add(1);
        if self.now == 0 {
            self.stamp.fill(0);
            self.now = 1;
        }
    }

    fn has(&self, at: usize) -> bool {
        self.stamp[at] == self.now
    }

    fn insert(&mut self, at: usize) -> bool {
        let fresh = self.stamp[at] != self.now;
        self.stamp[at] = self.now;
        fresh
    }
}

/// The most weight a name, or the most strength a word, has had this round.
#[derive(Default)]
struct Most {
    marks: Marks,
    value: Vec<i64>,
    touched: Vec<u32>,
}

impl Most {
    fn fresh(&mut self, size: usize) {
        self.marks.fresh(size);
        if self.value.len() < size {
            self.value.resize(size, 0);
        }
        self.touched.clear();
    }

    fn raise(&mut self, at: usize, value: i64) {
        if self.marks.insert(at) {
            self.value[at] = value;
            self.touched.push(at as u32);
        } else if value > self.value[at] {
            self.value[at] = value;
        }
    }
}

/// Buffers one thread reuses across calls, sized to the snapshot on each call.
#[derive(Default)]
struct Scratch {
    seen: Marks,
    held: Marks,
    heap: BinaryHeap<Reverse<(u16, u32)>>,
    cursors: Vec<u32>,
    ranks: Vec<u16>,
    strength: Most,
    word_weight: Most,
    fold_weight: Most,
    scored: Marks,
    score: Vec<i64>,
    bits: Vec<u32>,
    pool: Vec<u32>,
    picked: Vec<(u32, u32)>,
}

impl Scratch {
    fn fit(&mut self, names: usize) {
        if self.score.len() < names {
            self.score.resize(names, 0);
            self.bits.resize(names, 0);
        }
    }
}

thread_local! {
    static SCRATCH: RefCell<Scratch> = RefCell::new(Scratch::default());
}

/// Whether the text holds the needle. An empty needle is held, as Postgres's strpos says.
/// Names are short, so a plain scan beats setting up a searcher.
fn holds(text: &[u8], needle: &[u8]) -> bool {
    let Some((&first, rest)) = needle.split_first() else {
        return true;
    };
    let Some(last) = text.len().checked_sub(needle.len()) else {
        return false;
    };
    (0..=last).any(|at| text[at] == first && text[at + 1..].starts_with(rest))
}

/// Places in the text where the needle starts a word.
fn word_starts<'t>(spaced: &'t [u8], needle: &'t [u8]) -> impl Iterator<Item = usize> + 't {
    (0..(spaced.len() + 1).saturating_sub(needle.len()))
        .filter(move |&at| (at == 0 || spaced[at - 1] == b' ') && spaced[at..].starts_with(needle))
}

/// (' ' || spaced) LIKE '% needle%'.
fn holds_word_starting(spaced: &[u8], needle: &[u8]) -> bool {
    word_starts(spaced, needle).next().is_some()
}

/// (' ' || spaced || ' ') LIKE '% word %'.
fn holds_word(spaced: &[u8], word: &[u8]) -> bool {
    word_starts(spaced, word).any(|at| {
        let end = at + word.len();
        end == spaced.len() || spaced[end] == b' '
    })
}

/// (' ' || spaced) LIKE '% w1% w2% ...'.
fn in_order(spaced: &[u8], words: &[&[u8]]) -> bool {
    let mut from = 0;
    for &word in words {
        let Some(at) = word_starts(spaced, word).find(|&at| at >= from) else {
            return false;
        };
        from = at + word.len() + 1;
    }
    true
}

/// Keeps the n best places, best first. Places are distinct.
fn first_by_rank<T: Ord>(ranks: &mut Vec<T>, n: usize) {
    if ranks.len() > n {
        ranks.select_nth_unstable(n);
        ranks.truncate(n);
    }
    ranks.sort_unstable();
}

/// Visits each place in any of the lists, best first and once each, until `visit` says
/// to stop. Each list is best first.
fn union_walk(
    lists: &[&[u16]],
    heap: &mut BinaryHeap<Reverse<(u16, u32)>>,
    cursors: &mut Vec<u32>,
    mut visit: impl FnMut(u16) -> bool,
) {
    heap.clear();
    cursors.clear();
    cursors.resize(lists.len(), 0);
    heap.extend(
        lists
            .iter()
            .enumerate()
            .filter_map(|(k, list)| Some(Reverse((*list.first()?, k as u32)))),
    );
    let mut last = None;
    while let Some(Reverse((rank, k))) = heap.pop() {
        let at = &mut cursors[k as usize];
        *at += 1;
        if let Some(&next) = lists[k as usize].get(*at as usize) {
            heap.push(Reverse((next, k)));
        }
        if last != Some(rank) {
            last = Some(rank);
            if !visit(rank) {
                return;
            }
        }
    }
}

/// The card names, looked up by place.
pub struct Names<'a> {
    c: &'a CardView<'a>,
    prefixes: &'a Prefixes,
}

impl<'a> Names<'a> {
    pub fn new(c: &'a CardView<'a>, prefixes: &'a Prefixes) -> Names<'a> {
        Names { c, prefixes }
    }

    fn count(&self) -> usize {
        self.c.name_rank.len()
    }

    fn row(&self, rank: u16) -> usize {
        self.c.name_by_rank[rank as usize] as usize
    }

    fn text(&self, id: i32) -> &'a [u8] {
        loaded::text(self.c, id as usize)
    }

    fn folded(&self, rank: u16) -> &'a [u8] {
        self.text(self.c.name_folded[self.row(rank)])
    }

    fn spaced(&self, rank: u16) -> &'a [u8] {
        self.text(self.c.name_spaced[self.row(rank)])
    }

    pub fn name_row(&self, rank: u16) -> NameRow<'a> {
        let c = self.c;
        let r = self.row(rank);
        let present = |v: i32| Some(v).filter(|&v| v >= 0);
        NameRow {
            rank,
            card: c.name_card[r],
            name: self.text(c.name_name[r]),
            face: self.text(c.name_face[r]),
            folded: self.text(c.name_folded[r]),
            spaced: self.text(c.name_spaced[r]),
            prior: present(c.name_prior[r]),
            row_kind: c.name_kind[r],
            face_place: present(c.name_face_place[r]),
            face_length: c.name_face_length[r],
            is_front: c.name_front[r] != 0,
            sets: i32::from(c.name_sets[r]),
            game_changer: c.name_game_changer[r] != 0,
            word_count: i32::from(c.name_word_count[r]),
        }
    }

    fn rows(&self, ranks: &[u16]) -> Vec<NameRow<'a>> {
        ranks.iter().map(|&rank| self.name_row(rank)).collect()
    }

    /// Where the names whose folded text is `start`, then those starting with it, sit in
    /// name.by_folded.
    fn folded_range(&self, start: &[u8]) -> (usize, usize, usize) {
        let by = self.c.name_by_folded;
        let (from, padded, to) = prefixes::span(&self.prefixes.folded, start);
        if prefixes::starts_all(start) {
            let equal = from + by[from..padded].partition_point(|&r| self.folded(r) == start);
            return (from, equal, to);
        }
        let lo = from + by[from..to].partition_point(|&r| self.folded(r) < start);
        let equal = lo + by[lo..to].partition_point(|&r| self.folded(r) == start);
        let hi = equal + by[equal..to].partition_point(|&r| self.folded(r).starts_with(start));
        (lo, equal, hi)
    }

    /// The span of a table sorted by string id whose text is `text`.
    fn equal_span(&self, ids: &[i32], prefixes: &[u32], text: &[u8]) -> (usize, usize) {
        let (from, _, to) = prefixes::span(prefixes, text);
        let lo = from + ids[from..to].partition_point(|&id| self.text(id) < text);
        let hi = lo + ids[lo..to].partition_point(|&id| self.text(id) == text);
        (lo, hi)
    }

    fn word(&self, text: &[u8]) -> Option<usize> {
        let (from, _, to) = prefixes::span(&self.prefixes.words, text);
        self.c.sug_word[from..to]
            .binary_search_by(|&id| self.text(id).cmp(text))
            .ok()
            .map(|at| from + at)
    }

    /// The vocabulary words starting with `start`, as a span of word ids.
    fn words_starting(&self, start: &[u8]) -> (usize, usize) {
        let (from, _, to) = prefixes::span(&self.prefixes.words, start);
        if prefixes::starts_all(start) {
            return (from, to);
        }
        let words = self.c.sug_word;
        let lo = from + words[from..to].partition_point(|&id| self.text(id) < start);
        let hi = lo + words[lo..to].partition_point(|&id| self.text(id).starts_with(start));
        (lo, hi)
    }

    fn word_ranks(&self, word: usize) -> &'a [u16] {
        let off = self.c.sug_word_off;
        &self.c.sug_word_ranks[off[word] as usize..off[word + 1] as usize]
    }

    /// How many names the words of a span hold, counted once per word.
    fn postings(&self, (lo, hi): (usize, usize)) -> usize {
        (self.c.sug_word_off[hi] - self.c.sug_word_off[lo]) as usize
    }

    fn first_word(&self, rank: u16) -> Option<FirstWord> {
        let spaced = self.spaced(rank);
        let first = spaced.split(|&b| b == b' ').next().unwrap_or_default();
        let word = self.word(first)?;
        Some(FirstWord {
            first_count: u32::from(self.c.sug_word_first_count[word]),
            first_min_prior: u32::from(self.c.sug_word_first_min_prior[word]),
        })
    }

    /// Marked words, an OR between typed words, and, for word lists, the typed words as
    /// read.
    fn passes(&self, plan: &Plan, rank: u16, read: bool) -> bool {
        let r = self.row(rank);
        if !plan.marked_words.is_empty() {
            let matched = self.text(self.c.name_name_matched[r]);
            if !plan.marked_words.iter().all(|w| holds(matched, w)) {
                return false;
            }
        }
        if plan.joined_by_or && !holds_word_starting(self.spaced(rank), plan.typed_spaced) {
            return false;
        }
        !read || {
            let folded = self.folded(rank);
            plan.read_words.iter().all(|w| holds(folded, w))
        }
    }
}

pub fn candidates<'a>(
    names: &Names<'a>,
    plan: &Plan,
    every: bool,
    clock: &Clock,
) -> Res<Candidates<'a>> {
    SCRATCH.with_borrow_mut(|s| {
        s.fit(names.count());
        read(names, plan, every, s, clock)
    })
}

fn read<'a>(
    names: &Names<'a>,
    plan: &Plan,
    every: bool,
    s: &mut Scratch,
    clock: &Clock,
) -> Res<Candidates<'a>> {
    let c = names.c;
    let tf = plan.typed_folded;
    let by_folded = c.name_by_folded;
    let (lo, equal, hi) = names.folded_range(tf);
    // Each name with the place in by_folded it was read from.
    let read_at = |at: usize| {
        let rank = by_folded[at];
        names.passes(plan, rank, false).then_some((rank, at as u32))
    };
    let exact: Vec<(u16, u32)> = (lo..equal).filter_map(read_at).collect();
    let mut prefix: Vec<(u16, u32)> = (equal..hi).filter_map(read_at).collect();
    first_by_rank(&mut prefix, plan::LIST_SIZE_PREFIX);
    let (from, to) = names.equal_span(c.sug_stripped_text, &names.prefixes.stripped, tf);
    let stripped: Vec<u16> = c.sug_stripped_rank[from..to]
        .iter()
        .copied()
        .filter(|&r| names.passes(plan, r, false))
        .collect();
    let spaced_prefix = by_folded[lo..hi]
        .iter()
        .any(|&r| names.spaced(r).starts_with(plan.typed_spaced));
    clock.check()?;
    let mut candidates = Candidates {
        exact: names.rows(&ranks_of(&exact)),
        prefix: names.rows(&ranks_of(&prefix)),
        the_stripped: names.rows(&stripped),
        spaced_prefix,
        ..Candidates::default()
    };
    if plan.marked_words.is_empty()
        && !plan.joined_by_or
        && prefix.len() > plan::LIST_SIZE_PREFIX / 2
    {
        candidates.shared_faces = names.rows(&shared_faces(names, exact.iter().chain(&prefix)));
    }
    if plan.acronym {
        let (from, to) = names.equal_span(c.sug_acronym_text, &names.prefixes.acronyms, tf);
        candidates.acronyms = (from..to)
            .map(|k| Acronym {
                row: names.name_row(c.sug_acronym_rank[k]),
                spoken: c.sug_acronym_spoken[k] != 0,
            })
            .collect();
    }
    if !plan.words.is_empty() {
        candidates.words = word_lists(names, plan, s);
    }
    clock.check()?;
    candidates.infix = names.rows(&infix(names, plan, s));
    // Another name after "The" isn't enough to skip the pool: the ranker may list its card
    // by a name that only starts with the typed text, and misspellings after it.
    let own_stripped = candidates
        .the_stripped
        .iter()
        .any(|row| row.row_kind < ROW_KIND_FLAVOR_NAME);
    let runs = every
        || !plan.marked_words.is_empty()
        || !(!exact.is_empty() || own_stripped || spaced_prefix);
    if plan.has_fuzzy() && runs {
        clock.check()?;
        candidates.pool = fuzzy_pool(names, &plan.fuzzy(), s, clock)?;
    }
    Ok(candidates)
}

fn ranks_of(read: &[(u16, u32)]) -> Vec<u16> {
    read.iter().map(|&(rank, _)| rank).collect()
}

// The names sharing a face with a name the typed text starts, read only when too many
// names start it to list each. Names folded alike sit together in by_folded, around the
// place each name was read from.
fn shared_faces<'r>(names: &Names, read: impl Iterator<Item = &'r (u16, u32)>) -> Vec<u16> {
    let c = names.c;
    let by = c.name_by_folded;
    let folded_at = |at: usize| c.name_folded[names.row(by[at])];
    let mut faces: Vec<(i32, i32, bool, usize)> = read
        .map(|&(rank, at)| {
            let r = names.row(rank);
            (
                c.name_folded[r],
                c.name_face[r],
                c.name_kind[r] >= 2,
                at as usize,
            )
        })
        .collect();
    faces.sort_unstable();
    faces.dedup_by_key(|&mut (folded, face, alias, _)| (folded, face, alias));
    let mut shared: Vec<u16> = Vec::new();
    for (folded, face, alias, at) in faces {
        let lo = at
            - (0..at)
                .rev()
                .take_while(|&k| folded_at(k) == folded)
                .count();
        let hi = at
            + (at..by.len())
                .take_while(|&k| folded_at(k) == folded)
                .count();
        shared.extend(by[lo..hi].iter().copied().filter(|&rank| {
            let r = names.row(rank);
            c.name_face[r] == face && (c.name_kind[r] >= 2) == alias
        }));
    }
    shared.sort_unstable();
    shared
}

// Names holding a word starting with each typed word. One typed word lists them all; more
// list those holding them in order and one whole, in order and none whole, and all whole
// but out of order.
fn word_lists<'a>(names: &Names<'a>, plan: &Plan, s: &mut Scratch) -> Vec<WordHit<'a>> {
    let mut hits = Vec::new();
    let n = names.count();
    if let [first] = plan.words[..] {
        // The names holding a word starting with the typed word are those its words'
        // lists hold, as the vocabulary holds each name's words.
        let (lo, hi) = names.words_starting(first);
        let lists: Vec<&[u16]> = (lo..hi).map(|word| names.word_ranks(word)).collect();
        s.ranks.clear();
        let ranks = &mut s.ranks;
        union_walk(&lists, &mut s.heap, &mut s.cursors, |rank| {
            if names.passes(plan, rank, true) {
                ranks.push(rank);
            }
            ranks.len() < plan::LIST_SIZE_WORDS
        });
        for &rank in &s.ranks {
            let row = names.name_row(rank);
            hits.push(WordHit {
                whole: holds_word(row.spaced, first),
                row,
                list: WORD_LIST_ONE,
            });
        }
        return hits;
    }
    // Every list needs each typed word to start a word of the name, so the names holding
    // the rarest typed word, and then each other, hold them all.
    let mut spans: Vec<(usize, (usize, usize), &[u8])> = plan
        .words
        .iter()
        .map(|&w| {
            let span = names.words_starting(w);
            (names.postings(span), span, w)
        })
        .collect();
    spans.sort_by_key(|&(postings, ..)| postings);
    s.seen.fresh(n);
    s.ranks.clear();
    let (_, rarest, _) = spans[0];
    for word in rarest.0..rarest.1 {
        for &rank in names.word_ranks(word) {
            if s.seen.insert(rank as usize) {
                s.ranks.push(rank);
            }
        }
    }
    for &(postings, (lo, hi), typed) in &spans[1..] {
        if postings > 4 * s.ranks.len() {
            s.ranks
                .retain(|&rank| holds_word_starting(names.spaced(rank), typed));
        } else {
            s.held.fresh(n);
            for word in lo..hi {
                for &rank in names.word_ranks(word) {
                    s.held.insert(rank as usize);
                }
            }
            let held = &s.held;
            s.ranks.retain(|&rank| held.has(rank as usize));
        }
    }
    s.ranks.sort_unstable();
    let out_of_order_most = if plan.joined_by_or {
        0
    } else {
        plan::LIST_SIZE_OUT_OF_ORDER
    };
    let (mut word, mut part, mut out_of_order) = (0, 0, 0);
    for &rank in &s.ranks {
        if word == plan::LIST_SIZE_WORDS
            && part == plan::LIST_SIZE_WORDS
            && out_of_order == out_of_order_most
        {
            break;
        }
        if !names.passes(plan, rank, true) {
            continue;
        }
        let spaced = names.spaced(rank);
        let ordered = in_order(spaced, &plan.words);
        let mut wholes = plan.words.iter().map(|w| holds_word(spaced, w));
        let (list, whole) = if ordered {
            let any_whole = plan.words.iter().any(|w| holds_word(spaced, w));
            if any_whole && word < plan::LIST_SIZE_WORDS {
                word += 1;
                (WORD_LIST_WORD, wholes.all(|w| w))
            } else if !any_whole && part < plan::LIST_SIZE_WORDS {
                part += 1;
                (WORD_LIST_PART, false)
            } else {
                continue;
            }
        } else if out_of_order < out_of_order_most && wholes.all(|w| w) {
            out_of_order += 1;
            (WORD_LIST_OUT_OF_ORDER, false)
        } else {
            continue;
        };
        hits.push(WordHit {
            row: names.name_row(rank),
            list,
            whole,
        });
    }
    hits
}

// Names holding the typed text inside. Three letters or more look among the names holding
// its rarest three-letter run. Two letters look among the most popular names first, then,
// when too few of those hold them, among the names holding a run of three starting or
// ending with them.
fn infix(names: &Names, plan: &Plan, s: &mut Scratch) -> Vec<u16> {
    let tf = plan.typed_folded;
    let fits = |rank: u16| holds(names.folded(rank), tf) && names.passes(plan, rank, false);
    let mut found = Vec::new();
    if tf.len() == 2 {
        // Each name holding two letters is folded as them, or holds a run of three
        // starting or ending with them, so these lists hold every such name.
        let mut runs: Vec<&[u16]> = Vec::with_capacity(2 * LETTERS_AND_DIGITS.len() + 1);
        for &letter in LETTERS_AND_DIGITS {
            for run in [[tf[0], tf[1], letter], [letter, tf[0], tf[1]]] {
                let key = range_low(keys::key(kind::TRIGRAM, &run));
                runs.extend(names_with_run(names.c, key));
            }
        }
        let (lo, equal, _) = names.folded_range(tf);
        runs.push(&names.c.name_by_folded[lo..equal]);
        union_walk(&runs, &mut s.heap, &mut s.cursors, |rank| {
            if fits(rank) {
                found.push(rank);
            }
            found.len() < plan::LIST_SIZE_TWO_LETTER_INFIX
        });
        return found;
    }
    let mut runs: Vec<&[u16]> = plan
        .trigram_keys
        .iter()
        .map(|&key| names_with_run(names.c, key).unwrap_or_default())
        .collect();
    let Some(smallest) = (0..runs.len()).min_by_key(|&k| runs[k].len()) else {
        return found;
    };
    let run = runs.remove(smallest);
    // A name holding the text holds each of its runs, so one missing from another run's
    // list fails the text check too, and is passed over before its text is read.
    let mut cursors = vec![0; runs.len()];
    let mut in_every_run = |rank: u16| {
        runs.iter().zip(&mut cursors).all(|(ranks, at)| {
            *at += ranks[*at..].partition_point(|&r| r < rank);
            ranks.get(*at) == Some(&rank)
        })
    };
    found.extend(
        run[..run.len().min(plan::LIST_SIZE_INFIX_LOOKED)]
            .iter()
            .copied()
            .filter(|&rank| in_every_run(rank) && fits(rank))
            .take(plan::LIST_SIZE_INFIX),
    );
    found
}

// The names a misspelled text may mean, scored by the typed words their words resemble
// and by the whole text, best first.
fn fuzzy_pool<'a>(
    names: &Names<'a>,
    fuzzy: &Fuzzy,
    s: &mut Scratch,
    clock: &Clock,
) -> Res<Vec<PoolHit<'a>>> {
    let c = names.c;
    let n = names.count();
    let words = c.sug_word.len();
    s.scored.fresh(n);
    s.pool.clear();
    let single = fuzzy.words.len() == 1;
    let most_words = if single { 48 } else { 32 };
    for w in 0..fuzzy.words.len() {
        clock.check()?;
        let probes = fuzzy.probes.iter().filter(|p| p.word == w);
        let mut whole = [false; 2];
        for p in probes.clone() {
            if p.how == probe::WORD
                && p.strength == plan::WHOLE_WORD_STRENGTH
                && names.word(fuzzy.text(p.text)).is_some()
            {
                whole[p.spelling] = true;
            }
        }
        let ran = |p: &&plan::WordProbe| !((p.unless_word || p.stopword) && whole[p.spelling]);
        // Strong finds, once per probe and word.
        let mut strong: Vec<(usize, bool, u32, usize)> = Vec::new();
        for p in probes.clone().filter(ran).filter(|p| p.strong) {
            let found = (p.spelling, p.second, p.strength);
            match p.how {
                probe::WORD => {
                    if let Some(word) = names.word(fuzzy.text(p.text)) {
                        strong.push((found.0, found.1, found.2, word));
                    }
                }
                probe::KEY => strong
                    .extend(words_under(c, p.key).map(|word| (found.0, found.1, found.2, word))),
                _ => {}
            }
        }
        let british_strong = strong.iter().any(|&(spelling, ..)| spelling == 0);
        strong.retain(|&(_, second, ..)| !(second && british_strong));
        let mut kept = [0u32; 2];
        for &(spelling, ..) in &strong {
            kept[spelling] += 1;
        }
        s.strength.fresh(words);
        for &(_, _, strength, word) in &strong {
            s.strength.raise(word, i64::from(strength));
        }
        for p in probes.filter(ran).filter(|p| {
            !p.strong
                && !(p.second && british_strong)
                && (p.strong_below == 0 || kept[p.spelling] < p.strong_below)
        }) {
            let strength = i64::from(p.strength);
            match p.how {
                probe::LONGER | probe::STARTING => {
                    let text = fuzzy.text(p.text);
                    let (lo, hi) = names.words_starting(text);
                    let longer = p.how == probe::LONGER;
                    for word in (lo..hi)
                        .filter(|&word| !longer || names.text(c.sug_word[word]).len() > text.len())
                        .take(p.most as usize)
                    {
                        s.strength.raise(word, strength);
                    }
                }
                probe::KEY => {
                    for word in words_under(c, p.key) {
                        s.strength.raise(word, strength);
                    }
                }
                _ => {}
            }
        }
        // The words this typed word matched, strongest first, then by how the ties break.
        s.picked.clear();
        s.picked.extend(
            s.strength
                .touched
                .iter()
                .map(|&word| (word, s.strength.value[word as usize] as u32)),
        );
        let tie = |word: u32| -> i64 {
            if single {
                i64::from(c.sug_word_first_min_prior[word as usize])
            } else {
                -i64::from(c.sug_word_rarity[word as usize])
            }
        };
        s.picked.sort_unstable_by_key(|&(word, strength)| {
            (std::cmp::Reverse(strength), tie(word), word)
        });
        s.picked.truncate(most_words);
        s.word_weight.fresh(n);
        for &(word, strength) in &s.picked {
            let word = word as usize;
            let weight = i64::from(strength) * i64::from(c.sug_word_rarity[word]);
            let ranks = names.word_ranks(word);
            let taken = postings_taken(strength, ranks.len(), fuzzy.stopped[w]);
            for &rank in &ranks[..taken] {
                s.word_weight.raise(rank as usize, weight);
            }
        }
        for &rank in &s.word_weight.touched {
            let rank = rank as usize;
            if s.scored.insert(rank) {
                s.score[rank] = 0;
                s.bits[rank] = 0;
                s.pool.push(rank as u32);
            }
            s.score[rank] += s.word_weight.value[rank];
            s.bits[rank] += 1;
        }
    }
    clock.check()?;
    s.fold_weight.fresh(n);
    for p in &fuzzy.name_probes {
        clock.check()?;
        let text = fuzzy.text(p.text);
        let most_names = p.most_names as usize;
        match p.how {
            name_probe::FOLDED => {
                let (lo, equal, _) = names.folded_range(text);
                for &rank in &c.name_by_folded[lo..equal] {
                    s.fold_weight.raise(rank as usize, p.weight);
                }
            }
            name_probe::NAME_KEY => {
                for rank in names_under(c, p.key).take(most_names) {
                    s.fold_weight.raise(rank as usize, p.weight);
                }
            }
            name_probe::WORD => {
                if let Some(word) = names.word(text) {
                    for &rank in names.word_ranks(word).iter().take(most_names) {
                        s.fold_weight.raise(rank as usize, p.weight);
                    }
                }
            }
            _ => {
                for word in words_under(c, p.key).take(p.most_words as usize) {
                    for &rank in names.word_ranks(word).iter().take(most_names) {
                        s.fold_weight.raise(rank as usize, p.weight);
                    }
                }
            }
        }
    }
    for &rank in &s.fold_weight.touched {
        let rank = rank as usize;
        if s.scored.insert(rank) {
            s.score[rank] = 0;
            s.bits[rank] = 0;
            s.pool.push(rank as u32);
        }
        s.score[rank] += s.fold_weight.value[rank];
    }
    let total = |rank: usize| {
        let bits = i64::from(s.bits[rank]);
        s.score[rank]
            + if bits >= 2 {
                plan::COVERED_WORD_BONUS * bits
            } else {
                0
            }
    };
    let mut totals: Vec<i64> = s.pool.iter().map(|&rank| total(rank as usize)).collect();
    let cut = if totals.len() >= plan::LIST_SIZE_FUZZY_POOL {
        let at = plan::LIST_SIZE_FUZZY_POOL - 1;
        *totals.select_nth_unstable_by(at, |a, b| b.cmp(a)).1
    } else {
        -1
    };
    let (last, bonus) = match fuzzy.last_word_prefix {
        Some(last) => (last, plan::LAST_WORD_BONUS),
        None => (&b""[..], 0),
    };
    let mut near: Vec<(i64, u16)> = s
        .pool
        .iter()
        .map(|&rank| (total(rank as usize), rank as u16))
        .filter(|&(score, _)| score >= cut - bonus)
        .map(|(score, rank)| {
            let held = bonus != 0 && holds_word_starting(names.spaced(rank), last);
            (score + if held { bonus } else { 0 }, rank)
        })
        .collect();
    near.sort_unstable_by_key(|&(score, rank)| (std::cmp::Reverse(score), rank));
    near.truncate(plan::LIST_SIZE_FUZZY_POOL);
    Ok(near
        .into_iter()
        .map(|(score, rank)| PoolHit {
            row: names.name_row(rank),
            score: score as f64,
            first_word: names.first_word(rank),
        })
        .collect())
}

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_like_patterns_as_postgres_does() {
        assert!(holds_word_starting(b"lightning bolt", b"bo"));
        assert!(holds_word_starting(b"lightning bolt", b"light"));
        assert!(!holds_word_starting(b"lightning bolt", b"olt"));
        assert!(holds_word(b"sol ring", b"ring"));
        assert!(!holds_word(b"sol rings", b"ring"));
        let w = |t: &'static str| t.split(' ').map(str::as_bytes).collect::<Vec<_>>();
        assert!(in_order(b"lightning bolt", &w("light bo")));
        assert!(in_order(b"the lightning bolt", &w("light bo")));
        assert!(!in_order(b"bolt lightning", &w("light bo")));
        assert!(in_order(b"a b a c", &w("a c")));
        assert!(!in_order(b"ab", &w("a b")));
        assert!(in_order(b"ab ab c", &w("ab c")));
        assert!(!in_order(b"blackblade reforged", &w("black l")));
    }

    #[test]
    fn keeps_the_best_places_in_order() {
        let mut ranks = vec![9, 3, 7, 1, 5];
        first_by_rank(&mut ranks, 3);
        assert_eq!(ranks, [1, 3, 5]);
    }
}
