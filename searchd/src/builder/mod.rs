//! `lcb-search build`: streams one consistent moment of Postgres into a new snapshot.
//!
//! The main connection opens a REPEATABLE READ, READ ONLY transaction and reads the
//! printings through a cursor, 2,000 rows at a time. With `jobs` above 1, it exports its
//! snapshot and `jobs - 1` more connections import it (SET TRANSACTION SNAPSHOT), so every
//! query on every connection reads the same moment; they take the closed-term batches and
//! the smaller tables from a shared queue. Rows are placed by scryfall_id, so no query's
//! row order matters but the printings'.

mod assemble;
mod printings;
mod queue;
mod tables;

use std::fs::File;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering as Atomic};
use std::time::Instant;

use postgres::Transaction;
use serde_json::json;

use self::assemble::assemble;
use self::printings::{Printings, Sets, read_printings};
use self::queue::{Done, Gathered, Queue, Task, Work};
use self::tables::{card_names, tag_tables};
use crate::db::{self, Uuid};
use crate::format::{self, Counts};
use crate::layout::META_JSON;
use crate::plan::Plan;
use crate::{Error, Result, bail};

pub struct Options {
    pub db: String,
    pub plan: PathBuf,
    pub out: PathBuf,
    /// Connections reading at once, the main one included.
    pub jobs: usize,
    /// Closed terms a query evaluates together.
    pub batch: usize,
}

pub struct Report {
    pub bytes: u64,
    pub generation: u64,
    pub counts: Counts,
    pub phases: Vec<(&'static str, f64)>,
}

const PRINTING_BATCH: u32 = 2000;
const ROW_BATCH: u32 = 4000;

fn set_bit(bits: &mut [u64], i: usize) {
    bits[i / 64] |= 1 << (i % 64);
}

fn tri(value: Option<bool>) -> u8 {
    value.map_or(2, u8::from)
}

fn read_sids(transaction: &mut Transaction<'_>, sql: &str) -> Result<Vec<[u8; 16]>> {
    let mut sids: Vec<[u8; 16]> = Vec::new();
    db::stream(transaction, "sid_cur", sql, 20_000, |row| {
        let id: Uuid = db::get(row, 0)?;
        if sids.last().is_some_and(|last| *last >= id.0) {
            bail!("printing IDs aren't in ascending order at {id}");
        }
        sids.push(id.0);
        Ok(())
    })?;
    Ok(sids)
}

pub fn build(options: &Options) -> Result<Report> {
    let started = Instant::now();
    let mut phases = Vec::new();
    let mut lap = {
        let mut last = Instant::now();
        move |phases: &mut Vec<(&'static str, f64)>, name: &'static str| {
            phases.push((name, last.elapsed().as_secs_f64()));
            last = Instant::now();
        }
    };
    let plan = Plan::read(&options.plan)?;
    if options.jobs == 0 || options.batch == 0 {
        bail!("jobs and batch must be at least 1");
    }
    // Held from before the read: a stock update that lands meanwhile read a newer moment
    // than this build will, so it must not land between them.
    let _lock = format::lock(&options.out)?;
    let mut client = db::connect(&options.db)?;
    let mut transaction = db::read_only(&mut client)?;
    // The day a search counts as today is Postgres's (CURRENT_DATE in its TimeZone).
    let time_zone: String = transaction
        .query_one("SELECT current_setting('TimeZone')", &[])?
        .get(0);
    let exported: Option<String> = if options.jobs > 1 {
        Some(
            transaction
                .query_one("SELECT pg_export_snapshot()", &[])?
                .get(0),
        )
    } else {
        None
    };
    let sids = read_sids(&mut transaction, &plan.queries.printing_ids)?;
    if sids.is_empty() {
        bail!("card_printing is empty");
    }
    let sets = Sets::read(&mut transaction, &plan.queries.sets)?;
    lap(&mut phases, "ids_and_sets");

    let mut tasks: Vec<Task> = (0..plan.terms.len())
        .step_by(options.batch)
        .map(Task::Closed)
        .collect();
    tasks.extend([
        Task::Ranks,
        Task::PrintCounts,
        Task::IllustrationCounts,
        Task::Tags,
        Task::CardTypes,
        Task::Keywords,
        Task::Stock,
    ]);
    let queue = Queue {
        tasks,
        next: AtomicUsize::new(0),
        stop: AtomicBool::new(false),
    };
    let work = Work {
        plan: &plan,
        sids: &sids,
        batch: options.batch,
    };
    let gathered = Mutex::new(Gathered::default());
    let printings = std::thread::scope(|scope| -> Result<Printings> {
        let workers: Vec<_> = (1..options.jobs)
            .map(|_| {
                let (work, queue, gathered, exported) = (&work, &queue, &gathered, &exported);
                scope.spawn(move || -> Result<()> {
                    let run = || -> Result<Vec<Done>> {
                        let mut client = db::connect(&options.db)?;
                        let mut transaction = db::read_only(&mut client)?;
                        db::share_snapshot(
                            &mut transaction,
                            exported.as_deref().unwrap_or_default(),
                        )?;
                        let done = work.run(&mut transaction, queue)?;
                        transaction.commit()?;
                        Ok(done)
                    };
                    let done = run().inspect_err(|_| queue.stop.store(true, Atomic::Relaxed))?;
                    let mut gathered = gathered.lock().unwrap();
                    done.into_iter().for_each(|d| gathered.add(d));
                    Ok(())
                })
            })
            .collect();
        let printings = read_printings(&mut transaction, &plan, &sids, &sets);
        if printings.is_err() {
            queue.stop.store(true, Atomic::Relaxed);
        }
        if options.jobs == 1 {
            let done = work.run(&mut transaction, &queue)?;
            let mut gathered = gathered.lock().unwrap();
            done.into_iter().for_each(|d| gathered.add(d));
        }
        for worker in workers {
            worker
                .join()
                .map_err(|_| Error("a build connection panicked".into()))??;
        }
        printings
    })?;
    let mut gathered = gathered.into_inner().unwrap();
    lap(&mut phases, "printings_and_queue");

    let mut printings = printings;
    let tags = tag_tables(&mut transaction, &plan, &mut printings, &gathered.tags)?;
    let names = card_names(&mut transaction, &plan, &mut printings)?;
    transaction.commit()?;
    drop(client);
    lap(&mut phases, "taggings_and_names");

    let built = format::now_ms();
    let stock = *gathered
        .stock
        .take()
        .ok_or_else(|| Error("the stock wasn't read".into()))?;
    let assembled = assemble(printings, &sets, &mut gathered, tags, names)?;
    let mut meta = json!({
        "builtAtMs": built,
        "stockAtMs": built,
        "timeZone": if time_zone.is_empty() || time_zone == "localtime" {
            &plan.time_zone
        } else {
            &time_zone
        },
        "hiddenTags": plan.hidden_tags,
        "sets": sets.json(),
        "keywords": gathered.keywords,
        "cardTypes": gathered.card_types,
        "closedKeys": plan.terms.iter().map(|t| t.key.as_str()).collect::<Vec<_>>(),
        "printingSetCodes": assembled.printing_set_codes,
        "extraSetCodes": assembled.extra_set_codes,
    });
    meta["shops"] = stock.shops_json;
    let mut counts = assembled.counts;
    counts.shops = stock.sections.shop_id.len() as u64;
    counts.lines = stock.sections.stock_printing.len() as u64;
    lap(&mut phases, "assemble");

    // Generations only grow, even past a clock that stepped back.
    let previous = File::open(&options.out)
        .ok()
        .and_then(|file| format::read_directory(&file).ok());
    let generation = built.max(previous.map_or(0, |d| d.generation + 1));
    meta["generation"] = json!(generation);
    let bytes = format::write_atomically(&options.out, |writer| {
        assembled.sections.write(writer)?;
        writer.end_card_part()?;
        stock.sections.write(writer)?;
        let meta = serde_json::to_vec(&meta)?;
        writer.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
        Ok((generation, counts.clone()))
    })?;
    lap(&mut phases, "write");
    phases.push(("total", started.elapsed().as_secs_f64()));
    Ok(Report {
        bytes,
        generation,
        counts,
        phases,
    })
}
