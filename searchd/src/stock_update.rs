//! `lcb-search update-stock`: rewrites a snapshot's shops and stock from Postgres. The
//! card part is copied byte for byte by the kernel, never read into memory, and the new
//! file replaces the old one atomically.

use std::fs::File;
use std::path::Path;
use std::time::Instant;

use serde::Serialize;
use serde_json::{Value, json};

use crate::format::{self, Snapshot};
use crate::layout::META_JSON;
use crate::{Error, Result, bail, db, protocol, stock};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub snapshot: String,
    pub bytes: u64,
    pub previous_generation: u64,
    pub generation: u64,
    pub shops: u64,
    pub lines: u64,
    pub seconds: f64,
    pub reloaded: Option<Value>,
}

pub fn update(url: &str, path: &Path, socket: Option<&Path>) -> Result<Report> {
    let started = Instant::now();
    let _lock = format::lock(path)?;
    let snapshot = Snapshot::open(path)?;
    let directory = snapshot.directory().clone();
    let sids: &[[u8; 16]] = snapshot.section("p.sid")?;
    let mut meta: Value = serde_json::from_slice(snapshot.raw(META_JSON)?)?;

    let mut client = db::connect(url)?;
    let mut transaction = db::read_only(&mut client)?;
    let stock = stock::read(&mut transaction, sids, directory.counts.words as usize)?;
    transaction.commit()?;
    drop(client);

    let now = format::now_ms();
    let generation = now.max(directory.generation + 1);
    meta["shops"] = stock.shops_json;
    meta["generation"] = json!(generation);
    meta["stockAtMs"] = json!(now);
    let meta = serde_json::to_vec(&meta)?;
    let mut counts = directory.counts.clone();
    counts.shops = stock.sections.shop_id.len() as u64;
    counts.lines = stock.sections.stock_printing.len() as u64;
    // The card part is copied from this file by offset, so it must be the file mapped above.
    let mut source = File::open(path)?;
    if format::read_directory(&source)? != directory {
        bail!("{} changed while the stock was read", path.display());
    }
    let bytes = format::write_atomically(path, |writer| {
        writer.copy_card_part(&mut source, &directory)?;
        stock.sections.write(writer)?;
        writer.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
        Ok((generation, counts.clone()))
    })?;
    drop(snapshot);

    // The new snapshot is in place by now; say so, so a failed reload isn't read as a
    // failed update.
    let reloaded = match socket {
        Some(socket) => Some(
            std::fs::canonicalize(path)
                .map_err(Error::from)
                .and_then(|path| protocol::reload(socket, &path))
                .map_err(|e| Error(format!("wrote generation {generation}, but {e}")))?,
        ),
        None => None,
    };
    Ok(Report {
        snapshot: path.display().to_string(),
        bytes,
        previous_generation: directory.generation,
        generation,
        shops: counts.shops,
        lines: counts.lines,
        seconds: started.elapsed().as_secs_f64(),
        reloaded,
    })
}
