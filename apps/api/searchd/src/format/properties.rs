//! No two snapshots share a name unless one is a copy of the other (LCB-302). The site keeps
//! the tables it read from a snapshot by that name, whatever path the file was at.

use std::collections::HashSet;
use std::thread;

use proptest::collection::vec;
use proptest::prelude::*;
use proptest::sample::Index;

use super::*;
use crate::property_helpers::runs;
use crate::testing::TempDir;

const PATHS: usize = 3;

/// Something that happens to the snapshot files, each known by its number.
#[derive(Clone, Debug)]
enum Step {
    Write(usize),
    Delete(usize),
    /// Cuts the file short.
    Damage(usize, Index),
    Copy(usize, usize),
    Move(usize, usize),
}

fn step() -> impl Strategy<Value = Step> {
    let path = || 0..PATHS;
    prop_oneof![
        6 => path().prop_map(Step::Write),
        1 => path().prop_map(Step::Delete),
        1 => (path(), any::<Index>()).prop_map(|(path, at)| Step::Damage(path, at)),
        1 => (path(), path()).prop_map(|(from, to)| Step::Copy(from, to)),
        1 => (path(), path()).prop_map(|(from, to)| Step::Move(from, to)),
    ]
}

/// Writes a snapshot as a build and a stock update do, and gives its name.
fn write(path: &Path) -> String {
    let generation = Generation::mint().unwrap();
    write_atomically(path, |writer| {
        writer.put("p.price", &[100i64])?;
        writer.end_card_part()?;
        writer.put("stock.finish", &[1u8])?;
        Ok((generation.clone(), Counts::default()))
    })
    .unwrap();
    generation.to_string()
}

fn name_at(path: &Path) -> Option<String> {
    let snapshot = Snapshot::open(path).ok()?;
    Some(snapshot.directory().generation.to_string())
}

fn is_name(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| b"0123456789abcdef".contains(&b))
}

proptest! {
    #![proptest_config(runs(40))]

    #[test]
    fn every_write_gives_a_new_name_at_any_path_and_only_a_copy_keeps_one(
        steps in vec(step(), 2..50),
    ) {
        let dir = TempDir::new();
        let paths: Vec<PathBuf> = (0..PATHS).map(|n| dir.join(format!("{n}.bin"))).collect();
        let mut named: [Option<String>; PATHS] = Default::default();
        let mut given = HashSet::new();
        for step in steps {
            match step {
                Step::Write(path) => {
                    let name = write(&paths[path]);
                    prop_assert!(is_name(&name), "{}", name);
                    prop_assert!(given.insert(name.clone()), "{} was given twice", name);
                    named[path] = Some(name);
                }
                Step::Delete(path) => {
                    let _ = fs::remove_file(&paths[path]);
                    named[path] = None;
                }
                Step::Damage(path, at) => {
                    if let Ok(file) = OpenOptions::new().write(true).open(&paths[path]) {
                        let len = file.metadata().unwrap().len().max(1);
                        file.set_len(at.index(len as usize) as u64).unwrap();
                    }
                    named[path] = None;
                }
                Step::Copy(from, to) if from != to => {
                    if fs::copy(&paths[from], &paths[to]).is_ok() {
                        named[to] = named[from].clone();
                    }
                }
                Step::Move(from, to) if from != to => {
                    if fs::rename(&paths[from], &paths[to]).is_ok() {
                        named[to] = named[from].take();
                    }
                }
                Step::Copy(..) | Step::Move(..) => {}
            }
            for (path, name) in paths.iter().zip(&named) {
                prop_assert_eq!(&name_at(path), name);
            }
        }
    }
}

proptest! {
    #![proptest_config(runs(10))]

    // Names taken from a clock, a counter or the process differ too, until another process,
    // a clock set back or a lost file repeats one. Those leave some digits always the same.
    #[test]
    fn names_minted_at_once_differ_and_every_digit_of_a_name_is_drawn_at_random(
        minters in 1..8usize,
        each in 40..200usize,
    ) {
        let names: Vec<String> = thread::scope(|scope| {
            let mint = || -> Vec<String> {
                (0..each)
                    .map(|_| Generation::mint().unwrap().to_string())
                    .collect()
            };
            let minting: Vec<_> = (0..minters).map(|_| scope.spawn(mint)).collect();
            minting.into_iter().flat_map(|m| m.join().unwrap()).collect()
        });
        for name in &names {
            prop_assert!(is_name(name), "{}", name);
        }
        let different: HashSet<&String> = names.iter().collect();
        prop_assert_eq!(different.len(), names.len(), "a name was minted twice");
        for digit in 0..64 {
            let seen: HashSet<u8> = names.iter().map(|name| name.as_bytes()[digit]).collect();
            prop_assert!(
                seen.len() > 1,
                "digit {} was {} in all {} names",
                digit,
                seen.into_iter().next().unwrap() as char,
                names.len()
            );
        }
    }
}
