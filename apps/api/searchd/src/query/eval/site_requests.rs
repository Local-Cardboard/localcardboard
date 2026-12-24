//! Two things the site sends that the daemon must read just as they were meant: the pair of
//! patterns for a card type, and numbers. `test/proofs/cross.test.ts` checks that the site
//! builds the patterns in `type-patterns.json`.

use std::fs;
use std::io::Cursor;

use serde_json::{Value, json};

use super::*;
use crate::protocol::read_frame;
use crate::query::{need_num, number};
use crate::testing::{blank_sections, open};

fn fixture(path: &str) -> Value {
    let path = format!("{}/../test/fixtures/{path}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap()
}

fn every_type() -> Vec<String> {
    let kinds = [
        "artifact-types",
        "battle-types",
        "card-types",
        "creature-types",
        "enchantment-types",
        "land-types",
        "planeswalker-types",
        "spell-types",
        "supertypes",
    ];
    let mut types: Vec<_> = (kinds.iter())
        .flat_map(|kind| {
            let catalog = fixture(&format!("scryfall/catalogs/{kind}.json"));
            let types = catalog["data"].as_array().unwrap().clone();
            types
                .into_iter()
                .map(|name| name.as_str().unwrap().to_lowercase())
        })
        .collect();
    types.sort();
    types.dedup();
    types
}

/// Without this a search for a type tries both patterns on every printing, which gives the
/// same cards slowly. The two types with a space or a dot take that way on purpose.
#[test]
fn reads_a_card_type_back_from_its_two_patterns() {
    let (card, stock) = blank_sections(1);
    let (_dir, loaded) = open(card, stock);
    let (card, stock) = (loaded.card_view(), loaded.stock());
    let clock = Clock::new(Duration::from_secs(60));
    let q = Q::new(&loaded, &card, &stock, &json!({ "today": 0 }), clock).unwrap();
    let patterns = fixture("type-patterns.json");
    let text = |key: &str| patterns[key].as_str().unwrap();
    let read = |words: &str| {
        let [line, given] = ["line", "given"].map(|key| {
            let src = text(key).replace(text("word"), words);
            let sent = json!({ "k": "re", "src": src, "icase": true, "minus": false });
            Matcher::read(&q, &sent).unwrap()
        });
        parse_type_known_words(&line, &given)
    };

    let types = every_type();
    assert!(types.len() > 400);
    let slow: Vec<_> = (types.iter())
        .filter(|name| read(&name.replace('.', r"\.")) != Some(vec![name.to_string()]))
        .collect();
    assert_eq!(slow, ["b.o.b.", "time lord"]);
    let quick: Vec<_> = (types.iter())
        .filter(|name| !slow.contains(name))
        .cloned()
        .collect();
    assert_eq!(read(&quick.join("|")), Some(quick));
}

/// The number as `JSON.stringify` writes it.
fn as_json(x: f64) -> String {
    if x == 0.0 {
        "0".to_owned()
    } else if (1e-6..1e21).contains(&x.abs()) {
        format!("{x}")
    } else {
        let text = format!("{x:e}");
        if text.contains("e-") {
            text
        } else {
            text.replace('e', "e+")
        }
    }
}

/// serde_json reads some numbers one step off without its `float_roundtrip` feature. A shop
/// at the edge of an area would then count in one engine and not in the other.
#[test]
fn reads_every_number_as_the_one_the_site_sent() {
    assert_eq!(as_json(-95.9928), "-95.9928");
    assert_eq!(as_json(1e-7), "1e-7");
    assert_eq!(as_json(1.5e300), "1.5e+300");
    let mut state = 0x9e37_79b9_7f4a_7c15_u64;
    let mut random = || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state
    };
    let edges = [
        0.0,
        f64::MIN_POSITIVE,
        f64::from_bits(1),
        f64::MAX,
        1e-6,
        1e21,
        90.0,
        180.0,
    ];
    let near = edges.map(|x| [x.next_down(), x, x.next_up(), -x]);
    let mut numbers: Vec<f64> = near.into_iter().flatten().collect();
    for _ in 0..100_000 {
        let bits = random();
        // Any double, then one in the range of a longitude.
        numbers.push(f64::from_bits(bits));
        numbers.push((bits as f64 / u64::MAX as f64 - 0.5) * 360.0);
    }
    for x in numbers.into_iter().filter(|x| x.is_finite()) {
        let body = format!(r#"{{"lat":{}}}"#, as_json(x));
        let mut frame = (body.len() as u32).to_le_bytes().to_vec();
        frame.extend(body.as_bytes());
        let sent = read_frame(&mut Cursor::new(frame)).unwrap();
        // -0 is sent as 0, and no search can tell them apart.
        let x = x + 0.0;
        assert_eq!(
            need_num(&sent, "lat").unwrap().to_bits(),
            x.to_bits(),
            "{body}"
        );
        assert_eq!(number(sent.get("lat")).unwrap().to_bits(), x.to_bits());
    }
    for page in [1u64, 2, 175, (1 << 53) - 1] {
        let sent: Value = serde_json::from_str(&format!("{page}")).unwrap();
        assert_eq!(number(Some(&sent)).unwrap() as u64, page);
    }
}
