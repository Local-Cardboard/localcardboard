//! The name suggester's keys and the spellings they hash: deletes, sound, consonant
//! skeleton and American spelling. Each function gives the same bytes as its namesake in
//! src/lib/search/suggest-keys.ts, so the keys the import stores and the keys built here
//! match.
//!
//! Texts are folded or spaced names: a-z, 0-9 and spaces. Other bytes never panic, and
//! each byte counts as one letter.

/// Each key text keeps at most this many letters, and so does each delete's word.
pub const MOST_KEY_LETTERS: usize = 64;

/// A key's kind is its top byte, so keys of two kinds never meet.
pub mod kind {
    pub const WORD_DELETE: u8 = 1;
    pub const PREFIX_DELETE: u8 = 2;
    pub const WORD_PHONETIC: u8 = 3;
    pub const WORD_SKELETON: u8 = 4;
    pub const SKELETON_DELETE: u8 = 5;
    pub const TRIGRAM: u8 = 6;
    pub const NAME_DELETE: u8 = 7;
    pub const NAME_PHONETIC: u8 = 8;
    pub const NAME_SKELETON: u8 = 9;
    pub const ACRONYM: u8 = 10;
}

const FNV_START: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
const HASH_BITS: u32 = 56;

/// The 64-bit key suggestKey gives: kind in the top byte, FNV-1a 64 of the bytes below.
pub fn key(kind: u8, text: &[u8]) -> u64 {
    let mut hash = FNV_START;
    for &byte in text {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    (u64::from(kind) << HASH_BITS) | (hash & ((1 << HASH_BITS) - 1))
}

fn kept(word: &[u8]) -> &[u8] {
    &word[..word.len().min(MOST_KEY_LETTERS)]
}

/// Calls f with each text deletes1 gives, in its order.
/// The word is cut to its first 64 letters first. Dropping either letter of a double gives
/// the same text, so only the first is dropped.
pub fn for_each_delete1(word: &[u8], mut f: impl FnMut(&[u8])) {
    let kept = kept(word);
    let n = kept.len();
    if n == 0 {
        return;
    }
    // The text without letter i. Each step puts back the letter before i.
    let mut text = [0u8; MOST_KEY_LETTERS];
    text[..n - 1].copy_from_slice(&kept[1..]);
    for i in 0..n {
        if i > 0 {
            text[i - 1] = kept[i - 1];
            if kept[i] == kept[i - 1] {
                continue;
            }
        }
        f(&text[..n - 1]);
    }
}

/// Calls f with each text deletes2 (suggest-plan.ts) gives, in its order.
/// The word is cut to its first 64 letters first. Like deletes1, a double gives one text.
pub fn for_each_delete2(word: &[u8], mut f: impl FnMut(&[u8])) {
    let kept = kept(word);
    let n = kept.len();
    let mut text = [0u8; MOST_KEY_LETTERS];
    for i in 0..n.saturating_sub(1) {
        if i > 0 && kept[i] == kept[i - 1] {
            continue;
        }
        // The text without letters i and j. Each step puts back the letter before j.
        text[..i].copy_from_slice(&kept[..i]);
        text[i..n - 2].copy_from_slice(&kept[i + 2..]);
        for j in i + 1..n {
            if j > i + 1 {
                text[j - 2] = kept[j - 1];
                if kept[j] == kept[j - 1] {
                    continue;
                }
            }
            f(&text[..n - 2]);
        }
    }
}

// Adds a letter while the key has room, as the TypeScript KeyLetters does.
fn add(out: &mut Vec<u8>, letter: u8) {
    if out.len() < MOST_KEY_LETTERS {
        out.push(letter);
    }
}

fn add_once(out: &mut Vec<u8>, letter: u8) {
    if out.last() != Some(&letter) {
        add(out, letter);
    }
}

fn is_vowel(letter: u8) -> bool {
    matches!(letter, b'a' | b'e' | b'i' | b'o' | b'u')
}

fn is_vowel_or_y(letter: u8) -> bool {
    is_vowel(letter) || letter == b'y'
}

// None stands for the end of the word.
fn softens(letter: Option<u8>) -> bool {
    matches!(letter, Some(b'e' | b'i' | b'y'))
}

fn silent_first(start: &[u8]) -> bool {
    matches!(start, b"kn" | b"gn" | b"pn" | b"wr" | b"ps")
}

/// Clears out and writes magicPhonetic(word): the word spelled as it sounds.
pub fn magic_phonetic(word: &[u8], out: &mut Vec<u8>) {
    out.clear();
    if word == b"x" {
        out.push(b's');
        return;
    }
    let n = word.len();
    let mut i = 0;
    let start = &word[..n.min(2)];
    if silent_first(start) {
        i = 1;
    } else if start == b"ae" || start == b"oe" {
        add_once(out, b'e');
        i = 2;
    } else if start == b"rh" || start == b"wh" {
        add_once(out, start[0]);
        i = 2;
    } else if n >= 2 && word[0] == b'x' {
        add_once(out, b's');
        i = 1;
    }
    while i < n {
        let c = word[i];
        let next = word.get(i + 1).copied();
        let after = word.get(i + 2).copied();
        let next_is = |letter: u8| next == Some(letter);
        if c == b'p' && next_is(b'h') {
            add_once(out, b'f');
        } else if (c == b'a' || c == b'o') && next_is(b'e') {
            add_once(out, b'e');
        } else if c == b'q' && next_is(b'u') {
            add_once(out, b'k');
            add_once(out, b'w');
        } else if c == b'c' && (next_is(b'k') || next_is(b'h')) {
            add_once(out, b'k');
        } else if c == b's' && next_is(b'c') && softens(after) {
            add_once(out, b's');
        } else if c == b'g' && next_is(b'h') {
            if i == 0 || !is_vowel_or_y(word[i - 1]) {
                add_once(out, b'g');
            }
        } else if matches!(c, b't' | b's' | b'w') && next_is(b'h') {
            add_once(out, c);
        } else if c == b'd' && next_is(b'g') && softens(after) {
            add_once(out, b'j');
        } else if c == b'x' {
            add_once(out, b'k');
            add_once(out, b's');
            i += 1;
            continue;
        } else if matches!(c, b'c' | b'g' | b'q' | b'z' | b'y') {
            add_once(out, sound_alone(c, next));
            i += 1;
            continue;
        } else if (c == b'a' || c == b'o') && (next_is(b'w') || next_is(b'u')) {
            add_once(out, b'o');
        } else if (c == b'e' && matches!(next, Some(b'i' | b'y' | b'a' | b'e')))
            || (c == b'i' && next_is(b'e'))
        {
            add_once(out, b'i');
        } else if c == b'a' && next_is(b'i') {
            add_once(out, b'e');
        } else if i + 2 == n
            && ((c == b'l' && next_is(b'e')) || ((c == b'a' || c == b'e') && next_is(b'l')))
        {
            add_once(out, b'l');
            break;
        } else {
            add_once(out, c);
            i += 1;
            continue;
        }
        i += 2;
    }
}

// The sound of c, g, q, z or y on its own.
fn sound_alone(c: u8, next: Option<u8>) -> u8 {
    match c {
        b'c' if softens(next) => b's',
        b'c' | b'q' => b'k',
        b'g' if softens(next) => b'j',
        b'z' => b's',
        b'y' => b'i',
        _ => c,
    }
}

/// Clears out and writes consonantSkeleton(word): its first sound, then its consonants.
pub fn consonant_skeleton(word: &[u8], out: &mut Vec<u8>) {
    out.clear();
    if word == b"x" {
        out.push(b's');
        return;
    }
    let n = word.len();
    let mut i = 0;
    let start = &word[..n.min(2)];
    if start == b"ae" || start == b"oe" {
        add_once(out, b'e');
        i = 2;
    } else if n >= 2 && word[0] == b'x' {
        add_once(out, b's');
        i = 1;
    }
    while i < n {
        let c = word[i];
        let next = word.get(i + 1).copied();
        if c == b'p' && next == Some(b'h') {
            add_once(out, b'f');
            i += 2;
        } else if c == b'c' && matches!(next, Some(b'k' | b'h')) {
            add_once(out, b'k');
            i += 2;
        } else if c == b'x' {
            add_once(out, b'k');
            add_once(out, b's');
            i += 1;
        } else {
            add_once(out, skeleton_letter(c));
            i += 1;
        }
    }
    // Keep the first sound, then drop the vowels after it.
    let mut kept = 1;
    for at in 1..out.len() {
        if !is_vowel(out[at]) {
            out[kept] = out[at];
            kept += 1;
        }
    }
    out.truncate(kept);
}

fn skeleton_letter(c: u8) -> u8 {
    match c {
        b'c' | b'q' => b'k',
        b'z' => b's',
        b'y' => b'i',
        _ => c,
    }
}

struct BritishGroup {
    // The group's spellings are tried only when the text holds one of these.
    holds: &'static [&'static [u8]],
    // British, then American. No American spelling is longer than its British one.
    spellings: &'static [(&'static [u8], &'static [u8])],
}

const BRITISH_SPELLINGS: [BritishGroup; 3] = [
    BritishGroup {
        holds: &[b"ou"],
        spellings: &[
            (b"plough", b"plow"),
            (b"armour", b"armor"),
            (b"harbour", b"harbor"),
            (b"honour", b"honor"),
            (b"vigour", b"vigor"),
            (b"colour", b"color"),
            (b"favour", b"favor"),
            (b"flavour", b"flavor"),
            (b"valour", b"valor"),
            (b"rumour", b"rumor"),
            (b"saviour", b"savior"),
        ],
    },
    BritishGroup {
        holds: &[b"re"],
        spellings: &[
            (b"manoeuvre", b"maneuver"),
            (b"sceptre", b"scepter"),
            (b"spectre", b"specter"),
            (b"centre", b"center"),
            (b"theatre", b"theater"),
        ],
    },
    BritishGroup {
        holds: &[b"ey", b"ll", b"ce", b"ef"],
        spellings: &[
            (b"defence", b"defense"),
            (b"jewelled", b"jeweled"),
            (b"artefact", b"artifact"),
            (b"grey", b"gray"),
        ],
    },
];

/// britishNormalize: a text in American spelling, as most of Magic's names are printed.
/// Some(spelling) writes it to out and returns true. Null returns false, and out then holds
/// nothing useful.
pub fn british_normalize(folded: &[u8], out: &mut Vec<u8>) -> bool {
    out.clear();
    if folded.len() < 4 || folded.len() > MOST_KEY_LETTERS {
        return false;
    }
    out.extend_from_slice(folded);
    for group in &BRITISH_SPELLINGS {
        if !group
            .holds
            .iter()
            .any(|pair| folded.windows(2).any(|w| w == *pair))
        {
            continue;
        }
        for &(british, american) in group.spellings {
            replace_all(out, british, american);
        }
    }
    out.as_slice() != folded
}

// JavaScript's replaceAll, in place. It works left to right, so it needs the new text to
// be no longer than the old.
fn replace_all(text: &mut Vec<u8>, old: &[u8], new: &[u8]) {
    let (mut read, mut write) = (0, 0);
    while read < text.len() {
        if text[read..].starts_with(old) {
            text[write..write + new.len()].copy_from_slice(new);
            read += old.len();
            write += new.len();
        } else {
            text[write] = text[read];
            read += 1;
            write += 1;
        }
    }
    text.truncate(write);
}

/// The first letter magic_phonetic would give, worked out without the rest
/// (soundFirstLetter in suggest-rank.ts). None stands for its empty string.
pub fn sound_first_letter(word: &[u8]) -> Option<u8> {
    let n = word.len();
    let mut i = 0;
    if n >= 2 {
        let start = &word[..2];
        if silent_first(start) {
            i = 1;
        } else if start == b"ae" || start == b"oe" {
            return Some(b'e');
        } else if start == b"rh" {
            return Some(b'r');
        } else if start == b"wh" {
            return Some(b'w');
        } else if word[0] == b'x' {
            return Some(b's');
        }
    } else if word.first() == Some(&b'x') {
        return Some(b's');
    }
    while i < n {
        let c = word[i];
        let next = word.get(i + 1).copied();
        let after = word.get(i + 2).copied();
        let next_is = |letter: u8| next == Some(letter);
        let letter = match c {
            b'p' if next_is(b'h') => b'f',
            b'a' | b'o' if next_is(b'e') => b'e',
            b'q' if next_is(b'u') => b'k',
            b'c' if next_is(b'k') || next_is(b'h') => b'k',
            b's' if next_is(b'c') && softens(after) => b's',
            b'g' if next_is(b'h') => {
                if i > 0 && is_vowel_or_y(word[i - 1]) {
                    i += 2;
                    continue;
                }
                b'g'
            }
            b't' | b's' | b'w' if next_is(b'h') => c,
            b'd' if next_is(b'g') && softens(after) => b'j',
            b'x' => b'k',
            b'c' | b'g' | b'q' | b'z' | b'y' => sound_alone(c, next),
            b'a' | b'o' if next_is(b'w') || next_is(b'u') => b'o',
            b'e' if matches!(next, Some(b'i' | b'y' | b'a' | b'e')) => b'i',
            b'i' if next_is(b'e') => b'i',
            b'a' if next_is(b'i') => b'e',
            b'l' if i + 2 == n && next_is(b'e') => b'l',
            b'a' | b'e' if i + 2 == n && next_is(b'l') => b'l',
            _ => c,
        };
        return Some(letter);
    }
    None
}

/// The first letter consonant_skeleton would give, worked out without the rest
/// (skeletonFirstLetter in suggest-rank.ts). None stands for its empty string.
pub fn skeleton_first_letter(word: &[u8]) -> Option<u8> {
    let &first = word.first()?;
    if word.len() >= 2 {
        match &word[..2] {
            b"ae" | b"oe" => return Some(b'e'),
            [b'x', _] => return Some(b's'),
            b"ph" => return Some(b'f'),
            b"ck" | b"ch" => return Some(b'k'),
            _ => {}
        }
    } else if first == b'x' {
        return Some(b's');
    }
    Some(skeleton_letter(first))
}

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod tests {
    use super::*;

    fn deletes1(word: &[u8]) -> Vec<String> {
        let mut out = Vec::new();
        for_each_delete1(word, |text| {
            out.push(String::from_utf8_lossy(text).into_owned())
        });
        out
    }

    fn deletes2(word: &[u8]) -> Vec<String> {
        let mut out = Vec::new();
        for_each_delete2(word, |text| {
            out.push(String::from_utf8_lossy(text).into_owned())
        });
        out
    }

    fn spelled(word: &[u8], encode: fn(&[u8], &mut Vec<u8>)) -> String {
        let mut out = Vec::new();
        encode(word, &mut out);
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn spells_words_as_the_typescript_does() {
        // Word, magicPhonetic, consonantSkeleton, from test/suggest-keys.test.ts.
        let encoded: [(&str, &str, &str); 21] = [
            ("thoughtseize", "totsise", "thghtss"),
            ("thotseize", "totsise", "thtss"),
            ("sceptre", "septre", "skptr"),
            ("brainstorm", "brenstorm", "brnstrm"),
            ("knight", "nit", "knght"),
            ("phyrexian", "fireksian", "frksn"),
            ("xenagos", "senagos", "sngs"),
            ("x", "s", "s"),
            ("quietus", "kwitus", "kts"),
            ("aetherflux", "eterfluks", "ethrflks"),
            ("wrath", "rat", "wrth"),
            ("psychosis", "sikosis", "pskss"),
            ("ghoul", "gol", "ghl"),
            ("dodge", "doje", "ddg"),
            ("science", "sinse", "sknk"),
            ("gaea", "gea", "g"),
            ("bookkeeper", "bokiper", "bkpr"),
            ("rhox", "roks", "rhks"),
            ("whirlwind", "wirlwind", "whrlwnd"),
            ("middle", "midl", "mdl"),
            ("cyclonicrift", "siklonikrift", "kklnkrft"),
        ];
        for (word, sound, skeleton) in encoded {
            let word = word.as_bytes();
            assert_eq!(spelled(word, magic_phonetic), sound);
            assert_eq!(spelled(word, consonant_skeleton), skeleton);
            assert_eq!(sound_first_letter(word), sound.bytes().next());
            assert_eq!(skeleton_first_letter(word), skeleton.bytes().next());
        }
        let long = "bcdfg".repeat(14);
        let kept = &"bkdfg".repeat(13)[..64];
        assert_eq!(spelled(long.as_bytes(), magic_phonetic), kept);
        assert_eq!(spelled(long.as_bytes(), consonant_skeleton), kept);
        assert_eq!(sound_first_letter(b""), None);
        assert_eq!(skeleton_first_letter(b""), None);
    }

    #[test]
    fn drops_letters_as_the_typescript_does() {
        assert_eq!(deletes1(b"boot"), ["oot", "bot", "boo"]);
        let middle = deletes1(b"middle");
        assert_eq!(middle, ["iddle", "mddle", "midle", "midde", "middl"]);
        assert_eq!(deletes2(b"boot"), ["ot", "oo", "bt", "bo"]);
        assert_eq!(deletes2(b"ab"), [""]);
        assert!(deletes2(b"a").is_empty());
        assert!(deletes1(b"").is_empty());
        let long = deletes1(&[b'a'; 70]);
        assert_eq!(long, ["a".repeat(63)]);
    }

    #[test]
    fn spells_british_words_the_american_way() {
        let american = |word: &str| {
            let mut out = Vec::new();
            british_normalize(word.as_bytes(), &mut out).then(|| String::from_utf8(out).unwrap())
        };
        assert_eq!(
            american("armourofshadows").as_deref(),
            Some("armorofshadows")
        );
        assert_eq!(american("manoeuvre").as_deref(), Some("maneuver"));
        assert_eq!(american("honourcentre").as_deref(), Some("honorcenter"));
        assert_eq!(american("jewelledlotus").as_deref(), Some("jeweledlotus"));
        assert_eq!(american("brainstorm"), None);
        assert_eq!(american("ore"), None);
        assert_eq!(american(&format!("colour{}", "s".repeat(59))), None);
    }

    #[test]
    fn hashes_keys_as_suggest_key_does() {
        // suggestKey(kind, text) from suggest-keys.ts.
        assert_eq!(key(kind::WORD_DELETE, b""), 140_347_043_685_212_965);
        assert_eq!(key(kind::TRIGRAM, b"sol"), 454_761_416_716_641_985);
        assert_eq!(key(kind::ACRONYM, b"brainstorm"), 781_450_038_141_070_532);
    }
}
