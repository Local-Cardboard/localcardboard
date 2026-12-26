use std::collections::HashMap;
use std::ops::Range;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering as Atomic};

use postgres::{Row, Transaction};

use super::printings::{
    CardPrices, PrintingChunk, PrintingRange, read_card_prices, read_printing_chunk,
};
use super::tables::{
    RawCardNames, RawNameKeys, RawNameWordKeys, RawNameWords, RawTaggings, read_card_names,
    read_name_keys, read_name_word_keys, read_name_words, read_taggings,
};
use super::{ROW_BATCH, set_bit};
use crate::db::{self, Uuid};
use crate::plan::{Plan, Term};
use crate::stock;
use crate::{Error, Result, bail};

pub enum Task {
    Printings(Option<PrintingRange>),
    CardPrices,
    Closed(Range<usize>),
    PrintCounts,
    DigitalPrintings,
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

pub struct DigitalPrinting {
    pub card: Uuid,
    pub set_code: String,
    pub set_id: Option<Uuid>,
}

pub enum Done {
    Printings(Box<PrintingChunk>),
    CardPrices(CardPrices),
    Closed(ClosedBatch),
    PrintCounts(Vec<(Uuid, Vec<i32>)>),
    DigitalPrintings(Vec<DigitalPrinting>),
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

/// Terms that scan `card_printing` with expensive aggregations (`new:*`, `cheapest:*`).
/// Splitting them into solo tasks when `jobs > 1` eliminates the tail straggler that used
/// to pack all six into the very last batch.
fn is_heavy_closed(key: &str) -> bool {
    key.starts_with("new|") || key.starts_with("cheapest|")
}

/// Priority tier for LPT (longest-processing-time-first) scheduling when `jobs > 1`:
/// lower numbers run first so short tasks fill the tail.
fn closed_priority(terms: &[Term]) -> u8 {
    if terms.len() == 1 {
        let key = terms[0].key.as_str();
        return match key {
            "new|:|artist" | "new|:|flavor" => 1,
            "cheapest|:|usd" => 2,
            _ => 3,
        };
    }
    let has = |pred: fn(&str) -> bool| terms.iter().any(|t| pred(&t.key));
    if has(|k| {
        matches!(
            k,
            "is|:|frenchvanilla" | "is|:|commander" | "is|:|scryfallpreview"
        )
    }) {
        0
    } else if has(|k| {
        matches!(k, "is|:|spell" | "is|:|phyrexian")
            || k.starts_with("f|")
            || k.starts_with("banned|")
    }) {
        1
    } else if has(|k| k.starts_with("r|") || k.starts_with("st|")) {
        3
    } else {
        4
    }
}

/// Each run of neighbouring closed terms that Postgres evaluates. `assemble` fills the terms
/// marked `native` from the printings already read (`closed::fill_native_closed`), so they
/// get no task.
fn sql_closed_runs(terms: &[Term]) -> Vec<Range<usize>> {
    let mut runs = Vec::new();
    let mut start = None;
    for (i, term) in terms.iter().enumerate() {
        if term.native {
            if let Some(start) = start.take() {
                runs.push(start..i);
            }
        } else if start.is_none() {
            start = Some(i);
        }
    }
    if let Some(start) = start {
        runs.push(start..terms.len());
    }
    runs
}

/// The read behind each card's print and set counts: the small `digital_printing` table when
/// the plan has that query, for `closed::compute_print_counts`, and Postgres's own counts
/// otherwise.
fn counts_task(plan: &Plan) -> Task {
    if plan.queries.digital_printings.is_some() {
        Task::DigitalPrintings
    } else {
        Task::PrintCounts
    }
}

/// Builds the work queue for `jobs` connections.
///
/// With `jobs == 1`, keeps closed batches intact and streams `card_printing` in a single
/// sequential pass to avoid extra scan overhead. With `jobs > 1`, splits heavy closed terms
/// (`new:*`, `cheapest:*`) into solo tasks, splits large `card_printing` tables into `ctid`
/// heap-page ranges, and schedules everything longest-first.
pub fn build_tasks(plan: &Plan, jobs: usize, batch: usize, printing_pages: u64) -> Vec<Task> {
    let closed_runs = sql_closed_runs(&plan.terms);
    if jobs <= 1 {
        let mut tasks = vec![Task::CardPrices, Task::Printings(None)];
        for run in closed_runs {
            tasks.extend(
                run.clone()
                    .step_by(batch)
                    .map(|first| Task::Closed(first..(first + batch).min(run.end))),
            );
        }
        tasks.extend([
            counts_task(plan),
            Task::Tags,
            Task::Taggings,
            Task::CardNames,
            Task::NameWords,
            Task::NameWordKeys,
            Task::NameKeys,
            Task::CardTypes,
            Task::Keywords,
            Task::Stock,
        ]);
        return tasks;
    }

    let mut weighted: Vec<(u8, Task)> = Vec::new();

    // Split heavy closed terms into solo tasks; group remaining contiguous runs by `batch`.
    let mut run_start: Option<usize> = None;
    let push_run = |weighted: &mut Vec<(u8, Task)>, start: usize, end: usize| {
        for first in (start..end).step_by(batch) {
            let range = first..(first + batch).min(end);
            let prio = closed_priority(&plan.terms[range.clone()]);
            weighted.push((prio, Task::Closed(range)));
        }
    };
    for run in closed_runs {
        for i in run.clone() {
            if is_heavy_closed(&plan.terms[i].key) {
                if let Some(start) = run_start.take() {
                    push_run(&mut weighted, start, i);
                }
                let prio = closed_priority(&plan.terms[i..i + 1]);
                weighted.push((prio, Task::Closed(i..i + 1)));
            } else if run_start.is_none() {
                run_start = Some(i);
            }
        }
        if let Some(start) = run_start.take() {
            push_run(&mut weighted, start, run.end);
        }
    }

    // Split `card_printing` across `ctid` heap-page ranges when the table is large enough
    // to benefit; the final range has no upper bound so no row can ever be missed.
    const MIN_PARALLEL_PAGES: u64 = 64;
    if printing_pages >= MIN_PARALLEL_PAGES {
        let chunks = jobs.min((printing_pages / 32) as usize).max(2);
        for k in 0..chunks {
            let start_page = (printing_pages * k as u64) / chunks as u64;
            let end_page = if k + 1 == chunks {
                None
            } else {
                Some((printing_pages * (k as u64 + 1)) / chunks as u64)
            };
            weighted.push((
                3,
                Task::Printings(Some(PrintingRange {
                    start_page,
                    end_page,
                })),
            ));
        }
    } else {
        weighted.push((3, Task::Printings(None)));
    }

    // The taggings and name-key tables are the longest of the table reads, so they start
    // with the heavy closed terms and leave the short ones to fill the tail.
    weighted.extend([
        (1, Task::Taggings),
        (2, Task::NameWordKeys),
        (2, Task::NameKeys),
        match counts_task(plan) {
            Task::PrintCounts => (3, Task::PrintCounts),
            small => (5, small),
        },
        (5, Task::CardPrices),
        (5, Task::Stock),
        (5, Task::CardNames),
        (5, Task::NameWords),
        (5, Task::Tags),
        (5, Task::Keywords),
        (5, Task::CardTypes),
    ]);
    weighted.sort_by_key(|(prio, _)| *prio);
    weighted.into_iter().map(|(_, task)| task).collect()
}

pub struct Work<'a> {
    pub plan: &'a Plan,
    pub sids: &'a [[u8; 16]],
    pub set_by_id: &'a HashMap<Uuid, i32>,
    pub held_by_code: &'a HashMap<&'a str, i32>,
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
            Task::Printings(range) => Done::Printings(Box::new(read_printing_chunk(
                transaction,
                &queries.printings,
                *range,
                self.sids,
                self.set_by_id,
                self.held_by_code,
            )?)),
            Task::CardPrices => {
                Done::CardPrices(read_card_prices(transaction, &queries.card_prices)?)
            }
            Task::Closed(range) => self.closed(transaction, range.clone())?,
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
                    .ok_or_else(|| Error("the plan has no digitalPrintings query".into()))?;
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

    fn closed(&self, transaction: &mut Transaction<'_>, range: Range<usize>) -> Result<Done> {
        let first = range.start;
        let terms = &self.plan.terms[range];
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
    pub printings: Vec<PrintingChunk>,
    pub card_prices: Option<CardPrices>,
    pub closed: Vec<ClosedBatch>,
    pub print_counts: Vec<(Uuid, Vec<i32>)>,
    pub digital_printings: Option<Vec<DigitalPrinting>>,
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
            Done::Printings(chunk) => self.printings.push(*chunk),
            Done::CardPrices(prices) => self.card_prices = Some(prices),
            Done::Closed(batch) => self.closed.push(batch),
            Done::PrintCounts(rows) => self.print_counts = rows,
            Done::DigitalPrintings(rows) => self.digital_printings = Some(rows),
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan::{Queries, StockQueries};

    fn test_plan(keys: &[&str]) -> Plan {
        Plan {
            version: 1,
            fallback_time_zone: "UTC".into(),
            hidden_tags: Vec::new(),
            queries: Queries {
                printing_ids: String::new(),
                printings: String::new(),
                card_prices: String::new(),
                printing_ranks: String::new(),
                sets: String::new(),
                print_counts: String::new(),
                illustration_counts: String::new(),
                digital_printings: None,
                card_types: String::new(),
                keywords: String::new(),
                tags: String::new(),
                taggings: String::new(),
                card_names: String::new(),
                name_words: String::new(),
                name_word_keys: String::new(),
                name_keys: String::new(),
                stock: StockQueries {
                    shops: String::new(),
                    lines: String::new(),
                },
            },
            terms: keys
                .iter()
                .map(|k| Term {
                    key: (*k).to_owned(),
                    sql: "true".into(),
                    native: false,
                })
                .collect(),
            land_lists: HashMap::new(),
        }
    }

    #[test]
    fn covers_every_closed_term_and_page_without_gaps_or_overlaps() {
        let plan = test_plan(&[
            "is|:|split",
            "is|:|frenchvanilla",
            "layout|:|normal",
            "new|:|rarity",
            "new|:|artist",
            "cheapest|:|usd",
        ]);
        for (jobs, pages) in [(1, 27_424), (4, 10), (4, 27_424), (8, 27_424)] {
            let tasks = build_tasks(&plan, jobs, 2, pages);
            let mut closed_ranges: Vec<Range<usize>> = tasks
                .iter()
                .filter_map(|t| match t {
                    Task::Closed(r) => Some(r.clone()),
                    _ => None,
                })
                .collect();
            closed_ranges.sort_by_key(|r| r.start);
            let mut covered = 0usize;
            for r in &closed_ranges {
                assert_eq!(r.start, covered, "gap or overlap at jobs={jobs}");
                assert!(!r.is_empty());
                covered = r.end;
            }
            assert_eq!(covered, plan.terms.len());

            let once = |want: fn(&Task) -> bool| tasks.iter().filter(|t| want(t)).count() == 1;
            assert!(
                once(|t| matches!(t, Task::Taggings))
                    && once(|t| matches!(t, Task::CardNames))
                    && once(|t| matches!(t, Task::NameWords))
                    && once(|t| matches!(t, Task::NameWordKeys))
                    && once(|t| matches!(t, Task::NameKeys))
                    && once(|t| matches!(t, Task::CardPrices))
                    && once(|t| matches!(t, Task::Stock)),
                "a table read is missing or repeated at jobs={jobs}"
            );

            let ranges: Vec<Option<PrintingRange>> = tasks
                .iter()
                .filter_map(|t| match t {
                    Task::Printings(r) => Some(*r),
                    _ => None,
                })
                .collect();
            if jobs == 1 || pages < 64 {
                assert_eq!(ranges, vec![None]);
            } else {
                assert_eq!(ranges.len(), jobs);
                assert_eq!(ranges.first().unwrap().unwrap().start_page, 0);
                assert_eq!(ranges.last().unwrap().unwrap().end_page, None);
                for w in ranges.windows(2) {
                    assert_eq!(w[0].unwrap().end_page, Some(w[1].unwrap().start_page));
                }
            }
        }
    }

    #[test]
    fn gives_native_closed_terms_no_task_and_every_other_term_one() {
        let keys = [
            "is|:|split",
            "is|:|madeup",
            "is|:|alsomadeup",
            "layout|:|normal",
            "new|:|madeup",
            "new|:|rarity",
            "is|:|thirdmadeup",
        ];
        let mut plan = test_plan(&keys);
        for term in &mut plan.terms {
            term.native = !term.key.contains("madeup");
        }
        for (jobs, batch) in [(1, 1), (1, 24), (4, 1), (4, 24)] {
            let mut covered: Vec<usize> = build_tasks(&plan, jobs, batch, 27_424)
                .iter()
                .filter_map(|t| match t {
                    Task::Closed(r) => Some(r.clone()),
                    _ => None,
                })
                .flatten()
                .collect();
            covered.sort_unstable();
            assert_eq!(covered, vec![1, 2, 4, 6], "jobs={jobs} batch={batch}");
        }
        for term in &mut plan.terms {
            term.native = true;
        }
        for jobs in [1, 4] {
            let tasks = build_tasks(&plan, jobs, 24, 27_424);
            assert!(!tasks.iter().any(|t| matches!(t, Task::Closed(_))));
        }
    }

    #[test]
    fn reads_digital_printings_in_place_of_print_counts_when_the_plan_has_them() {
        let mut plan = test_plan(&["is|:|split"]);
        for jobs in [1, 4] {
            let tasks = build_tasks(&plan, jobs, 24, 27_424);
            assert!(tasks.iter().any(|t| matches!(t, Task::PrintCounts)));
            assert!(!tasks.iter().any(|t| matches!(t, Task::DigitalPrintings)));
        }
        plan.queries.digital_printings = Some("SELECT 1".into());
        for jobs in [1, 4] {
            let tasks = build_tasks(&plan, jobs, 24, 27_424);
            assert!(tasks.iter().any(|t| matches!(t, Task::DigitalPrintings)));
            assert!(!tasks.iter().any(|t| matches!(t, Task::PrintCounts)));
        }
    }

    #[test]
    fn splits_and_front_loads_heavy_closed_terms_when_parallel() {
        let plan = test_plan(&[
            "layout|:|normal",
            "layout|:|split",
            "new|:|rarity",
            "new|:|artist",
            "new|:|flavor",
            "cheapest|:|usd",
        ]);
        let tasks = build_tasks(&plan, 4, 24, 10_000);
        let closed_positions: Vec<(usize, Range<usize>)> = tasks
            .iter()
            .enumerate()
            .filter_map(|(pos, t)| match t {
                Task::Closed(r) => Some((pos, r.clone())),
                _ => None,
            })
            .collect();
        let artist_pos = closed_positions
            .iter()
            .find(|(_, r)| *r == (3..4))
            .unwrap()
            .0;
        let layout_pos = closed_positions
            .iter()
            .find(|(_, r)| *r == (0..2))
            .unwrap()
            .0;
        assert!(
            artist_pos < layout_pos,
            "heavy term should precede cheap layout batch"
        );
    }
}
