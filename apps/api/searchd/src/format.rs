use std::cmp::Reverse;
use std::collections::BTreeMap;
use std::fmt::{self, Write as _};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Read, Seek, SeekFrom, Write};
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering as AtomicOrdering};

use bytemuck::Pod;
use memmap2::{Mmap, MmapOptions, UncheckedAdvice};
use serde::{Deserialize, Serialize};

use crate::{Error, Result, bail};

pub const MAGIC: &[u8; 8] = b"LCBNAT08";
pub const VERSION: u32 = 8;
pub const LEGACY_MAGIC: &[u8; 8] = b"LCBNAT07";
pub const LEGACY_VERSION: u32 = 7;
pub const DATA_START: u64 = 64 * 1024;
const HEADER_LEN: usize = 16;
pub(crate) const ALIGN: u64 = 64;
const PARALLEL_CRC_MIN: usize = 256 * 1024;

pub trait Elem: Pod {
    const KIND: &'static str;
}

macro_rules! elem {
    ($($ty:ty => $kind:literal),* $(,)?) => {
        $(impl Elem for $ty {
            const KIND: &'static str = $kind;
        })*
    };
}

elem! {
    u8 => "u8", i8 => "i8", u16 => "u16", i16 => "i16", u32 => "u32", i32 => "i32",
    u64 => "u64", i64 => "i64", f32 => "f32", f64 => "f64", [u8; 16] => "uuid",
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Section {
    pub offset: u64,
    pub len: u64,
    pub kind: String,
    pub count: u64,
    pub crc32: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Counts {
    pub printings: u64,
    pub words: u64,
    pub strings: u64,
    pub tuples: u64,
    pub number_tuples: u64,
    pub cards: u64,
    pub illustrations: u64,
    pub names: u64,
    pub tags: u64,
    pub closed_terms: u64,
    pub closed_with_nulls: u64,
    pub shops: u64,
    pub lines: u64,
}

/// A snapshot's name: 32 random bytes as 64 lowercase hex digits. Every write mints a new
/// one, so two snapshots share a generation only when one is a copy of the other. It has
/// no order. Only equality means anything.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(try_from = "String", into = "String")]
pub struct Generation(String);

impl Generation {
    pub fn mint() -> Result<Generation> {
        Self::mint_with(getrandom::fill)
    }

    fn mint_with(
        fill: impl FnOnce(&mut [u8]) -> std::result::Result<(), getrandom::Error>,
    ) -> Result<Generation> {
        let mut bytes = [0u8; 32];
        fill(&mut bytes).map_err(|e| Error(format!("snapshot generation: {e}")))?;
        let mut text = String::with_capacity(64);
        for byte in bytes {
            write!(text, "{byte:02x}").unwrap();
        }
        Ok(Generation(text))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[cfg(test)]
impl Generation {
    pub(crate) fn named(n: u64) -> Generation {
        Generation(format!("{n:064x}"))
    }
}

impl TryFrom<String> for Generation {
    type Error = Error;

    fn try_from(text: String) -> Result<Generation> {
        if text.len() != 64 || !text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
            bail!("{text:?} isn't a snapshot generation");
        }
        Ok(Generation(text))
    }
}

impl From<Generation> for String {
    fn from(generation: Generation) -> String {
        generation.0
    }
}

impl fmt::Display for Generation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Directory {
    pub version: u32,
    pub generation: Generation,
    pub counts: Counts,
    pub card_end: u64,
    pub sections: BTreeMap<String, Section>,
}

fn align(at: u64) -> u64 {
    at.div_ceil(ALIGN) * ALIGN
}

pub struct Writer {
    file: BufWriter<File>,
    at: u64,
    card_end: Option<u64>,
    sections: BTreeMap<String, Section>,
    jobs: usize,
    copied_card_part: bool,
    version: u32,
}

impl Writer {
    fn create_with_jobs(path: &Path, jobs: usize) -> Result<Writer> {
        let file = OpenOptions::new().write(true).create_new(true).open(path)?;
        let mut file = BufWriter::with_capacity(1 << 20, file);
        file.write_all(&[0; DATA_START as usize])?;
        Ok(Writer {
            file,
            at: DATA_START,
            card_end: None,
            sections: BTreeMap::new(),
            jobs: jobs.max(1),
            copied_card_part: false,
            version: VERSION,
        })
    }

    #[cfg(test)]
    pub(crate) fn set_legacy_version(&mut self) {
        self.version = LEGACY_VERSION;
    }

    fn pad(&mut self) -> Result<()> {
        let to = align(self.at);
        self.file
            .write_all(&[0; ALIGN as usize][..(to - self.at) as usize])?;
        self.at = to;
        Ok(())
    }

    pub fn put<T: Elem>(&mut self, name: &str, items: &[T]) -> Result<()> {
        self.put_raw(
            name,
            T::KIND,
            items.len() as u64,
            bytemuck::cast_slice(items),
        )
    }

    pub fn put_raw(&mut self, name: &str, kind: &str, count: u64, bytes: &[u8]) -> Result<()> {
        if self.sections.contains_key(name) {
            bail!("section {name} written twice");
        }
        self.pad()?;
        let crc32 = if self.jobs > 1 && bytes.len() >= PARALLEL_CRC_MIN {
            // Overlap section writing on this thread with parallel CRC32 chunk hashing on
            // up to `jobs - 1` workers, keeping total active threads <= `jobs`.
            let workers = (self.jobs - 1).min(bytes.len() / PARALLEL_CRC_MIN).max(1);
            let chunk_len = bytes.len().div_ceil(workers);
            std::thread::scope(|scope| -> Result<u32> {
                let handles: Vec<_> = bytes
                    .chunks(chunk_len)
                    .map(|chunk| {
                        scope.spawn(move || {
                            let mut hasher = crc32fast::Hasher::new();
                            hasher.update(chunk);
                            hasher
                        })
                    })
                    .collect();
                self.file.write_all(bytes)?;
                let mut combined = crc32fast::Hasher::new();
                for handle in handles {
                    let part = handle
                        .join()
                        .map_err(|_| Error("section checksum worker panicked".into()))?;
                    combined.combine(&part);
                }
                Ok(combined.finalize())
            })?
        } else {
            self.file.write_all(bytes)?;
            crc32fast::hash(bytes)
        };
        let section = Section {
            offset: self.at,
            len: bytes.len() as u64,
            kind: kind.to_owned(),
            count,
            crc32,
        };
        self.sections.insert(name.to_owned(), section);
        self.at += bytes.len() as u64;
        Ok(())
    }

    pub fn end_card_part(&mut self) -> Result<()> {
        self.pad()?;
        self.card_end = Some(self.at);
        Ok(())
    }

    pub fn copy_card_part(&mut self, from: &mut File, directory: &Directory) -> Result<()> {
        if self.at != DATA_START || !self.sections.is_empty() {
            bail!("the card part must be copied first");
        }
        self.file.flush()?;
        from.seek(SeekFrom::Start(DATA_START))?;
        let len = directory.card_end - DATA_START;
        let copied = io::copy(&mut from.take(len), self.file.get_mut())?;
        if copied != len {
            bail!("copied {copied} of the card part's {len} bytes");
        }
        for (name, section) in &directory.sections {
            if section.offset < directory.card_end {
                self.sections.insert(name.clone(), section.clone());
            }
        }
        self.at = directory.card_end;
        self.card_end = Some(directory.card_end);
        self.copied_card_part = true;
        self.version = directory.version;
        Ok(())
    }

    fn finish(self, generation: Generation, counts: Counts) -> Result<(File, Directory)> {
        let Some(card_end) = self.card_end else {
            bail!("the card part was never ended")
        };
        let magic = match self.version {
            VERSION => MAGIC,
            LEGACY_VERSION => LEGACY_MAGIC,
            v => bail!("unsupported snapshot version {v}"),
        };
        let directory = Directory {
            version: self.version,
            generation,
            counts,
            card_end,
            sections: self.sections,
        };
        let json = serde_json::to_vec(&directory)?;
        if HEADER_LEN + json.len() > DATA_START as usize {
            bail!(
                "the directory takes {} bytes, more than the header holds",
                json.len()
            );
        }
        let file = self.file.into_inner().map_err(|e| Error(e.to_string()))?;
        let mut header = Vec::with_capacity(HEADER_LEN + json.len());
        header.extend_from_slice(magic);
        header.extend_from_slice(&(json.len() as u32).to_le_bytes());
        header.extend_from_slice(&crc32fast::hash(&json).to_le_bytes());
        header.extend_from_slice(&json);
        file.write_all_at(&header, 0)?;
        Ok((file, directory))
    }
}

pub fn lock(path: &Path) -> Result<File> {
    let file = File::create(format!("{}.lock", path.display()))?;
    file.lock()?;
    Ok(file)
}

/// Where a snapshot is written before it takes the place of `out`.
fn temporary(out: &Path) -> PathBuf {
    PathBuf::from(format!("{}.tmp.{}", out.display(), std::process::id()))
}

fn default_jobs() -> usize {
    std::thread::available_parallelism().map_or(1, |n| n.get().min(4))
}

/// Verifies every `(name, bytes, expected_crc32)` slice, splitting sections larger than
/// `PARALLEL_CRC_MIN` into parallel chunks combined with `crc32fast::Hasher::combine`.
/// Always reports the first failing section in `entries` order.
fn verify_named_slices(entries: &[(&str, &[u8], u32)], jobs: usize) -> Result<()> {
    let total_bytes: usize = entries.iter().map(|(_, bytes, _)| bytes.len()).sum();
    if jobs <= 1 || entries.is_empty() || total_bytes < PARALLEL_CRC_MIN {
        for &(name, bytes, expected) in entries {
            if crc32fast::hash(bytes) != expected {
                bail!("section {name} fails its checksum");
            }
        }
        return Ok(());
    }

    let mut chunks: Vec<&[u8]> = Vec::with_capacity(entries.len());
    let mut ranges: Vec<(usize, usize)> = Vec::with_capacity(entries.len());
    for &(_, bytes, _) in entries {
        let start = chunks.len();
        if bytes.len() > PARALLEL_CRC_MIN {
            let chunk_len = bytes
                .len()
                .div_ceil(jobs)
                .clamp(PARALLEL_CRC_MIN / 2, 4 * 1024 * 1024);
            chunks.extend(bytes.chunks(chunk_len));
        } else {
            chunks.push(bytes);
        }
        ranges.push((start, chunks.len()));
    }

    let mut order: Vec<usize> = (0..chunks.len()).collect();
    order.sort_unstable_by_key(|&idx| Reverse(chunks[idx].len()));

    let chunk_crcs: Vec<AtomicU32> = (0..chunks.len()).map(|_| AtomicU32::new(0)).collect();
    let next = AtomicUsize::new(0);
    let workers = jobs.min(chunks.len());
    let work = || {
        loop {
            let pos = next.fetch_add(1, AtomicOrdering::Relaxed);
            let Some(&idx) = order.get(pos) else {
                break;
            };
            chunk_crcs[idx].store(crc32fast::hash(chunks[idx]), AtomicOrdering::Relaxed);
        }
    };
    std::thread::scope(|scope| {
        for _ in 1..workers {
            scope.spawn(work);
        }
        work();
    });

    for (&(name, _, expected), &(start, end)) in entries.iter().zip(&ranges) {
        let actual = if start + 1 == end {
            chunk_crcs[start].load(AtomicOrdering::Relaxed)
        } else {
            let mut combined = crc32fast::Hasher::new();
            for idx in start..end {
                let crc = chunk_crcs[idx].load(AtomicOrdering::Relaxed);
                let part = crc32fast::Hasher::new_with_initial_len(crc, chunks[idx].len() as u64);
                combined.combine(&part);
            }
            combined.finalize()
        };
        if actual != expected {
            bail!("section {name} fails its checksum");
        }
    }
    Ok(())
}

pub fn write_atomically(
    out: &Path,
    fill: impl FnOnce(&mut Writer) -> Result<(Generation, Counts)>,
) -> Result<u64> {
    write_atomically_with_jobs(out, default_jobs(), fill)
}

pub fn write_atomically_with_jobs(
    out: &Path,
    jobs: usize,
    fill: impl FnOnce(&mut Writer) -> Result<(Generation, Counts)>,
) -> Result<u64> {
    let tmp = temporary(out);
    let written = (|| {
        let mut writer = Writer::create_with_jobs(&tmp, jobs)?;
        let (generation, counts) = fill(&mut writer)?;
        let copied_card_part = writer.copied_card_part;
        let (file, directory) = writer.finish(generation, counts)?;
        file.sync_all()?;
        if copied_card_part {
            verify_copied_card_part(&tmp, &directory)?;
        }
        Ok(file.metadata()?.len())
    })();
    let bytes = match written {
        Ok(bytes) => bytes,
        Err(error) => {
            let _ = fs::remove_file(&tmp);
            return Err(error);
        }
    };
    fs::rename(&tmp, out)?;
    let parent = out
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    File::open(parent)?.sync_all()?;
    Ok(bytes)
}

/// Reads back the file a writer copied a card part into and checks every card section
/// against the directory. The copied sections keep the checksums of the file they came
/// from, and a daemon that already holds that card part reloads the new file without
/// reading them, so nothing else would notice a byte that changed on the way.
fn verify_copied_card_part(written: &Path, directory: &Directory) -> Result<()> {
    let snapshot = Snapshot::open(written)?;
    if snapshot.directory() != directory {
        bail!("the new snapshot's directory isn't the one written");
    }
    snapshot.verify_card_checksums().map_err(|e| {
        Error(format!(
            "the card part copied into the new snapshot is damaged: {e}"
        ))
    })
}

pub fn parse_directory(head: &[u8]) -> Result<Directory> {
    if head.len() < HEADER_LEN {
        bail!("not an LCBNAT08 or LCBNAT07 snapshot");
    }
    let expected_version = match &head[..8] {
        m if m == MAGIC => VERSION,
        m if m == LEGACY_MAGIC => LEGACY_VERSION,
        _ => bail!("not an LCBNAT08 or LCBNAT07 snapshot"),
    };
    let len = u32::from_le_bytes(head[8..12].try_into().unwrap()) as usize;
    let crc = u32::from_le_bytes(head[12..16].try_into().unwrap());
    let Some(json) = head.get(HEADER_LEN..HEADER_LEN + len) else {
        bail!("the snapshot's directory runs past its header");
    };
    if crc32fast::hash(json) != crc {
        bail!("the snapshot's directory fails its checksum");
    }
    let directory: Directory = serde_json::from_slice(json)?;
    if directory.version != expected_version {
        bail!(
            "snapshot version {} doesn't match header version {expected_version}",
            directory.version
        );
    }
    Ok(directory)
}

pub fn read_directory(file: &File) -> Result<Directory> {
    let mut head = vec![0; DATA_START as usize];
    let mut read = 0;
    while read < head.len() {
        match file.read_at(&mut head[read..], read as u64)? {
            0 => break,
            n => read += n,
        }
    }
    parse_directory(&head[..read])
}

pub fn check_section_bounds(directory: &Directory, len: u64) -> Result<()> {
    for (name, section) in &directory.sections {
        let end = section.offset.checked_add(section.len);
        if section.offset % ALIGN != 0 || end.is_none_or(|end| end > len) {
            bail!("section {name} lies outside the snapshot");
        }
    }
    Ok(())
}

pub fn cast_section<'a, T: Elem>(
    name: &str,
    section: &Section,
    bytes: &'a [u8],
) -> Result<&'a [T]> {
    if section.kind != T::KIND {
        bail!("section {name} holds {}, not {}", section.kind, T::KIND);
    }
    let items: &[T] =
        bytemuck::try_cast_slice(bytes).map_err(|e| Error(format!("section {name}: {e}")))?;
    if items.len() as u64 != section.count {
        bail!(
            "section {name} holds {} items, not {}",
            items.len(),
            section.count
        );
    }
    Ok(items)
}

pub fn tail_raw<'a>(
    directory: &Directory,
    base: u64,
    tail: &'a [u8],
    name: &str,
) -> Result<&'a [u8]> {
    let section = directory
        .sections
        .get(name)
        .ok_or_else(|| Error(format!("no section {name}")))?;
    let start = section
        .offset
        .checked_sub(base)
        .ok_or_else(|| Error(format!("section {name} lies before the stock tail")))?
        as usize;
    let end = start
        .checked_add(section.len as usize)
        .filter(|&end| end <= tail.len())
        .ok_or_else(|| Error(format!("section {name} lies outside the stock tail")))?;
    Ok(&tail[start..end])
}

pub fn tail_section<'a, T: Elem>(
    directory: &Directory,
    base: u64,
    tail: &'a [u8],
    name: &str,
) -> Result<&'a [T]> {
    let section = directory
        .sections
        .get(name)
        .ok_or_else(|| Error(format!("no section {name}")))?;
    cast_section(name, section, tail_raw(directory, base, tail, name)?)
}

pub fn verify_tail_checksums(directory: &Directory, base: u64, tail: &[u8]) -> Result<()> {
    let mut entries = Vec::new();
    for (name, section) in &directory.sections {
        if section.offset >= base {
            entries.push((
                name.as_str(),
                tail_raw(directory, base, tail, name)?,
                section.crc32,
            ));
        }
    }
    verify_named_slices(&entries, default_jobs())
}

pub fn map_tail(file: &File, base: u64, file_len: u64) -> Result<Mmap> {
    let len = usize::try_from(file_len.saturating_sub(base))
        .map_err(|_| Error("snapshot stock tail too large".into()))?;
    if len == 0 {
        bail!("snapshot stock tail is empty");
    }
    // SAFETY: snapshot files are written atomically to a temporary path and renamed into
    // place, never modified in place, so the mapped tail bytes never change.
    let map = unsafe { MmapOptions::new().offset(base).len(len).map(file)? };
    Ok(map)
}

pub struct Snapshot {
    map: Mmap,
    directory: Directory,
}

impl Snapshot {
    pub fn open(path: &Path) -> Result<Snapshot> {
        let file = File::open(path).map_err(|e| Error(format!("{}: {e}", path.display())))?;
        Snapshot::from_file(&file)
    }

    pub fn from_file(file: &File) -> Result<Snapshot> {
        // SAFETY: the map is of the descriptor's file, and nothing writes a snapshot file
        // in place. Builders write a new file and rename it over the old one, so these
        // bytes never change while mapped.
        let map = unsafe { Mmap::map(file)? };
        let directory = parse_directory(&map[..map.len().min(DATA_START as usize)])?;
        check_section_bounds(&directory, map.len() as u64)?;
        Ok(Snapshot { map, directory })
    }

    pub fn directory(&self) -> &Directory {
        &self.directory
    }

    pub fn len(&self) -> u64 {
        self.map.len() as u64
    }

    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }

    fn entry(&self, name: &str) -> Result<&Section> {
        self.directory
            .sections
            .get(name)
            .ok_or_else(|| Error(format!("no section {name}")))
    }

    pub fn raw(&self, name: &str) -> Result<&[u8]> {
        let section = self.entry(name)?;
        Ok(&self.map[section.offset as usize..(section.offset + section.len) as usize])
    }

    pub fn section<T: Elem>(&self, name: &str) -> Result<&[T]> {
        let section = self.entry(name)?;
        cast_section(name, section, self.raw(name)?)
    }

    /// Reads a section added in `VERSION` (LCBNAT08). Legacy `LCBNAT07` snapshots must omit
    /// it and receive an empty slice.
    pub fn section_since_v8<T: Elem>(&self, name: &str) -> Result<&[T]> {
        if self.directory.version == LEGACY_VERSION {
            if self.directory.sections.contains_key(name) {
                bail!("LCBNAT07 snapshot must not hold section {name}");
            }
            return Ok(&[]);
        }
        self.section(name)
    }

    pub fn verify_checksums(&self) -> Result<()> {
        self.verify_sections(|_| true)
    }

    /// Checks the sections of the card part, which a stock update copies unchanged.
    pub fn verify_card_checksums(&self) -> Result<()> {
        let card_end = self.directory.card_end;
        self.verify_sections(|section| section.offset < card_end)
    }

    fn verify_sections(&self, checked: impl Fn(&Section) -> bool) -> Result<()> {
        let entries: Vec<(&str, &[u8], u32)> = self
            .directory
            .sections
            .iter()
            .filter(|(_, section)| checked(section))
            .map(|(name, section)| {
                let bytes =
                    &self.map[section.offset as usize..(section.offset + section.len) as usize];
                (name.as_str(), bytes, section.crc32)
            })
            .collect();
        verify_named_slices(&entries, default_jobs())
    }

    /// A section's bytes, once they match its checksum.
    pub fn verified_raw(&self, name: &str) -> Result<&[u8]> {
        let bytes = self.raw(name)?;
        if crc32fast::hash(bytes) != self.entry(name)?.crc32 {
            bail!("section {name} fails its checksum");
        }
        Ok(bytes)
    }

    /// Drops check-only pages from this mapping's page tables while leaving them in the OS
    /// page cache, so steady-state RSS reflects only pages that searches touch.
    pub fn release_check_pages(&self) {
        // SAFETY: `self.map` is a read-only shared file mapping, so `MADV_DONTNEED` only
        // unmaps page-table entries; subsequent reads fault the unchanged file bytes back.
        let _ = unsafe { self.map.unchecked_advise(UncheckedAdvice::DontNeed) };
    }
}

#[cfg(test)]
mod exhaustive;

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod properties;

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;
    use crate::testing::TempDir;

    fn counts(lines: u64) -> Counts {
        Counts {
            printings: 3,
            words: 1,
            lines,
            ..Counts::default()
        }
    }

    fn write_sample(out: &Path, stock: &[u8]) -> u64 {
        write_atomically(out, |w| {
            w.put("p.price", &[100i64, -1, 2500])?;
            w.put("p.mv1", &[1.5f64, f64::NAN, 0.0])?;
            w.put("p.sid", &[[1u8; 16], [2; 16], [3; 16]])?;
            w.end_card_part()?;
            w.put("stock.finish", stock)?;
            w.put_raw("meta_json", "json", 2, b"{}")?;
            Ok((Generation::named(7), counts(stock.len() as u64)))
        })
        .unwrap()
    }

    #[test]
    fn reads_back_what_it_wrote() {
        let scratch = TempDir::new();
        let out = scratch.join("snap.bin");
        let bytes = write_sample(&out, &[1, 2, 4]);
        let snapshot = Snapshot::open(&out).unwrap();
        assert_eq!(snapshot.len(), bytes);
        assert_eq!(snapshot.directory().generation, Generation::named(7));
        assert_eq!(snapshot.directory().counts, counts(3));
        assert_eq!(snapshot.section::<i64>("p.price").unwrap(), [100, -1, 2500]);
        assert!(snapshot.section::<f64>("p.mv1").unwrap()[1].is_nan());
        assert_eq!(snapshot.section::<[u8; 16]>("p.sid").unwrap()[2], [3; 16]);
        assert_eq!(snapshot.section::<u8>("stock.finish").unwrap(), [1, 2, 4]);
        assert_eq!(snapshot.raw("meta_json").unwrap(), b"{}");
        for section in snapshot.directory().sections.values() {
            assert_eq!(section.offset % ALIGN, 0);
        }
        snapshot.verify_checksums().unwrap();
        assert!(
            snapshot.section::<i32>("p.price").is_err(),
            "a section read as the wrong type"
        );
        assert!(snapshot.section::<u8>("p.missing").is_err());
        assert_eq!(
            fs::read_dir(scratch.path()).unwrap().count(),
            1,
            "the temporary file was left behind"
        );
    }

    #[test]
    fn finds_damaged_bytes() {
        let scratch = TempDir::new();
        let out = scratch.join("snap.bin");
        write_sample(&out, &[1, 2, 4]);
        let offset = Snapshot::open(&out).unwrap().directory().sections["p.price"].offset;
        let file = OpenOptions::new().write(true).open(&out).unwrap();
        file.write_all_at(&[0xff], offset).unwrap();
        let error = Snapshot::open(&out)
            .unwrap()
            .verify_checksums()
            .unwrap_err();
        assert!(error.0.contains("p.price"), "{error}");
        file.write_all_at(b"V", HEADER_LEN as u64 + 2).unwrap();
        assert!(
            Snapshot::open(&out).is_err(),
            "a damaged directory was read"
        );
        file.write_all_at(b"LCBNAT06", 0).unwrap();
        let error = Snapshot::open(&out)
            .err()
            .expect("a version 6 snapshot was read");
        assert_eq!(error.0, "not an LCBNAT08 or LCBNAT07 snapshot");

        // Rewriting a fresh v8 snapshot's magic to LCBNAT07 fails version agreement.
        write_sample(&out, &[1, 2, 4]);
        let file = OpenOptions::new().write(true).open(&out).unwrap();
        file.write_all_at(LEGACY_MAGIC, 0).unwrap();
        let error = Snapshot::open(&out)
            .err()
            .expect("a mismatched LCBNAT07/v8 header was read");
        assert_eq!(error.0, "snapshot version 8 doesn't match header version 7");
    }

    #[test]
    fn reads_back_legacy_lcbnat07_snapshots() {
        let scratch = TempDir::new();
        let out = scratch.join("legacy.bin");
        write_atomically(&out, |w| {
            w.set_legacy_version();
            w.put("p.price", &[100i64, -1, 2500])?;
            w.end_card_part()?;
            w.put("stock.finish", &[1u8, 2, 4])?;
            w.put_raw("meta_json", "json", 2, b"{}")?;
            Ok((Generation::named(7), counts(3)))
        })
        .unwrap();
        let snapshot = Snapshot::open(&out).unwrap();
        assert_eq!(snapshot.directory().version, LEGACY_VERSION);
        assert_eq!(snapshot.section::<i64>("p.price").unwrap(), [100, -1, 2500]);
        assert!(
            snapshot
                .section_since_v8::<u64>("image.code")
                .unwrap()
                .is_empty()
        );
        snapshot.verify_checksums().unwrap();
    }

    fn header(directory: &Value) -> Vec<u8> {
        let json = serde_json::to_vec(directory).unwrap();
        let mut head = MAGIC.to_vec();
        head.extend_from_slice(&(json.len() as u32).to_le_bytes());
        head.extend_from_slice(&crc32fast::hash(&json).to_le_bytes());
        head.extend_from_slice(&json);
        head
    }

    #[test]
    fn reads_a_generation_only_in_its_one_spelling() {
        for text in [
            format!("{:064x}", 0x0123_4567_89ab_cdef_u64),
            "0".repeat(64),
        ] {
            let generation: Generation = serde_json::from_value(json!(text)).unwrap();
            assert_eq!(generation.as_str(), text);
            assert_eq!(serde_json::to_value(&generation).unwrap(), json!(text));
        }
        let good = "ab".repeat(32);
        for bad in [
            json!(5),
            json!(null),
            json!(good.to_uppercase()),
            json!(&good[1..]),
            json!(format!("{good}0")),
            json!(format!("\"{}", &good[1..])),
            json!(format!(" {}", &good[1..])),
            json!(format!("{}\n", &good[1..])),
        ] {
            assert!(
                serde_json::from_value::<Generation>(bad.clone()).is_err(),
                "read {bad} as a generation"
            );
        }
        let directory = |generation: Value| {
            json!({
                "version": VERSION, "generation": generation, "counts": Counts::default(),
                "card_end": DATA_START, "sections": {},
            })
        };
        let read = parse_directory(&header(&directory(json!(good)))).unwrap();
        assert_eq!(read.generation.as_str(), good);
        for bad in [json!(5), json!(good.to_uppercase())] {
            assert!(
                parse_directory(&header(&directory(bad.clone()))).is_err(),
                "read a directory whose generation is {bad}"
            );
        }
    }

    #[test]
    fn mints_a_generation_from_the_bytes_it_is_given() {
        let zeros = Generation::mint_with(|bytes| {
            bytes.fill(0);
            Ok(())
        })
        .unwrap();
        assert_eq!(zeros.as_str(), "0".repeat(64));
    }

    #[test]
    fn keeps_the_old_file_when_writing_fails() {
        let scratch = TempDir::new();
        let out = scratch.join("snap.bin");
        write_sample(&out, &[1]);
        let failed = write_atomically(&out, |w| {
            w.put("p.price", &[1i64])?;
            bail!("the database went away")
        });
        assert!(failed.is_err());
        let unminted = write_atomically(&out, |w| {
            w.put("p.price", &[1i64])?;
            w.end_card_part()?;
            let generation = Generation::mint_with(|bytes| {
                bytes.fill(1);
                Err(getrandom::Error::UNSUPPORTED)
            })?;
            Ok((generation, counts(0)))
        });
        assert!(
            unminted.is_err_and(|e| e.0.starts_with("snapshot generation: ")),
            "a snapshot was written without a random generation"
        );
        let unended = write_atomically(&out, |w| {
            w.put("p.price", &[1i64])?;
            Ok((Generation::named(9), counts(0)))
        });
        assert!(
            unended.is_err(),
            "a snapshot without a card part's end was written"
        );
        assert_eq!(
            Snapshot::open(&out)
                .unwrap()
                .section::<u8>("stock.finish")
                .unwrap(),
            [1]
        );
        assert_eq!(
            fs::read_dir(scratch.path()).unwrap().count(),
            1,
            "the temporary file was left behind"
        );
    }

    #[test]
    fn copies_the_card_part_and_replaces_the_rest() {
        let scratch = TempDir::new();
        let old = scratch.join("snap.bin");
        write_sample(&old, &[1, 2, 4]);
        let before = Snapshot::open(&old).unwrap();
        let directory = before.directory().clone();
        let mut source = File::open(&old).unwrap();
        write_atomically(&old, |w| {
            w.copy_card_part(&mut source, &directory)?;
            w.put("stock.finish", &[4u8, 4, 2, 1])?;
            w.put_raw("meta_json", "json", 9, b"{\"a\":1}  ")?;
            Ok((Generation::named(8), counts(4)))
        })
        .unwrap();
        let after = Snapshot::open(&old).unwrap();
        after.verify_checksums().unwrap();
        assert_eq!(after.directory().generation, Generation::named(8));
        assert_eq!(after.directory().card_end, directory.card_end);
        for name in ["p.price", "p.mv1", "p.sid"] {
            assert_eq!(after.directory().sections[name], directory.sections[name]);
            assert_eq!(after.raw(name).unwrap(), before.raw(name).unwrap());
        }
        assert_eq!(after.section::<u8>("stock.finish").unwrap(), [4, 4, 2, 1]);
        assert_eq!(after.raw("meta_json").unwrap(), b"{\"a\":1}  ");
        assert_eq!(
            before.section::<u8>("stock.finish").unwrap(),
            [1, 2, 4],
            "the mapped file changed"
        );
    }

    #[test]
    fn refuses_a_copied_card_part_that_changed_on_the_way() {
        let scratch = TempDir::new();
        let old = scratch.join("snap.bin");
        write_sample(&old, &[1, 2, 4]);
        let before = fs::read(&old).unwrap();
        let directory = Snapshot::open(&old).unwrap().directory().clone();
        let mut source = File::open(&old).unwrap();
        let failed = write_atomically(&old, |w| {
            w.copy_card_part(&mut source, &directory)?;
            let unfinished = OpenOptions::new().write(true).open(temporary(&old))?;
            unfinished.write_all_at(&[0xff], directory.sections["p.mv1"].offset)?;
            w.put("stock.finish", &[4u8, 4, 2, 1])?;
            w.put_raw("meta_json", "json", 2, b"{}")?;
            Ok((Generation::named(8), counts(4)))
        });
        assert_eq!(
            failed.unwrap_err().0,
            "the card part copied into the new snapshot is damaged: section p.mv1 fails its checksum"
        );
        assert_eq!(fs::read(&old).unwrap(), before, "the old snapshot changed");
        Snapshot::open(&old).unwrap().verify_checksums().unwrap();
        assert_eq!(
            fs::read_dir(scratch.path()).unwrap().count(),
            1,
            "the temporary file was left behind"
        );
    }

    #[test]
    fn parallel_crc32_matches_serial_bytes() {
        let scratch = TempDir::new();
        let serial = scratch.join("serial.bin");
        let parallel = scratch.join("parallel.bin");
        let large: Vec<u8> = (0..1_200_000u32)
            .map(|i| (i.wrapping_mul(31) ^ (i >> 7)) as u8)
            .collect();
        let write = |path: &Path, jobs: usize| {
            write_atomically_with_jobs(path, jobs, |w| {
                w.put("p.large", &large)?;
                w.put("p.small", &[1u32, 2, 3])?;
                w.end_card_part()?;
                w.put_raw("meta_json", "json", 2, b"{}")?;
                Ok((Generation::named(11), counts(0)))
            })
            .unwrap()
        };
        assert_eq!(write(&serial, 1), write(&parallel, 4));
        assert_eq!(fs::read(&serial).unwrap(), fs::read(&parallel).unwrap());
        Snapshot::open(&parallel)
            .unwrap()
            .verify_checksums()
            .unwrap();
    }

    #[test]
    fn check_section_bounds_rejects_truncated_length() {
        let scratch = TempDir::new();
        let out = scratch.join("snap.bin");
        let bytes = write_sample(&out, &[1, 2, 4]);
        let file = File::open(&out).unwrap();
        let dir = read_directory(&file).unwrap();
        check_section_bounds(&dir, bytes).unwrap();
        let err = check_section_bounds(&dir, bytes - 1).unwrap_err();
        assert!(err.0.contains("lies outside the snapshot"), "{err}");
    }

    #[test]
    fn parallel_verify_sections_combines_chunks_and_reports_first_error_deterministically() {
        let a: Vec<u8> = (0..600_000u32)
            .map(|i| (i.wrapping_mul(17) ^ (i >> 5)) as u8)
            .collect();
        let b: Vec<u8> = (0..350_000u32)
            .map(|i| (i.wrapping_mul(29) ^ (i >> 3)) as u8)
            .collect();
        let c = b"tiny section".as_slice();
        let crc_a = crc32fast::hash(&a);
        let crc_b = crc32fast::hash(&b);
        let crc_c = crc32fast::hash(c);

        let entries = [
            ("a.first", a.as_slice(), crc_a),
            ("b.second", b.as_slice(), crc_b),
            ("c.small", c, crc_c),
        ];
        verify_named_slices(&entries, 1).unwrap();
        verify_named_slices(&entries, 4).unwrap();

        // Damage a byte in the middle of b and at the end of a; must deterministically report a.first.
        let mut bad_a = a.clone();
        *bad_a.last_mut().unwrap() ^= 0x01;
        let mut bad_b = b.clone();
        bad_b[200_000] ^= 0x80;
        let bad_both = [
            ("a.first", bad_a.as_slice(), crc_a),
            ("b.second", bad_b.as_slice(), crc_b),
            ("c.small", c, crc_c),
        ];
        for jobs in [1, 4] {
            let err = verify_named_slices(&bad_both, jobs).unwrap_err();
            assert_eq!(err.0, "section a.first fails its checksum");
        }

        // Damage only b at a chunk boundary; must report b.second.
        let bad_b_only = [
            ("a.first", a.as_slice(), crc_a),
            ("b.second", bad_b.as_slice(), crc_b),
            ("c.small", c, crc_c),
        ];
        for jobs in [1, 4] {
            let err = verify_named_slices(&bad_b_only, jobs).unwrap_err();
            assert_eq!(err.0, "section b.second fails its checksum");
        }
    }
}
