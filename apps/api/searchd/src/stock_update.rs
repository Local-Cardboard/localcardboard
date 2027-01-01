use std::borrow::Cow;
use std::fs::File;
use std::path::Path;
use std::time::Instant;

use serde::Serialize;
use serde_json::{Value, json};

#[cfg(test)]
use crate::format::DATA_START;
use crate::format::{self, Counts, Directory, Generation, Snapshot};
use crate::layout::{META_JSON, StockSections};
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

/// Writes the snapshot at `path` again with the card part of `source` and new stock. The
/// writer reads the copied card part back and checks it before the new file takes the
/// old one's place, so a failed write leaves the old snapshot there.
pub(crate) fn write(
    path: &Path,
    source: &mut File,
    directory: &Directory,
    stock: &StockSections,
    meta: &[u8],
    generation: &Generation,
    counts: &Counts,
) -> Result<u64> {
    format::write_atomically(path, |writer| {
        writer.copy_card_part(source, directory)?;
        stock.write(writer)?;
        writer.put_raw(META_JSON, "json", meta.len() as u64, meta)?;
        Ok((generation.clone(), counts.clone()))
    })
}

/// Returns `(sids_sorted, place)` where `sids_sorted[k] == by_name[place[k]]`.
/// Skips sorting and copying when `by_name` is already in ascending order; otherwise uses
/// 256-way first-byte radix bucketing (parallelized on large tables) so each bucket fits in L1.
fn sorted_sids(by_name: &[[u8; 16]]) -> (Cow<'_, [[u8; 16]]>, Vec<u32>) {
    let n = by_name.len();
    if by_name.is_sorted() {
        return (Cow::Borrowed(by_name), (0..n as u32).collect());
    }
    let mut counts = [0usize; 256];
    for sid in by_name {
        counts[sid[0] as usize] += 1;
    }
    let mut buckets: Vec<Vec<([u8; 16], u32)>> =
        counts.iter().map(|&len| Vec::with_capacity(len)).collect();
    for (i, &sid) in by_name.iter().enumerate() {
        buckets[sid[0] as usize].push((sid, i as u32));
    }
    let sort_chunk = |chunk: &mut [Vec<([u8; 16], u32)>]| {
        for bucket in chunk {
            if bucket.len() > 1 {
                bucket.sort_unstable_by(|a, b| a.0[1..].cmp(&b.0[1..]).then_with(|| a.1.cmp(&b.1)));
            }
        }
    };
    let jobs = std::thread::available_parallelism().map_or(1, |j| j.get().min(4));
    if jobs <= 1 || n < 4096 {
        sort_chunk(&mut buckets);
    } else {
        let step = buckets.len().div_ceil(jobs);
        std::thread::scope(|scope| {
            let mut chunks = buckets.chunks_mut(step);
            let first = chunks.next();
            let handles: Vec<_> = chunks
                .map(|chunk| scope.spawn(move || sort_chunk(chunk)))
                .collect();
            if let Some(chunk) = first {
                sort_chunk(chunk);
            }
            for handle in handles {
                handle.join().unwrap();
            }
        });
    }
    let mut sids = Vec::with_capacity(n);
    let mut place = Vec::with_capacity(n);
    for bucket in buckets {
        for (sid, idx) in bucket {
            sids.push(sid);
            place.push(idx);
        }
    }
    (Cow::Owned(sids), place)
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
    let (sids, place) = sorted_sids(by_name);
    // Most of this goes into the new file under a new checksum, which would hide any damage.
    let mut meta: Value = serde_json::from_slice(snapshot.verified_raw(META_JSON)?)?;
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
    let stock = stock::read(&mut transaction, &queries, &sids)?.placed(&place)?;
    transaction.commit()?;
    drop(client);

    let generation = Generation::mint()?;
    meta["shops"] = stock.shops_json;
    meta["stockQueries"] = json!(queries);
    meta["generation"] = json!(&generation);
    meta["stockAtMs"] = json!(now);
    let meta = serde_json::to_vec(&meta)?;
    let mut counts = directory.counts.clone();
    counts.shops = stock.sections.shop_id.len() as u64;
    counts.lines = stock.sections.stock_printing.len() as u64;
    let mut source = File::open(path)?;
    if format::read_directory(&source)? != directory {
        bail!("{} changed while the stock was read", path.display());
    }
    let bytes = write(
        path,
        &mut source,
        &directory,
        &stock.sections,
        &meta,
        &generation,
        &counts,
    )?;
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

#[cfg(test)]
mod tests {
    use std::fs::{self, OpenOptions};
    use std::os::unix::fs::FileExt;

    use super::*;
    use crate::check;
    use crate::loaded::LoadedSnapshot;
    use crate::testing::{TempDir, blank_sections, empty_sections, names_in, restock_from};

    const PRINTINGS: usize = 5;

    /// One shop with a listing of each of the first `lines` printings.
    fn stock(lines: usize) -> StockSections {
        let mut stock = empty_sections().1;
        stock.shop_id = vec![1];
        stock.shop_listed = vec![1];
        stock.shop_lat = vec![36.154];
        stock.shop_lng = vec![-95.9928];
        stock.shop_slug_rank = vec![0];
        stock.shop_slug_off = vec![0; 2];
        stock.shop_name_off = vec![0; 2];
        stock.stock_langs_off = vec![0, 2];
        stock.stock_langs_bytes = b"en".to_vec();
        stock.stock_printing = (0..lines as u32).collect();
        stock.stock_shop = vec![0; lines];
        stock.stock_finish = vec![0; lines];
        stock.stock_lang = vec![0; lines];
        stock.stock_price_cents = (0..lines as i64).map(|i| 100 + i).collect();
        stock
    }

    fn write_base(dir: &TempDir) -> std::path::PathBuf {
        let base = dir.join("snapshot.bin");
        let mut card = blank_sections(PRINTINGS).0;
        crate::testing::write(&base, &mut card, &mut stock(2), &Generation::named(1));
        base
    }

    #[test]
    fn a_stock_update_replaces_the_snapshot_with_one_whose_card_part_checks_out() {
        let dir = TempDir::new();
        let base = write_base(&dir);
        let before = fs::read(&base).unwrap();
        let old = Snapshot::open(&base).unwrap().directory().clone();
        restock_from(&base, &base, &base, &mut stock(4), &Generation::named(2)).unwrap();
        let snapshot = Snapshot::open(&base).unwrap();
        check::check(&snapshot).unwrap();
        assert_eq!(snapshot.directory().generation, Generation::named(2));
        assert_eq!(snapshot.directory().counts.lines, 4);
        let card = DATA_START as usize..old.card_end as usize;
        assert_eq!(fs::read(&base).unwrap()[card.clone()], before[card]);
        assert_eq!(LoadedSnapshot::open(&base).unwrap().lines, 4);
        assert_eq!(names_in(dir.path()), ["snapshot.bin"]);
    }

    /// Each card section in turn reaches the new file with one byte changed, as after a
    /// bad read of the old file or a bad write of the new one.
    #[test]
    fn a_stock_update_that_copies_a_damaged_card_byte_fails_and_keeps_the_old_snapshot() {
        let dir = TempDir::new();
        let base = write_base(&dir);
        let before = fs::read(&base).unwrap();
        let old = Snapshot::open(&base).unwrap().directory().clone();
        let damaged = dir.join("damaged.bin");
        let mut tried = 0;
        for (name, section) in &old.sections {
            if section.offset >= old.card_end || section.len == 0 {
                continue;
            }
            tried += 1;
            fs::write(&damaged, &before).unwrap();
            let at = section.offset + section.len - 1;
            OpenOptions::new()
                .write(true)
                .open(&damaged)
                .unwrap()
                .write_all_at(&[before[at as usize] ^ 0x40], at)
                .unwrap();
            let error = restock_from(&base, &damaged, &base, &mut stock(4), &Generation::named(2))
                .expect_err("a snapshot with a damaged card part took the old one's place");
            assert_eq!(
                error.0,
                format!(
                    "the card part copied into the new snapshot is damaged: section {name} fails its checksum"
                )
            );
            assert_eq!(fs::read(&base).unwrap(), before, "the old snapshot changed");
            assert_eq!(
                names_in(dir.path()),
                ["damaged.bin", "snapshot.bin"],
                "the half-written file was left behind"
            );
        }
        assert!(tried > 100, "only {tried} card sections were damaged");
        let snapshot = Snapshot::open(&base).unwrap();
        check::check(&snapshot).unwrap();
        let loaded = LoadedSnapshot::open(&base).unwrap();
        assert_eq!(loaded.generation(), &Generation::named(1));
        assert_eq!(loaded.lines, 2);
    }

    #[test]
    fn sorted_sids_borrows_when_sorted_and_radix_sorts_when_unsorted() {
        let empty: Vec<[u8; 16]> = Vec::new();
        let (sids, place) = sorted_sids(&empty);
        assert!(matches!(sids, Cow::Borrowed(_)));
        assert!(place.is_empty());

        let already: Vec<[u8; 16]> = (0..10u8).map(|i| [i; 16]).collect();
        let (sids, place) = sorted_sids(&already);
        assert!(matches!(sids, Cow::Borrowed(_)));
        assert_eq!(sids.as_ref(), already.as_slice());
        assert_eq!(place, (0..10u32).collect::<Vec<_>>());

        let mut seed = 0x1234_5678_9abc_def0u64;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        let unsorted: Vec<[u8; 16]> = (0..6000)
            .map(|_| {
                let mut b = [0u8; 16];
                b[..8].copy_from_slice(&next().to_le_bytes());
                b[8..].copy_from_slice(&next().to_le_bytes());
                b
            })
            .collect();
        let (sids, place) = sorted_sids(&unsorted);
        assert!(matches!(sids, Cow::Owned(_)));
        assert!(sids.is_sorted());
        assert_eq!(sids.len(), unsorted.len());
        assert_eq!(place.len(), unsorted.len());
        let mut seen = vec![false; unsorted.len()];
        for (&sid, &idx) in sids.iter().zip(&place) {
            assert_eq!(unsorted[idx as usize], sid);
            assert!(!std::mem::replace(&mut seen[idx as usize], true));
        }
    }
}
