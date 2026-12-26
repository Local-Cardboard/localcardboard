//! The snapshot file's shape: sections never overlap, a card part copied by a stock update
//! keeps its place, the directory fits its header, and two spellings of a path share a lock.

use std::os::unix::fs::MetadataExt;

use super::*;
use crate::layout::{CardSections, META_JSON, StockSections};
use crate::testing::TempDir;

fn write(path: &Path, fill: impl FnOnce(&mut Writer)) -> Directory {
    let mut writer = Writer::create(path).unwrap();
    fill(&mut writer);
    let at = writer.at;
    let (file, _) = writer
        .finish(Generation::named(1), Counts::default())
        .unwrap();
    assert_eq!(
        file.metadata().unwrap().len(),
        at,
        "Writer.at is the file's length"
    );
    Snapshot::open(path).unwrap().verify_checksums().unwrap();
    read_directory(&File::open(path).unwrap()).unwrap()
}

fn lies_apart(directory: &Directory, len: u64) {
    let mut from = DATA_START;
    let mut sections: Vec<&Section> = directory.sections.values().collect();
    sections.sort_by_key(|section| (section.offset, section.len));
    for section in sections {
        assert!(section.offset % ALIGN == 0 && section.offset >= from);
        from = section.offset + section.len;
    }
    assert!(from <= len && directory.card_end.is_multiple_of(ALIGN));
}

fn full() -> bool {
    std::env::var("LCB_PROOFS").as_deref() == Ok("full")
}

/// Every file of 4 sections of 6 sizes (3 of 4 in a normal run), the card part ending after
/// each of them, and each file's stock update to sections of other sizes.
#[test]
fn sections_never_overlap() {
    let sizes: &[usize] = if full() {
        &[0, 1, 63, 64, 65, 130]
    } else {
        &[0, 63, 64, 65]
    };
    let count = if full() { 4 } else { 3 };
    let dir = TempDir::new();
    let (old, new) = (dir.join("old"), dir.join("new"));
    let bytes: Vec<u8> = (1..=130).collect();
    for shape in 0..sizes.len().pow(count as u32) * count {
        let size = |k: usize| sizes[shape / count / sizes.len().pow(k as u32) % sizes.len()];
        let card_part = 1 + shape % count;
        let _ = (fs::remove_file(&old), fs::remove_file(&new));
        let before = write(&old, |w| {
            for k in 0..count {
                if k == card_part {
                    w.end_card_part().unwrap();
                }
                w.put(&format!("s{k}"), &bytes[..size(k)]).unwrap();
            }
            if card_part == count {
                w.end_card_part().unwrap();
            }
        });
        lies_apart(&before, fs::metadata(&old).unwrap().len());
        // The builder's last card section is never empty (builder/exhaustive.rs).
        if size(card_part - 1) == 0 {
            continue;
        }
        let mut source = File::open(&old).unwrap();
        let after = write(&new, |w| {
            w.copy_card_part(&mut source, &before).unwrap();
            for k in card_part..count {
                let len = size(count - 1 - k);
                w.put(&format!("s{k}"), &bytes[..len]).unwrap();
            }
        });
        lies_apart(&after, fs::metadata(&new).unwrap().len());
        for k in 0..card_part {
            let name = format!("s{k}");
            assert_eq!(
                after.sections.get(&name),
                before.sections.get(&name),
                "{name}"
            );
        }
    }
}

/// How long a file's header is with every section the builder writes and `number` for each
/// of its numbers, and how many digits those have.
fn header_of(mut number: impl FnMut() -> u64) -> (usize, usize) {
    let mut digits = 0;
    let mut next = |most: u64| {
        let n = (u128::from(number()) % (u128::from(most) + 1)) as u64;
        digits += n.to_string().len();
        n
    };
    let (card, stock) = (CardSections::default(), StockSections::default());
    let names = (card.view().lengths().into_iter()).chain(stock.view().lengths());
    let sections = names
        .map(|(name, _)| name)
        .chain([META_JSON])
        .map(|name| {
            let section = Section {
                offset: next(u64::MAX),
                len: next(u64::MAX),
                // As long as any kind there is.
                kind: "uuid".into(),
                count: next(u64::MAX),
                crc32: next(u32::MAX.into()) as u32,
            };
            (name.to_owned(), section)
        })
        .collect();
    let counts = match serde_json::to_value(Counts::default()).unwrap() {
        serde_json::Value::Object(counts) => counts
            .into_iter()
            .map(|(name, _)| (name, next(u64::MAX).into()))
            .collect::<serde_json::Map<_, _>>(),
        counts => panic!("{counts}"),
    };
    let directory = Directory {
        version: next(u32::MAX.into()) as u32,
        generation: Generation::named(1),
        counts: serde_json::from_value(counts.into()).unwrap(),
        card_end: next(u64::MAX),
        sections,
    };
    let len = HEADER_LEN + serde_json::to_vec(&directory).unwrap().len();
    (len, digits)
}

/// A header is its numbers' digits and a fixed number of other bytes, whatever the numbers
/// are, so it is longest when each number is.
#[test]
fn the_largest_directory_fits_the_header() {
    let (largest, digits) = header_of(|| u64::MAX);
    assert!(largest <= DATA_START as usize, "{largest}");
    let mut seed = 0x9E37_79B9_7F4A_7C15_u64;
    for _ in 0..if full() { 500 } else { 20 } {
        let (len, fewer) = header_of(|| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed >> (seed % 64)
        });
        assert!(fewer <= digits);
        assert_eq!(largest - len, digits - fewer);
    }
}

/// Two spellings that name one folder entry lock one file, and two that don't lock two.
#[test]
fn spellings_of_one_snapshot_share_a_lock() {
    let dir = TempDir::new();
    let (folder, link) = (dir.join("folder"), dir.join("link"));
    fs::create_dir(&folder).unwrap();
    std::os::unix::fs::symlink(&folder, &link).unwrap();
    std::os::unix::fs::symlink(folder.join("snap"), folder.join("alias")).unwrap();
    let mut entries = Vec::new();
    for spelt in [
        "folder",
        "link",
        "folder/.",
        "link/../folder",
        "folder/",
        ".",
    ] {
        for name in ["snap", "alias"] {
            let path = PathBuf::from(format!("{}/{spelt}/{name}", dir.path().display()));
            let parent = fs::metadata(path.parent().unwrap()).unwrap().ino();
            let locked = lock(&path).unwrap().metadata().unwrap().ino();
            entries.push(((parent, name), locked));
        }
    }
    for (a, locked_a) in &entries {
        for (b, locked_b) in &entries {
            assert_eq!(a == b, locked_a == locked_b, "{a:?} {b:?}");
        }
    }
}
