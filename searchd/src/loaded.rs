//! A snapshot the daemon serves: mapped, checked, and with the few lookups every request
//! needs worked out once.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde_json::Value;

use crate::format::Snapshot;
use crate::layout::{CardView, META_JSON, StockView};
use crate::query::ops::TEXT_COLUMNS;
use crate::{Error, Result, bail, check};

pub struct LoadedSnapshot {
    pub path: PathBuf,
    pub snapshot: Snapshot,
    /// The directory's generation, as the wire carries it.
    pub generation: String,
    pub printings: usize,
    pub words: usize,
    pub lines: usize,
    pub line_words: usize,
    /// String ids of "en", "normal" and "sld"; -1 when the snapshot has none.
    pub english: i64,
    pub normal: i64,
    pub sld: i64,
    /// meta_json's hidden tags, as tag indices: the tags a request hides unless it names
    /// its own.
    pub hidden: Vec<u32>,
    /// unique:art's keys run below this; a printing without one keys as `art_keys + i`.
    pub art_keys: usize,
    /// For each text column (as a string column, then as a face column, in TEXT_COLUMNS
    /// order): what it reaches from every printing, worked out the first time a search
    /// reads it over most printings.
    pub marks: Vec<OnceLock<Marks>>,
    /// Each printing's first face's flavor text (string id, -1 for none), for ft:/…/,
    /// worked out the first time one runs.
    pub first_flavors: OnceLock<Vec<i32>>,
}

/// The tuples (for a face column) and strings a column reaches.
pub struct Marks {
    pub tuples: Vec<u64>,
    pub strings: Vec<u64>,
}

impl LoadedSnapshot {
    /// Maps and checks a snapshot. The check reads every byte, so it runs on a mapping of
    /// its own: the one kept holds only the pages searches touch. Both map the one open
    /// file, so a snapshot renamed over the path between them can't go unchecked.
    pub fn open(path: &Path) -> Result<LoadedSnapshot> {
        let file = File::open(path).map_err(|e| Error(format!("{}: {e}", path.display())))?;
        check::check(&Snapshot::from_file(&file)?)?;
        let snapshot = Snapshot::from_file(&file)?;
        let directory = snapshot.directory();
        let counts = &directory.counts;
        let card = CardView::load(&snapshot)?;
        let meta: Value = serde_json::from_slice(snapshot.raw(META_JSON)?)?;
        let mut hidden = Vec::new();
        for id in meta["hiddenTags"].as_array().into_iter().flatten() {
            let Some(id) = id.as_str().and_then(parse_uuid) else {
                bail!("meta_json's hidden tag {id} isn't a UUID");
            };
            if let Ok(at) = card.tag_id.binary_search(&id) {
                hidden.push(at as u32);
            }
        }
        let art_keys = card
            .p_art_key
            .iter()
            .filter_map(|&k| usize::try_from(k).ok()?.checked_add(1))
            .max()
            .unwrap_or(0);
        let lines = counts.lines as usize;
        Ok(LoadedSnapshot {
            path: path.to_path_buf(),
            generation: directory.generation.to_string(),
            printings: counts.printings as usize,
            words: counts.words as usize,
            lines,
            line_words: lines.div_ceil(64),
            english: str_id(&card, b"en"),
            normal: str_id(&card, b"normal"),
            sld: str_id(&card, b"sld"),
            hidden,
            art_keys,
            marks: (0..2 * TEXT_COLUMNS.len())
                .map(|_| OnceLock::new())
                .collect(),
            first_flavors: OnceLock::new(),
            snapshot,
        })
    }

    pub fn cards(&self) -> Result<CardView<'_>> {
        CardView::load(&self.snapshot)
    }

    pub fn stock(&self) -> Result<StockView<'_>> {
        StockView::load(&self.snapshot)
    }

    pub fn meta_json(&self) -> Result<&str> {
        std::str::from_utf8(self.snapshot.raw(META_JSON)?)
            .map_err(|e| Error(format!("meta_json: {e}")))
    }
}

/// The bytes of string `id`.
pub fn text<'a>(card: &CardView<'a>, id: usize) -> &'a [u8] {
    &card.str_bytes[card.str_off[id] as usize..card.str_off[id + 1] as usize]
}

/// The id of a string, by binary search (ids are in byte order); -1 when absent.
pub fn str_id(card: &CardView<'_>, bytes: &[u8]) -> i64 {
    let (mut lo, mut hi) = (0usize, card.str_off.len().saturating_sub(1));
    while lo < hi {
        let mid = (lo + hi) / 2;
        match text(card, mid).cmp(bytes) {
            std::cmp::Ordering::Equal => return mid as i64,
            std::cmp::Ordering::Less => lo = mid + 1,
            std::cmp::Ordering::Greater => hi = mid,
        }
    }
    -1
}

/// A UUID's 16 bytes from its 36-character text, lower or upper case.
pub fn parse_uuid(text: &str) -> Option<[u8; 16]> {
    let bytes = text.as_bytes();
    if bytes.len() != 36 {
        return None;
    }
    let mut out = [0u8; 16];
    let mut digits = 0;
    for (at, &c) in bytes.iter().enumerate() {
        if matches!(at, 8 | 13 | 18 | 23) {
            if c != b'-' {
                return None;
            }
            continue;
        }
        let d = (c as char).to_digit(16)? as u8;
        out[digits / 2] |= if digits % 2 == 0 { d << 4 } else { d };
        digits += 1;
    }
    Some(out)
}
