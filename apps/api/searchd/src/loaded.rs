use std::fs::File;
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::sync::OnceLock;

use serde_json::Value;

use crate::format::{Generation, Snapshot};
use crate::layout::{CardView, META_JSON, StockView};
use crate::query::arts::Arts;
use crate::query::indexes::{
    CnIndex, FlavorIndex, KeywordIndex, RegexFallback, SetCodeIndex, card_col_in_run_order,
};
use crate::query::mem_index::{CostIndex, StatExtIndex, TextExtIndex};
use crate::query::ops::{FACE_COLUMNS, STR_COLUMNS};
use crate::query::runs::{Cards, Lines};
use crate::query::sort::{STATIC_ORDERS, SortedOrder};
use crate::suggest::prefixes::Prefixes;
use crate::{Error, Result, bail, check};

pub struct LoadedSnapshot {
    file_id: (u64, u64),
    snapshot: Snapshot,
    pub printings: usize,
    pub words: usize,
    pub lines: usize,
    pub line_words: usize,
    pub normal: Option<i32>,
    pub sld: Option<i32>,
    pub hidden: Vec<u32>,
    /// The printings a search shows unless it asks for extras.
    pub shown_by_default: Vec<u64>,
    pub art_keys: usize,
    pub arts: Arts,
    pub stat_ext: StatExtIndex,
    pub cost_index: CostIndex,
    pub perm_cost_index: CostIndex,
    pub text_ext: TextExtIndex,
    pub str_marks: [OnceLock<Vec<u64>>; STR_COLUMNS],
    pub face_marks: [OnceLock<Marks>; FACE_COLUMNS],
    pub first_flavors: OnceLock<Vec<i32>>,
    pub flavor_index: OnceLock<FlavorIndex>,
    pub name_regex_fallback: OnceLock<RegexFallback>,
    pub type_regex_fallback: OnceLock<RegexFallback>,
    pub keyword_index: OnceLock<KeywordIndex>,
    pub set_code_index: OnceLock<SetCodeIndex>,
    pub cn_index: OnceLock<CnIndex>,
    pub card_num_cols: [OnceLock<Box<[i32]>>; 5],
    pub sort_orders: [OnceLock<SortedOrder>; STATIC_ORDERS],
    pub cards: Cards,
    pub lines_by_printing: Lines,
    pub suggest_prefixes: Prefixes,
    /// When the build's read of Postgres began, in ms. None for a snapshot without it.
    pub built_at_ms: Option<i64>,
    /// When the stock was last read from Postgres, in ms. None for a snapshot without it.
    pub stock_at_ms: Option<i64>,
    /// Views of `snapshot`'s map. Only `card_view` and `stock` may hand them out, for as
    /// long as this is borrowed.
    card: CardView<'static>,
    stock: StockView<'static>,
}

pub struct Marks {
    pub tuples: Vec<u64>,
    pub strings: Vec<u64>,
}

impl LoadedSnapshot {
    /// Maps and checks a snapshot. The check reads every byte on a temporary mapping so
    /// the long-lived mapping faults only pages searches touch. Both map the same open
    /// file descriptor, so a rename over the path cannot swap in an unchecked inode.
    pub fn open(path: &Path) -> Result<LoadedSnapshot> {
        let file = File::open(path).map_err(|e| Error(format!("{}: {e}", path.display())))?;
        check::check(&Snapshot::from_file(&file)?)?;
        let meta_fs = file.metadata()?;
        let file_id = (meta_fs.dev(), meta_fs.ino());
        let snapshot = Snapshot::from_file(&file)?;
        let directory = snapshot.directory();
        let counts = &directory.counts;
        let card = CardView::load(&snapshot)?;
        let stock = StockView::load(&snapshot)?;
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
        let cards = Cards::of(&card);
        let arts = Arts::of(&card, &cards);
        let stat_ext = StatExtIndex::of(&card);
        let cost_index = CostIndex::of(&card, card.p_f_cost);
        let perm_cost_index = CostIndex::of(&card, card.p_f_perm_cost);
        let lines = counts.lines as usize;
        Ok(LoadedSnapshot {
            file_id,
            printings: counts.printings as usize,
            words: counts.words as usize,
            lines,
            line_words: lines.div_ceil(64),
            normal: str_id(&card, b"normal"),
            sld: str_id(&card, b"sld"),
            hidden,
            shown_by_default: (card.bits_shown.iter().zip(card.bits_extra))
                .map(|(shown, extra)| shown & !extra)
                .collect(),
            art_keys,
            arts,
            stat_ext,
            cost_index,
            perm_cost_index,
            text_ext: TextExtIndex::default(),
            str_marks: Default::default(),
            face_marks: Default::default(),
            first_flavors: OnceLock::new(),
            flavor_index: OnceLock::new(),
            name_regex_fallback: OnceLock::new(),
            type_regex_fallback: OnceLock::new(),
            keyword_index: OnceLock::new(),
            set_code_index: OnceLock::new(),
            cn_index: OnceLock::new(),
            card_num_cols: Default::default(),
            sort_orders: Default::default(),
            cards,
            lines_by_printing: Lines::of(&stock, &card),
            suggest_prefixes: Prefixes::of(&card),
            built_at_ms: meta["builtAtMs"].as_i64(),
            stock_at_ms: meta["stockAtMs"].as_i64(),
            // SAFETY: both borrow the map, which keeps its address when `snapshot` moves and
            // lives as long as the `LoadedSnapshot` that holds it with them.
            card: unsafe { std::mem::transmute::<CardView<'_>, CardView<'static>>(card) },
            stock: unsafe { std::mem::transmute::<StockView<'_>, StockView<'static>>(stock) },
            snapshot,
        })
    }

    pub fn file_id(&self) -> (u64, u64) {
        self.file_id
    }

    pub fn bytes(&self) -> u64 {
        self.snapshot.len()
    }

    pub fn generation(&self) -> &Generation {
        &self.snapshot.directory().generation
    }

    pub fn card_view(&self) -> CardView<'_> {
        self.card
    }

    pub fn stock(&self) -> StockView<'_> {
        self.stock
    }

    pub fn first_flavors(&self) -> &[i32] {
        self.first_flavors.get_or_init(|| {
            let c = &self.card;
            (0..self.printings)
                .map(|i| match c.p_f_flavor[i] {
                    t if t < 0 => -1,
                    t => {
                        let t = t as usize;
                        c.tup_items[c.tup_off[t] as usize..c.tup_off[t + 1] as usize]
                            .first()
                            .copied()
                            .unwrap_or(-1)
                    }
                })
                .collect()
        })
    }

    pub fn flavor_index(&self) -> &FlavorIndex {
        self.flavor_index
            .get_or_init(|| FlavorIndex::of(&self.card, self.first_flavors()))
    }

    pub fn name_regex_fallback(&self) -> &RegexFallback {
        self.name_regex_fallback
            .get_or_init(|| RegexFallback::for_names(&self.card))
    }

    pub fn type_regex_fallback(&self) -> &RegexFallback {
        self.type_regex_fallback
            .get_or_init(|| RegexFallback::for_types(&self.card))
    }

    pub fn keyword_index(&self) -> &KeywordIndex {
        self.keyword_index
            .get_or_init(|| KeywordIndex::of(&self.card))
    }

    pub fn set_code_index(&self) -> &SetCodeIndex {
        self.set_code_index
            .get_or_init(|| SetCodeIndex::of(&self.card))
    }

    pub fn cn_index(&self) -> &CnIndex {
        self.cn_index.get_or_init(|| CnIndex::of(&self.card))
    }

    pub fn card_num_col(&self, slot: usize, col: &[i32]) -> &[i32] {
        self.card_num_cols[slot].get_or_init(|| card_col_in_run_order(&self.card, col))
    }

    pub fn meta_json(&self) -> Result<&str> {
        std::str::from_utf8(self.snapshot.raw(META_JSON)?)
            .map_err(|e| Error(format!("meta_json: {e}")))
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
