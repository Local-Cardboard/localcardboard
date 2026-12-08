//! The rewriting against PostgreSQL's own answers, the engines, and the step cap.

use std::time::Instant;

use super::*;

fn runs(pattern: &str, text: &str) -> bool {
    let t = translate(pattern, false).unwrap();
    Engine::compile(&t)
        .unwrap()
        .is_match(text.as_bytes())
        .unwrap()
}

#[test]
fn reads_options_and_anchors_by_line() {
    assert!(runs("(?in)^draw", "Foo\nDraw a card"));
    assert!(!runs("(?i)^draw", "Foo\nDraw a card"));
    assert!(runs("(?in)card$", "draw a CARD\nthen"));
    assert!(!runs("(?in)a.b", "a\nb"));
    assert!(runs("(?i)a.b", "a\nb"));
    assert!(!runs("(?in)a[^x]b", "a\nb"));
    assert!(runs("(?in)^.{1,4}$", "Opt"));
    assert!(!runs("(?in)^.{1,4}$", "Lightning"));
    assert!(runs("(?q)a.b", "xa.b"));
    assert!(!runs("(?q)a.b", "axb"));
    assert!(!runs("draw", "DRAW"));
}

#[test]
fn keeps_word_constraints_and_back_references() {
    assert!(runs(r"(?in)\ytrample\y", "Flying, trample"));
    assert!(!runs(r"(?in)\yample\y", "trample"));
    assert!(runs(r"(?in)\mtram", "trample"));
    assert!(!runs(r"(?in)\Mtram", "trample"));
    assert!(runs(r"(?in)ple\M", "trample."));
    assert!(runs(r"(?in)ra\Ym", "trample"));
    assert!(runs(r"(?in)(\{R\})\1", "{R}{R}"));
    assert!(!runs(r"(?in)(\{R\})\1", "{R}{G}"));
    assert!(runs(r"(?in)[[:<:]]bolt", "a bolt"));
    // ½ is no word character in PostgreSQL, so a word ends before it.
    assert!(runs(r"(?in)x\y", "x½"));
    assert!(translate(r"(?in)\ytrample\y", false).unwrap().backtracking);
    assert!(!translate(r"(?in)tr[a-z]mple", false).unwrap().backtracking);
}

#[test]
fn gives_word_constraints_a_linear_twin() {
    let patterns = [
        r"(?in)\ytrample\y",
        r"(?in)\yample\y",
        r"(?in)\mtram",
        r"(?in)\Mtram",
        r"(?in)ple\M",
        r"(?in)ra\Ym",
        r"(?in)[[:<:]]bolt[[:>:]]",
        r"(?in)\y\d+\y",
        r"(?in)_\y",
        r"(?in)\ye",
    ];
    let texts = [
        "Flying, trample",
        "trample",
        "trampled",
        "_trample_",
        "x trample.",
        "{T}: trample\nhaste",
        "a bolt",
        "abolt",
        "bolts",
        "costs 12 more",
        "x_12",
        "",
        "_",
        "Trample",
        "é trample",
        "trampleé",
        "trample½",
        "½trample",
        "Lim-Dûl's bolt",
        "Jötun—trample",
        "٣ 12",
        "e\u{301}",
        "a\u{301}trample",
        "x\u{200d}trample",
        "trample\u{203f}x",
    ];
    for pattern in patterns {
        let t = translate(pattern, false).unwrap();
        let twin = t.linear_twin().expect(pattern);
        assert!(!twin.backtracking);
        let (slow, fast) = (
            Engine::compile(&t).unwrap(),
            Engine::compile(&twin).unwrap(),
        );
        for text in texts.iter().filter(|text| !words_differ(text.as_bytes())) {
            assert_eq!(
                slow.is_match(text.as_bytes()),
                fast.is_match(text.as_bytes()),
                "{pattern} on {text:?}"
            );
        }
    }
    // a mark that isn't a letter, a joiner, a connector sign: regex's words differ
    assert!(words_differ("a\u{301}trample".as_bytes()));
    assert!(words_differ("x\u{200d}trample".as_bytes()));
    assert!(words_differ("trample\u{203f}x".as_bytes()));
    assert!(!words_differ("Jötun—trample ½".as_bytes()));
    assert!(!words_differ(b"_trample_"));
    // a back reference or a lookaround still needs backtracking: no twin
    assert!(
        translate(r"(?in)(a)\1\y", false)
            .unwrap()
            .linear_twin()
            .is_none()
    );
    assert!(
        translate(r"(?in)a(?=b)\y", false)
            .unwrap()
            .linear_twin()
            .is_none()
    );
    assert!(
        translate(r"(?in)draw", false)
            .unwrap()
            .linear_twin()
            .is_none()
    );
}

#[test]
fn reads_classes_and_escapes_as_postgresql() {
    assert!(runs(r"(?in)\d", "7"));
    assert!(!runs(r"(?in)\d", "٣"));
    assert!(runs(r"(?in)\w", "é"));
    assert!(!runs(r"(?in)\w", "½"));
    assert!(!runs(r"(?in)\s", "\u{a0}"));
    assert!(runs(r"(?in)\s", "\u{3000}"));
    assert!(runs(r"(?i)[[:upper:]]", "a"));
    assert!(!runs(r"[[:upper:]]", "a"));
    assert!(runs(r"(?in)[]a]", "]"));
    assert!(runs(r"(?in)[--a]", "-"));
    assert!(runs(r"(?in)\B", "\\"));
    assert!(runs(r"(?in)\x41", "a"));
    assert!(runs(r"(?in)a{b}", "a{b}"));
    assert!(runs(r"(?in)a{,2}x", "x"));
    assert!(runs(r"(?in)a&&b", "a&&b"));
    assert!(runs(
        r"(?in)token(.|\n)*indestructible",
        "token\nindestructible"
    ));
    assert!(runs(r"(?in)x(?#note)y", "xy"));
    assert!(runs(r"(?in)(?<=a+)b", "aab"));
}

#[test]
fn refuses_what_postgresql_refuses_in_its_words() {
    for (pattern, said) in [
        ("(?in)(", PARENS),
        ("(?in))", PARENS),
        ("(?in)[a", BRACKETS),
        (r"(?in)\q", ESCAPE),
        (r"(?in)\", ESCAPE),
        ("(?in)*a", QUANTIFIER),
        ("(?in)a**", QUANTIFIER),
        ("(?in)a*+", QUANTIFIER),
        ("(?in)a{2}{3}", QUANTIFIER),
        ("(?in)a|*", QUANTIFIER),
        ("(?in)(?x)a", QUANTIFIER),
        (r"(?in)\y*", QUANTIFIER),
        ("(?in)$*", QUANTIFIER),
        ("(?in)a{3,2}", REPEATS),
        ("(?in)a{256}", REPEATS),
        ("(?in)a{1x}", REPEATS),
        ("(?in)a{1", BRACES),
        ("(?in)[z-a]", RANGE),
        (r"(?in)[a-\d]", RANGE),
        ("(?in)[a-c-e]", RANGE),
        (r"(?in)\2", BACKREF),
        (r"(?in)(a\1)", BACKREF),
        (r"(?in)(?=(a))\1", BACKREF),
        ("(?in)[[:foo:]]", CLASS),
        ("(?in)[[.ab.]]", COLLATING),
    ] {
        assert_eq!(translate(pattern, false), Err(said), "{pattern}");
        assert_eq!(problem(pattern).as_deref(), Some(said), "{pattern}");
    }
    for fine in [
        "(?in)a+?",
        "(?in)()",
        "(?in)(|a)",
        "(?in)x|",
        r"(?in)(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)\10",
        "(?in)[[:print:]]",
        r"(?in)\x110000",
    ] {
        assert_eq!(problem(fine), None, "{fine}");
    }
}

#[test]
fn finds_the_text_every_match_holds() {
    let literal = |p: &str| {
        let t = translate(p, false).unwrap();
        (t.literal, t.pure)
    };
    assert_eq!(literal("(?in)modular"), (Some("modular".into()), true));
    assert_eq!(
        literal("(?in)Peat-Filled"),
        (Some("peat-filled".into()), true)
    );
    assert_eq!(literal("(?in)dragon.*fire"), (Some("dragon".into()), false));
    assert_eq!(
        literal("(?in)whenever.*dies"),
        (Some("whenever".into()), false)
    );
    assert_eq!(literal("(?in)colou?r"), (Some("colo".into()), false));
    assert_eq!(literal("(?in)drawn+"), (Some("drawn".into()), false));
    assert_eq!(literal("(?in)a|b"), (None, false));
    assert_eq!(
        literal(r"(?in)\ytrample\y"),
        (Some("trample".into()), false)
    );
    assert_eq!(literal("(?n)Draw"), (Some("Draw".into()), false));
}

#[test]
fn stops_catastrophic_patterns_quickly() {
    let text = "a".repeat(5_000);
    for pattern in [
        "(?in)(a+)+b",
        "(?in)(a+)+$",
        r"(?in)^(\w+\s?)*$",
        "(?in)(.*a){20}x",
        "(?in)((.+)+)+z",
    ] {
        let started = Instant::now();
        let t = translate(pattern, false).unwrap();
        assert!(!t.backtracking, "{pattern} needs no backtracking");
        let engine = Engine::compile(&t).unwrap();
        let _ = engine.is_match(text.as_bytes());
        assert!(
            started.elapsed().as_millis() < 200,
            "{pattern} took {:?}",
            started.elapsed()
        );
    }
    let t = translate(r"(?in)(a|a)+\1b", false).unwrap();
    assert!(t.backtracking);
    let started = Instant::now();
    let outcome = Engine::compile(&t).unwrap().is_match(text.as_bytes());
    assert_eq!(outcome, Err(TooSlow));
    assert!(started.elapsed().as_millis() < 200);
}

#[test]
fn refuses_patterns_too_long_or_too_deep_to_read() {
    let complex = Err("regular expression is too complex");
    assert_eq!(translate(&"(".repeat(5_000), false), complex);
    assert_eq!(translate(&"a".repeat(4_097), false), complex);
    let nested = |depth: usize| format!("{}a{}", "(".repeat(depth), ")".repeat(depth));
    assert_eq!(translate(&nested(65), false), complex);
    assert_eq!(translate(&format!("(?=({}))", nested(63)), false), complex);
    assert!(runs(&nested(64), "a"));
    assert!(runs(&"a".repeat(4_096), &"a".repeat(4_096)));
    assert_eq!(
        problem(&"(".repeat(5_000)).as_deref(),
        Some("regular expression is too complex")
    );
}
