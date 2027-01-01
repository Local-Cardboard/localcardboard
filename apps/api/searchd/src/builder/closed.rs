//! Native Rust computation of printing ranks, card counts, and closed-term bitsets
//! during snapshot assembly, matching the SQL definitions in `apps/api/src/db/search/`
//! bit-for-bit without running 18+ extra full-table scans or disk-spilling sorts in Postgres.

use std::cmp::Ordering;
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};
use std::sync::{LazyLock, Mutex};

use postgres::Row;

use super::printings::Sets;
use super::queue::{DigitalPrinting, Ranks};
use super::set_bit;
use crate::ci_find::CiFinder;
use crate::db::{self, Uuid};
use crate::layout::{CardSections, STR_LOWERS_TO_ASCII, TRI_TRUE};
use crate::loaded::pool_find;
use crate::plan::Plan;
use crate::query::get;
use crate::regex_engine::{Engine, lower, translate};
use crate::{Error, Result, bail};

pub const FLAG_GAME_CHANGER: u32 = 1 << 0;
pub const FLAG_RESERVED: u32 = 1 << 1;
pub const FLAG_BOOSTER: u32 = 1 << 2;
pub const FLAG_STORY_SPOTLIGHT: u32 = 1 << 3;
pub const FLAG_REPRINT: u32 = 1 << 4;
pub const FLAG_FULL_ART: u32 = 1 << 5;
pub const FLAG_HIGHRES_IMAGE: u32 = 1 << 6;
pub const FLAG_TEXTLESS: u32 = 1 << 7;
pub const FLAG_OVERSIZED: u32 = 1 << 8;
pub const FLAG_VARIATION: u32 = 1 << 9;
pub const FLAG_NON_STANDARD_BACK: u32 = 1 << 10;
pub const FLAG_SCRYFALL_PREVIEW: u32 = 1 << 11;
pub const FLAG_FINISH_FOIL: u32 = 1 << 12;
pub const FLAG_FINISH_NONFOIL: u32 = 1 << 13;
pub const FLAG_FINISH_ETCHED: u32 = 1 << 14;
pub const FLAG_HAS_NEW_FLAVOR: u32 = 1 << 15;

const MELD_NONE: u8 = 0;
const MELD_PART: u8 = 1;
const MELD_RESULT: u8 = 2;

const FORMATS: [&str; 23] = [
    "standard",
    "future",
    "historic",
    "timeless",
    "gladiator",
    "pioneer",
    "modern",
    "legacy",
    "pauper",
    "vintage",
    "penny",
    "commander",
    "oathbreaker",
    "standardbrawl",
    "brawl",
    "competitivebrawl",
    "alchemy",
    "paupercommander",
    "duel",
    "oldschool",
    "premodern",
    "predh",
    "tlr",
];

const LAYOUTS: [&str; 26] = [
    "normal",
    "split",
    "flip",
    "transform",
    "modal_dfc",
    "meld",
    "leveler",
    "class",
    "case",
    "saga",
    "adventure",
    "prepare",
    "mutate",
    "prototype",
    "battle",
    "planar",
    "scheme",
    "vanguard",
    "token",
    "double_faced_token",
    "emblem",
    "augment",
    "host",
    "art_series",
    "reversible_card",
    "front_card",
];

const FRAME_EFFECTS: [&str; 24] = [
    "legendary",
    "inverted",
    "extendedart",
    "showcase",
    "enchantment",
    "etched",
    "sunmoondfc",
    "devoid",
    "tombstone",
    "snow",
    "lesson",
    "colorshifted",
    "compasslanddfc",
    "companion",
    "fandfc",
    "miracle",
    "mooneldrazidfc",
    "spree",
    "convertdfc",
    "originpwdfc",
    "draft",
    "shatteredglass",
    "upsidedowndfc",
    "waxingandwaningmoondfc",
];

const PRESENT_FIELDS: [&str; 18] = [
    "color_indicator",
    "watermark",
    "multiverse_ids",
    "arena_id",
    "mtgo_id",
    "tcgplayer_id",
    "cardmarket_id",
    "resource_id",
    "illustration_id",
    "artist",
    "flavor_text",
    "flavor_name",
    "printed_name",
    "printed_text",
    "all_parts",
    "card_back_id",
    "attraction_lights",
    "security_stamp",
];

#[derive(Default)]
struct SmallInterner {
    names: Vec<String>,
    by_name: HashMap<String, u16>,
}

impl SmallInterner {
    fn intern(&mut self, value: &str) -> u16 {
        if let Some(&id) = self.by_name.get(value) {
            return id;
        }
        let id = self.names.len() as u16;
        self.names.push(value.to_owned());
        self.by_name.insert(value.to_owned(), id);
        id
    }

    fn get(&self, value: &str) -> Option<u16> {
        self.by_name.get(value).copied()
    }
}

/// Per-printing data that only the closed terms and print counts read. Each
/// `read_printing_chunk` fills its own in chunk order, `merge_printings` puts them in
/// snapshot order, and `assemble` drops the result.
#[derive(Default)]
pub struct ExtraPrintingData {
    pub present: bool,
    pub flags: Vec<u32>,
    frames: SmallInterner,
    frame: Vec<u16>,
    stamps: SmallInterner,
    security_stamp: Vec<u16>,
    meld_role: Vec<u8>,
    face_layouts: Vec<u32>,
    frame_effects: Vec<u32>,
    promos: SmallInterner,
    promo_off: Vec<u32>,
    promo_items: Vec<u16>,
    has_ff_promo: Vec<u64>,
    present_fields: Vec<u32>,
    legalities_legal: Vec<u32>,
    legalities_banned: Vec<u32>,
    legalities_restricted: Vec<u32>,
    vintage_not_legal: Vec<u64>,
}

impl ExtraPrintingData {
    pub fn with_capacity(n: usize) -> Self {
        let words = n.div_ceil(64);
        let mut out = Self {
            present: true,
            flags: Vec::with_capacity(n),
            frame: Vec::with_capacity(n),
            security_stamp: Vec::with_capacity(n),
            meld_role: Vec::with_capacity(n),
            face_layouts: Vec::with_capacity(n),
            frame_effects: Vec::with_capacity(n),
            promo_off: Vec::with_capacity(n + 1),
            promo_items: Vec::new(),
            has_ff_promo: vec![0; words],
            present_fields: Vec::with_capacity(n),
            legalities_legal: Vec::with_capacity(n),
            legalities_banned: Vec::with_capacity(n),
            legalities_restricted: Vec::with_capacity(n),
            vintage_not_legal: vec![0; words],
            ..Self::default()
        };
        out.promo_off.push(0);
        out
    }

    #[allow(clippy::too_many_arguments)]
    pub fn push_row(
        &mut self,
        i: usize,
        row: &Row,
        col_frame: usize,
        col_stamp: usize,
        col_meld: usize,
        col_face_layouts: usize,
        col_frame_effects: usize,
        col_promo_types: usize,
        col_present_fields: usize,
        col_legalities: usize,
        col_flags: usize,
    ) -> Result<()> {
        self.flags.push(db::get::<i32>(row, col_flags)? as u32);
        let frame = db::get::<Option<&str>>(row, col_frame)?.unwrap_or("");
        self.frame.push(self.frames.intern(frame));
        let stamp = db::get::<Option<&str>>(row, col_stamp)?;
        self.security_stamp
            .push(stamp.map_or(u16::MAX, |s| self.stamps.intern(s)));
        let meld = match db::get::<Option<&str>>(row, col_meld)? {
            Some("meld_part") => MELD_PART,
            Some("meld_result") => MELD_RESULT,
            _ => MELD_NONE,
        };
        self.meld_role.push(meld);

        let mut fl_mask = 0u32;
        if let Some(json) = db::get::<Option<&str>>(row, col_face_layouts)? {
            for_each_json_str(json, |item| {
                if let Some(bit) = layout_bit(item) {
                    fl_mask |= bit;
                }
            });
        }
        self.face_layouts.push(fl_mask);

        let mut fe_mask = 0u32;
        if let Some(json) = db::get::<Option<&str>>(row, col_frame_effects)? {
            for_each_json_str(json, |item| {
                if let Some(bit) = frame_effect_bit(item) {
                    fe_mask |= bit;
                }
            });
        }
        self.frame_effects.push(fe_mask);

        if let Some(json) = db::get::<Option<&str>>(row, col_promo_types)? {
            for_each_json_str(json, |item| {
                let id = self.promos.intern(item);
                self.promo_items.push(id);
                if is_ff_promo(item) {
                    grow_and_set(&mut self.has_ff_promo, i);
                }
            });
        }
        self.promo_off.push(self.promo_items.len() as u32);

        let mut pf_mask = 0u32;
        if let Some(fields) = db::get::<Option<Vec<Option<&str>>>>(row, col_present_fields)? {
            for field in fields.into_iter().flatten() {
                if let Some(bit) = present_field_bit(field) {
                    pf_mask |= bit;
                }
            }
        }
        self.present_fields.push(pf_mask);

        let (mut legal, mut banned, mut restricted) = (0u32, 0u32, 0u32);
        if let Some(json) = db::get::<Option<&str>>(row, col_legalities)? {
            for_each_json_kv(json, |k, v| {
                if let Some(bit) = format_bit(k) {
                    match v {
                        "legal" => legal |= bit,
                        "restricted" => {
                            legal |= bit;
                            restricted |= bit;
                        }
                        "banned" => banned |= bit,
                        "not_legal" if k == "vintage" => {
                            grow_and_set(&mut self.vintage_not_legal, i);
                        }
                        _ => {}
                    }
                }
            });
        }
        self.legalities_legal.push(legal);
        self.legalities_banned.push(banned);
        self.legalities_restricted.push(restricted);
        Ok(())
    }

    /// Maps a chunk's frame, stamp and promo IDs to this merged data's own.
    pub fn maps_from(&mut self, chunk: &ExtraPrintingData) -> ExtraMaps {
        let map = |into: &mut SmallInterner, from: &SmallInterner| -> Vec<u16> {
            from.names.iter().map(|name| into.intern(name)).collect()
        };
        ExtraMaps {
            frames: map(&mut self.frames, &chunk.frames),
            stamps: map(&mut self.stamps, &chunk.stamps),
            promos: map(&mut self.promos, &chunk.promos),
        }
    }

    /// Appends row `ri` of `chunk` as printing `i`. `merge_printings` calls it in snapshot
    /// order, so `i` is always the number of rows already here.
    pub fn push_from(&mut self, chunk: &ExtraPrintingData, maps: &ExtraMaps, ri: usize, i: usize) {
        debug_assert_eq!(self.flags.len(), i);
        self.flags.push(chunk.flags[ri]);
        self.frame.push(maps.frames[chunk.frame[ri] as usize]);
        let stamp = chunk.security_stamp[ri];
        self.security_stamp.push(if stamp == u16::MAX {
            u16::MAX
        } else {
            maps.stamps[stamp as usize]
        });
        self.meld_role.push(chunk.meld_role[ri]);
        self.face_layouts.push(chunk.face_layouts[ri]);
        self.frame_effects.push(chunk.frame_effects[ri]);
        self.present_fields.push(chunk.present_fields[ri]);
        self.legalities_legal.push(chunk.legalities_legal[ri]);
        self.legalities_banned.push(chunk.legalities_banned[ri]);
        self.legalities_restricted
            .push(chunk.legalities_restricted[ri]);
        let from = chunk.promo_off[ri] as usize;
        let to = chunk.promo_off[ri + 1] as usize;
        self.promo_items.extend(
            chunk.promo_items[from..to]
                .iter()
                .map(|&id| maps.promos[id as usize]),
        );
        self.promo_off.push(self.promo_items.len() as u32);
        if bit_or_unset(&chunk.has_ff_promo, ri) {
            grow_and_set(&mut self.has_ff_promo, i);
        }
        if bit_or_unset(&chunk.vintage_not_legal, ri) {
            grow_and_set(&mut self.vintage_not_legal, i);
        }
    }
}

/// How one chunk's small string IDs map into the merged `ExtraPrintingData`.
pub struct ExtraMaps {
    frames: Vec<u16>,
    stamps: Vec<u16>,
    promos: Vec<u16>,
}

fn grow_and_set(bits: &mut Vec<u64>, i: usize) {
    if bits.len() <= i / 64 {
        bits.resize(i / 64 + 1, 0);
    }
    set_bit(bits, i);
}

fn bit_or_unset(bits: &[u64], i: usize) -> bool {
    bits.get(i / 64)
        .is_some_and(|word| word >> (i % 64) & 1 == 1)
}

fn format_bit(name: &str) -> Option<u32> {
    FORMATS
        .iter()
        .position(|&f| f == name)
        .map(|idx| 1u32 << idx)
}

fn layout_bit(name: &str) -> Option<u32> {
    LAYOUTS
        .iter()
        .position(|&l| l == name)
        .map(|idx| 1u32 << idx)
}

fn frame_effect_bit(name: &str) -> Option<u32> {
    FRAME_EFFECTS
        .iter()
        .position(|&e| e == name)
        .map(|idx| 1u32 << idx)
}

fn present_field_bit(name: &str) -> Option<u32> {
    PRESENT_FIELDS
        .iter()
        .position(|&f| f == name)
        .map(|idx| 1u32 << idx)
}

fn is_ff_promo(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("ff") else {
        return false;
    };
    !rest.is_empty() && rest.bytes().all(|b| matches!(b, b'i' | b'v' | b'x'))
}

fn for_each_json_str(json: &str, mut f: impl FnMut(&str)) {
    let bytes = json.as_bytes();
    if bytes.len() <= 2 {
        return;
    }
    if memchr::memchr(b'\\', bytes).is_some() {
        if let Ok(items) = serde_json::from_str::<Vec<String>>(json) {
            for item in items {
                f(&item);
            }
        }
        return;
    }
    let mut pos = 0;
    while let Some(start) = memchr::memchr(b'"', &bytes[pos..]) {
        let from = pos + start + 1;
        let Some(end) = memchr::memchr(b'"', &bytes[from..]) else {
            break;
        };
        f(&json[from..from + end]);
        pos = from + end + 1;
    }
}

fn for_each_json_kv(json: &str, mut f: impl FnMut(&str, &str)) {
    let bytes = json.as_bytes();
    if bytes.len() <= 2 {
        return;
    }
    if memchr::memchr(b'\\', bytes).is_some() {
        if let Ok(map) = serde_json::from_str::<HashMap<String, String>>(json) {
            for (k, v) in map {
                f(&k, &v);
            }
        }
        return;
    }
    let mut pos = 0;
    while let Some(k_start) = memchr::memchr(b'"', &bytes[pos..]) {
        let kf = pos + k_start + 1;
        let Some(k_end) = memchr::memchr(b'"', &bytes[kf..]) else {
            break;
        };
        let key = &json[kf..kf + k_end];
        let after_k = kf + k_end + 1;
        let Some(colon) = memchr::memchr(b':', &bytes[after_k..]) else {
            break;
        };
        let mut vp = after_k + colon + 1;
        while vp < bytes.len() && bytes[vp].is_ascii_whitespace() {
            vp += 1;
        }
        if bytes.get(vp) == Some(&b'"') {
            let vf = vp + 1;
            let Some(v_end) = memchr::memchr(b'"', &bytes[vf..]) else {
                break;
            };
            f(key, &json[vf..vf + v_end]);
            pos = vf + v_end + 1;
        } else {
            let Some(comma) = memchr::memchr(b',', &bytes[vp..]) else {
                break;
            };
            pos = vp + comma + 1;
        }
    }
}

/// Computes `name_rank`, `setnum_rank`, and `artist_rank` in Rust with zero Postgres
/// temp disk spills, matching `closed-sql.ts`'s `printingRanks` `dense_rank()` orders.
/// Must be called after string IDs are remapped into UTF-8 byte (`COLLATE "C"`) order.
/// Also returns the sorted, deduplicated non-null collector-number string IDs so `assemble`
/// doesn't have to scan and sort `p_collector_number` a second time.
pub fn compute_ranks(
    c: &CardSections,
    str_bytes: &[u8],
    str_off: &[u32],
    jobs: usize,
) -> (Ranks, Vec<u32>) {
    let n = c.p_sid.len();
    let opt_str = |id: i32| if id < 0 { u32::MAX } else { id as u32 };
    let text = |id: i32| -> &str {
        if id < 0 {
            ""
        } else {
            let id = id as usize;
            std::str::from_utf8(&str_bytes[str_off[id] as usize..str_off[id + 1] as usize])
                .unwrap_or_default()
        }
    };

    // 1. name_rank: dense_rank() OVER (ORDER BY folded_name COLLATE "C", name COLLATE "C")
    let compute_name = || {
        let mut keyed: Vec<(u64, u32)> = (0..n)
            .map(|i| {
                let key =
                    ((opt_str(c.p_folded_name[i]) as u64) << 32) | opt_str(c.p_name[i]) as u64;
                (key, i as u32)
            })
            .collect();
        keyed.sort_unstable_by_key(|&(k, _)| k);
        let mut name = vec![0u32; n];
        let mut rank = 0u32;
        let mut prev_name: Option<u64> = None;
        for (key, i) in keyed {
            if prev_name != Some(key) {
                rank += 1;
                prev_name = Some(key);
            }
            name[i as usize] = rank;
        }
        name
    };

    // 2. artist_rank: CASE WHEN folded_artist IS NOT NULL THEN dense_rank() OVER (ORDER BY folded_artist COLLATE "C") END
    let compute_artist = || {
        let mut keyed: Vec<(i32, u32)> = (0..n)
            .filter_map(|i| {
                let key = c.p_folded_artist[i];
                (key >= 0).then_some((key, i as u32))
            })
            .collect();
        keyed.sort_unstable_by_key(|&(k, _)| k);
        let mut artist = vec![-1i32; n];
        let mut arank = 0i32;
        let mut prev_artist: Option<i32> = None;
        for (key, i) in keyed {
            if prev_artist != Some(key) {
                arank += 1;
                prev_artist = Some(key);
            }
            artist[i as usize] = arank;
        }
        artist
    };

    // 3. setnum_rank: dense_rank() OVER (ORDER BY set_code COLLATE "C", collector_digits, collector_plain COLLATE "C", collector_number COLLATE "C")
    // Precompute and totally order the unique collector_number string IDs once so the full
    // printing sort compares flat packed u64 keys instead of dereferencing strings per swap.
    let compute_setnum = || {
        let mut cn_ids: Vec<u32> = c
            .p_collector_number
            .iter()
            .filter(|&&id| id >= 0)
            .map(|&id| id as u32)
            .collect();
        cn_ids.sort_unstable();
        cn_ids.dedup();
        struct CnKey {
            digits: Option<String>,
            plain: String,
        }
        let cn_keys: Vec<CnKey> = cn_ids
            .iter()
            .map(|&id| {
                let s = text(id as i32);
                let raw_digits: String = s.chars().filter(char::is_ascii_digit).collect();
                let digits = if raw_digits.is_empty() {
                    None
                } else {
                    Some(raw_digits.trim_start_matches('0').to_owned())
                };
                let plain: String = s
                    .chars()
                    .map(|ch| {
                        if ch.is_ascii_alphanumeric() || ch == '-' {
                            ch
                        } else {
                            ' '
                        }
                    })
                    .collect();
                CnKey { digits, plain }
            })
            .collect();
        let mut cn_order: Vec<u32> = (0..cn_ids.len() as u32).collect();
        cn_order.sort_unstable_by(|&a, &b| {
            let (ka, kb) = (&cn_keys[a as usize], &cn_keys[b as usize]);
            cmp_opt_digits(ka.digits.as_deref(), kb.digits.as_deref())
                .then_with(|| ka.plain.as_bytes().cmp(kb.plain.as_bytes()))
                .then_with(|| cn_ids[a as usize].cmp(&cn_ids[b as usize]))
        });
        let mut cn_rank_by_pos = vec![0u32; cn_ids.len()];
        for (rank, &pos) in cn_order.iter().enumerate() {
            cn_rank_by_pos[pos as usize] = rank as u32;
        }

        let mut keyed: Vec<(u64, u32)> = (0..n)
            .map(|i| {
                let cn_id = c.p_collector_number[i];
                let cn_rank = if cn_id < 0 {
                    u32::MAX
                } else {
                    let pos = cn_ids.binary_search(&(cn_id as u32)).unwrap();
                    cn_rank_by_pos[pos]
                };
                let key = ((opt_str(c.p_set_code[i]) as u64) << 32) | cn_rank as u64;
                (key, i as u32)
            })
            .collect();
        keyed.sort_unstable_by_key(|&(k, _)| k);
        let mut setnum = vec![0u32; n];
        let mut srank = 0u32;
        let mut prev_key: Option<u64> = None;
        for (key, i) in keyed {
            if prev_key != Some(key) {
                srank += 1;
                prev_key = Some(key);
            }
            setnum[i as usize] = srank;
        }
        (setnum, cn_ids)
    };

    let (name, artist, (setnum, cn_ids)) = if jobs <= 1 || n < 1024 {
        (compute_name(), compute_artist(), compute_setnum())
    } else if jobs == 2 {
        std::thread::scope(|scope| {
            let name_artist = scope.spawn(|| (compute_name(), compute_artist()));
            let setnum = compute_setnum();
            let (name, artist) = name_artist.join().unwrap();
            (name, artist, setnum)
        })
    } else {
        std::thread::scope(|scope| {
            let name = scope.spawn(compute_name);
            let artist = scope.spawn(compute_artist);
            let setnum = compute_setnum();
            (name.join().unwrap(), artist.join().unwrap(), setnum)
        })
    };

    (
        Ranks {
            name,
            setnum,
            artist,
        },
        cn_ids,
    )
}

/// Computes `card_illustrations` from already-loaded `printings`, matching `illustrationCounts`.
pub fn compute_illustration_counts(c: &CardSections, card_illustrations: &mut [i32]) {
    let n = c.p_sid.len();
    let mut pairs: Vec<(u32, u32)> = Vec::with_capacity(n);
    for i in 0..n {
        if !get(&c.bits_shown, i) {
            continue;
        }
        let start = c.p_illus_off[i] as usize;
        let end = c.p_illus_off[i + 1] as usize;
        if start < end {
            pairs.push((c.p_card[i], c.p_illus_items[start]));
        }
    }
    pairs.sort_unstable();
    pairs.dedup();
    for (card, _) in pairs {
        card_illustrations[card as usize] += 1;
    }
}

/// Each card's counts, one slot per card, all zero going in.
pub struct PrintCounts<'a> {
    pub prints: &'a mut [i32],
    pub paper_prints: &'a mut [i32],
    pub sets: &'a mut [i32],
    pub paper_sets: &'a mut [i32],
}

/// Computes `card_prints`, `card_paper_prints`, `card_sets`, `card_paper_sets` from
/// already-loaded `printings` + the small `digital_printing` table.
#[allow(clippy::too_many_arguments)]
pub fn compute_print_counts(
    c: &CardSections,
    counts: &mut PrintCounts<'_>,
    str_bytes: &[u8],
    str_off: &[u32],
    sets: &Sets,
    card_index: &HashMap<Uuid, u32>,
    extra: &ExtraPrintingData,
    digital: &[DigitalPrinting],
) {
    let n = c.p_sid.len();
    let mut set_pairs: Vec<(u32, u32, bool)> = Vec::with_capacity(n + digital.len());

    for i in 0..n {
        if !get(&c.bits_shown, i) || extra.flags[i] & FLAG_VARIATION != 0 {
            continue;
        }
        let card = c.p_card[i];
        counts.prints[card as usize] += 1;
        counts.paper_prints[card as usize] += 1;
        let code = c.p_set_code[i];
        if code >= 0 {
            set_pairs.push((card, code as u32, true));
        }
    }

    if !digital.is_empty() {
        let set_by_id: HashMap<Uuid, usize> =
            sets.id.iter().enumerate().map(|(i, &id)| (id, i)).collect();
        let mut held_by_code: HashMap<&str, usize> = HashMap::new();
        for (i, code) in sets.code.iter().enumerate() {
            if sets.held_alone[i] {
                held_by_code.insert(code.as_str(), i);
            }
        }
        let base_extra_id = (str_off.len() - 1) as u32;
        let mut extra_codes: HashMap<&str, u32> = HashMap::new();
        for dp in digital {
            let Some(&card) = card_index.get(&dp.card) else {
                continue;
            };
            let paper = match dp.set_id {
                Some(id) => set_by_id.get(&id).is_some_and(|&s| sets.current[s]),
                None => held_by_code
                    .get(dp.set_code.as_str())
                    .is_some_and(|&s| sets.current[s]),
            };
            counts.prints[card as usize] += 1;
            if paper {
                counts.paper_prints[card as usize] += 1;
            }
            let code_id = if let Some(id) = pool_find(str_off, str_bytes, dp.set_code.as_bytes()) {
                id as u32
            } else {
                let next = base_extra_id + extra_codes.len() as u32;
                *extra_codes.entry(dp.set_code.as_str()).or_insert(next)
            };
            set_pairs.push((card, code_id, paper));
        }
    }

    // Sort with paper=true before paper=false for each (card, code_id) so one pass
    // counts both distinct sets and distinct paper sets without a HashSet.
    set_pairs.sort_unstable_by_key(|&(card, code, paper)| (card, code, !paper));
    let mut prev: Option<(u32, u32)> = None;
    for (card, code, paper) in set_pairs {
        if prev != Some((card, code)) {
            prev = Some((card, code));
            counts.sets[card as usize] += 1;
            if paper {
                counts.paper_sets[card as usize] += 1;
            }
        }
    }
}

struct CompiledRegexes {
    creature: Engine,
    land: Engine,
    permanent: Engine,
    historic: Engine,
    spell_yes: Engine,
    spell_no: Engine,
    party_line: Engine,
    party_given: Engine,
    outlaw_line: Engine,
    outlaw_given: Engine,
    legendary: Engine,
    vehicle: Engine,
    background: Engine,
    planeswalker: Engine,
    time_lord_doctor: Engine,
    says_commander: Engine,
    creature_off_battlefield: Engine,
    keyword_line: fancy_regex::Regex,
    not_alnum: regex::Regex,
    ci_enters: CiFinder,
    ci_attraction: CiFinder,
    ci_stickers: CiFinder,
    ci_says_commander: CiFinder,
    ci_off_battlefield: CiFinder,
}

fn compile_pg(pattern: &str) -> Engine {
    let translated = translate(pattern, true).expect("static Postgres pattern is valid");
    Engine::compile(&translated).expect("static Postgres pattern compiles")
}

static REGEXES: LazyLock<CompiledRegexes> = LazyLock::new(|| CompiledRegexes {
    creature: compile_pg(r"\m(Creature)\M"),
    land: compile_pg(r"\m(Land)\M"),
    permanent: compile_pg(r"\m(Artifact|Battle|Creature|Enchantment|Land|Planeswalker|Summon)\M"),
    historic: compile_pg(r"\m(Artifact|Legendary|Saga)\M"),
    spell_yes: compile_pg(
        r"\m(Creature|Instant|Sorcery|Enchantment|Artifact|Planeswalker|Battle|Summon)\M",
    ),
    spell_no: compile_pg(r"\m(Land|Token|Attraction|Contraption)\M"),
    party_line: compile_pg(r"(^|\s)(Cleric|Rogue|Warrior|Wizard)(\s|$)"),
    party_given: compile_pg(
        r"(^|\n)~ is also an? ([^.\n]*[ ,])?(Cleric|Rogue|Warrior|Wizard)([ ,.\n]|$)",
    ),
    outlaw_line: compile_pg(r"(^|\s)(Assassin|Mercenary|Pirate|Rogue|Warlock)(\s|$)"),
    outlaw_given: compile_pg(
        r"(^|\n)~ is also an? ([^.\n]*[ ,])?(Assassin|Mercenary|Pirate|Rogue|Warlock)([ ,.\n]|$)",
    ),
    legendary: compile_pg(r"\m(Legendary)\M"),
    vehicle: compile_pg(r"\m(Vehicle|Spacecraft)\M"),
    background: compile_pg(r"\m(Background)\M"),
    planeswalker: compile_pg(r"\m(Planeswalker)\M"),
    time_lord_doctor: compile_pg(r"\m(Time Lord Doctor)\M"),
    says_commander: compile_pg(r"(^|\n)~ can be your commander"),
    creature_off_battlefield: compile_pg(
        r"(^|\n)As long as ~ isn't on the battlefield, it's an? [^.\n]*\mcreature\M",
    ),
    keyword_line: fancy_regex::Regex::new(
        r"^([^,;{(—0-9]*[^,;{(—0-9 ])(?:$| (?:\{[^}]*\})+(?:$| \(| —|,(?! ?\{))|—|,| \()",
    )
    .expect("keyword_line regex compiles"),
    not_alnum: regex::Regex::new(r"[^\p{Alphabetic}\p{Nd}]+").expect("not_alnum regex compiles"),
    ci_enters: CiFinder::new(b"enters").unwrap(),
    ci_attraction: CiFinder::new(b"attraction").unwrap(),
    ci_stickers: CiFinder::new(b"stickers").unwrap(),
    ci_says_commander: CiFinder::new(b"can be your commander").unwrap(),
    ci_off_battlefield: CiFinder::new(b"isn't on the battlefield").unwrap(),
});

fn pg_match(engine: &Engine, text: &str) -> bool {
    engine.is_match(text.as_bytes()).unwrap_or(false)
}

fn contains_ascii_icase(haystack: &[u8], needle_lower: &[u8]) -> bool {
    haystack
        .windows(needle_lower.len())
        .any(|w| w.eq_ignore_ascii_case(needle_lower))
}

fn contains_pg_ilike(
    finder: &CiFinder,
    needle_lower: &str,
    str_id: i32,
    text: &str,
    str_flags: &[u8],
) -> bool {
    if str_id < 0 {
        return false;
    }
    if str_flags[str_id as usize] & STR_LOWERS_TO_ASCII == 0 {
        finder.find(text.as_bytes())
    } else {
        let lowered: String = text.chars().map(lower).collect();
        lowered.contains(needle_lower)
    }
}

/// Folds letters and digits identically to Postgres `foldLettersAndDigits(text)` for keywords.
fn fold_letters_and_digits(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            continue;
        }
        match ch {
            'Æ' | 'æ' => out.push_str("ae"),
            'À'..='Å' | 'à'..='å' | 'Ā'..='Ą' | 'ā'..='ą' => out.push('a'),
            'Ç' | 'ç' | 'Ć'..='Č' | 'ć'..='č' => out.push('c'),
            'Ď' | 'ď' => out.push('d'),
            'È'..='Ë' | 'è'..='ë' | 'Ē'..='Ě' | 'ē'..='ě' => out.push('e'),
            'Ĝ'..='Ģ' | 'ĝ'..='ģ' => out.push('g'),
            'Ĥ' | 'ĥ' => out.push('h'),
            'Ì'..='Ï' | 'ì'..='ï' | 'Ĩ'..='Į' | 'ĩ'..='į' | 'İ' => out.push('i'),
            'Ĵ' | 'ĵ' => out.push('j'),
            'Ķ' | 'ķ' => out.push('k'),
            'Ĺ'..='Ļ' | 'ĺ'..='ļ' => out.push('l'),
            'Ñ' | 'ñ' | 'Ń'..='Ň' | 'ń'..='ň' => out.push('n'),
            'Ò'..='Ö' | 'ò'..='ö' | 'Ō'..='Ő' | 'ō'..='ő' => out.push('o'),
            'Ŕ'..='Ř' | 'ŕ'..='ř' => out.push('r'),
            'Ś'..='Š' | 'ś'..='š' => out.push('s'),
            'Ţ'..='Ť' | 'ţ'..='ť' => out.push('t'),
            'Ù'..='Ü' | 'ù'..='ü' | 'Ũ'..='Ű' | 'ũ'..='ű' | 'Ų' | 'ų' => out.push('u'),
            'Ŵ' | 'ŵ' => out.push('w'),
            'Ý' | 'ý' | 'ÿ' | 'Ŷ' | 'ŷ' | 'Ÿ' => out.push('y'),
            'Ź'..='Ž' | 'ź'..='ž' => out.push('z'),
            _ => {}
        }
    }
    out
}

/// Normalizes flavor text identically to Postgres:
/// `NULLIF(regexp_replace(lower(text), '[^[:alnum:]]+', '', 'g'), '')`.
fn normalize_flavor(s: &str, not_alnum: &regex::Regex) -> String {
    if s.is_ascii() {
        return s
            .bytes()
            .filter(u8::is_ascii_alphanumeric)
            .map(|b| b.to_ascii_lowercase() as char)
            .collect();
    }
    let lowered: String = s.chars().map(lower).collect();
    not_alnum.replace_all(&lowered, "").into_owned()
}

/// Extracts the first contiguous run of ASCII digits (stripped of leading zeros),
/// matching Postgres `substring(collector_number FROM '[0-9]+')::numeric`.
fn first_number_digits(cn: &str) -> Option<&str> {
    let bytes = cn.as_bytes();
    let start = bytes.iter().position(u8::is_ascii_digit)?;
    let end = bytes[start..]
        .iter()
        .position(|b| !b.is_ascii_digit())
        .map_or(bytes.len(), |off| start + off);
    Some(cn[start..end].trim_start_matches('0'))
}

fn cmp_opt_digits(a: Option<&str>, b: Option<&str>) -> Ordering {
    match (a, b) {
        (Some(x), Some(y)) => x
            .len()
            .cmp(&y.len())
            .then_with(|| x.as_bytes().cmp(y.as_bytes())),
        (Some(_), None) => Ordering::Less, // Postgres ASC NULLS LAST
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

fn has_hybrid_symbol(cost: &str) -> bool {
    let bytes = cost.as_bytes();
    for (at, &b) in bytes.iter().enumerate() {
        if b == b'{' && at + 3 < bytes.len() && bytes[at + 2] == b'/' {
            let a = bytes[at + 1].to_ascii_uppercase();
            let c = bytes[at + 3].to_ascii_uppercase();
            if matches!(a, b'W' | b'U' | b'B' | b'R' | b'G' | b'C' | b'2')
                && matches!(c, b'W' | b'U' | b'B' | b'R' | b'G')
            {
                return true;
            }
        }
    }
    false
}

fn is_modal_line(line: &str) -> bool {
    if line.starts_with('•') || line.starts_with("+ {") {
        return true;
    }
    let mut rest = line;
    let mut saw_p = false;
    while let Some(after) = rest.strip_prefix("{P}") {
        saw_p = true;
        rest = after;
    }
    saw_p && rest.starts_with(" —")
}

// Bitmask of regex predicates computed once per unique `p_type_line` string ID (~3,500
// unique type lines across 111k printings = 32x fewer regex evaluations).
const TL_CREATURE: u16 = 1 << 0;
const TL_LAND: u16 = 1 << 1;
const TL_PERMANENT: u16 = 1 << 2;
const TL_HISTORIC: u16 = 1 << 3;
const TL_PARTY: u16 = 1 << 4;
const TL_OUTLAW: u16 = 1 << 5;
const TL_LEGENDARY_FRONT: u16 = 1 << 6;
const TL_CREATURE_FRONT: u16 = 1 << 7;
const TL_VEHICLE_FRONT: u16 = 1 << 8;
const TL_BACKGROUND_FRONT: u16 = 1 << 9;
const TL_PLANESWALKER_FRONT: u16 = 1 << 10;
const TL_DOCTOR_FRONT: u16 = 1 << 11;
const TL_SPELL_ANY_FACE: u16 = 1 << 12;
const TL_SPELL_FRONT_FACE: u16 = 1 << 13;

struct Ctx<'a> {
    c: &'a CardSections,
    str_bytes: &'a [u8],
    str_off: &'a [u32],
    tup_items: &'a [i32],
    tup_off: &'a [u32],
    ntup_bits: &'a [u64],
    ntup_off: &'a [u32],
    sets: &'a Sets,
    extra: &'a ExtraPrintingData,
    plan: &'a Plan,
    n: usize,
    words: usize,
    re: &'static CompiledRegexes,
    // Precomputed per-string-ID type_line flags (direct array lookup, 0 for non-type-lines)
    tl_flags: Vec<u16>,
    // Shared precomputed caches for expensive/reused predicates
    new_art_bits: Vec<u64>,
    leader_bits: Vec<u64>,
    background_bits: Vec<u64>,
    planeswalker_bits: Vec<u64>,
}

impl<'a> Ctx<'a> {
    fn tl(&self, i: usize) -> u16 {
        let id = self.c.p_type_line[i];
        if id < 0 {
            0
        } else {
            self.tl_flags.get(id as usize).copied().unwrap_or(0)
        }
    }

    fn text(&self, id: i32) -> &'a str {
        if id < 0 {
            ""
        } else {
            let id = id as usize;
            std::str::from_utf8(
                &self.str_bytes[self.str_off[id] as usize..self.str_off[id + 1] as usize],
            )
            .unwrap_or_default()
        }
    }

    fn tuple_ids(&self, tuple: i32) -> &'a [i32] {
        if tuple < 0 {
            &[]
        } else {
            let t = tuple as usize;
            &self.tup_items[self.tup_off[t] as usize..self.tup_off[t + 1] as usize]
        }
    }

    fn joined_tuple(&self, tuple: i32) -> String {
        let ids = self.tuple_ids(tuple);
        let mut out = String::new();
        let mut first = true;
        for &id in ids {
            if id < 0 {
                continue;
            }
            if !first {
                out.push('\n');
            }
            first = false;
            out.push_str(self.text(id));
        }
        out
    }

    fn first_tuple_text(&self, tuple: i32) -> &'a str {
        self.tuple_ids(tuple)
            .first()
            .copied()
            .filter(|&id| id >= 0)
            .map_or("", |id| self.text(id))
    }

    fn face_power_first_not_null(&self, i: usize) -> bool {
        let tuple = self.c.p_f_pow[i];
        if tuple < 0 {
            return false;
        }
        let t = tuple as usize;
        let start = self.ntup_off[t] as usize;
        let end = self.ntup_off[t + 1] as usize;
        start < end && !f64::from_bits(self.ntup_bits[start]).is_nan()
    }

    fn layout_matches(&self, i: usize, wanted: &[&str]) -> bool {
        let own = self.text(self.c.p_layout[i]);
        if wanted.contains(&own) {
            return true;
        }
        let mut mask = 0u32;
        for &w in wanted {
            if let Some(bit) = layout_bit(w) {
                mask |= bit;
            }
        }
        self.extra.face_layouts[i] & mask != 0
    }

    fn has_promo_type(&self, i: usize, promo_id: u16) -> bool {
        let from = self.extra.promo_off[i] as usize;
        let to = self.extra.promo_off[i + 1] as usize;
        self.extra.promo_items[from..to].contains(&promo_id)
    }

    fn first_with<V, F>(&self, new_first: bool, value_of: F) -> Vec<u64>
    where
        V: Eq + std::hash::Hash,
        F: Fn(usize) -> Option<V>,
    {
        let mut best: HashMap<(u32, V), usize> = HashMap::new();
        let better = |a: usize, b: usize| -> bool {
            let ca = self.text(self.c.p_collector_number[a]);
            let cb = self.text(self.c.p_collector_number[b]);
            let ra = self.extra.flags[a] & FLAG_REPRINT != 0;
            let rb = self.extra.flags[b] & FLAG_REPRINT != 0;
            let va = self.extra.flags[a] & FLAG_VARIATION != 0;
            let vb = self.extra.flags[b] & FLAG_VARIATION != 0;
            let ord = if new_first {
                let pa = self.c.p_promo[a] == TRI_TRUE;
                let pb = self.c.p_promo[b] == TRI_TRUE;
                ra.cmp(&rb)
                    .then_with(|| self.c.p_released[a].cmp(&self.c.p_released[b]))
                    .then_with(|| pa.cmp(&pb))
                    .then_with(|| cmp_opt_digits(first_number_digits(ca), first_number_digits(cb)))
                    .then_with(|| va.cmp(&vb))
                    .then_with(|| self.c.p_sid[a].cmp(&self.c.p_sid[b]))
            } else {
                self.c.p_released[a]
                    .cmp(&self.c.p_released[b])
                    .then_with(|| ra.cmp(&rb))
                    .then_with(|| cmp_opt_digits(first_number_digits(ca), first_number_digits(cb)))
                    .then_with(|| va.cmp(&vb))
                    .then_with(|| self.c.p_sid[a].cmp(&self.c.p_sid[b]))
            };
            ord == Ordering::Less
        };

        for i in 0..self.n {
            if !get(&self.c.bits_shown, i) {
                continue;
            }
            let layout = self.text(self.c.p_layout[i]);
            if layout == "art_series" || layout == "front_card" {
                continue;
            }
            let Some(val) = value_of(i) else {
                continue;
            };
            let key = (self.c.p_card[i], val);
            match best.entry(key) {
                std::collections::hash_map::Entry::Vacant(e) => {
                    e.insert(i);
                }
                std::collections::hash_map::Entry::Occupied(mut e) => {
                    if better(i, *e.get()) {
                        e.insert(i);
                    }
                }
            }
        }
        let mut bits = vec![0u64; self.words];
        for &winner in best.values() {
            set_bit(&mut bits, winner);
        }
        bits
    }
}

fn eval_type_line_flags(tl: &str, re: &CompiledRegexes) -> u16 {
    let mut mask = 0u16;
    let is_creature = pg_match(&re.creature, tl);
    if is_creature {
        mask |= TL_CREATURE;
    }
    if pg_match(&re.land, tl) {
        mask |= TL_LAND;
    }
    if pg_match(&re.permanent, tl) {
        mask |= TL_PERMANENT;
    }
    if pg_match(&re.historic, tl) {
        mask |= TL_HISTORIC;
    }
    if pg_match(&re.party_line, tl) {
        mask |= TL_PARTY;
    }
    if pg_match(&re.outlaw_line, tl) {
        mask |= TL_OUTLAW;
    }
    let front = tl.split(" // ").next().unwrap_or("");
    let single_face = front.len() == tl.len();
    if pg_match(&re.legendary, front) {
        mask |= TL_LEGENDARY_FRONT;
    }
    if if single_face {
        is_creature
    } else {
        pg_match(&re.creature, front)
    } {
        mask |= TL_CREATURE_FRONT;
    }
    if pg_match(&re.vehicle, front) {
        mask |= TL_VEHICLE_FRONT;
    }
    if pg_match(&re.background, front) {
        mask |= TL_BACKGROUND_FRONT;
    }
    if pg_match(&re.planeswalker, front) {
        mask |= TL_PLANESWALKER_FRONT;
    }
    if pg_match(&re.time_lord_doctor, front) {
        mask |= TL_DOCTOR_FRONT;
    }
    let front_spell = pg_match(&re.spell_yes, front) && !pg_match(&re.spell_no, front);
    if front_spell {
        mask |= TL_SPELL_FRONT_FACE | TL_SPELL_ANY_FACE;
    } else if !single_face
        && tl
            .split(" // ")
            .skip(1)
            .any(|face| pg_match(&re.spell_yes, face) && !pg_match(&re.spell_no, face))
    {
        mask |= TL_SPELL_ANY_FACE;
    }
    mask
}

/// Evaluates heavier native closed terms first when work-stealing so no slow term sits
/// alone at the tail.
fn term_priority(key: &str) -> u8 {
    match key {
        "new|:|flavor" => 0,
        "new|:|artist" | "new|:|rarity" | "new|:|frame" => 1,
        "is|:|frenchvanilla" => 2,
        "is|:|etb" | "is|:|modal" | "is|:|phyrexian" | "is|:|funny" | "is|:|token"
        | "is|:|party" | "is|:|outlaw" | "cheapest|:|usd" | "is|:|related" => 3,
        _ => 4,
    }
}

/// Evaluates all `term.native == true` closed terms into `closed_true` at each term's exact
/// index in `plan.terms`. Returns an error if a term is marked `native` but unrecognized.
#[allow(clippy::too_many_arguments)]
pub fn fill_native_closed(
    c: &CardSections,
    str_bytes: &[u8],
    str_off: &[u32],
    tup_items: &[i32],
    tup_off: &[u32],
    ntup_bits: &[u64],
    ntup_off: &[u32],
    sets: &Sets,
    extra: &ExtraPrintingData,
    plan: &Plan,
    closed_true: &mut [u64],
    jobs: usize,
) -> Result<()> {
    let any_native = plan.terms.iter().any(|t| t.native);
    if !any_native {
        return Ok(());
    }
    if !extra.present {
        bail!("native closed terms requested, but printings query lacked extra columns");
    }
    let jobs = jobs.max(1);
    let n = c.p_sid.len();
    let words = n.div_ceil(64);
    let re = &*REGEXES;

    let mut ctx = Ctx {
        c,
        str_bytes,
        str_off,
        tup_items,
        tup_off,
        ntup_bits,
        ntup_off,
        sets,
        extra,
        plan,
        n,
        words,
        re,
        tl_flags: Vec::new(),
        new_art_bits: Vec::new(),
        leader_bits: Vec::new(),
        background_bits: Vec::new(),
        planeswalker_bits: Vec::new(),
    };

    let need_new_art = plan
        .terms
        .iter()
        .any(|t| t.native && matches!(t.key.as_str(), "new|:|art" | "new|:|artist"));

    // Precompute all type_line regexes ONCE per unique type_line string ID (~3.5k vs 111k),
    // overlapping `new_art_bits` when `jobs > 1` since it doesn't depend on `tl_flags`.
    let mut tl_ids: Vec<i32> = c
        .p_type_line
        .iter()
        .copied()
        .filter(|&id| id >= 0)
        .collect();
    tl_ids.sort_unstable();
    tl_ids.dedup();
    let string_count = str_off.len().saturating_sub(1);
    if let Some(&bad) = tl_ids.last().filter(|&&id| id as usize >= string_count) {
        bail!("type_line string ID {bad} is out of bounds for {string_count} strings");
    }
    let mut tl_masks = vec![0u16; tl_ids.len()];
    let compute_new_art = || {
        ctx.first_with(false, |i| {
            let start = c.p_illus_off[i] as usize;
            let end = c.p_illus_off[i + 1] as usize;
            (start < end).then(|| c.p_illus_items[start])
        })
    };

    let new_art_bits = if jobs <= 1 || (tl_ids.len() < 256 && !need_new_art) {
        for (slot, &id) in tl_masks.iter_mut().zip(&tl_ids) {
            *slot = eval_type_line_flags(ctx.text(id), re);
        }
        if need_new_art {
            compute_new_art()
        } else {
            Vec::new()
        }
    } else {
        std::thread::scope(|scope| {
            let new_art_handle = need_new_art.then(|| scope.spawn(compute_new_art));
            let tl_workers = (jobs - usize::from(need_new_art))
                .max(1)
                .min(tl_ids.len().div_ceil(128).max(1));
            if tl_workers <= 1 {
                for (slot, &id) in tl_masks.iter_mut().zip(&tl_ids) {
                    *slot = eval_type_line_flags(ctx.text(id), re);
                }
            } else {
                let step = tl_ids.len().div_ceil(tl_workers);
                let mut id_chunks = tl_ids.chunks(step);
                let mut out_chunks = tl_masks.chunks_mut(step);
                let first = id_chunks.next().zip(out_chunks.next());
                let ctx_ref = &ctx;
                let handles: Vec<_> = id_chunks
                    .zip(out_chunks)
                    .map(|(ids, out)| {
                        scope.spawn(move || {
                            for (slot, &id) in out.iter_mut().zip(ids) {
                                *slot = eval_type_line_flags(ctx_ref.text(id), re);
                            }
                        })
                    })
                    .collect();
                if let Some((ids, out)) = first {
                    for (slot, &id) in out.iter_mut().zip(ids) {
                        *slot = eval_type_line_flags(ctx_ref.text(id), re);
                    }
                }
                for handle in handles {
                    handle.join().unwrap();
                }
            }
            new_art_handle.map_or_else(Vec::new, |h| h.join().unwrap())
        })
    };
    let mut tl_flags = vec![0u16; string_count];
    for (&id, &mask) in tl_ids.iter().zip(&tl_masks) {
        tl_flags[id as usize] = mask;
    }
    ctx.tl_flags = tl_flags;
    ctx.new_art_bits = new_art_bits;

    let mut leader_bits = vec![0u64; words];
    let mut background_bits = vec![0u64; words];
    let mut planeswalker_bits = vec![0u64; words];
    let fill_commander_chunk = |word_start: usize,
                                leader: &mut [u64],
                                background: &mut [u64],
                                planeswalker: &mut [u64]| {
        let row_start = word_start * 64;
        let row_end = ((word_start + leader.len()) * 64).min(n);
        for i in row_start..row_end {
            let local = i - row_start;
            let tf = ctx.tl(i);
            let is_legendary = tf & TL_LEGENDARY_FRONT != 0;
            if is_legendary && tf & TL_BACKGROUND_FRONT != 0 {
                set_bit(background, local);
            }
            if extra.meld_role[i] != MELD_RESULT {
                if tf & TL_PLANESWALKER_FRONT != 0 {
                    set_bit(planeswalker, local);
                }
                let mut is_leader = is_legendary
                    && (tf & TL_CREATURE_FRONT != 0
                        || (tf & TL_VEHICLE_FRONT != 0 && ctx.face_power_first_not_null(i)));
                if !is_leader {
                    // Fast CiFinder pre-filter before allocating joined text or running regex engine.
                    let faces = ctx.tuple_ids(c.p_f_tilde[i]);
                    let maybe_says = faces.iter().any(|&id| {
                        contains_pg_ilike(
                            &re.ci_says_commander,
                            "can be your commander",
                            id,
                            ctx.text(id),
                            &c.str_flags,
                        )
                    });
                    let maybe_off = is_legendary
                        && faces.iter().any(|&id| {
                            contains_pg_ilike(
                                &re.ci_off_battlefield,
                                "isn't on the battlefield",
                                id,
                                ctx.text(id),
                                &c.str_flags,
                            )
                        });
                    if maybe_says || maybe_off {
                        let tilde = ctx.joined_tuple(c.p_f_tilde[i]);
                        if (maybe_off && pg_match(&re.creature_off_battlefield, &tilde))
                            || (maybe_says && pg_match(&re.says_commander, &tilde))
                        {
                            is_leader = true;
                        }
                    }
                }
                if is_leader {
                    set_bit(leader, local);
                }
            }
        }
    };
    if jobs <= 1 || words < 64 {
        fill_commander_chunk(
            0,
            &mut leader_bits,
            &mut background_bits,
            &mut planeswalker_bits,
        );
    } else {
        let workers = jobs.min(words.div_ceil(64));
        let step = words.div_ceil(workers);
        std::thread::scope(|scope| {
            let mut l_chunks = leader_bits.chunks_mut(step);
            let mut b_chunks = background_bits.chunks_mut(step);
            let mut p_chunks = planeswalker_bits.chunks_mut(step);
            let first = l_chunks
                .next()
                .zip(b_chunks.next())
                .zip(p_chunks.next())
                .map(|((l, b), p)| (0usize, l, b, p));
            let handles: Vec<_> = l_chunks
                .zip(b_chunks)
                .zip(p_chunks)
                .enumerate()
                .map(|(chunk_idx, ((l, b), p))| {
                    let word_start = (chunk_idx + 1) * step;
                    scope.spawn(move || fill_commander_chunk(word_start, l, b, p))
                })
                .collect();
            if let Some((word_start, l, b, p)) = first {
                fill_commander_chunk(word_start, l, b, p);
            }
            for handle in handles {
                handle.join().unwrap();
            }
        });
    }
    ctx.leader_bits = leader_bits;
    ctx.background_bits = background_bits;
    ctx.planeswalker_bits = planeswalker_bits;

    // Precompute game string IDs and rarity table.
    let rarities = ["common", "uncommon", "rare", "special", "mythic", "bonus"];

    if jobs <= 1 || words == 0 {
        for (k, term) in plan.terms.iter().enumerate() {
            if !term.native {
                continue;
            }
            let out = &mut closed_true[k * words..(k + 1) * words];
            eval_term(&ctx, &term.key, &rarities, out)?;
        }
        return Ok(());
    }

    let mut slots: Vec<(usize, &str, Mutex<&mut [u64]>)> = plan
        .terms
        .iter()
        .zip(closed_true[..plan.terms.len() * words].chunks_exact_mut(words))
        .enumerate()
        .filter(|(_, (term, _))| term.native)
        .map(|(k, (term, slice))| (k, term.key.as_str(), Mutex::new(slice)))
        .collect();
    slots.sort_by_key(|&(k, key, _)| (term_priority(key), k));

    let next = AtomicUsize::new(0);
    let first_err: Mutex<Option<(usize, Error)>> = Mutex::new(None);
    let workers = jobs.min(slots.len());
    let work = || {
        loop {
            let idx = next.fetch_add(1, AtomicOrdering::Relaxed);
            let Some((term_idx, key, slice_lock)) = slots.get(idx) else {
                break;
            };
            let mut out = slice_lock.lock().unwrap();
            if let Err(err) = eval_term(&ctx, key, &rarities, &mut out) {
                let mut guard = first_err.lock().unwrap();
                if guard.as_ref().is_none_or(|&(prev, _)| *term_idx < prev) {
                    *guard = Some((*term_idx, err));
                }
            }
        }
    };
    std::thread::scope(|scope| {
        for _ in 1..workers {
            scope.spawn(work);
        }
        work();
    });
    if let Some((_, err)) = first_err.into_inner().unwrap() {
        return Err(err);
    }
    Ok(())
}

fn eval_term(ctx: &Ctx<'_>, key: &str, rarities: &[&str; 6], out: &mut [u64]) -> Result<()> {
    let mut parts = key.splitn(3, '|');
    let (Some(word), Some(cmp), Some(val)) = (parts.next(), parts.next(), parts.next()) else {
        bail!("invalid closed term key {key:?}");
    };
    let (c, extra, n) = (ctx.c, ctx.extra, ctx.n);

    match word {
        "f" | "banned" | "restricted" => {
            let bit = format_bit(val)
                .ok_or_else(|| Error(format!("unknown format {val:?} in closed term {key:?}")))?;
            let col = match word {
                "f" => &extra.legalities_legal,
                "banned" => &extra.legalities_banned,
                _ => &extra.legalities_restricted,
            };
            for (i, &mask) in col.iter().enumerate() {
                if mask & bit != 0 {
                    set_bit(out, i);
                }
            }
        }
        "r" => {
            let wanted =
                rarities.iter().position(|&r| r == val).ok_or_else(|| {
                    Error(format!("unknown rarity {val:?} in closed term {key:?}"))
                })? as i32
                    + 1;
            for (i, &place) in c.p_rarity_place.iter().enumerate() {
                if place < 0 {
                    continue;
                }
                let matched = match cmp {
                    ":" | "=" => place == wanted,
                    "!=" => place != wanted,
                    "<" => place < wanted,
                    "<=" => place <= wanted,
                    ">" => place > wanted,
                    ">=" => place >= wanted,
                    _ => bail!("unknown comparison {cmp:?} in {key:?}"),
                };
                if matched {
                    set_bit(out, i);
                }
            }
        }
        "st" => {
            let set_matches: Vec<bool> = ctx
                .sets
                .kind
                .iter()
                .map(|k| k.as_deref() == Some(val))
                .collect();
            for (i, &own) in c.p_own_set.iter().enumerate() {
                if own >= 0 && set_matches[own as usize] {
                    set_bit(out, i);
                }
            }
        }
        "game" => {
            if let Some(game_id) = pool_find(ctx.str_off, ctx.str_bytes, val.as_bytes()) {
                for (i, &games) in c.p_games.iter().enumerate() {
                    if ctx.tuple_ids(games).contains(&game_id) {
                        set_bit(out, i);
                    }
                }
            }
        }
        "stamp" => {
            if let Some(stamp_id) = extra.stamps.get(val) {
                for (i, &s) in extra.security_stamp.iter().enumerate() {
                    if s == stamp_id {
                        set_bit(out, i);
                    }
                }
            }
        }
        "layout" => {
            let own_id = pool_find(ctx.str_off, ctx.str_bytes, val.as_bytes()).unwrap_or(-2);
            let fl_bit = layout_bit(val).unwrap_or(0);
            for i in 0..n {
                if c.p_layout[i] == own_id || (fl_bit != 0 && extra.face_layouts[i] & fl_bit != 0) {
                    set_bit(out, i);
                }
            }
        }
        "frame" => {
            let editions: Option<&[&str]> = match val {
                "1993" => Some(&["1993"]),
                "1997" => Some(&["1997"]),
                "2003" => Some(&["2003"]),
                "2015" => Some(&["2015"]),
                "future" => Some(&["future"]),
                "old" => Some(&["1993", "1997"]),
                "new" => Some(&["2003", "2015", "future"]),
                _ => None,
            };
            if let Some(editions) = editions {
                let ids: Vec<u16> = editions
                    .iter()
                    .filter_map(|e| extra.frames.get(e))
                    .collect();
                for (i, &f) in extra.frame.iter().enumerate() {
                    if ids.contains(&f) {
                        set_bit(out, i);
                    }
                }
            } else {
                let bit = frame_effect_bit(val).ok_or_else(|| {
                    Error(format!(
                        "unknown frame value {val:?} in closed term {key:?}"
                    ))
                })?;
                for (i, &mask) in extra.frame_effects.iter().enumerate() {
                    if mask & bit != 0 {
                        set_bit(out, i);
                    }
                }
            }
        }
        "cheapest" if val == "usd" => {
            let is_mem: Vec<bool> = ctx
                .sets
                .kind
                .iter()
                .map(|k| k.as_deref() == Some("memorabilia"))
                .collect();
            let mut lowest = vec![i64::MAX; c.card_key.len()];
            let price_of = |i: usize| {
                let nf = c.p_price_nonfoil[i];
                if nf >= 0 { nf } else { c.p_price_foil[i] }
            };
            for i in 0..n {
                if !get(&c.bits_shown, i) {
                    continue;
                }
                let price = price_of(i);
                if price < 0 {
                    continue;
                }
                let own = c.p_own_set[i];
                if own >= 0 && is_mem[own as usize] {
                    continue;
                }
                let slot = &mut lowest[c.p_card[i] as usize];
                if price < *slot {
                    *slot = price;
                }
            }
            for i in 0..n {
                if !get(&c.bits_shown, i) {
                    continue;
                }
                let price = price_of(i);
                if price >= 0 && price == lowest[c.p_card[i] as usize] {
                    set_bit(out, i);
                }
            }
        }
        "new" => match val {
            "rarity" => {
                let bits = ctx.first_with(true, |i| {
                    let id = c.p_rarity[i];
                    (id >= 0).then_some(id)
                });
                out.copy_from_slice(&bits);
            }
            "art" => {
                out.copy_from_slice(&ctx.new_art_bits);
            }
            "artist" => {
                let new_artist = ctx.first_with(false, |i| {
                    let id = c.p_folded_artist[i];
                    (id >= 0 && !ctx.text(id).is_empty()).then_some(id)
                });
                for i in 0..n {
                    if !get(&ctx.new_art_bits, i) || get(&new_artist, i) {
                        set_bit(out, i);
                    }
                }
            }
            "frame" => {
                let bits = ctx.first_with(false, |i| Some(extra.frame[i]));
                out.copy_from_slice(&bits);
            }
            "flavor" => {
                let bits = ctx.first_with(false, |i| {
                    if extra.flags[i] & FLAG_HAS_NEW_FLAVOR == 0 {
                        return None;
                    }
                    let raw = if c.p_front_flavor[i] >= 0 {
                        ctx.text(c.p_front_flavor[i])
                    } else {
                        ctx.first_tuple_text(c.p_f_flavor[i])
                    };
                    let norm = normalize_flavor(raw, &ctx.re.not_alnum);
                    (!norm.is_empty()).then_some(norm)
                });
                out.copy_from_slice(&bits);
            }
            _ => bail!("unknown new: value {val:?} in {key:?}"),
        },
        "is" => eval_is_term(ctx, val, out)?,
        _ => bail!("unrecognized native closed term {key:?}"),
    }
    Ok(())
}

fn eval_is_term(ctx: &Ctx<'_>, val: &str, out: &mut [u64]) -> Result<()> {
    let (c, extra, n) = (ctx.c, ctx.extra, ctx.n);

    let flag_bit = match val {
        "gamechanger" => Some(FLAG_GAME_CHANGER),
        "reserved" => Some(FLAG_RESERVED),
        "booster" => Some(FLAG_BOOSTER),
        "spotlight" => Some(FLAG_STORY_SPOTLIGHT),
        "reprint" => Some(FLAG_REPRINT),
        "full" => Some(FLAG_FULL_ART),
        "hires" => Some(FLAG_HIGHRES_IMAGE),
        "textless" => Some(FLAG_TEXTLESS),
        "oversized" => Some(FLAG_OVERSIZED),
        "variation" => Some(FLAG_VARIATION),
        "back" => Some(FLAG_NON_STANDARD_BACK),
        "scryfallpreview" => Some(FLAG_SCRYFALL_PREVIEW),
        "foil" => Some(FLAG_FINISH_FOIL),
        "nonfoil" => Some(FLAG_FINISH_NONFOIL),
        "etched" => Some(FLAG_FINISH_ETCHED),
        _ => None,
    };
    if let Some(bit) = flag_bit {
        for (i, &flags) in extra.flags.iter().enumerate() {
            if flags & bit != 0 {
                set_bit(out, i);
            }
        }
        return Ok(());
    }

    let present_name = match val {
        "indicator" => Some("color_indicator"),
        "watermark" => Some("watermark"),
        "multiverseid" => Some("multiverse_ids"),
        "arenaid" => Some("arena_id"),
        "mtgoid" => Some("mtgo_id"),
        "tcgplayer" => Some("tcgplayer_id"),
        "cardmarket" => Some("cardmarket_id"),
        "illustration" => Some("illustration_id"),
        "artist" => Some("artist"),
        "flavor" => Some("flavor_text"),
        "flavorname" => Some("flavor_name"),
        "localizedname" => Some("printed_name"),
        "printedtext" => Some("printed_text"),
        "lights" => Some("attraction_lights"),
        "stamp" => Some("security_stamp"),
        _ => None,
    };
    if let Some(field) = present_name {
        let bit = present_field_bit(field).unwrap();
        for (i, &mask) in extra.present_fields.iter().enumerate() {
            if mask & bit != 0 {
                set_bit(out, i);
            }
        }
        return Ok(());
    }

    // Land lists (from plan.land_lists)
    if let Some(names) = ctx.plan.land_lists.get(val) {
        let mut name_ids: Vec<i32> = names
            .iter()
            .filter_map(|name| pool_find(ctx.str_off, ctx.str_bytes, name.as_bytes()))
            .collect();
        if name_ids.is_empty() {
            return Ok(());
        }
        name_ids.sort_unstable();
        let mut cards = vec![false; c.card_key.len()];
        for i in 0..n {
            if get(&c.bits_shown, i) && name_ids.binary_search(&c.p_name[i]).is_ok() {
                cards[c.p_card[i] as usize] = true;
            }
        }
        for i in 0..n {
            if cards[c.p_card[i] as usize] {
                set_bit(out, i);
            }
        }
        return Ok(());
    }

    match val {
        "digital" | "contentwarning" => {}
        "paperart" => {
            for i in 0..n {
                set_bit(out, i);
            }
        }
        "promo" => {
            for (i, &p) in c.p_promo.iter().enumerate() {
                if p == TRI_TRUE {
                    set_bit(out, i);
                }
            }
        }
        "firstprint" => {
            for (i, &flags) in extra.flags.iter().enumerate() {
                if flags & FLAG_REPRINT == 0 {
                    set_bit(out, i);
                }
            }
        }
        "default" => {
            for (i, &d) in c.p_is_default.iter().enumerate() {
                if d != 0 {
                    set_bit(out, i);
                }
            }
        }
        "atypical" => {
            for (i, &d) in c.p_is_default.iter().enumerate() {
                if d == 0 {
                    set_bit(out, i);
                }
            }
        }
        "extra" => {
            out.copy_from_slice(&c.bits_extra);
        }
        "unique" => {
            for i in 0..n {
                if c.card_sets[c.p_card[i] as usize] == 1 {
                    set_bit(out, i);
                }
            }
        }
        "meldpart" => {
            for (i, &r) in extra.meld_role.iter().enumerate() {
                if r == MELD_PART {
                    set_bit(out, i);
                }
            }
        }
        "meldresult" => {
            for (i, &r) in extra.meld_role.iter().enumerate() {
                if r == MELD_RESULT {
                    set_bit(out, i);
                }
            }
        }
        "fbb" => {
            let ids: Vec<i32> = ["fbb", "4bb", "ren", "rin", "bchr"]
                .iter()
                .filter_map(|s| pool_find(ctx.str_off, ctx.str_bytes, s.as_bytes()))
                .collect();
            for (i, &code) in c.p_set_code.iter().enumerate() {
                if ids.contains(&code) {
                    set_bit(out, i);
                }
            }
        }
        "ff" => {
            out.copy_from_slice(&extra.has_ff_promo);
        }
        "notuniversesbeyond" => {
            let ub_id = extra.promos.get("universesbeyond");
            for i in 0..n {
                if ub_id.is_none_or(|id| !ctx.has_promo_type(i, id)) {
                    set_bit(out, i);
                }
            }
        }
        "alchemy" | "masterpiece" | "memorabilia" => {
            let set_matches: Vec<bool> = ctx
                .sets
                .kind
                .iter()
                .map(|k| k.as_deref() == Some(val))
                .collect();
            for (i, &own) in c.p_own_set.iter().enumerate() {
                if own >= 0 && set_matches[own as usize] {
                    set_bit(out, i);
                }
            }
        }
        "split" | "flip" | "transform" | "meld" | "leveler" | "adventure" | "class" | "prepare"
        | "planar" => {
            for i in 0..n {
                if ctx.layout_matches(i, &[val]) {
                    set_bit(out, i);
                }
            }
        }
        "augmentation" => {
            for i in 0..n {
                if ctx.layout_matches(i, &["augment", "host"]) {
                    set_bit(out, i);
                }
            }
        }
        "reversible" => {
            for i in 0..n {
                if ctx.layout_matches(i, &["reversible_card"]) {
                    set_bit(out, i);
                }
            }
        }
        "artseries" => {
            for i in 0..n {
                if ctx.layout_matches(i, &["art_series"]) {
                    set_bit(out, i);
                }
            }
        }
        "mdfc" => {
            for i in 0..n {
                if ctx.layout_matches(i, &["modal_dfc"]) {
                    set_bit(out, i);
                }
            }
        }
        "dfc" | "doublesided" => {
            let layouts = [
                "transform",
                "modal_dfc",
                "reversible_card",
                "art_series",
                "double_faced_token",
            ];
            for i in 0..n {
                if ctx.layout_matches(i, &layouts) {
                    set_bit(out, i);
                }
            }
        }
        "token" => {
            for i in 0..n {
                let layout = ctx.text(c.p_layout[i]);
                if layout == "token"
                    || layout == "double_faced_token"
                    || contains_ascii_icase(ctx.text(c.p_type_line[i]).as_bytes(), b"token")
                {
                    set_bit(out, i);
                }
            }
        }
        "new" | "old" | "modern" | "future" | "futureshifted" => {
            let editions: &[&str] = match val {
                "new" => &["2003", "2015", "future"],
                "old" => &["1993", "1997"],
                "modern" => &["2003"],
                _ => &["future"],
            };
            let ids: Vec<u16> = editions
                .iter()
                .filter_map(|e| extra.frames.get(e))
                .collect();
            for (i, &f) in extra.frame.iter().enumerate() {
                if ids.contains(&f) {
                    set_bit(out, i);
                }
            }
        }
        "colorshifted" | "tombstone" | "showcase" | "extended" => {
            let eff = if val == "extended" {
                "extendedart"
            } else {
                val
            };
            let bit = frame_effect_bit(eff).unwrap();
            for (i, &mask) in extra.frame_effects.iter().enumerate() {
                if mask & bit != 0 {
                    set_bit(out, i);
                }
            }
        }
        "timeshifted" => {
            let Some(f1997) = extra.frames.get("1997") else {
                return Ok(());
            };
            let special = pool_find(ctx.str_off, ctx.str_bytes, b"special").unwrap_or(-2);
            let tsr = pool_find(ctx.str_off, ctx.str_bytes, b"tsr").unwrap_or(-2);
            for i in 0..n {
                if extra.frame[i] == f1997 && (c.p_rarity[i] == special || c.p_set_code[i] == tsr) {
                    set_bit(out, i);
                }
            }
        }
        "borderless" => {
            if let Some(id) = pool_find(ctx.str_off, ctx.str_bytes, b"borderless") {
                for (i, &b) in c.p_border.iter().enumerate() {
                    if b == id {
                        set_bit(out, i);
                    }
                }
            }
        }
        "related" => {
            let bit = present_field_bit("all_parts").unwrap();
            let mut cards = vec![false; c.card_key.len()];
            for i in 0..n {
                if c.p_oracle_null[i] == 0
                    && get(&c.bits_shown, i)
                    && extra.present_fields[i] & bit != 0
                {
                    cards[c.p_card[i] as usize] = true;
                }
            }
            for i in 0..n {
                if c.p_oracle_null[i] == 0 && cards[c.p_card[i] as usize] {
                    set_bit(out, i);
                }
            }
        }
        "funny" => {
            let is_funny_set: Vec<bool> = ctx
                .sets
                .kind
                .iter()
                .map(|k| k.as_deref() == Some("funny"))
                .collect();
            let acorn = extra.stamps.get("acorn");
            let playtest = extra.promos.get("playtest");
            let silver = pool_find(ctx.str_off, ctx.str_bytes, b"silver").unwrap_or(-2);
            let token_layout = pool_find(ctx.str_off, ctx.str_bytes, b"token").unwrap_or(-2);
            let mut cards = vec![false; c.card_key.len()];
            for i in 0..n {
                if c.p_oracle_null[i] != 0
                    || !get(&c.bits_shown, i)
                    || !get(&extra.vintage_not_legal, i)
                {
                    continue;
                }
                let own = c.p_own_set[i];
                let in_funny = own >= 0 && is_funny_set[own as usize];
                let is_silver = c.p_border[i] == silver;
                let is_token_layout = c.p_layout[i] == token_layout;
                let joke = (in_funny
                    && !(contains_pg_ilike(
                        &ctx.re.ci_attraction,
                        "attraction",
                        c.p_type_line[i],
                        ctx.text(c.p_type_line[i]),
                        &c.str_flags,
                    ) && Some(extra.security_stamp[i]) != acorn)
                    && !contains_pg_ilike(
                        &ctx.re.ci_stickers,
                        "stickers",
                        c.p_type_line[i],
                        ctx.text(c.p_type_line[i]),
                        &c.str_flags,
                    )
                    && (!is_token_layout || is_silver))
                    || playtest.is_some_and(|id| ctx.has_promo_type(i, id))
                    || (is_silver && !is_token_layout);
                if joke {
                    cards[c.p_card[i] as usize] = true;
                }
            }
            for i in 0..n {
                if c.p_oracle_null[i] == 0 && cards[c.p_card[i] as usize] {
                    set_bit(out, i);
                }
            }
        }
        "bear" => {
            for i in 0..n {
                if c.p_power[i] == 2.0 && c.p_toughness[i] == 2.0 && c.p_mv1[i] == 2.0 {
                    set_bit(out, i);
                }
            }
        }
        "companion" => {
            for (i, &kw) in c.p_folded_keywords.iter().enumerate() {
                if ctx.text(kw).contains("|companion|") {
                    set_bit(out, i);
                }
            }
        }
        "etb" => {
            let mut cache: HashMap<i32, bool> = HashMap::new();
            for (i, &full) in c.p_f_full.iter().enumerate() {
                let matched = *cache.entry(full).or_insert_with(|| {
                    ctx.tuple_ids(full).iter().any(|&id| {
                        contains_pg_ilike(
                            &ctx.re.ci_enters,
                            "enters",
                            id,
                            ctx.text(id),
                            &c.str_flags,
                        )
                    })
                });
                if matched {
                    set_bit(out, i);
                }
            }
        }
        "modal" => {
            let mut cache: HashMap<i32, bool> = HashMap::new();
            for (i, &full) in c.p_f_full.iter().enumerate() {
                let matched = *cache.entry(full).or_insert_with(|| {
                    ctx.tuple_ids(full)
                        .iter()
                        .any(|&id| id >= 0 && ctx.text(id).split('\n').any(is_modal_line))
                });
                if matched {
                    set_bit(out, i);
                }
            }
        }
        "hybrid" => {
            for (i, &cost) in c.p_f_cost.iter().enumerate() {
                if has_hybrid_symbol(ctx.first_tuple_text(cost)) {
                    set_bit(out, i);
                }
            }
        }
        "phyrexian" => {
            let mut cache: HashMap<i32, bool> = HashMap::new();
            for i in 0..n {
                let front = ctx.first_tuple_text(c.p_f_cost[i]);
                let matched = contains_ascii_icase(front.as_bytes(), b"/p}")
                    || *cache.entry(c.p_f_full[i]).or_insert_with(|| {
                        ctx.tuple_ids(c.p_f_full[i]).iter().any(|&id| {
                            id >= 0 && contains_ascii_icase(ctx.text(id).as_bytes(), b"/p}")
                        })
                    });
                if matched {
                    set_bit(out, i);
                }
            }
        }
        "vanilla" => {
            for (i, &oracle) in c.p_f_oracle.iter().enumerate() {
                let tf = ctx.tl(i);
                if tf & TL_CREATURE == 0 || tf & TL_LAND != 0 {
                    continue;
                }
                let front = ctx.first_tuple_text(oracle);
                if front.trim_matches([' ', '\n']).is_empty() {
                    set_bit(out, i);
                }
            }
        }
        "frenchvanilla" => {
            let mut cache: HashMap<(i32, i32), bool> = HashMap::new();
            for i in 0..n {
                let tf = ctx.tl(i);
                if tf & TL_CREATURE == 0 || tf & TL_LAND != 0 {
                    continue;
                }
                let kw_id = c.p_folded_keywords[i];
                let kws = ctx.text(kw_id);
                if kws == "||" {
                    continue;
                }
                let full_id = c.p_f_full[i];
                let ok = *cache.entry((full_id, kw_id)).or_insert_with(|| {
                    let front = ctx.first_tuple_text(full_id);
                    if front.trim_matches(' ').is_empty() {
                        return false;
                    }
                    for &id in ctx.tuple_ids(full_id) {
                        if id < 0 {
                            continue;
                        }
                        for line in ctx.text(id).split('\n') {
                            if line.is_empty() {
                                continue;
                            }
                            let Some(caps) = ctx.re.keyword_line.captures(line).ok().flatten()
                            else {
                                return false;
                            };
                            let Some(m) = caps.get(1) else {
                                return false;
                            };
                            let kw = fold_letters_and_digits(m.as_str());
                            if kw == "plot" || !contains_bar_keyword(kws, &kw) {
                                return false;
                            }
                        }
                    }
                    true
                });
                if ok {
                    set_bit(out, i);
                }
            }
        }
        "permanent" => {
            for i in 0..n {
                if ctx.tl(i) & TL_PERMANENT != 0 {
                    set_bit(out, i);
                }
            }
        }
        "historic" => {
            for i in 0..n {
                if ctx.tl(i) & TL_HISTORIC != 0 {
                    set_bit(out, i);
                }
            }
        }
        "spell" => {
            let tok = pool_find(ctx.str_off, ctx.str_bytes, b"token").unwrap_or(-2);
            let dft = pool_find(ctx.str_off, ctx.str_bytes, b"double_faced_token").unwrap_or(-2);
            let xform = pool_find(ctx.str_off, ctx.str_bytes, b"transform").unwrap_or(-2);
            for (i, &lay) in c.p_layout.iter().enumerate() {
                if lay == tok || lay == dft {
                    continue;
                }
                let tf = ctx.tl(i);
                let matched = if lay == xform {
                    tf & TL_SPELL_FRONT_FACE != 0
                } else {
                    tf & TL_SPELL_ANY_FACE != 0
                };
                if matched {
                    set_bit(out, i);
                }
            }
        }
        "party" => {
            for i in 0..n {
                let tf = ctx.tl(i);
                if tf & TL_CREATURE == 0 {
                    continue;
                }
                let matched = tf & TL_PARTY != 0
                    || ctx.text(c.p_folded_keywords[i]).contains("|changeling|")
                    || (get(&c.bits_also_a, i)
                        && pg_match(&ctx.re.party_given, &ctx.joined_tuple(c.p_f_tilde[i])));
                if matched {
                    set_bit(out, i);
                }
            }
        }
        "outlaw" => {
            for i in 0..n {
                let matched = ctx.tl(i) & TL_OUTLAW != 0
                    || ctx.text(c.p_folded_keywords[i]).contains("|changeling|")
                    || (get(&c.bits_also_a, i)
                        && pg_match(&ctx.re.outlaw_given, &ctx.joined_tuple(c.p_f_tilde[i])));
                if matched {
                    set_bit(out, i);
                }
            }
        }
        "commander" => {
            let cmd_bit = format_bit("commander").unwrap();
            for (i, &banned) in extra.legalities_banned.iter().enumerate() {
                if (get(&ctx.leader_bits, i) || get(&ctx.background_bits, i))
                    && banned & cmd_bit == 0
                {
                    set_bit(out, i);
                }
            }
        }
        "brawler" => {
            let brawl_bit = format_bit("brawl").unwrap();
            let cbrawl_bit = format_bit("competitivebrawl").unwrap();
            for i in 0..n {
                if (get(&ctx.leader_bits, i) || get(&ctx.planeswalker_bits, i))
                    && extra.legalities_legal[i] & brawl_bit != 0
                    && extra.legalities_restricted[i] & cbrawl_bit == 0
                {
                    set_bit(out, i);
                }
            }
        }
        "duelcommander" => {
            let duel_bit = format_bit("duel").unwrap();
            for i in 0..n {
                if get(&ctx.leader_bits, i)
                    && extra.legalities_legal[i] & duel_bit != 0
                    && extra.legalities_restricted[i] & duel_bit == 0
                {
                    set_bit(out, i);
                }
            }
        }
        "oathbreaker" => {
            let ob_bit = format_bit("oathbreaker").unwrap();
            for (i, &legal) in extra.legalities_legal.iter().enumerate() {
                if get(&ctx.planeswalker_bits, i) && legal & ob_bit != 0 {
                    set_bit(out, i);
                }
            }
        }
        "partner" => {
            for (i, &kw) in c.p_folded_keywords.iter().enumerate() {
                let tf = ctx.tl(i);
                if tf & TL_LEGENDARY_FRONT == 0 {
                    continue;
                }
                let kws = ctx.text(kw);
                let has_pairing = kws.contains("|partner|")
                    || kws.contains("|partnerwith|")
                    || kws.contains("|chooseabackground|")
                    || kws.contains("|doctorscompanion|");
                if has_pairing || get(&ctx.background_bits, i) || tf & TL_DOCTOR_FRONT != 0 {
                    set_bit(out, i);
                }
            }
        }
        _ => {
            // Promo types (`PROMO_TYPES` in is-words.ts strips underscores: word.replaceAll("_", ""))
            let promo_type = val.replace('_', "");
            if let Some(promo_id) = extra.promos.get(&promo_type) {
                for i in 0..n {
                    if ctx.has_promo_type(i, promo_id) {
                        set_bit(out, i);
                    }
                }
            }
        }
    }
    Ok(())
}

fn contains_bar_keyword(kws: &str, kw: &str) -> bool {
    let kb = kws.as_bytes();
    let nb = kw.as_bytes();
    if nb.is_empty() || kb.len() < nb.len() + 2 {
        return false;
    }
    let mut pos = 0;
    while let Some(bar) = memchr::memchr(b'|', &kb[pos..]) {
        let start = pos + bar + 1;
        if start + nb.len() < kb.len()
            && &kb[start..start + nb.len()] == nb
            && kb[start + nb.len()] == b'|'
        {
            return true;
        }
        pos = start;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collector_number_digit_extraction_and_order_match_postgres() {
        assert_eq!(first_number_digits("1a2"), Some("1"));
        assert_eq!(first_number_digits("0042s"), Some("42"));
        assert_eq!(first_number_digits("000"), Some(""));
        assert_eq!(first_number_digits("★"), None);
        assert_eq!(cmp_opt_digits(Some(""), Some("1")), Ordering::Less);
        assert_eq!(cmp_opt_digits(Some("9"), Some("10")), Ordering::Less);
        assert_eq!(
            cmp_opt_digits(Some("99999999999999999999"), None),
            Ordering::Less
        );
    }

    #[test]
    fn folds_keywords_and_normalizes_flavor_text() {
        assert_eq!(fold_letters_and_digits("Pavitr's Sevā"), "pavitrsseva");
        assert_eq!(fold_letters_and_digits("First strike"), "firststrike");
        assert_eq!(fold_letters_and_digits("Æther Vial"), "aethervial");
        assert_eq!(
            normalize_flavor("“Most Dragons!” — 42", &REGEXES.not_alnum),
            "mostdragons42"
        );
        assert_eq!(normalize_flavor("Café — «½»", &REGEXES.not_alnum), "café");
    }

    #[test]
    fn recognizes_hybrid_modal_and_ff_promos() {
        assert!(has_hybrid_symbol("{2/W}"));
        assert!(has_hybrid_symbol("{G/U/P}"));
        assert!(!has_hybrid_symbol("{W/P}"));
        assert!(is_modal_line("• Choose one —"));
        assert!(is_modal_line("+ {1}{R}: Escalate"));
        assert!(is_modal_line("{P}{P} — Pawprint"));
        assert!(!is_modal_line("{p} — lowercase"));
        assert!(is_ff_promo("ffxiv"));
        assert!(!is_ff_promo("ff"));
        assert!(!is_ff_promo("ff14"));
    }

    #[test]
    fn parallel_compute_ranks_matches_serial_with_nulls_and_ties() {
        use crate::intern::Strings;
        use crate::testing::blank_sections;

        let n = 1500;
        let mut strings = Strings::default();
        let names = ["Alpha", "Beta", "Gamma", "Delta"];
        let folded = ["alpha", "beta", "gamma", "delta"];
        let artists = ["alice", "bob", "carol"];
        let sets = ["lea", "m10", "znr"];
        let cns = ["1", "01", "2", "10", "10a", "★", "10-b", "002"];

        let name_ids: Vec<i32> = names.iter().map(|s| strings.intern(s)).collect();
        let folded_ids: Vec<i32> = folded.iter().map(|s| strings.intern(s)).collect();
        let artist_ids: Vec<i32> = artists.iter().map(|s| strings.intern(s)).collect();
        let set_ids: Vec<i32> = sets.iter().map(|s| strings.intern(s)).collect();
        let cn_ids_raw: Vec<i32> = cns.iter().map(|s| strings.intern(s)).collect();
        let (str_bytes, str_off, new_id) = strings.sorted();
        let map = |id: i32| new_id[id as usize] as i32;

        let (mut card, _) = blank_sections(n);
        for i in 0..n {
            card.p_name[i] = if i % 19 == 0 {
                -1
            } else {
                map(name_ids[i % name_ids.len()])
            };
            card.p_folded_name[i] = if i % 23 == 0 {
                -1
            } else {
                map(folded_ids[(i * 3) % folded_ids.len()])
            };
            card.p_folded_artist[i] = if i % 7 == 0 {
                -1
            } else {
                map(artist_ids[(i * 5) % artist_ids.len()])
            };
            card.p_set_code[i] = if i % 17 == 0 {
                -1
            } else {
                map(set_ids[(i * 2) % set_ids.len()])
            };
            card.p_collector_number[i] = if i % 11 == 0 {
                -1
            } else {
                map(cn_ids_raw[(i * 7) % cn_ids_raw.len()])
            };
        }

        let (r1, cn1) = compute_ranks(&card, &str_bytes, &str_off, 1);
        let (r2, cn2) = compute_ranks(&card, &str_bytes, &str_off, 2);
        let (r4, cn4) = compute_ranks(&card, &str_bytes, &str_off, 4);
        assert_eq!(
            (&r1.name, &r1.setnum, &r1.artist, &cn1),
            (&r2.name, &r2.setnum, &r2.artist, &cn2)
        );
        assert_eq!(
            (&r1.name, &r1.setnum, &r1.artist, &cn1),
            (&r4.name, &r4.setnum, &r4.artist, &cn4)
        );

        // Verify artist NULLs remain -1 and non-nulls start at 1.
        for i in 0..n {
            if card.p_folded_artist[i] < 0 {
                assert_eq!(r1.artist[i], -1);
            } else {
                assert!(r1.artist[i] >= 1);
            }
        }
        // Verify setnum_rank respects numeric collector ordering ("2" < "10", "01" < "2", digits < "★" < NULL).
        let id_of = |s: &str| pool_find(&str_off, &str_bytes, s.as_bytes()).unwrap();
        let rank_of = |set: &str, cn: Option<&str>| {
            let sid = id_of(set);
            let cid = cn.map_or(-1, id_of);
            (0..n)
                .find(|&i| card.p_set_code[i] == sid && card.p_collector_number[i] == cid)
                .map(|i| r1.setnum[i])
                .unwrap()
        };
        assert!(rank_of("lea", Some("01")) < rank_of("lea", Some("1")));
        assert!(rank_of("lea", Some("1")) < rank_of("lea", Some("2")));
        assert!(rank_of("lea", Some("2")) < rank_of("lea", Some("10")));
        assert!(rank_of("lea", Some("10")) < rank_of("lea", Some("10-b")));
        assert!(rank_of("lea", Some("10a")) < rank_of("lea", Some("★")));
        assert!(rank_of("lea", Some("★")) < rank_of("lea", None));
        assert!(rank_of("lea", None) < rank_of("m10", Some("01")));
    }

    #[test]
    fn parallel_fill_native_closed_matches_serial_and_errors_deterministically() {
        use crate::intern::Strings;
        use crate::plan::{Plan, Queries, StockQueries, Term};
        use crate::testing::blank_sections;

        let n: usize = 4200;
        let words = n.div_ceil(64);
        let mut strings = Strings::default();
        let tl_creature = strings.intern("Legendary Creature — Elf Wizard");
        let tl_land = strings.intern("Basic Land — Forest");
        let tl_pw = strings.intern("Legendary Planeswalker — Jace");
        let tl_bg = strings.intern("Legendary Enchantment — Background");
        let lay_normal = strings.intern("normal");
        let lay_token = strings.intern("token");
        let cn_1 = strings.intern("1");
        let cn_2 = strings.intern("2");
        let artist_a = strings.intern("artist a");
        let kw_empty = strings.intern("||");
        let kw_partner = strings.intern("|partner|flying|");
        let (str_bytes, str_off, new_id) = strings.sorted();
        let m = |id: i32| new_id[id as usize] as i32;

        let (mut card, _) = blank_sections(n);
        card.str_flags = vec![0u8; str_off.len() - 1];
        card.card_key = (0..100u32).map(|k| [k as u8; 16]).collect();
        card.card_sets = vec![1; 100];
        card.bits_shown = vec![u64::MAX; words];
        let mut extra = ExtraPrintingData::with_capacity(n);
        let f_2015 = extra.frames.intern("2015");
        let f_1997 = extra.frames.intern("1997");
        let modern_bit = format_bit("modern").unwrap();
        let cmd_bit = format_bit("commander").unwrap();
        for i in 0..n {
            card.p_card[i] = (i % 100) as u32;
            card.p_type_line[i] = match i % 4 {
                0 => m(tl_creature),
                1 => m(tl_land),
                2 => m(tl_pw),
                _ => m(tl_bg),
            };
            card.p_layout[i] = if i % 10 == 0 {
                m(lay_token)
            } else {
                m(lay_normal)
            };
            card.p_collector_number[i] = if i % 2 == 0 { m(cn_1) } else { m(cn_2) };
            card.p_folded_artist[i] = if i % 3 == 0 { m(artist_a) } else { -1 };
            card.p_folded_keywords[i] = if i % 5 == 0 {
                m(kw_partner)
            } else {
                m(kw_empty)
            };
            card.p_rarity_place[i] = (i % 6) as i32 + 1;
            card.p_price_nonfoil[i] = ((i % 7) * 100) as i64;
            card.p_released[i] = 2020_0101 + (i % 5) as i32;
            card.p_illus_off[i] = i as u32;
            card.p_illus_items.push((i % 20) as u32);
            extra.flags.push(if i % 2 == 0 {
                FLAG_FOIL_TEST
            } else {
                FLAG_REPRINT
            });
            extra.frame.push(if i % 2 == 0 { f_2015 } else { f_1997 });
            extra.security_stamp.push(u16::MAX);
            extra.meld_role.push(MELD_NONE);
            extra.face_layouts.push(0);
            extra.frame_effects.push(0);
            extra.promo_off.push(0);
            extra.present_fields.push(0);
            extra
                .legalities_legal
                .push(if i % 3 == 0 { modern_bit } else { 0 });
            extra
                .legalities_banned
                .push(if i % 11 == 0 { cmd_bit } else { 0 });
            extra.legalities_restricted.push(0);
        }
        card.p_illus_off[n] = n as u32;
        const FLAG_FOIL_TEST: u32 = FLAG_FINISH_FOIL | FLAG_FULL_ART;

        let keys = [
            "f|:|modern",
            "r|:|rare",
            "r|>=|mythic",
            "frame|:|new",
            "cheapest|:|usd",
            "new|:|art",
            "new|:|artist",
            "new|:|frame",
            "is|:|foil",
            "is|:|reprint",
            "is|:|permanent",
            "is|:|historic",
            "is|:|spell",
            "is|:|party",
            "is|:|commander",
            "is|:|oathbreaker",
            "is|:|partner",
            "is|:|token",
        ];
        let plan = Plan {
            version: 1,
            fallback_time_zone: "UTC".into(),
            hidden_tags: Vec::new(),
            land_lists: HashMap::new(),
            queries: Queries {
                printing_ids: String::new(),
                printings: String::new(),
                sets: String::new(),
                card_prices: String::new(),
                printing_ranks: String::new(),
                print_counts: String::new(),
                illustration_counts: String::new(),
                digital_printings: None,
                keywords: String::new(),
                card_types: String::new(),
                tags: String::new(),
                taggings: String::new(),
                card_names: String::new(),
                name_words: String::new(),
                name_word_keys: String::new(),
                name_keys: String::new(),
                stock: StockQueries {
                    shops: String::new(),
                    lines: String::new(),
                },
            },
            terms: keys
                .iter()
                .map(|&k| Term {
                    key: k.into(),
                    sql: String::new(),
                    native: true,
                })
                .collect(),
        };
        let sets = Sets {
            id: Vec::new(),
            code: Vec::new(),
            name: Vec::new(),
            squashed: Vec::new(),
            kind: Vec::new(),
            released: Vec::new(),
            block_code: Vec::new(),
            parent: Vec::new(),
            promo: Vec::new(),
            promo_like: Vec::new(),
            current: Vec::new(),
            held_alone: Vec::new(),
        };

        let run = |jobs: usize| {
            let mut truths = vec![0u64; plan.terms.len() * words];
            fill_native_closed(
                &card,
                &str_bytes,
                &str_off,
                &[],
                &[0],
                &[],
                &[0],
                &sets,
                &extra,
                &plan,
                &mut truths,
                jobs,
            )
            .unwrap();
            truths
        };
        let t1 = run(1);
        let t2 = run(2);
        let t4 = run(4);
        assert_eq!(t1, t2);
        assert_eq!(t1, t4);

        // Multiple invalid keys must deterministically report the earliest term's error.
        let mut bad_plan = plan;
        bad_plan.terms[1].key = "bogus_first|:|x".into();
        bad_plan.terms[10].key = "bogus_second|:|y".into();
        let mut bad_truths = vec![0u64; bad_plan.terms.len() * words];
        let err = fill_native_closed(
            &card,
            &str_bytes,
            &str_off,
            &[],
            &[0],
            &[],
            &[0],
            &sets,
            &extra,
            &bad_plan,
            &mut bad_truths,
            4,
        )
        .unwrap_err();
        assert!(err.0.contains("bogus_first"), "{err}");

        // Out-of-range type_line string ID returns a clean error instead of panicking.
        let mut oob_card = card;
        oob_card.p_type_line[0] = (str_off.len() - 1) as i32;
        let mut oob_truths = vec![0u64; bad_plan.terms.len() * words];
        let oob_err = fill_native_closed(
            &oob_card,
            &str_bytes,
            &str_off,
            &[],
            &[0],
            &[],
            &[0],
            &sets,
            &extra,
            &bad_plan,
            &mut oob_truths,
            4,
        )
        .unwrap_err();
        assert!(oob_err.0.contains("out of bounds"), "{oob_err}");
    }
}
