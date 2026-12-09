//! Fixtures shared by the unit tests.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::layout::{CardSections, StockSections};
use crate::suggest::index;

static NEXT: AtomicUsize = AtomicUsize::new(0);

/// A name no other test in this process uses.
pub fn unique(what: &str) -> String {
    let next = NEXT.fetch_add(1, Ordering::SeqCst);
    format!("lcb-search-test-{}-{what}-{next}", std::process::id())
}

/// A fresh directory under the system temp directory, removed on drop.
pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new() -> TempDir {
        let dir = std::env::temp_dir().join(unique("dir"));
        std::fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }

    pub fn join(&self, name: impl AsRef<Path>) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Card and stock sections with no rows: each offsets section holds a single 0.
pub fn empty_sections() -> (CardSections, StockSections) {
    let one = || vec![0u32];
    let card = CardSections {
        str_off: one(),
        tup_off: one(),
        ntup_off: one(),
        p_illus_off: one(),
        illus_print_off: one(),
        cn_off: one(),
        tag_name_off: one(),
        tag_child_off: one(),
        tag_card_off: one(),
        tag_illus_off: one(),
        idx_folded_names_off: one(),
        sug_word_off: one(),
        sug_word_key_off: vec![0; index::buckets(&index::WORD_KEY_BITS) + 1],
        sug_name_key_off: vec![0; index::buckets(&index::NAME_KEY_BITS) + 1],
        sug_run_off: one(),
        ..CardSections::default()
    };
    let stock = StockSections {
        shop_slug_off: one(),
        shop_name_off: one(),
        stock_langs_off: one(),
        stock_line_start: one(),
        ..StockSections::default()
    };
    (card, stock)
}
