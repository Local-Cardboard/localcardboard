use std::fs::File;
use std::path::Path;
use std::time::Instant;

use serde::Serialize;
use serde_json::{Value, json};

use crate::format::{self, Generation, Snapshot};
use crate::layout::META_JSON;
use crate::plan::{StockPlan, StockQueries};
use crate::{Error, Result, bail, db, protocol, stock};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub snapshot: String,
    pub bytes: u64,
    pub previous_generation: Generation,
    pub generation: Generation,
    pub shops: u64,
    pub lines: u64,
    pub seconds: f64,
    pub reloaded: Option<Value>,
}

pub fn update(
    url: &str,
    path: &Path,
    socket: Option<&Path>,
    stock_sql: Option<&Path>,
) -> Result<Report> {
    let started = Instant::now();
    let _lock = format::lock(path)?;
    let snapshot = Snapshot::open(path)?;
    let directory = snapshot.directory().clone();
    let by_name: &[[u8; 16]] = snapshot.section("p.sid")?;
    let mut place: Vec<u32> = (0..by_name.len() as u32).collect();
    place.sort_unstable_by_key(|&i| by_name[i as usize]);
    let sids: Vec<[u8; 16]> = place.iter().map(|&i| by_name[i as usize]).collect();
    let mut meta: Value = serde_json::from_slice(snapshot.raw(META_JSON)?)?;
    let queries: StockQueries = match stock_sql {
        Some(plan) => StockPlan::read(plan)?.queries,
        None => serde_json::from_value(meta["stockQueries"].take()).map_err(|_| {
            Error(format!(
                "{} holds no stock queries: pass --stock-sql",
                path.display()
            ))
        })?,
    };

    let mut client = db::connect(url)?;
    let mut transaction = db::read_only(&mut client)?;
    let now = db::read_time(&mut transaction)?;
    let stock = stock::read(&mut transaction, &queries, &sids)?;
    transaction.commit()?;
    drop(client);

    let generation = Generation::mint()?;
    meta["shops"] = stock.shops_json();
    let stock = stock.sections(&place)?;
    meta["stockQueries"] = json!(queries);
    meta["generation"] = json!(&generation);
    meta["stockAtMs"] = json!(now);
    let meta = serde_json::to_vec(&meta)?;
    let mut counts = directory.counts.clone();
    counts.shops = stock.shop_id.len() as u64;
    counts.lines = stock.stock_printing.len() as u64;
    let mut source = File::open(path)?;
    if format::read_directory(&source)? != directory {
        bail!("{} changed while the stock was read", path.display());
    }
    let bytes = format::write_atomically(path, |writer| {
        writer.copy_card_part(&mut source, &directory)?;
        stock.write(writer)?;
        writer.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
        Ok((generation.clone(), counts.clone()))
    })?;
    drop(snapshot);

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
