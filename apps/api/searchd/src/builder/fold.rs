//! Name folding, printing image JSON rendering, and JSONB array parsing matching
//! `apps/api/src/db/fold.ts`, `apps/api/src/db/schema.ts`, and
//! `apps/api/src/db/shown-printings.ts` character-for-character.

use serde_json::Value;
use unicode_normalization::UnicodeNormalization;

use crate::db::Uuid;
use crate::layout::{FINISH_ETCHED, FINISH_FOIL, FINISH_NONFOIL};
use crate::{Error, Result};

/// Mirrors `rarityPlace` in `apps/api/src/db/search/sql-helpers.ts` (1-based, `-1` for NULL).
pub fn rarity_place(rarity: Option<&str>) -> i32 {
    match rarity {
        Some("common") => 1,
        Some("uncommon") => 2,
        Some("rare") => 3,
        Some("special") => 4,
        Some("mythic") => 5,
        Some("bonus") => 6,
        _ => -1,
    }
}

/// 1-based place of each 5-bit colour value in `COLOUR_ORDER` (`apps/api/src/db/search/order.ts`).
const COLOUR_PLACE_TABLE: [i32; 32] = {
    const ORDER: [usize; 32] = [
        1, 2, 4, 8, 16, 3, 6, 12, 24, 17, 5, 10, 20, 9, 18, 7, 14, 28, 25, 19, 21, 11, 22, 13, 26,
        15, 30, 29, 27, 23, 31, 0,
    ];
    let mut table = [-1; 32];
    let mut i = 0;
    while i < 32 {
        table[ORDER[i]] = (i + 1) as i32;
        i += 1;
    }
    table
};

#[inline]
fn colour_order_place(bits: Option<i32>) -> Option<i32> {
    let b = usize::try_from(bits?).ok()?;
    COLOUR_PLACE_TABLE.get(b).copied().filter(|&p| p >= 0)
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// Mirrors `split_part(type_line, ' // ', 1) LIKE '%Land%' AND ... ~* '\m(Land)\M'`.
fn front_is_land(type_line: Option<&str>) -> bool {
    let Some(line) = type_line else {
        return false;
    };
    let front = line.split(" // ").next().unwrap_or("");
    if !front.contains("Land") {
        return false;
    }
    let bytes = front.as_bytes();
    for (idx, w) in bytes.windows(4).enumerate() {
        if w.eq_ignore_ascii_case(b"land") {
            let before_ok = front[..idx]
                .chars()
                .next_back()
                .is_none_or(|c| !is_word_char(c));
            let after_ok = front[idx + 4..]
                .chars()
                .next()
                .is_none_or(|c| !is_word_char(c));
            if before_ok && after_ok {
                return true;
            }
        }
    }
    false
}

/// Mirrors `colourPlace` in `apps/api/src/db/search/order.ts`.
pub fn colour_place(
    type_line: Option<&str>,
    front_colour: Option<i16>,
    color_identity: Option<i32>,
) -> i32 {
    if front_is_land(type_line) {
        colour_order_place(color_identity).map_or(-1, |p| 64 + p)
    } else if let Some(fc) = front_colour.filter(|&c| c != 0) {
        colour_order_place(Some(i32::from(fc))).unwrap_or(-1)
    } else {
        colour_order_place(color_identity).map_or(-1, |p| 32 + p)
    }
}

/// Mirrors `RESULT_KEYS.art` in `apps/api/src/db/search/engine.ts`:
/// `illustration_ids::text || same_face_illus::text`.
pub fn format_art_key(out: &mut String, illus: &[Option<Uuid>], same_face_illus: bool) {
    use std::fmt::Write;
    out.clear();
    out.push('{');
    for (idx, id) in illus.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        match id {
            Some(id) => write!(out, "{id}").unwrap(),
            None => out.push_str("NULL"),
        }
    }
    out.push('}');
    out.push_str(if same_face_illus { "true" } else { "false" });
}

/// Characters dropped by `DROPPED_FROM_NAMES` in `apps/api/src/db/fold.ts`.
const ASCII_DROPPED: u128 = {
    let bytes = b" !\"$%&'()*,-./:;<>?@[\\]_`{|}";
    let mut mask = 0u128;
    let mut i = 0;
    while i < bytes.len() {
        mask |= 1u128 << bytes[i];
        i += 1;
    }
    mask
};

#[inline]
fn is_dropped_ascii(b: u8) -> bool {
    b < 128 && (ASCII_DROPPED >> b) & 1 != 0
}

#[inline]
fn is_dropped_char(c: char) -> bool {
    if c.is_ascii() {
        return is_dropped_ascii(c as u8);
    }
    matches!(
        c,
        '\u{0085}' // NEXT LINE
        | '\u{00a1}' // ¡
        | '\u{00ab}' // «
        | '\u{00ae}' // ®
        | '\u{00bb}' // »
        | '\u{00bf}' // ¿
        | '\u{200b}' // ZERO WIDTH SPACE
        | '\u{2011}' // NON-BREAKING HYPHEN
        | '\u{2013}' // –
        | '\u{2014}' // —
        | '\u{2018}' // ‘
        | '\u{2019}' // ’
        | '\u{201c}' // “
        | '\u{201d}' // ”
        | '\u{2026}' // …
        | '\u{3001}' // 、
        | '\u{a789}' // ꞉
    )
}

/// Replaces letters that `lettersAsReadInSql` + `unaccentedLower`'s `[Ææ] -> 'ae'` map
/// before NFD decomposition.
fn push_letter_as_read(out: &mut String, c: char) {
    match c {
        'Æ' | 'æ' => out.push_str("ae"),
        'ð' | 'Ð' | 'đ' | 'Đ' => out.push('d'),
        'ø' | 'Ø' => out.push('o'),
        'þ' | 'Þ' => out.push_str("th"),
        'ß' | 'ẞ' => out.push_str("ss"),
        'ħ' | 'Ħ' => out.push('h'),
        'ı' => out.push('i'),
        'ĳ' | 'Ĳ' => out.push_str("ij"),
        'ĸ' => out.push('k'),
        'ŀ' | 'Ŀ' | 'ł' | 'Ł' => out.push('l'),
        'ŉ' => out.push('n'),
        'ŋ' | 'Ŋ' => out.push_str("ng"),
        'œ' | 'Œ' => out.push_str("oe"),
        'ŧ' | 'Ŧ' => out.push('t'),
        other => out.push(other),
    }
}

/// Matches Postgres `lower(... COLLATE pg_c_utf8)` (1-to-1 simple lowercase):
/// `İ` (U+0130) lowers to `'i'` (not `"i\u{0307}"`), and `Σ` always lowers to `'σ'`.
#[inline]
fn push_pg_lower(out: &mut String, c: char) {
    if c.is_ascii() {
        out.push((c as u8).to_ascii_lowercase() as char);
        return;
    }
    if c == '\u{0130}' {
        out.push('i');
        return;
    }
    for lc in c.to_lowercase() {
        out.push(lc);
    }
}

/// Mirrors `nameLowered` in `apps/api/src/db/fold.ts`:
/// `lettersAsReadInSql`, `[Ææ] -> 'ae'`, NFD, strip `\u{0300}..=\u{036f}`, `lower()`.
fn name_lowered_into(text: &str, out: &mut String) {
    out.clear();
    if text.is_ascii() {
        out.reserve(text.len());
        for b in text.bytes() {
            out.push(b.to_ascii_lowercase() as char);
        }
        return;
    }
    let mut pre = String::with_capacity(text.len() + 8);
    for c in text.chars() {
        push_letter_as_read(&mut pre, c);
    }
    out.reserve(pre.len());
    for c in pre.nfd() {
        if matches!(c, '\u{0300}'..='\u{036f}') {
            continue;
        }
        push_pg_lower(out, c);
    }
}

/// Mirrors `nameAsMatched` in `apps/api/src/db/fold.ts`.
pub fn name_as_matched(text: &str) -> String {
    if text.is_ascii() {
        let mut out = String::with_capacity(text.len());
        for b in text.bytes() {
            let lower = b.to_ascii_lowercase();
            if !is_dropped_ascii(lower) {
                out.push(lower as char);
            }
        }
        return out;
    }
    let mut lowered = String::new();
    name_lowered_into(text, &mut lowered);
    lowered.chars().filter(|&c| !is_dropped_char(c)).collect()
}

/// Mirrors `foldName` in `apps/api/src/db/fold.ts`.
pub fn fold_name(text: &str) -> String {
    if text.is_ascii() {
        let mut out = String::with_capacity(text.len());
        for b in text.bytes() {
            let lower = b.to_ascii_lowercase();
            if lower.is_ascii_lowercase() || lower.is_ascii_digit() {
                out.push(lower as char);
            }
        }
        return out;
    }
    let mut lowered = String::new();
    name_lowered_into(text, &mut lowered);
    lowered
        .bytes()
        .filter(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        .map(|b| b as char)
        .collect()
}

/// Mirrors `phraseCaseFolded` in `apps/api/src/db/fold.ts`:
/// NFC (skipped for ASCII), `lower(... COLLATE pg_c_utf8)`, `replace(..., 'æ', 'ae')`.
pub fn phrase_case_folded(text: &str) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    let mut out = String::with_capacity(text.len() + 4);
    for c in text.nfc() {
        if c == 'Æ' || c == 'æ' {
            out.push_str("ae");
        } else {
            push_pg_lower(&mut out, c);
        }
    }
    out
}

/// Mirrors `exactNamesOf(cardPrinting, "name")` in `apps/api/src/db/schema.ts`.
///
/// `name_matched` must equal `name_as_matched(name)`.
pub fn exact_names(
    name: &str,
    name_matched: &str,
    face_names: Option<&[Option<&str>]>,
) -> Vec<String> {
    // `FACE_BREAK` is '\x1f', which is never dropped or modified by `name_as_matched`.
    let mut faces = name.replace(" // ", "\x1f");
    if let Some(face_names) = face_names {
        for face in face_names.iter().flatten() {
            faces.push('\x1f');
            faces.push_str(face);
        }
    }
    let matched_faces = name_as_matched(&faces);
    let mut out = Vec::new();
    // Postgres `string_to_array('', '\x1f')` returns `{}` (empty array), not `{""}`.
    if !matched_faces.is_empty() {
        for part in matched_faces.split('\x1f') {
            out.push(part.to_owned());
        }
    }
    out.push(name_matched.to_owned());
    out
}

/// Mirrors `flavorNameOf(cardPrinting)` in `apps/api/src/db/schema.ts` and the three
/// flavor-name columns in `closed-sql.ts`:
/// `(flavor_folded, flavor_whole_matched, flavor_front_phrase)`.
pub fn flavor_fields(
    flavor_present: bool,
    own_flavor_name: Option<&str>,
    face_flavor_names: Option<&[Option<&str>]>,
) -> (Option<String>, Option<String>, Option<String>) {
    let own = own_flavor_name.filter(|s| !s.is_empty());
    let joined_faces = face_flavor_names.and_then(|faces| {
        let mut buf = String::new();
        for face in faces.iter().flatten() {
            buf.push_str(" // ");
            buf.push_str(face);
        }
        // Postgres `NULLIF(substr(buf, 5), '')` drops the leading 4-byte " // ".
        if buf.len() > 4 {
            Some(buf[4..].to_owned())
        } else {
            None
        }
    });
    let whole: Option<&str> = own.or(joined_faces.as_deref());
    let face0 = face_flavor_names.and_then(|faces| faces.first().copied().flatten());
    let front: Option<&str> = own.or(face0);

    let flavor_folded = if flavor_present {
        whole.map(fold_name)
    } else {
        None
    };
    let flavor_whole_matched = whole.map(name_as_matched);
    let flavor_front_phrase = front.map(phrase_case_folded);
    (flavor_folded, flavor_whole_matched, flavor_front_phrase)
}

/// Writes a JSON string escaped identically to Postgres `escape_json` / `serde_json`.
fn push_pg_json_str(out: &mut Vec<u8>, s: &str) {
    serde_json::to_writer(&mut *out, s).expect("writing JSON string to Vec<u8> cannot fail");
}

/// Writes a JSON value as Postgres `json_build_object` formats a `jsonb` value (`uris->key`).
/// For `thumb`/`grid`/`display` this is almost always a JSON string or `null`.
fn push_pg_json_value(out: &mut Vec<u8>, v: Option<&Value>) {
    match v {
        None | Some(Value::Null) => out.extend_from_slice(b"null"),
        Some(Value::String(s)) => push_pg_json_str(out, s),
        Some(other) => {
            serde_json::to_writer(&mut *out, other)
                .expect("writing JSON value to Vec<u8> cannot fail");
        }
    }
}

fn push_image_entry(
    out: &mut Vec<u8>,
    face: usize,
    name: &str,
    uris: &serde_json::Map<String, Value>,
) {
    use std::io::Write;
    out.extend_from_slice(b"{\"face\" : ");
    write!(out, "{face}").unwrap();
    out.extend_from_slice(b", \"name\" : ");
    push_pg_json_str(out, name);
    out.extend_from_slice(b", \"urls\" : {\"thumb\" : ");
    push_pg_json_value(out, uris.get("thumb"));
    out.extend_from_slice(b", \"grid\" : ");
    push_pg_json_value(out, uris.get("grid"));
    out.extend_from_slice(b", \"display\" : ");
    push_pg_json_value(out, uris.get("display"));
    out.extend_from_slice(b"}}");
}

/// Mirrors `printingImagesJson::text` in `apps/api/src/db/shown-printings.ts`, including
/// Postgres `json_agg(json_build_object(...))` formatting (`" : "` and `", "`).
///
/// Writes into `out` and returns `Ok(true)` if at least one image entry was emitted, or
/// `Ok(false)` (leaving `out` empty) when Postgres returns SQL `NULL`.
pub fn render_printing_images(
    out: &mut Vec<u8>,
    printing_name: &str,
    img_is_card: bool,
    img_or_faces: Option<&str>,
) -> Result<bool> {
    out.clear();
    let Some(raw) = img_or_faces else {
        return Ok(false);
    };
    let parsed: Value = serde_json::from_str(raw)
        .map_err(|e| Error(format!("parsing printing image JSON: {e}")))?;
    if img_is_card {
        let Some(uris) = parsed.as_object() else {
            return Ok(false);
        };
        if uris.get("grid").is_none_or(Value::is_null) {
            return Ok(false);
        }
        out.push(b'[');
        push_image_entry(out, 0, printing_name, uris);
        out.push(b']');
        return Ok(true);
    }
    let Some(faces) = parsed.as_array() else {
        return Ok(false);
    };
    let mut emitted = false;
    for (position, part) in faces.iter().enumerate() {
        let Some(uris) = part.get("image_uris").and_then(Value::as_object) else {
            continue;
        };
        if uris.get("grid").is_none_or(Value::is_null) {
            continue;
        }
        let owned_name;
        let face_name = match part.get("name") {
            Some(Value::String(s)) if !s.is_empty() => s.as_str(),
            Some(Value::Null) | Some(Value::String(_)) | None => printing_name,
            Some(other) => {
                owned_name = value_as_pg_text(other);
                if owned_name.is_empty() {
                    printing_name
                } else {
                    owned_name.as_str()
                }
            }
        };
        if !emitted {
            out.push(b'[');
            emitted = true;
        } else {
            out.extend_from_slice(b", ");
        }
        push_image_entry(out, position, face_name, uris);
    }
    if emitted {
        out.push(b']');
    }
    Ok(emitted)
}

fn value_as_pg_text(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::Bool(b) => if *b { "true" } else { "false" }.to_owned(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// Fast path for a JSON array of plain unescaped strings like `["{2}{R}"]` or `["paper", "mtgo"]`.
/// Returns `None` if it encounters escapes, non-strings, or non-arrays (caller falls back to
/// `serde_json`).
fn fast_plain_string_array<'a>(raw: &'a str, out: &mut Vec<Option<&'a str>>) -> Option<()> {
    let bytes = raw.as_bytes();
    if bytes.first() != Some(&b'[') || bytes.last() != Some(&b']') {
        return None;
    }
    out.clear();
    let mut i = 1;
    let end = bytes.len() - 1;
    while i < end && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i == end {
        return Some(());
    }
    loop {
        if i >= end || bytes[i] != b'"' {
            return None;
        }
        i += 1;
        let start = i;
        while i < end && bytes[i] != b'"' {
            if bytes[i] == b'\\' || bytes[i] < 0x20 {
                return None;
            }
            i += 1;
        }
        if i >= end {
            return None;
        }
        out.push(Some(&raw[start..i]));
        i += 1; // skip closing '"'
        while i < end && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i == end {
            return Some(());
        }
        if bytes[i] != b',' {
            return None;
        }
        i += 1;
        while i < end && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
    }
}

/// Mirrors `CASE WHEN jsonb_typeof(col) = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(col)) END`.
/// Calls `each` once per element if the JSON value is an array, returning `Ok(true)`.
/// Returns `Ok(false)` when `raw` is `None` or is not a JSON array.
pub fn visit_json_text_array(
    raw: Option<&str>,
    mut each: impl FnMut(Option<&str>),
) -> Result<bool> {
    let Some(raw) = raw else {
        return Ok(false);
    };
    let mut fast = Vec::new();
    if fast_plain_string_array(raw, &mut fast).is_some() {
        for item in fast {
            each(item);
        }
        return Ok(true);
    }
    let parsed: Value =
        serde_json::from_str(raw).map_err(|e| Error(format!("parsing JSON array: {e}")))?;
    let Value::Array(items) = parsed else {
        return Ok(false);
    };
    for item in items {
        match item {
            Value::Null => each(None),
            Value::String(s) => each(Some(&s)),
            other => {
                let text = value_as_pg_text(&other);
                each(Some(&text));
            }
        }
    }
    Ok(true)
}

/// Mirrors `finishes ? 'nonfoil'`, `finishes ? 'foil'`, `finishes ? 'etched'` from
/// `apps/api/src/db/prices.ts`.
pub fn parse_finishes_mask(raw: &str) -> Result<u8> {
    let mut mask = 0u8;
    let mut add = |item: &str| match item {
        "nonfoil" => mask |= FINISH_NONFOIL,
        "foil" => mask |= FINISH_FOIL,
        "etched" => mask |= FINISH_ETCHED,
        _ => {}
    };
    let mut fast = Vec::new();
    if fast_plain_string_array(raw, &mut fast).is_some() {
        for item in fast.into_iter().flatten() {
            add(item);
        }
        return Ok(mask);
    }
    let parsed: Value =
        serde_json::from_str(raw).map_err(|e| Error(format!("parsing finishes JSON: {e}")))?;
    match parsed {
        Value::Array(items) => {
            for item in items {
                if let Value::String(s) = item {
                    add(&s);
                }
            }
        }
        Value::Object(map) => {
            for key in map.keys() {
                add(key);
            }
        }
        _ => {}
    }
    Ok(mask)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folds_ascii_and_unicode_names_as_postgres_does() {
        assert_eq!(name_as_matched("Lightning Bolt"), "lightningbolt");
        assert_eq!(name_as_matched("+2 Mace"), "+2mace");
        assert_eq!(name_as_matched("Æther Vial"), "aethervial");
        assert_eq!(name_as_matched("Lim-Dûl's Vault"), "limdulsvault");
        assert_eq!(name_as_matched("Bjørn & Þran"), "bjornthran");
        assert_eq!(name_as_matched("Bö\u{0301}lt"), "bolt");
        assert_eq!(name_as_matched("Straße ẞ"), "strassess");
        assert_eq!(
            name_as_matched("Œuvre Ĳssel Ŋa Ŧest"),
            "oeuvreijsselngatest"
        );
        assert_eq!(name_as_matched("İΣ"), "iσ");
        assert_eq!(
            name_as_matched("a…«»¿¡®꞉、–—‘’“”\u{0085}\u{200b}\u{2011}b"),
            "ab"
        );

        assert_eq!(fold_name("+2 Mace!"), "2mace");
        assert_eq!(fold_name("Æther Vial"), "aethervial");
        assert_eq!(fold_name("Lim-Dûl's Vault"), "limdulsvault");

        assert_eq!(phrase_case_folded("ÆTHER VIAL"), "aether vial");
        assert_eq!(phrase_case_folded("Lim-Dûl"), "lim-dûl");
        assert_eq!(phrase_case_folded("A\u{0301}B"), "áb");
        assert_eq!(phrase_case_folded("İΣ ΑΣ"), "iσ ασ");
        assert_eq!(phrase_case_folded("Kelvin"), "kelvin");
    }

    #[test]
    fn splits_exact_names_including_multi_separator_faces() {
        assert_eq!(
            exact_names("Lightning Bolt", "lightningbolt", None),
            vec!["lightningbolt", "lightningbolt"]
        );
        assert_eq!(
            exact_names("Fire // Ice", "fireice", None),
            vec!["fire", "ice", "fireice"]
        );
        assert_eq!(
            exact_names(
                "A // B // C",
                "abc",
                Some(&[Some("A // B"), Some("C"), None, None, None]),
            ),
            vec!["a", "b", "c", "ab", "c", "abc"]
        );
        assert_eq!(exact_names("", "", None), vec![""]);
    }

    #[test]
    fn computes_flavor_fields() {
        assert_eq!(flavor_fields(false, None, None), (None, None, None));
        assert_eq!(
            flavor_fields(true, Some("Godzilla, King of the Monsters"), None),
            (
                Some("godzillakingofthemonsters".to_owned()),
                Some("godzillakingofthemonsters".to_owned()),
                Some("godzilla, king of the monsters".to_owned()),
            )
        );
        assert_eq!(
            flavor_fields(
                true,
                Some(""),
                Some(&[Some("Front Name"), Some("Back Name"), None, None, None]),
            ),
            (
                Some("frontnamebackname".to_owned()),
                Some("frontnamebackname".to_owned()),
                Some("front name".to_owned()),
            )
        );
        assert_eq!(
            flavor_fields(false, None, Some(&[Some(""), None, None, None, None])),
            (None, None, Some(String::new()))
        );
    }

    #[test]
    fn renders_printing_images_with_postgres_spacing() {
        let mut out = Vec::new();
        assert!(
            render_printing_images(
                &mut out,
                "Forest",
                true,
                Some(r#"{"thumb":"https://t","grid":"https://g","display":"https://d"}"#),
            )
            .unwrap()
        );
        assert_eq!(
            String::from_utf8(out.clone()).unwrap(),
            r#"[{"face" : 0, "name" : "Forest", "urls" : {"thumb" : "https://t", "grid" : "https://g", "display" : "https://d"}}]"#
        );

        assert!(
            render_printing_images(
                &mut out,
                "Front // Back",
                false,
                Some(
                    r#"[{"name":"Front"},{"name":"Back","image_uris":{"grid":"https://g2","display":"https://d2"}}]"#
                ),
            )
            .unwrap()
        );
        assert_eq!(
            String::from_utf8(out.clone()).unwrap(),
            r#"[{"face" : 1, "name" : "Back", "urls" : {"thumb" : null, "grid" : "https://g2", "display" : "https://d2"}}]"#
        );

        assert!(
            !render_printing_images(&mut out, "None", false, Some(r#"[{"name":"A"}]"#)).unwrap()
        );
        assert!(out.is_empty());
    }

    #[test]
    fn visits_json_text_arrays_and_finishes() {
        let mut items = Vec::new();
        assert!(
            visit_json_text_array(Some(r#"["{2}{R}", ""]"#), |s| {
                items.push(s.map(str::to_owned))
            })
            .unwrap()
        );
        assert_eq!(items, vec![Some("{2}{R}".to_owned()), Some(String::new())]);

        items.clear();
        assert!(
            visit_json_text_array(Some(r#"["a\"b", null, 3, true]"#), |s| {
                items.push(s.map(str::to_owned))
            })
            .unwrap()
        );
        assert_eq!(
            items,
            vec![
                Some("a\"b".to_owned()),
                None,
                Some("3".to_owned()),
                Some("true".to_owned()),
            ]
        );
        assert!(!visit_json_text_array(Some(r#"{"a":1}"#), |_| {}).unwrap());

        assert_eq!(
            parse_finishes_mask(r#"["nonfoil", "etched"]"#).unwrap(),
            FINISH_NONFOIL | FINISH_ETCHED
        );
        assert_eq!(parse_finishes_mask(r#"[]"#).unwrap(), 0);
    }

    #[test]
    fn computes_rarity_colour_and_art_key() {
        assert_eq!(rarity_place(Some("common")), 1);
        assert_eq!(rarity_place(Some("bonus")), 6);
        assert_eq!(rarity_place(Some("other")), -1);
        assert_eq!(rarity_place(None), -1);

        // White creature -> 1; colourless artifact with W identity -> 32 + 1;
        // Dryad Arbor (Land Creature — Forest Dryad, G=16 -> pos 5) -> 64 + 5 = 69;
        // "Highland" isn't a Land; back-face Land doesn't make front a Land.
        assert_eq!(colour_place(Some("Creature — Human"), Some(1), Some(1)), 1);
        assert_eq!(colour_place(Some("Artifact"), Some(0), Some(1)), 33);
        assert_eq!(
            colour_place(Some("Land Creature — Forest Dryad"), Some(16), Some(16)),
            69
        );
        assert_eq!(
            colour_place(Some("Creature — Highland"), Some(8), Some(8)),
            4
        );
        assert_eq!(colour_place(Some("Creature // Land"), Some(8), Some(8)), 4);

        let mut buf = String::new();
        format_art_key(&mut buf, &[], false);
        assert_eq!(buf, "{}false");
        format_art_key(&mut buf, &[Some(Uuid([0; 16]))], true);
        assert_eq!(buf, "{00000000-0000-0000-0000-000000000000}true");
    }
}
