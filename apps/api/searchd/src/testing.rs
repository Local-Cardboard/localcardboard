//! Fixtures shared by the unit tests.

use std::os::fd::AsRawFd;
use std::os::unix::net::{SocketAddr, UnixListener};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use std::sync::mpsc;
use std::thread;
use std::time::Duration;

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

pub fn with_full_queue<T: Send>(address: SocketAddr, op: impl FnOnce() -> T + Send) -> T {
    let listener = UnixListener::bind_addr(&address).unwrap();
    // SAFETY: the listener owns the descriptor while listen(2) shortens its queue.
    assert_eq!(unsafe { libc::listen(listener.as_raw_fd(), 0) }, 0);
    let mut waiting = Vec::new();
    loop {
        match mio::net::UnixStream::connect_addr(&address) {
            Ok(client) => waiting.push(client),
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
            Err(e) => panic!("{e}"),
        }
        assert!(waiting.len() < 8, "the queue didn't fill");
    }

    // On timeout, dropping the listener before the thread joins releases a blocked connect.
    thread::scope(move |scope| {
        let (sent, done) = mpsc::channel();
        scope.spawn(move || sent.send(op()));
        let result = done
            .recv_timeout(Duration::from_secs(10))
            .expect("operation stalled on a full socket queue");

        listener.set_nonblocking(true).unwrap();
        for _ in waiting {
            listener.accept().unwrap();
        }
        let _client = mio::net::UnixStream::connect_addr(&address).unwrap();
        listener.accept().unwrap();
        result
    })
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
        row_off: one(),
        image_off: one(),
        tag_name_off: one(),
        tag_child_off: one(),
        tag_card_off: one(),
        tag_illus_off: one(),
        idx_folded_names_off: one(),
        idx_type_word_off: one(),
        idx_type_post_off: one(),
        idx_pm_post_off: one(),
        idx_stat_off: vec![0; 5],
        idx_stat_post_off: one(),
        idx_name_post_off: one(),
        idx_name_flavor_starts: one(),
        idx_name_flavor_post_off: one(),
        idx_oracle_word_off: one(),
        idx_oracle_tri_off: one(),
        idx_oracle_post_off: one(),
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
        idx_line_lang_post_off: one(),
        ..StockSections::default()
    };
    (card, stock)
}
