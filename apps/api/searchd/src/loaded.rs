use std::collections::BTreeMap;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use memmap2::Mmap;
use serde_json::Value;

use crate::check::MetaSummary;
use crate::format::{self, Counts, Directory, Generation, Section, Snapshot};
use crate::layout::{CardView, META_JSON, StockView};
use crate::query::ops::{FACE_COLUMNS, STR_COLUMNS};
use crate::query::runs::{Cards, Lines};
use crate::suggest::prefixes::Prefixes;
use crate::{Error, Result, bail, check};

#[derive(Clone, Copy, PartialEq, Eq)]
struct CardCounts {
    printings: u64,
    words: u64,
    strings: u64,
    tuples: u64,
    number_tuples: u64,
    cards: u64,
    illustrations: u64,
    names: u64,
    tags: u64,
    closed_terms: u64,
    closed_with_nulls: u64,
}

impl CardCounts {
    fn of(counts: &Counts) -> CardCounts {
        CardCounts {
            printings: counts.printings,
            words: counts.words,
            strings: counts.strings,
            tuples: counts.tuples,
            number_tuples: counts.number_tuples,
            cards: counts.cards,
            illustrations: counts.illustrations,
            names: counts.names,
            tags: counts.tags,
            closed_terms: counts.closed_terms,
            closed_with_nulls: counts.closed_with_nulls,
        }
    }
}

/// Verified immutable card data and derived indexes, shared across stock-only reloads.
pub struct CardPart {
    snapshot: Snapshot,
    card_end: u64,
    card_counts: CardCounts,
    card_sections: BTreeMap<String, Section>,
    reusable: bool,
    min_sets: usize,
    pub normal: Option<i32>,
    pub sld: Option<i32>,
    /// The printings a search shows unless it asks for extras.
    pub shown_by_default: Vec<u64>,
    pub art_keys: usize,
    pub str_marks: [OnceLock<Vec<u64>>; STR_COLUMNS],
    pub face_marks: [OnceLock<Marks>; FACE_COLUMNS],
    pub first_flavors: OnceLock<Vec<i32>>,
    pub cards: Cards,
    pub suggest_prefixes: Prefixes,
    /// View of `snapshot`'s map. Only `card_view` may hand it out, for as long as this
    /// `CardPart` is borrowed.
    card: CardView<'static>,
}

impl CardPart {
    fn build(snapshot: Snapshot) -> Result<CardPart> {
        let directory = snapshot.directory();
        let card = CardView::load(&snapshot)?;
        let card_end = directory.card_end;
        let mut card_sections = BTreeMap::new();
        let mut straddles = false;
        for (name, section) in &directory.sections {
            if section.offset < card_end {
                if section.offset + section.len > card_end {
                    straddles = true;
                    break;
                }
                card_sections.insert(name.clone(), section.clone());
            }
        }
        let reusable = !straddles
            && card_end.is_multiple_of(format::ALIGN)
            && CardView::NAMES
                .iter()
                .all(|&name| card_sections.contains_key(name));
        let min_sets = card
            .p_own_set
            .iter()
            .filter_map(|&s| usize::try_from(s).ok()?.checked_add(1))
            .max()
            .unwrap_or(0);
        let art_keys = card
            .p_art_key
            .iter()
            .filter_map(|&k| usize::try_from(k).ok()?.checked_add(1))
            .max()
            .unwrap_or(0);
        Ok(CardPart {
            card_end,
            card_counts: CardCounts::of(&directory.counts),
            card_sections,
            reusable,
            min_sets,
            normal: str_id(&card, b"normal"),
            sld: str_id(&card, b"sld"),
            shown_by_default: (card.bits_shown.iter().zip(card.bits_extra))
                .map(|(shown, extra)| shown & !extra)
                .collect(),
            art_keys,
            str_marks: Default::default(),
            face_marks: Default::default(),
            first_flavors: OnceLock::new(),
            cards: Cards::of(&card),
            suggest_prefixes: Prefixes::of(&card),
            // SAFETY: borrows `snapshot`'s map, which keeps its address when `snapshot` moves
            // and lives as long as this `CardPart`.
            card: unsafe { std::mem::transmute::<CardView<'_>, CardView<'static>>(card) },
            snapshot,
        })
    }

    fn can_reuse(&self, directory: &Directory, file_len: u64) -> bool {
        if !self.reusable
            || directory.card_end != self.card_end
            || directory.card_end >= file_len
            || CardCounts::of(&directory.counts) != self.card_counts
        {
            return false;
        }
        let mut matched = 0usize;
        for (name, section) in &directory.sections {
            if section.offset < self.card_end {
                if section.offset + section.len > self.card_end
                    || self.card_sections.get(name) != Some(section)
                {
                    return false;
                }
                matched += 1;
            }
        }
        if matched != self.card_sections.len() {
            return false;
        }
        StockView::NAMES
            .iter()
            .copied()
            .chain(std::iter::once(META_JSON))
            .all(|name| {
                directory
                    .sections
                    .get(name)
                    .is_some_and(|s| s.offset >= self.card_end)
            })
    }

    pub fn card_view(&self) -> CardView<'_> {
        self.card
    }
}

enum StockBacking {
    /// Stock and metadata slices borrow `card_part.snapshot`'s map.
    InCardMap,
    /// Mapping of only the `[base..file_len]` stock tail from a stock-only reload. Never
    /// maps the replacement file's card part and adds zero anonymous memory.
    Tail { base: u64, map: Mmap },
}

impl StockBacking {
    fn tail_bytes(&self) -> Option<(u64, &[u8])> {
        match self {
            StockBacking::InCardMap => None,
            StockBacking::Tail { base, map } => Some((*base, map)),
        }
    }
}

pub struct LoadedSnapshot {
    pub path: PathBuf,
    directory: Directory,
    file_len: u64,
    pub card_part: Arc<CardPart>,
    stock_backing: StockBacking,
    pub printings: usize,
    pub words: usize,
    pub lines: usize,
    pub line_words: usize,
    pub hidden: Vec<u32>,
    pub lines_by_printing: Lines,
    /// When the build's read of Postgres began, in ms. None for a snapshot without it.
    pub built_at_ms: Option<i64>,
    /// When the stock was last read from Postgres, in ms. None for a snapshot without it.
    pub stock_at_ms: Option<i64>,
    /// View of `stock_backing` (either `card_part`'s map or `stock_backing`'s boxed tail).
    /// Only `stock` may hand it out, for as long as this is borrowed.
    stock: StockView<'static>,
}

pub struct Marks {
    pub tuples: Vec<u64>,
    pub strings: Vec<u64>,
}

fn parse_hidden(hidden_tags: &[Value], card: &CardView<'_>) -> Result<Vec<u32>> {
    let mut hidden = Vec::new();
    for id in hidden_tags {
        let Some(id) = id.as_str().and_then(parse_uuid) else {
            bail!("meta_json's hidden tag {id} isn't a UUID");
        };
        if let Ok(at) = card.tag_id.binary_search(&id) {
            hidden.push(at as u32);
        }
    }
    Ok(hidden)
}

impl LoadedSnapshot {
    /// Maps and checks a snapshot once, then releases check-only pages from the mapping's
    /// page tables so steady-state RSS faults only pages searches touch.
    pub fn open(path: &Path) -> Result<LoadedSnapshot> {
        let file = File::open(path).map_err(|e| Error(format!("{}: {e}", path.display())))?;
        let snapshot = Snapshot::from_file(&file)?;
        let meta = check::check_and_parse_meta(&snapshot)?;
        snapshot.release_check_pages();
        Self::from_checked(path, snapshot, meta)
    }

    /// Opens a replacement snapshot, reusing `previous`'s verified `Arc<CardPart>` when the
    /// new file's card part matches (as after `update-stock`). Only the stock tail is mapped
    /// and checked in that case, leaving `previous`'s card mapping and warm caches intact.
    pub fn reload(path: &Path, previous: &LoadedSnapshot) -> Result<LoadedSnapshot> {
        let file = File::open(path).map_err(|e| Error(format!("{}: {e}", path.display())))?;
        let file_len = file.metadata()?.len();
        let directory = format::read_directory(&file)?;
        format::check_section_bounds(&directory, file_len)?;
        if previous.card_part.can_reuse(&directory, file_len) {
            return Self::from_reused_card_part(
                path,
                &file,
                file_len,
                directory,
                Arc::clone(&previous.card_part),
            );
        }
        let snapshot = Snapshot::from_file(&file)?;
        let meta = check::check_and_parse_meta(&snapshot)?;
        snapshot.release_check_pages();
        Self::from_checked(path, snapshot, meta)
    }

    fn from_checked(path: &Path, snapshot: Snapshot, meta: MetaSummary) -> Result<LoadedSnapshot> {
        let directory = snapshot.directory().clone();
        let file_len = snapshot.len();
        let counts = &directory.counts;
        let card_part = Arc::new(CardPart::build(snapshot)?);
        let card = card_part.card_view();
        let stock = StockView::load(&card_part.snapshot)?;
        let hidden = parse_hidden(&meta.hidden_tags, &card)?;
        let lines = counts.lines as usize;
        let lines_by_printing = Lines::of(&stock, &card);
        // SAFETY: `stock` borrows `card_part.snapshot`'s map, whose address is stable
        // inside `Arc<CardPart>` and lives as long as this `LoadedSnapshot`.
        let stock = unsafe { std::mem::transmute::<StockView<'_>, StockView<'static>>(stock) };
        Ok(LoadedSnapshot {
            path: path.to_path_buf(),
            printings: counts.printings as usize,
            words: counts.words as usize,
            lines,
            line_words: lines.div_ceil(64),
            hidden,
            lines_by_printing,
            built_at_ms: meta.built_at_ms,
            stock_at_ms: meta.stock_at_ms,
            directory,
            file_len,
            card_part,
            stock_backing: StockBacking::InCardMap,
            stock,
        })
    }

    fn from_reused_card_part(
        path: &Path,
        file: &File,
        file_len: u64,
        directory: Directory,
        card_part: Arc<CardPart>,
    ) -> Result<LoadedSnapshot> {
        let base = directory.card_end;
        let map = format::map_tail(file, base, file_len)?;
        let stock_backing = StockBacking::Tail { base, map };
        let (_, tail) = stock_backing.tail_bytes().unwrap();
        format::verify_tail_checksums(&directory, base, tail)?;
        let stock = StockView::load_from_tail(&directory, base, tail)?;
        let meta_bytes = format::tail_raw(&directory, base, tail, META_JSON)?;
        let meta = check::check_stock_tail(&directory, &stock, meta_bytes, card_part.min_sets)?;
        let card = card_part.card_view();
        let hidden = parse_hidden(&meta.hidden_tags, &card)?;
        let counts = &directory.counts;
        let lines = counts.lines as usize;
        let lines_by_printing = Lines::of(&stock, &card);
        // SAFETY: `stock` borrows `stock_backing`'s `Mmap`, whose virtual address stays
        // fixed when `stock_backing` moves into `LoadedSnapshot` and lives until
        // `LoadedSnapshot` is dropped.
        let stock = unsafe { std::mem::transmute::<StockView<'_>, StockView<'static>>(stock) };
        Ok(LoadedSnapshot {
            path: path.to_path_buf(),
            printings: counts.printings as usize,
            words: counts.words as usize,
            lines,
            line_words: lines.div_ceil(64),
            hidden,
            lines_by_printing,
            built_at_ms: meta.built_at_ms,
            stock_at_ms: meta.stock_at_ms,
            directory,
            file_len,
            card_part,
            stock_backing,
            stock,
        })
    }

    pub fn bytes(&self) -> u64 {
        self.file_len
    }

    pub fn generation(&self) -> &Generation {
        &self.directory.generation
    }

    pub fn card_view(&self) -> CardView<'_> {
        self.card_part.card_view()
    }

    pub fn stock(&self) -> StockView<'_> {
        self.stock
    }

    pub fn meta_json(&self) -> Result<&str> {
        let bytes = match self.stock_backing.tail_bytes() {
            Some((base, tail)) => format::tail_raw(&self.directory, base, tail, META_JSON)?,
            None => self.card_part.snapshot.raw(META_JSON)?,
        };
        std::str::from_utf8(bytes).map_err(|e| Error(format!("meta_json: {e}")))
    }

    #[cfg(test)]
    pub(crate) fn shares_card_part_with(&self, other: &LoadedSnapshot) -> bool {
        Arc::ptr_eq(&self.card_part, &other.card_part)
    }
}

pub fn text<'a>(card: &CardView<'a>, id: usize) -> &'a [u8] {
    &card.str_bytes[card.str_off[id] as usize..card.str_off[id + 1] as usize]
}

pub fn str_id(card: &CardView<'_>, bytes: &[u8]) -> Option<i32> {
    pool_find(card.str_off, card.str_bytes, bytes)
}

/// Finds `want` in a sorted string pool, where string k is `bytes[off[k]..off[k + 1]]`.
pub fn pool_find(off: &[u32], bytes: &[u8], want: &[u8]) -> Option<i32> {
    let (mut lo, mut hi) = (0usize, off.len().saturating_sub(1));
    while lo < hi {
        let mid = (lo + hi) / 2;
        match bytes[off[mid] as usize..off[mid + 1] as usize].cmp(want) {
            std::cmp::Ordering::Equal => return i32::try_from(mid).ok(),
            std::cmp::Ordering::Less => lo = mid + 1,
            std::cmp::Ordering::Greater => hi = mid,
        }
    }
    None
}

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

#[cfg(kani)]
mod parse_uuid_proofs;

#[cfg(test)]
mod tests {
    use std::fs::OpenOptions;
    use std::os::unix::fs::FileExt;

    use serde_json::json;

    use super::*;
    use crate::format::{self, Counts, Generation};
    use crate::stock::index_lines;
    use crate::testing::{TempDir, empty_sections};

    fn write_base(path: &Path, generation: &Generation, price: i64, edhrec: i32, stock_at: i64) {
        let (mut card, mut stock) = empty_sections();
        card.p_sid = vec![[1; 16]];
        card.p_card = vec![0];
        card.p_name_rank = vec![0];
        card.p_own_set = vec![0];
        card.p_edhrec = vec![edhrec];
        card.p_illus_off = vec![0, 0];
        card.row_off = vec![0, 2];
        card.row_json = b"{}".to_vec();
        card.image_off = vec![0, 4];
        card.image_json = b"null".to_vec();
        card.bits_shown = vec![1];
        card.bits_extra = vec![0];
        card.bits_also_a = vec![0];
        card.card_key = vec![[2; 16]];
        card.card_rank = vec![0];
        card.card_prints = vec![1];
        card.card_paper_prints = vec![1];
        card.card_sets = vec![1];
        card.card_paper_sets = vec![1];
        card.card_illustrations = vec![0];
        card.fill_empty(crate::layout::is_printing_column, 1);
        let mut postings = crate::postings::Builder::new(1);
        for index in 0..11 {
            postings.start(index);
            let terms = match index {
                0 => 1,
                1 | 2 => 1 + 32 + crate::layout::COLOUR_MASKS.len(),
                3 => 1 + 64,
                4 => 0,
                5 => 4,
                6 => 36,
                7 => 2,
                _ => 0,
            };
            for _ in 0..terms {
                postings.add(&[]);
            }
        }
        let (first, place, bits, off, items) = postings.finish().unwrap();
        card.terms_first = first;
        card.terms_place = place;
        card.terms_bits = bits;
        card.terms_off = off;
        card.terms_items = items;
        card.stats_off = vec![0; 5];
        card.sug_word_key_off =
            vec![0; crate::suggest::index::buckets(&crate::suggest::index::WORD_KEY_BITS) + 1];
        card.sug_name_key_off =
            vec![0; crate::suggest::index::buckets(&crate::suggest::index::NAME_KEY_BITS) + 1];

        stock.shop_id = vec![1];
        stock.shop_listed = vec![1];
        stock.shop_lat = vec![36.0];
        stock.shop_lng = vec![-95.0];
        stock.shop_slug_rank = vec![0];
        stock.shop_slug_off = vec![0, 1];
        stock.shop_slug_bytes = b"a".to_vec();
        stock.shop_name_off = vec![0, 1];
        stock.shop_name_bytes = b"A".to_vec();
        stock.stock_printing = vec![0];
        stock.stock_shop = vec![0];
        stock.stock_finish = vec![1];
        stock.stock_lang = vec![0];
        stock.stock_price_cents = vec![price];
        stock.stock_langs_off = vec![0, 2];
        stock.stock_langs_bytes = b"en".to_vec();
        index_lines(&mut stock, 1).unwrap();

        let counts = Counts {
            printings: 1,
            words: 1,
            cards: 1,
            shops: 1,
            lines: 1,
            ..Counts::default()
        };
        let meta = serde_json::to_vec(&json!({
            "generation": generation,
            "builtAtMs": 1_000,
            "stockAtMs": stock_at,
            "hiddenTags": [],
            "closedKeys": [],
            "sets": { "code": ["lea"] },
            "shops": { "slug": ["a"], "arrived": [true] },
        }))
        .unwrap();
        format::write_atomically(path, |writer| {
            card.write(writer)?;
            writer.end_card_part()?;
            stock.write(writer)?;
            writer.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
            Ok((generation.clone(), counts))
        })
        .unwrap();
    }

    fn write_stock_copy(
        base: &Path,
        out: &Path,
        generation: &Generation,
        price: i64,
        stock_at: i64,
        sets: Value,
        meta_gen: &Generation,
    ) {
        let mut source = File::open(base).unwrap();
        let dir = format::read_directory(&source).unwrap();
        let mut stock = empty_sections().1;
        stock.shop_id = vec![1];
        stock.shop_listed = vec![1];
        stock.shop_lat = vec![36.0];
        stock.shop_lng = vec![-95.0];
        stock.shop_slug_rank = vec![0];
        stock.shop_slug_off = vec![0, 1];
        stock.shop_slug_bytes = b"a".to_vec();
        stock.shop_name_off = vec![0, 1];
        stock.shop_name_bytes = b"A".to_vec();
        stock.stock_printing = vec![0];
        stock.stock_shop = vec![0];
        stock.stock_finish = vec![1];
        stock.stock_lang = vec![0];
        stock.stock_price_cents = vec![price];
        stock.stock_langs_off = vec![0, 2];
        stock.stock_langs_bytes = b"en".to_vec();
        index_lines(&mut stock, 1).unwrap();
        let mut counts = dir.counts.clone();
        counts.shops = 1;
        counts.lines = 1;
        let meta = serde_json::to_vec(&json!({
            "generation": meta_gen,
            "builtAtMs": 1_000,
            "stockAtMs": stock_at,
            "hiddenTags": [],
            "closedKeys": [],
            "sets": { "code": sets },
            "shops": { "slug": ["a"], "arrived": [true] },
        }))
        .unwrap();
        format::write_atomically(out, |writer| {
            writer.copy_card_part(&mut source, &dir)?;
            stock.write(writer)?;
            writer.put_raw(META_JSON, "json", meta.len() as u64, &meta)?;
            Ok((generation.clone(), counts))
        })
        .unwrap();
    }

    #[test]
    fn reuses_card_part_and_caches_on_stock_reload_and_falls_back_on_full_rebuild() {
        let dir = TempDir::new();
        let (base, restocked, rebuilt) = (
            dir.join("base.bin"),
            dir.join("restocked.bin"),
            dir.join("rebuilt.bin"),
        );
        let (gen1, gen2, gen3) = (
            Generation::named(1),
            Generation::named(2),
            Generation::named(3),
        );
        write_base(&base, &gen1, 500, 10, 2_000);
        write_stock_copy(&base, &restocked, &gen2, 750, 9_000, json!(["lea"]), &gen2);
        write_base(&rebuilt, &gen3, 900, 99, 12_000);

        let before = LoadedSnapshot::open(&base).unwrap();
        let _ = before.card_part.first_flavors.get_or_init(|| vec![42]);

        let after = LoadedSnapshot::reload(&restocked, &before).unwrap();
        assert!(after.shares_card_part_with(&before));
        assert_eq!(after.card_part.first_flavors.get(), Some(&vec![42]));
        assert_eq!(after.generation(), &gen2);
        assert_eq!(after.stock_at_ms, Some(9_000));
        assert_eq!(after.stock().stock_price_cents, &[750]);
        assert_eq!(after.bytes(), std::fs::metadata(&restocked).unwrap().len());
        assert!(after.meta_json().unwrap().contains(gen2.as_str()));

        let full = LoadedSnapshot::reload(&rebuilt, &after).unwrap();
        assert!(!full.shares_card_part_with(&after));
        assert!(full.card_part.first_flavors.get().is_none());
        assert_eq!(full.generation(), &gen3);
        assert_eq!(full.card_view().p_edhrec, &[99]);
        assert_eq!(full.stock().stock_price_cents, &[900]);
    }

    #[test]
    fn rejects_corrupted_stock_tail_and_invalid_meta_on_stock_reload() {
        let dir = TempDir::new();
        let base = dir.join("base.bin");
        let corrupt = dir.join("corrupt.bin");
        let bad_sets = dir.join("bad_sets.bin");
        let bad_gen = dir.join("bad_gen.bin");
        let (gen1, gen2, gen3) = (
            Generation::named(1),
            Generation::named(2),
            Generation::named(3),
        );
        write_base(&base, &gen1, 500, 10, 2_000);
        write_stock_copy(&base, &corrupt, &gen2, 750, 9_000, json!(["lea"]), &gen2);
        write_stock_copy(&base, &bad_sets, &gen2, 750, 9_000, json!([]), &gen2);
        write_stock_copy(&base, &bad_gen, &gen2, 750, 9_000, json!(["lea"]), &gen3);

        let before = LoadedSnapshot::open(&base).unwrap();

        let price_off =
            Snapshot::open(&corrupt).unwrap().directory().sections["stock.price_cents"].offset;
        OpenOptions::new()
            .write(true)
            .open(&corrupt)
            .unwrap()
            .write_all_at(&[0xff], price_off)
            .unwrap();
        let err = LoadedSnapshot::reload(&corrupt, &before).err().unwrap();
        assert!(err.0.contains("stock.price_cents"), "{err}");

        let err = LoadedSnapshot::reload(&bad_sets, &before).err().unwrap();
        assert!(err.0.contains("p.own_set"), "{err}");

        let err = LoadedSnapshot::reload(&bad_gen, &before).err().unwrap();
        assert!(err.0.contains("generation"), "{err}");
    }
}
