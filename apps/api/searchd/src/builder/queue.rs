use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering as Atomic};

use postgres::{Row, Transaction};

use super::{ROW_BATCH, set_bit};
use crate::db::{self, Uuid};
use crate::plan::Plan;
use crate::stock;
use crate::{Error, Result, bail};

pub enum Task {
    Closed(usize),
    PrintCounts,
    DigitalPrintings,
    Tags,
    CardTypes,
    Keywords,
    Stock,
}

pub struct ClosedBatch {
    pub indices: Vec<usize>,
    pub truths: Vec<u64>,
    pub nulls: Vec<(usize, Vec<u64>)>,
}

pub struct Ranks {
    pub name: Vec<u32>,
    pub setnum: Vec<u32>,
    pub artist: Vec<i32>,
}

pub struct DigitalPrinting {
    pub card: Uuid,
    pub set_code: String,
    pub set_id: Option<Uuid>,
}

pub enum Done {
    Closed(ClosedBatch),
    PrintCounts(Vec<(Uuid, Vec<i32>)>),
    DigitalPrintings(Vec<DigitalPrinting>),
    Tags(Vec<TagRow>),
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
    pub sql_closed: &'a [usize],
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
            Task::PrintCounts => Done::PrintCounts(
                transaction
                    .query(&queries.print_counts, &[])?
                    .iter()
                    .map(|row| Ok((db::get(row, 0)?, db::get(row, 1)?)))
                    .collect::<Result<_>>()?,
            ),
            Task::DigitalPrintings => {
                let sql = queries
                    .digital_printings
                    .as_deref()
                    .ok_or_else(|| Error("digital_printings query is missing".into()))?;
                Done::DigitalPrintings(
                    transaction
                        .query(sql, &[])?
                        .iter()
                        .map(|row| {
                            Ok(DigitalPrinting {
                                card: db::get(row, 0)?,
                                set_code: db::get(row, 1)?,
                                set_id: db::get(row, 2)?,
                            })
                        })
                        .collect::<Result<_>>()?,
                )
            }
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
            Task::CardTypes => Done::CardTypes(texts(transaction, &queries.card_types)?),
            Task::Keywords => Done::Keywords(texts(transaction, &queries.keywords)?),
            Task::Stock => Done::Stock(stock::read(transaction, &queries.stock, self.sids)?),
        })
    }

    fn closed(&self, transaction: &mut Transaction<'_>, first: usize) -> Result<Done> {
        let indices = &self.sql_closed[first..(first + self.batch).min(self.sql_closed.len())];
        let words = self.words();
        let conditions: Vec<String> = indices
            .iter()
            .enumerate()
            .map(|(j, &term_idx)| format!("({}) AS c{j}", self.plan.terms[term_idx].sql))
            .collect();
        let sql = format!(
            "SELECT \"card_printing\".\"scryfall_id\" AS sid, {} FROM \"card_printing\"",
            conditions.join(", ")
        );
        let mut truths = vec![0u64; indices.len() * words];
        let mut nulls: Vec<Option<Vec<u64>>> = vec![None; indices.len()];
        let mut seen = 0;
        db::stream(transaction, "closed_cur", &sql, ROW_BATCH, |row| {
            let i = self.place(row, 0)?;
            for j in 0..indices.len() {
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
            .filter_map(|(j, b)| Some((indices[j], b?)))
            .collect();
        Ok(Done::Closed(ClosedBatch {
            indices: indices.to_vec(),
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
    pub print_counts: Vec<(Uuid, Vec<i32>)>,
    pub digital_printings: Option<Vec<DigitalPrinting>>,
    pub tags: Vec<TagRow>,
    pub card_types: Vec<String>,
    pub keywords: Vec<String>,
    pub stock: Option<stock::Lines>,
}

impl Gathered {
    pub fn add(&mut self, done: Done) {
        match done {
            Done::Closed(batch) => self.closed.push(batch),
            Done::PrintCounts(rows) => self.print_counts = rows,
            Done::DigitalPrintings(rows) => self.digital_printings = Some(rows),
            Done::Tags(rows) => self.tags = rows,
            Done::CardTypes(rows) => self.card_types = rows,
            Done::Keywords(rows) => self.keywords = rows,
            Done::Stock(stock) => self.stock = Some(stock),
        }
    }
}
