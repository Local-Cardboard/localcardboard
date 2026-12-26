pub(crate) mod assemble;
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
use self::printings::{Printings, Sets, read_printings};
use self::queue::{Done, Gathered, Queue, Task, Work};
use self::tables::build_tags_and_names;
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
const TABLE_BATCH: u32 = 32_768;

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

    // Schedule the longest reads first so workers don't leave a long tail behind printings.
    let mut tasks: Vec<Task> = vec![
        Task::Taggings,
        Task::Ranks,
        Task::NameWordKeys,
        Task::NameKeys,
    ];
    tasks.extend(
        (0..plan.terms.len())
            .step_by(options.batch)
            .map(Task::Closed),
    );
    tasks.extend([
        Task::Stock,
        Task::PrintCounts,
        Task::IllustrationCounts,
        Task::CardNames,
        Task::NameWords,
        Task::Tags,
        Task::CardTypes,
        Task::Keywords,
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
        let extra = match &printings {
            Ok(_) => work.run(&mut transaction, &queue),
            Err(_) => {
                queue.stop.store(true, Atomic::Relaxed);
                Ok(Vec::new())
            }
        };
        for worker in workers {
            worker
                .join()
                .map_err(|_| Error("a build connection panicked".into()))??;
        }
        let printings = printings?;
        let mut gathered = gathered.lock().unwrap();
        extra?.into_iter().for_each(|d| gathered.add(d));
        Ok(printings)
    })?;
    transaction.commit()?;
    drop(client);
    let mut gathered = gathered.into_inner().unwrap();
    lap(&mut phases, "printings_and_queue");

    let mut printings = printings;
    let raw_taggings = gathered
        .taggings
        .take()
        .ok_or_else(|| Error("the taggings weren't read".into()))?;
    let raw_card_names = gathered
        .card_names
        .take()
        .ok_or_else(|| Error("the card names weren't read".into()))?;
    let raw_name_words = gathered
        .name_words
        .take()
        .ok_or_else(|| Error("the name words weren't read".into()))?;
    let raw_name_word_keys = gathered
        .name_word_keys
        .take()
        .ok_or_else(|| Error("the name word keys weren't read".into()))?;
    let raw_name_keys = gathered
        .name_keys
        .take()
        .ok_or_else(|| Error("the name keys weren't read".into()))?;
    let tags = build_tags_and_names(
        &mut printings,
        &gathered.tags,
        raw_taggings,
        raw_card_names,
        raw_name_words,
        raw_name_word_keys,
        raw_name_keys,
        options.jobs,
    )?;
    lap(&mut phases, "taggings_and_names");

    let stock = gathered
        .stock
        .take()
        .ok_or_else(|| Error("the stock wasn't read".into()))?;
    let assembled = assemble(printings, &sets, &mut gathered, tags, stock, options.jobs)?;
    let stock = assembled.stock;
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
    let bytes = format::write_atomically_with_jobs(&options.out, options.jobs, |writer| {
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
