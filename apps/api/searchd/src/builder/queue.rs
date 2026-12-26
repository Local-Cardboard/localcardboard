use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering as Atomic};

use postgres::{Row, Transaction};

use super::tables::{
    RawCardNames, RawNameKeys, RawNameWordKeys, RawNameWords, RawTaggings, read_card_names,
    read_name_keys, read_name_word_keys, read_name_words, read_taggings,
};
use super::{ROW_BATCH, set_bit};
use crate::db::{self, Uuid};
use crate::plan::Plan;
use crate::stock;
use crate::{Error, Result, bail};

pub enum Task {
    Closed(usize),
    Ranks,
    PrintCounts,
    IllustrationCounts,
    Tags,
    Taggings,
    CardNames,
    NameWords,
    NameWordKeys,
    NameKeys,
    CardTypes,
    Keywords,
    Stock,
}

pub struct ClosedBatch {
    pub first: usize,
    pub truths: Vec<u64>,
    pub nulls: Vec<(usize, Vec<u64>)>,
}

pub struct Ranks {
    pub name: Vec<u32>,
    pub setnum: Vec<u32>,
    pub artist: Vec<i32>,
}

pub enum Done {
    Closed(ClosedBatch),
    Ranks(Ranks),
    PrintCounts(Vec<(Uuid, Vec<i32>)>),
    IllustrationCounts(Vec<(Uuid, i32)>),
    Tags(Vec<TagRow>),
    Taggings(RawTaggings),
    CardNames(Box<RawCardNames>),
    NameWords(RawNameWords),
    NameWordKeys(RawNameWordKeys),
    NameKeys(RawNameKeys),
    CardTypes(Vec<String>),
    Keywords(Vec<String>),
    Stock(stock::Lines),
}

pub struct TagRow {
    pub id: Uuid,
    pub kind: String,
    pub children: Vec<Uuid>,
    pub names: Vec<Option<String>>,
}

pub struct Queue {
    pub tasks: Vec<Task>,
    pub next: AtomicUsize,
    pub stop: AtomicBool,
}

impl Queue {
    fn take(&self) -> Option<&Task> {
        if self.stop.load(Atomic::Relaxed) {
            return None;
        }
        self.tasks.get(self.next.fetch_add(1, Atomic::Relaxed))
    }
}

pub struct Work<'a> {
    pub plan: &'a Plan,
    pub sids: &'a [[u8; 16]],
    pub batch: usize,
}

impl Work<'_> {
    fn words(&self) -> usize {
        self.sids.len().div_ceil(64)
    }

    fn place(&self, row: &Row, at: usize) -> Result<usize> {
        let id: Uuid = db::get(row, at)?;
        self.sids
            .binary_search(&id.0)
            .map_err(|_| Error(format!("printing {id} isn't in the snapshot")))
    }

    pub fn run(&self, transaction: &mut Transaction<'_>, queue: &Queue) -> Result<Vec<Done>> {
        let mut done = Vec::new();
        while let Some(task) = queue.take() {
            match self.task(transaction, task) {
                Ok(result) => done.push(result),
                Err(error) => {
                    queue.stop.store(true, Atomic::Relaxed);
                    return Err(error);
                }
            }
        }
        Ok(done)
    }

    fn task(&self, transaction: &mut Transaction<'_>, task: &Task) -> Result<Done> {
        let queries = &self.plan.queries;
        Ok(match task {
            Task::Closed(first) => self.closed(transaction, *first)?,
            Task::Ranks => {
                let n = self.sids.len();
                let (mut name, mut setnum, mut artist) = (vec![0; n], vec![0; n], vec![-1; n]);
                let mut at = None;
                db::stream(
                    transaction,
                    "rank_cur",
                    &queries.printing_ranks,
                    ROW_BATCH,
                    |row| {
                        db::named_columns! { at in row => sid name_rank setnum_rank artist_rank }
                        let i = self.place(row, sid)?;
                        name[i] = db::get::<i64>(row, name_rank)? as u32;
                        setnum[i] = db::get::<i64>(row, setnum_rank)? as u32;
                        artist[i] =
                            db::get::<Option<i64>>(row, artist_rank)?.map_or(-1, |r| r as i32);
                        Ok(())
                    },
                )?;
                Done::Ranks(Ranks {
                    name,
                    setnum,
                    artist,
                })
            }
            Task::PrintCounts => Done::PrintCounts(
                transaction
                    .query(&queries.print_counts, &[])?
                    .iter()
                    .map(|row| Ok((db::get(row, 0)?, db::get(row, 1)?)))
                    .collect::<Result<_>>()?,
            ),
            Task::IllustrationCounts => Done::IllustrationCounts(
                transaction
                    .query(&queries.illustration_counts, &[])?
                    .iter()
                    .map(|row| Ok((db::get(row, 0)?, db::get(row, 1)?)))
                    .collect::<Result<_>>()?,
            ),
            Task::Tags => Done::Tags(
                transaction
                    .query(&queries.tags, &[])?
                    .iter()
                    .map(|row| {
                        Ok(TagRow {
                            id: db::get(row, 0)?,
                            kind: db::get(row, 1)?,
                            children: db::get(row, 2)?,
                            names: db::get(row, 3)?,
                        })
                    })
                    .collect::<Result<_>>()?,
            ),
            Task::Taggings => Done::Taggings(read_taggings(transaction, self.plan)?),
            Task::CardNames => Done::CardNames(Box::new(read_card_names(transaction, self.plan)?)),
            Task::NameWords => Done::NameWords(read_name_words(transaction, self.plan)?),
            Task::NameWordKeys => Done::NameWordKeys(read_name_word_keys(transaction, self.plan)?),
            Task::NameKeys => Done::NameKeys(read_name_keys(transaction, self.plan)?),
            Task::CardTypes => Done::CardTypes(texts(transaction, &queries.card_types)?),
            Task::Keywords => Done::Keywords(texts(transaction, &queries.keywords)?),
            Task::Stock => Done::Stock(stock::read(transaction, &queries.stock, self.sids)?),
        })
    }

    fn closed(&self, transaction: &mut Transaction<'_>, first: usize) -> Result<Done> {
        let terms = &self.plan.terms[first..(first + self.batch).min(self.plan.terms.len())];
        let words = self.words();
        let conditions: Vec<String> = terms
            .iter()
            .enumerate()
            .map(|(j, term)| format!("({}) AS c{j}", term.sql))
            .collect();
        let sql = format!(
            "SELECT \"card_printing\".\"scryfall_id\" AS sid, {} FROM \"card_printing\"",
            conditions.join(", ")
        );
        let mut truths = vec![0u64; terms.len() * words];
        let mut nulls: Vec<Option<Vec<u64>>> = vec![None; terms.len()];
        let mut seen = 0;
        db::stream(transaction, "closed_cur", &sql, ROW_BATCH, |row| {
            let i = self.place(row, 0)?;
            for j in 0..terms.len() {
                match db::get::<Option<bool>>(row, j + 1)? {
                    Some(true) => set_bit(&mut truths[j * words..], i),
                    Some(false) => {}
                    None => set_bit(nulls[j].get_or_insert_with(|| vec![0; words]), i),
                }
            }
            seen += 1;
            Ok(())
        })?;
        if seen != self.sids.len() {
            bail!("closed terms read {seen} printings of {}", self.sids.len());
        }
        let nulls = nulls
            .into_iter()
            .enumerate()
            .filter_map(|(j, b)| Some((first + j, b?)))
            .collect();
        Ok(Done::Closed(ClosedBatch {
            first,
            truths,
            nulls,
        }))
    }
}

pub fn texts(transaction: &mut Transaction<'_>, sql: &str) -> Result<Vec<String>> {
    transaction
        .query(sql, &[])?
        .iter()
        .map(|row| db::get(row, 0))
        .collect()
}

#[derive(Default)]
pub struct Gathered {
    pub closed: Vec<ClosedBatch>,
    pub ranks: Option<Ranks>,
    pub print_counts: Vec<(Uuid, Vec<i32>)>,
    pub illustration_counts: Vec<(Uuid, i32)>,
    pub tags: Vec<TagRow>,
    pub taggings: Option<RawTaggings>,
    pub card_names: Option<RawCardNames>,
    pub name_words: Option<RawNameWords>,
    pub name_word_keys: Option<RawNameWordKeys>,
    pub name_keys: Option<RawNameKeys>,
    pub card_types: Vec<String>,
    pub keywords: Vec<String>,
    pub stock: Option<stock::Lines>,
}

impl Gathered {
    pub fn add(&mut self, done: Done) {
        match done {
            Done::Closed(batch) => self.closed.push(batch),
            Done::Ranks(ranks) => self.ranks = Some(ranks),
            Done::PrintCounts(rows) => self.print_counts = rows,
            Done::IllustrationCounts(rows) => self.illustration_counts = rows,
            Done::Tags(rows) => self.tags = rows,
            Done::Taggings(rows) => self.taggings = Some(rows),
            Done::CardNames(rows) => self.card_names = Some(*rows),
            Done::NameWords(rows) => self.name_words = Some(rows),
            Done::NameWordKeys(rows) => self.name_word_keys = Some(rows),
            Done::NameKeys(rows) => self.name_keys = Some(rows),
            Done::CardTypes(rows) => self.card_types = rows,
            Done::Keywords(rows) => self.keywords = rows,
            Done::Stock(stock) => self.stock = Some(stock),
        }
    }
}
