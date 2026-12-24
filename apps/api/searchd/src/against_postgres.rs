//! Compares what the daemon works out for itself with a real PostgreSQL, over whole small
//! domains. These need a server and about a minute, so they run only when asked:
//!
//! `LCB_PROOFS=full DATABASE_URL=… cargo test --release against_postgres -- --nocapture`
//!
//! None commits, so the database keeps nothing.

use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::time::Duration;

use postgres::{Client, Transaction};
use serde_json::{Value, json};

use crate::db;
use crate::geo::{Place, metres, miles_of};
use crate::intern::{Strings, remap};
use crate::laws::{full, joined, random};
use crate::loaded::LoadedSnapshot;
use crate::query::eval::eval_op;
use crate::query::ops::Op;
use crate::query::similarity::{Sim, trigram_set};
use crate::query::{Clock, Q, get};
use crate::regex_engine::{CHARACTER_NAMES, Engine, translate};
use crate::testing::{TempDir, blank_sections, open, put_strings};

/// A connection to compare with, or None unless the run asks for these checks.
fn postgres() -> Option<Client> {
    if !full() {
        return None;
    }
    let url = std::env::var("DATABASE_URL").expect("LCB_PROOFS=full needs DATABASE_URL");
    Some(db::connect(&url).unwrap())
}

/// A snapshot whose printing `i` goes by name `texts[i]`, and costs it.
fn holding(texts: &[String]) -> (TempDir, LoadedSnapshot) {
    let (mut card, stock) = blank_sections(texts.len());
    let mut strings = Strings::default();
    card.p_name = texts.iter().map(|text| strings.intern(text)).collect();
    let new_id = put_strings(&mut card, strings);
    remap(&mut card.p_name, &new_id);
    card.tup_items = card.p_name.clone();
    card.tup_off = (0..=texts.len() as u32).collect();
    card.p_f_cost = (0..texts.len() as i32).collect();
    card.p_f_perm_cost = card.p_f_cost.clone();
    open(card, stock)
}

/// Which printings an op finds, as a 1 or a 0 for each, or what's wrong with the op.
fn found(loaded: &LoadedSnapshot, op: &Value) -> Result<String, String> {
    let (card, stock) = (loaded.card_view(), loaded.stock());
    let clock = Clock::new(Duration::from_secs(600));
    let mut q = Q::new(loaded, &card, &stock, &json!({ "today": 0 }), clock).unwrap();
    let every = q.all();
    let op = Op::read(&q, op).unwrap();
    let rows = eval_op(&mut q, &op, &every, true).map_err(|stop| format!("{stop:?}"))?;
    Ok((0..loaded.printings)
        .map(|i| if get(&rows, i) { '1' } else { '0' })
        .collect())
}

/// Makes a table of texts, and `pg_temp.matching`, which says which of them a pattern
/// matches as `found` does, or what's wrong with it.
fn hold_texts(tx: &mut Transaction, texts: &[String]) {
    tx.batch_execute(
        "CREATE TEMP TABLE held (at int PRIMARY KEY, body text NOT NULL) ON COMMIT DROP;
         CREATE FUNCTION pg_temp.matching(pattern text) RETURNS text LANGUAGE plpgsql AS $$
         BEGIN
           RETURN (SELECT string_agg(CASE WHEN body ~ pattern THEN '1' ELSE '0' END, '' ORDER BY at)
                   FROM held);
         EXCEPTION WHEN invalid_regular_expression THEN
           RETURN sqlerrm;
         END $$;",
    )
    .unwrap();
    tx.execute(
        "INSERT INTO held SELECT at - 1, body FROM unnest($1::text[]) WITH ORDINALITY AS t (body, at)",
        &[&texts],
    )
    .unwrap();
}

/// Compares each pattern on each text. Gives how many patterns with a back reference were
/// refused here as too complex, though PostgreSQL reads them.
fn compare_patterns(texts: &[String], patterns: &[String]) -> usize {
    let (_dir, loaded) = holding(texts);
    let (refused, next) = (AtomicUsize::new(0), AtomicUsize::new(0));
    let batches: Vec<&[String]> = patterns.chunks(500).collect();
    let refers = regex::Regex::new(r"\\[1-9]").unwrap();
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                let mut client = postgres().unwrap();
                let mut tx = client.transaction().unwrap();
                hold_texts(&mut tx, texts);
                while let Some(batch) = batches.get(next.fetch_add(1, Relaxed)) {
                    let rows = tx
                        .query(
                            "SELECT pg_temp.matching(p) FROM unnest($1::text[]) WITH ORDINALITY AS t (p, at) ORDER BY at",
                            &[batch],
                        )
                        .unwrap();
                    for (pattern, row) in batch.iter().zip(rows) {
                        let want: String = row.get(0);
                        let op = json!({ "op": "strcol", "col": "name",
                            "m": { "k": "re", "src": pattern, "icase": false } });
                        let got = match found(&loaded, &op) {
                            Ok(rows) => rows,
                            Err(said) => said
                                .replace("Fail(\"invalid pattern: ", "invalid regular expression: ")
                                .replace("\")", "")
                                .replace(r"\\", r"\"),
                        };
                        if got != want && got.ends_with("too complex") && refers.is_match(pattern) {
                            refused.fetch_add(1, Relaxed);
                            continue;
                        }
                        assert_eq!(got, want, "{pattern:?}");
                    }
                }
            });
        }
    });
    refused.into_inner()
}

/// The pieces patterns are made of here.
const PIECES: [&str; 32] = [
    "a",
    "É",
    "1",
    " ",
    r"\n",
    ".",
    "[ab]",
    "[^a]",
    "[[:alpha:]]",
    r"[^\s]",
    r"\d",
    r"\D",
    r"\s",
    r"\w",
    r"\W",
    "^",
    "$",
    r"\A",
    r"\Z",
    r"\y",
    r"\Y",
    r"\m",
    r"\M",
    "(",
    "(?=",
    "(?<!",
    ")",
    "|",
    "*",
    "{0,1}",
    "{,",
    r"\1",
];

/// Every text of up to three of these characters.
const CHARACTERS: [&str; 6] = ["a", "B", "1", " ", "\n", "é"];

#[test]
fn every_short_pattern_matches_as_postgres_does() {
    if postgres().is_none() {
        return;
    }
    let texts = joined(&CHARACTERS, 3);
    let patterns: Vec<String> = joined(&PIECES, 4)
        .iter()
        .map(|pattern| format!("(?in){pattern}"))
        .collect();
    let refused = compare_patterns(&texts, &patterns);
    println!(
        "{} patterns on {} texts, {refused} refused",
        patterns.len(),
        texts.len()
    );
}

/// A pattern of `count` of these pieces after its options, which closes only what's open, so
/// that most are well formed.
fn random_pattern(pieces: &[&str], count: usize, mut below: impl FnMut(usize) -> usize) -> String {
    let mut pattern = String::from("(?in)");
    let mut depth = 0;
    for _ in 0..count {
        let piece = pieces[below(pieces.len())];
        if piece == ")" && depth == 0 {
            continue;
        }
        depth += usize::from(piece.starts_with('('));
        depth -= usize::from(piece == ")");
        pattern.push_str(piece);
    }
    pattern + &")".repeat(depth)
}

/// Back references in and after every shape of group, on every short text of two letters.
#[test]
fn back_references_match_as_postgres_has_them_or_are_refused() {
    if postgres().is_none() {
        return;
    }
    let pieces = [
        "a", "b", "[ab]", ".", "(", "(", "(", "(?:", "(?:", ")", ")", ")", "|", "*", "+", "?",
        "{0}", "{2}", "{1,2}", r"\1", r"\1", r"\2", r"\3", "^", "$",
    ];
    // One in five starts with a group beside its own back reference, as `\smr` does. Random
    // pieces hardly ever make one that a later back reference names.
    let pairs = [
        r"^(?:(a+)\1)",
        r"^(?:(.+)\1b)",
        r"^(?:b(a|ab)\1)",
        r"^(?:(a+)\1*)",
        r"^(?:(b+)\1?)",
    ];
    let mut next = random(97);
    let mut below = |n: usize| next() as usize % n;
    let patterns: Vec<String> = std::iter::repeat_with(|| {
        let count = 4 + below(12);
        let mut pattern = random_pattern(&pieces, count, &mut below);
        if let Some(pair) = pairs.get(below(pairs.len() * 5)) {
            pattern.insert_str("(?in)".len(), pair);
        }
        pattern
    })
    .filter(|pattern| pattern.contains('\\'))
    .take(300_000)
    .collect();
    let texts = joined(&["a", "b"], 6);
    let refused = compare_patterns(&texts, &patterns);
    println!("{} back references, {refused} refused", patterns.len());
    assert!(refused < patterns.len() / 20);
}

#[test]
fn random_longer_patterns_match_as_postgres_does() {
    if postgres().is_none() {
        return;
    }
    let mut next = random(23);
    let mut below = |n: usize| next() as usize % n;
    let more = [
        "(?:",
        "(?!",
        "(?<=",
        "+",
        "*?",
        "{2}",
        "{1,}",
        r"\S",
        "[[:space:]x]",
        "b",
        ")",
    ];
    let pieces: Vec<&str> = PIECES.into_iter().chain(more).collect();
    let texts: Vec<String> = joined(&CHARACTERS, 3)
        .into_iter()
        .chain((0..60).map(|_| {
            let length = 4 + below(12);
            (0..length)
                .map(|_| ["a", "b", "A", "1", " ", "\n", "é", "½", ".", "_"][below(10)])
                .collect()
        }))
        .collect();
    let patterns: Vec<String> = (0..60_000)
        .map(|_| {
            let count = 5 + below(10);
            random_pattern(&pieces, count, &mut below)
        })
        .collect();
    let refused = compare_patterns(&texts, &patterns);
    println!(
        "{} patterns on {} texts, {refused} refused",
        patterns.len(),
        texts.len()
    );
}

/// Every character but NUL, which Postgres can't store.
fn characters() -> impl Iterator<Item = char> {
    ('\u{1}'..=char::MAX).filter(|c| *c != '\0')
}

/// The characters each class holds in Postgres, and those it holds here.
#[test]
fn classes_hold_the_characters_postgres_gives_them() {
    let Some(mut client) = postgres() else {
        return;
    };
    let mut tx = client.transaction().unwrap();
    tx.batch_execute(
        "CREATE TEMP TABLE one (c text NOT NULL) ON COMMIT DROP;
         INSERT INTO one SELECT chr(n) FROM generate_series(1, 1114111) AS n
         WHERE n NOT BETWEEN 55296 AND 57343",
    )
    .unwrap();
    // A character with no meaning in this crate's Unicode tables may have one in Postgres's,
    // and versions of Unicode disagree on whether `ʕ` has a case.
    let unassigned = regex::Regex::new(r"^\p{Cn}$").unwrap();
    let mut wrong = Vec::new();
    for (class, same) in [
        (r"\d", true),
        (r"\s", true),
        (r"\w", true),
        ("[[:digit:]]", true),
        ("[[:space:]]", true),
        ("[[:xdigit:]]", true),
        ("[[:alnum:]]", true),
        ("[[:alpha:]]", true),
        ("[[:upper:]]", true),
        ("[[:lower:]]", true),
        ("[[:blank:]]", true),
        ("[[:punct:]]", true),
        ("[[:cntrl:]]", true),
        ("[[:print:]]", true),
        ("[[:graph:]]", true),
    ] {
        for options in ["(?n)", "(?in)"] {
            let pattern = format!("{options}{class}");
            let rows = tx
                .query("SELECT c FROM one WHERE c ~ $1", &[&pattern])
                .unwrap();
            let held: std::collections::HashSet<char> = rows
                .iter()
                .map(|row| row.get::<_, &str>(0).chars().next().unwrap())
                .collect();
            let engine = Engine::compile(&translate(&pattern, false).unwrap()).unwrap();
            let differ: Vec<char> = characters()
                .filter(|&c| engine.is_match(c.to_string().as_bytes()) != Ok(held.contains(&c)))
                .collect();
            let known: Vec<char> = differ
                .iter()
                .copied()
                .filter(|&c| c != 'ʕ' && !unassigned.is_match(&c.to_string()))
                .collect();
            println!(
                "{pattern}: {} of {} differ, {} of them assigned: {:?}",
                differ.len(),
                characters().count(),
                known.len(),
                &known[..known.len().min(12)]
            );
            if same && !known.is_empty() {
                wrong.push(pattern);
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:?}");
}

/// Every character with another case, and every printable ASCII one, found in each other.
#[test]
fn letters_match_their_other_cases_as_in_postgres() {
    let Some(mut client) = postgres() else {
        return;
    };
    let mut tx = client.transaction().unwrap();
    let rows = tx
        .query(
            "SELECT chr(n) FROM generate_series(1, 1114111) AS n
             WHERE n NOT BETWEEN 55296 AND 57343
               AND (n BETWEEN 32 AND 126 OR lower(chr(n)) <> chr(n) OR upper(chr(n)) <> chr(n))",
            &[],
        )
        .unwrap();
    let texts: Vec<String> = rows.iter().map(|row| row.get(0)).collect();
    let (_dir, loaded) = holding(&texts);
    hold_texts(&mut tx, &texts);
    for typed in &texts {
        let escaped = if typed.starts_with(|c: char| c.is_ascii_punctuation()) {
            format!(r"\{typed}")
        } else {
            typed.clone()
        };
        let plain = json!({ "k": "ilike", "s": typed });
        let pattern = json!({ "k": "re", "src": escaped, "icase": true });
        for (matches, m) in [("ILIKE '%' || $1 || '%'", plain), ("~* $1", pattern)] {
            let ask = format!(
                "SELECT string_agg(CASE WHEN body {matches} THEN '1' ELSE '0' END, '' ORDER BY at) FROM held"
            );
            let want: String = tx.query_one(&ask, &[&escaped]).unwrap().get(0);
            let got = found(&loaded, &json!({ "op": "strcol", "col": "name", "m": m })).unwrap();
            let differ: Vec<&String> = (texts.iter().zip(got.chars().zip(want.chars())))
                .filter(|(_, (got, want))| got != want)
                .map(|(text, _)| text)
                .collect();
            assert!(differ.is_empty(), "{typed:?} {matches}: {differ:?}");
        }
    }
    println!("{} characters", texts.len());
}

/// Pairs of the ways to write a character, on their own, in brackets and after a group.
#[test]
fn escapes_and_brackets_read_as_in_postgres() {
    if postgres().is_none() {
        return;
    }
    let names = CHARACTER_NAMES
        .iter()
        .flat_map(|(_, names)| names.split([' ', '/']));
    let named = names
        .chain(["-", "]", "É"])
        .map(|name| format!("[.{name}.]"));
    let written = r"
        a k K s z É 1 0 - ^ ] [ { , && -- ~~ [=a=] [=É=] [=hyphen=] [:alpha:] [:upper:]
        [:lower:] [:punct:] \d \D \s \S \w \W \y \b \B \e \cA \] \\ \1 \8 \12 \61 \0 \01
        \061 \0612 \400 \777 \x \x61 \x0061 \x110000 \x7fffffff \x100000061 \xg \u0061 \u61
        \ud800 \U00000061 \U00110000 (?#x) (?# (?:a) (a) | * + {0,1} {,1} { {1
    ";
    let pieces: Vec<String> = (named.clone())
        .chain(written.split_whitespace().map(str::to_owned))
        .collect();
    // PostgreSQL looks a name up only once it has read the next piece, so with two faults it may
    // name the other one. No unknown name is paired for that reason.
    let unknown = [
        "[.ch.]",
        "[..]",
        "[.Hyphen.]",
        "[=ch=]",
        "[:foo:]",
        "[:Alpha:]",
    ];
    let mut patterns: Vec<String> = (unknown.iter())
        .flat_map(|name| [format!("(?in)[{name}]"), format!("(?in)[a-{name}]")])
        .collect();
    for (at, a) in pieces.iter().enumerate() {
        patterns.push(format!("(?in)[{a}]"));
        for (with, b) in pieces.iter().enumerate() {
            // The names are alike, so only 1 in 16 of the pairs that hold one is tried.
            if at.min(with) >= named.clone().count() || (at + with) % 16 == 0 {
                for options in ["(?n)", "(?in)"] {
                    patterns.push(format!("{options}{a}{b}"));
                    patterns.push(format!("{options}[{a}{b}]"));
                    patterns.push(format!("{options}[^{a}{b}]"));
                    patterns.push(format!("{options}[{a}-{b}]"));
                    patterns.push(format!("{options}(a){a}{b}"));
                }
            }
        }
    }
    let mut texts: Vec<String> = ('\u{1}'..='\u{ff}').map(String::from).collect();
    texts.extend(
        [
            "\u{130}", "\u{17f}", "\u{1c5}", "\u{212a}", "½", "٣", "\u{301}", "a\n", "aa", "a1",
            "aa2",
        ]
        .map(String::from),
    );
    let refused = compare_patterns(&texts, &patterns);
    println!("{} patterns, {refused} refused", patterns.len());
}

#[test]
fn every_short_cost_counts_as_postgres_counts_it() {
    let Some(mut client) = postgres() else {
        return;
    };
    let mut tx = client.transaction().unwrap();
    let costs = joined(&["{", "}", "R", "G", "/", "2"], 6);
    let (_dir, loaded) = holding(&costs);
    hold_texts(&mut tx, &costs);
    let mut ask = |sql: &str| -> String {
        let query = format!(
            "SELECT string_agg(CASE WHEN {} THEN '1' ELSE '0' END, '' ORDER BY at) FROM held",
            sql.replace("$cost", "body")
        );
        tx.query_one(&query, &[]).unwrap().get(0)
    };
    let mut asked = 0;
    // The SQL is copied from devotionCondition and compareCosts in
    // src/db/search/card-words.ts. test/proofs/daemon-query.test.ts runs the site's own.
    for colours in ["R", "RG"] {
        for count in 0..3 {
            for cmp in ["=", ">=", "<"] {
                let op =
                    json!({ "op": "devotion", "cmp": cmp, "colours": colours, "count": count });
                let sql =
                    format!(r"regexp_count($cost, '\{{[^}}]*[{colours}][^}}]*\}}') {cmp} {count}");
                assert_eq!(found(&loaded, &op).unwrap(), ask(&sql), "{op}");
                asked += 1;
            }
        }
    }
    let generic = r"(SELECT COALESCE(sum(numbered[1]::numeric), 0) FROM regexp_matches($cost, '\{(\d+)\}', 'g') AS numbered)";
    for (number, symbols) in [
        (0, vec![("{R}", 1)]),
        (2, vec![]),
        (2, vec![("{R}", 1)]),
        (0, vec![("{R}", 1), ("{G}", 1)]),
        (0, vec![("{R/G}", 1)]),
        (22, vec![("{R}", 2)]),
    ] {
        let each = |cmp: &str| -> String {
            let counted = symbols.iter().map(|(symbol, count)| {
                let length = symbol.len();
                format!(" AND (length($cost) - length(replace($cost, '{symbol}', ''))) / {length} {cmp} {count}")
            });
            counted.collect()
        };
        let others = symbols.iter().fold(
            r"regexp_replace($cost, '\{\d+\}', '', 'g')".to_owned(),
            |rest, (symbol, _)| format!("replace({rest}, '{symbol}', '')"),
        );
        let has_all = format!("($cost <> '' AND {generic} >= {number}{})", each(">="));
        let no_others = format!("({others} = '' AND {generic} <= {number}{})", each("<="));
        let same = format!("({has_all} AND {no_others})");
        for (cmp, sql) in [
            ("=", same.clone()),
            ("!=", format!("NOT {same}")),
            (">=", has_all.clone()),
            (">", format!("{has_all} AND NOT {same}")),
            ("<=", no_others.clone()),
            ("<", format!("{no_others} AND NOT {same}")),
        ] {
            let symbols: Vec<Value> = symbols.iter().map(|(s, n)| json!([s, n])).collect();
            let op = json!({ "op": "mana", "cmp": cmp, "generic": number.to_string(), "symbols": symbols });
            assert_eq!(found(&loaded, &op).unwrap(), ask(&sql), "{op}");
            asked += 1;
        }
    }
    println!("{asked} conditions on {} costs", costs.len());
}

#[test]
fn names_score_as_pg_trgm_scores_them() {
    let Some(mut client) = postgres() else {
        return;
    };
    let mut tx = client.transaction().unwrap();
    tx.batch_execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
        .unwrap();
    let mut next = random(41);
    let mut below = |n: usize| next() as usize % n;
    let mut word = |letters: &[u8], most: usize| -> String {
        let length = below(most + 1);
        (0..length)
            .map(|_| char::from(letters[below(letters.len())]))
            .collect()
    };
    let short: Vec<(String, String)> = joined(&["a", "b"], 6)
        .iter()
        .flat_map(|a| {
            joined(&["a", "b", " "], 6)
                .into_iter()
                .map(move |b| (a.clone(), b))
        })
        .collect();
    let longer: Vec<(String, String)> = (0..200_000)
        .map(|at| {
            let letters: &[u8] = [&b"abc"[..], b"abcdefgh1", b"etaoinshrdlu"][at % 3];
            let spaced = [letters, b"  "].concat();
            (word(letters, 14), word(&spaced, 30))
        })
        .collect();
    let mut sim = Sim::default();
    for pairs in [&short, &longer] {
        for batch in pairs.chunks(10_000) {
            let (a, b): (Vec<&str>, Vec<&str>) =
                batch.iter().map(|(a, b)| (a.as_str(), b.as_str())).unzip();
            let rows = tx
                .query("SELECT word_similarity(a, b) FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS t (a, b, at) ORDER BY at", &[&a, &b])
                .unwrap();
            for ((a, b), row) in batch.iter().zip(rows) {
                let got = sim.word_similarity(&trigram_set(a), b.as_bytes());
                assert_eq!(got.to_bits(), row.get::<_, f32>(0).to_bits(), "{a:?} {b:?}");
            }
        }
    }
    println!("{} short pairs, {} longer", short.len(), longer.len());
}

#[test]
fn shops_lie_as_far_as_postgis_says() {
    let Some(mut client) = postgres() else {
        return;
    };
    let mut tx = client.transaction().unwrap();
    tx.batch_execute("CREATE EXTENSION IF NOT EXISTS postgis")
        .unwrap();
    let mut next = random(59);
    let mut between =
        |from: f64, to: f64| from + (to - from) * (next() >> 11) as f64 / 2f64.powi(53);
    // Mostly the United States, then anywhere.
    let mut pairs: Vec<[f64; 4]> = Vec::new();
    for at in 0..200_000 {
        let shop = if at % 10 == 0 {
            [between(-90.0, 90.0), between(-180.0, 180.0)]
        } else {
            [between(24.0, 49.0), between(-125.0, -67.0)]
        };
        let near = [2.0, 0.2, 40.0][at % 3];
        let lat = (shop[0] + between(-near, near)).clamp(-90.0, 90.0);
        let lng = (shop[1] + between(-near, near)).clamp(-180.0, 180.0);
        pairs.push([shop[0], shop[1], lat, lng]);
    }
    let (mut far, mut miles, mut other) = (0, 0, 0);
    for batch in pairs.chunks(5_000) {
        let column = |at: usize| batch.iter().map(|pair| pair[at]).collect::<Vec<f64>>();
        let measured: Vec<f64> = batch
            .iter()
            .map(|&[lat, lng, to_lat, to_lng]| {
                metres(
                    Place {
                        lat: to_lat,
                        lng: to_lng,
                    },
                    Place { lat, lng },
                )
            })
            .collect();
        // Radii a few steps either side of the distance itself.
        let radius: Vec<f64> = measured
            .iter()
            .enumerate()
            .map(|(k, &m)| m + [-1e-7, 0.0, 1e-7, -1e-3, 1e-3][k % 5])
            .collect();
        let rows = tx
            .query(
                "SELECT ST_Distance(s, p), ST_Distance(s, p) / 1609.344, ST_DWithin(s, p, r)
                 FROM (SELECT ST_SetSRID(ST_MakePoint(b, a), 4326)::geography AS s,
                         ST_SetSRID(ST_MakePoint(d, c), 4326)::geography AS p, r, at
                       FROM unnest($1::float8[], $2::float8[], $3::float8[], $4::float8[], $5::float8[])
                         WITH ORDINALITY AS t (a, b, c, d, r, at)) AS pair ORDER BY at",
                &[&column(0), &column(1), &column(2), &column(3), &radius],
            )
            .unwrap();
        for (k, row) in rows.iter().enumerate() {
            let want: f64 = row.get(0);
            far += usize::from((measured[k] - want).abs() > 2e-8);
            miles += usize::from(miles_of(measured[k]) != row.get::<_, f64>(1));
            other += usize::from((measured[k] <= radius[k]) != row.get::<_, bool>(2));
        }
    }
    println!("{} pairs", pairs.len());
    // Both sides use the machine's maths library, so another one may differ in the last bit.
    assert_eq!((far, miles, other), (0, 0, 0));
}
