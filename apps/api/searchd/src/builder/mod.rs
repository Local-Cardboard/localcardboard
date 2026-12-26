pub(crate) mod assemble;
mod closed;
pub mod index;
pub mod order;
mod printings;
mod queue;
mod tables;

use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering as Atomic};
use std::time::Instant;

use postgres::Transaction;
use serde_json::json;

use self::assemble::assemble;
use self::printings::{Printings, Sets, merge_printings, read_printings, read_printings_shard};
use self::queue::{Done, Gathered, Queue, Task, Work};
use self::tables::{card_names, name_keys, tag_tables};
use crate::db::{self, Uuid};
use crate::format::{self, Counts, Generation};
use crate::layout::{META_JSON, TRI_FALSE, TRI_NULL, TRI_TRUE};
use crate::plan::Plan;
use crate::{Error, Result, bail};

pub struct Options {
    pub db: String,
    pub plan: PathBuf,
    pub out: PathBuf,
    pub jobs: usize,
    pub batch: usize,
}

pub struct Report {
    pub bytes: u64,
    pub generation: Generation,
    pub counts: Counts,
    pub phases: Vec<(&'static str, f64)>,
}

const PRINTING_BATCH: u32 = 2000;
const ROW_BATCH: u32 = 4000;

fn set_bit(bits: &mut [u64], i: usize) {
    bits[i / 64] |= 1 << (i % 64);
}

fn tri(value: Option<bool>) -> u8 {
    match value {
        Some(true) => TRI_TRUE,
        Some(false) => TRI_FALSE,
        None => TRI_NULL,
    }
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
    let _lock = format::lock(&options.out)?;
    let mut client = db::connect(&options.db)?;
    let mut transaction = db::read_only(&mut client)?;
    let built = db::read_time(&mut transaction)?;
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

    let sql_closed: Vec<usize> = plan
        .terms
        .iter()
        .enumerate()
        .filter(|(_, t)| !t.native)
        .map(|(k, _)| k)
        .collect();
    let mut tasks: Vec<Task> = (0..sql_closed.len())
        .step_by(options.batch)
        .map(Task::Closed)
        .collect();
    tasks.push(if plan.queries.digital_printings.is_some() {
        Task::DigitalPrintings
    } else {
        Task::PrintCounts
    });
    tasks.extend([Task::Tags, Task::CardTypes, Task::Keywords, Task::Stock]);
    let queue = Queue {
        tasks,
        next: AtomicUsize::new(0),
        stop: AtomicBool::new(false),
    };
    let work = Work {
        plan: &plan,
        sids: &sids,
        sql_closed: &sql_closed,
        batch: options.batch,
    };
    let gathered = Mutex::new(Gathered::default());
    let range_sql = plan.printings_range.as_deref();
    let shard_count = if options.jobs > 1 && range_sql.is_some() && sids.len() >= 1000 {
        options.jobs.min(sids.len())
    } else {
        1
    };
    let printings = std::thread::scope(|scope| -> Result<Printings> {
        if shard_count > 1 {
            let range_sql = range_sql.unwrap();
            let chunk = sids.len().div_ceil(shard_count);
            let ranges: Vec<&[[u8; 16]]> = sids.chunks(chunk).collect();
            let workers: Vec<_> = (1..options.jobs)
                .map(|w| {
                    let (work, queue, gathered, exported, sets) =
                        (&work, &queue, &gathered, &exported, &sets);
                    let my_sids = ranges.get(w).copied();
                    scope.spawn(move || -> Result<Option<Printings>> {
                        let run = || -> Result<(Option<Printings>, Vec<Done>)> {
                            let mut client = db::connect(&options.db)?;
                            let mut transaction = db::read_only(&mut client)?;
                            db::share_snapshot(
                                &mut transaction,
                                exported.as_deref().unwrap_or_default(),
                            )?;
                            let shard = match my_sids {
                                Some(slice) if !slice.is_empty() => Some(read_printings_shard(
                                    &mut transaction,
                                    range_sql,
                                    slice,
                                    sets,
                                )?),
                                _ => None,
                            };
                            let done = work.run(&mut transaction, queue)?;
                            transaction.commit()?;
                            Ok((shard, done))
                        };
                        let (shard, done) =
                            run().inspect_err(|_| queue.stop.store(true, Atomic::Relaxed))?;
                        let mut gathered = gathered.lock().unwrap();
                        done.into_iter().for_each(|d| gathered.add(d));
                        Ok(shard)
                    })
                })
                .collect();
            let first = read_printings_shard(&mut transaction, range_sql, ranges[0], &sets);
            if first.is_err() {
                queue.stop.store(true, Atomic::Relaxed);
            }
            let first_done = if first.is_ok() {
                Some(work.run(&mut transaction, &queue))
            } else {
                None
            };
            let mut shards = Vec::with_capacity(ranges.len());
            shards.push(first?);
            if let Some(done) = first_done {
                let done = done?;
                let mut gathered = gathered.lock().unwrap();
                done.into_iter().for_each(|d| gathered.add(d));
            }
            for worker in workers {
                if let Some(shard) = worker
                    .join()
                    .map_err(|_| Error("a build connection panicked".into()))??
                {
                    shards.push(shard);
                }
            }
            merge_printings(shards, sids.len())
        } else {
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
                        let done =
                            run().inspect_err(|_| queue.stop.store(true, Atomic::Relaxed))?;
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
        }
    })?;
    let mut gathered = gathered.into_inner().unwrap();
    lap(&mut phases, "printings_and_queue");

    let mut printings = printings;
    let tags = tag_tables(&mut transaction, &plan, &mut printings, &gathered.tags)?;
    card_names(&mut transaction, &plan, &mut printings)?;
    name_keys(&mut transaction, &plan, &mut printings)?;
    transaction.commit()?;
    drop(client);
    lap(&mut phases, "taggings_and_names");

    let stock = gathered
        .stock
        .take()
        .ok_or_else(|| Error("the stock wasn't read".into()))?;
    let assembled = assemble(printings, &sets, &mut gathered, tags, &plan)?;
    let stock = stock.placed(&assembled.place)?;
    let mut meta = json!({
        "builtAtMs": built,
        "stockAtMs": built,
        "timeZone": if time_zone.is_empty() || time_zone == "localtime" {
            &plan.fallback_time_zone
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
        "stockQueries": plan.queries.stock,
    });
    meta["shops"] = stock.shops_json;
    let mut counts = assembled.counts;
    counts.shops = stock.sections.shop_id.len() as u64;
    counts.lines = stock.sections.stock_printing.len() as u64;
    lap(&mut phases, "assemble");

    let generation = Generation::mint()?;
    meta["generation"] = json!(&generation);
    let bytes = format::write_atomically(&options.out, |writer| {
        assembled.sections.write(writer)?;
        writer.end_card_part()?;
        stock.sections.write(writer)?;
        let meta = serde_json::to_vec(&meta)?;
        writer.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
        Ok((generation.clone(), counts.clone()))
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

#[cfg(test)]
mod exhaustive;

#[cfg(kani)]
mod proofs;
