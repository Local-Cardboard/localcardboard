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
        r"(?in)\M(?:\y)*",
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
    assert!(words_differ("a\u{301}trample".as_bytes()));
    assert!(words_differ("x\u{200d}trample".as_bytes()));
    assert!(words_differ("trample\u{203f}x".as_bytes()));
    assert!(!words_differ("Jötun—trample ½".as_bytes()));
    assert!(!words_differ(b"_trample_"));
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
    assert!(runs(r"(?in)a{,2}x", "a{,2}x"));
    assert!(!runs(r"(?in)a{,2}x", "x"));
    assert!(runs(r"(?in)a&&b", "a&&b"));
    assert!(runs(
        r"(?in)token(.|\n)*indestructible",
        "token\nindestructible"
    ));
    assert!(runs(r"(?in)x(?#note)y", "xy"));
    assert!(runs(r"(?in)(?<=a+)b", "aab"));
}

#[test]
fn reads_a_class_that_leaves_characters_out_within_brackets() {
    assert!(runs(
        r"(?in)draw[\s\S]*discard",
        "Draw a card.\nDiscard a card."
    ));
    assert!(runs(r"(?in)^[\W]$", "-"));
    assert!(!runs(r"(?in)^[\W]$", "a"));
    assert!(runs(r"(?in)^[\D]$", "a"));
    assert!(!runs(r"(?in)^[\D]$", "7"));
    // A list of what's left out also leaves out the end of a line.
    assert!(!runs(r"(?in)^[^\W]$", "-"));
    assert!(!runs(r"(?in)a[^\d]b", "a\nb"));
}

#[test]
fn ignores_case_only_between_a_letters_own_cases() {
    assert!(runs(r"(?in)^\x212a$", "\u{212a}"));
    assert!(runs("(?in)^\u{212a}$", "k"));
    for (typed, other) in [
        ("k", "\u{212a}"),
        ("s", "ſ"),
        ("i", "İ"),
        ("[a-z]", "ſ"),
        ("ss", "ß"),
    ] {
        assert!(!runs(&format!("(?in){typed}"), other), "{typed} {other}");
    }
    for (typed, other) in [
        ("é", "É"),
        ("ǅ", "ǆ"),
        ("[a-c]", "B"),
        ("[^b]", "a"),
        ("ᾳ", "ᾼ"),
    ] {
        assert!(runs(&format!("(?in){typed}"), other), "{typed} {other}");
    }
    assert!(!runs("(?in)[^b]", "B"));
    assert!(runs(r"(?in)(k)\1", "kK"));
}

#[test]
fn reads_a_number_as_a_group_or_a_character() {
    // One digit names a group. More do only if that many have opened.
    assert!(runs(r"(?in)^(a)\10$", "a\u{8}"));
    assert!(runs(r"(?in)^(\w)\12$", "a\n"));
    assert!(!runs(r"(?in)^(\w)\12$", "aa2"));
    assert!(runs(r"(?in)^a\12b$", "a\nb"));
    assert!(runs(r"(?in)^(a)(?:\1)2$", "aa2"));
    let ten = "(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)";
    assert!(runs(&format!(r"(?in)^{ten}\10$"), "abcdefghijj"));
    assert!(!runs(&format!(r"(?in)^{ten}\10$"), "abcdefghija0"));
    assert!(runs(r"(?in)^\x0000000061x$", "ax"));
    assert!(runs(r"(?in)^[\101]$", "a"));
}

#[test]
fn reads_braces_comments_and_names_as_postgresql() {
    assert!(runs(r"(?in)^{,2}$", "{,2}"));
    assert!(!runs(r"(?in)draw.{,10}card", "draw a card"));
    assert!(runs(r"(?in)^ab(?#note)*c$", "abbc"));
    assert!(runs(r"(?in)abc(?#note", "abc"));
    assert!(runs(r"(?in)(?:(?=a)){2}abc", "abc"));
    assert!(runs(r"(?in)^[[.hyphen.][.NUL.]]z", "-z"));
    assert!(runs(r"(?in)^[[.a.]-[.c.]]$", "b"));
    assert!(runs(r"(?in)3[[:punct:]]", "3½"));
    assert!(!runs(r"(?in)[[:alpha:]]", "7"));
}

#[test]
fn matches_a_back_reference_only_where_postgresql_does() {
    assert!(runs(r"(?in)^(?:(a)|b\1?)$", "a"));
    assert!(!runs(r"(?in)^(?:(a)|b\1?)$", "b"));
    assert!(!runs(r"(?in)^(a)?b\1$", "b"));
    assert!(runs(r"(?in)^(a)?b\1{0}$", "b"));
    assert!(runs(r"(?in)(\w+) \1", "bolt bolt"));
    // A back reference is as long as its group, so it leaves one way to split the text.
    assert!(runs(r"(?in)(?:(\w+) \1) \1$", "a bolt bolt bolt"));
    assert!(!runs(r"(?in)(?:(\w+) \1) \1$", "bolt bolt a"));
    // What such a group holds depends on how PostgreSQL split the text.
    for pattern in [
        r"(?in)(\w+\s?)+\1",
        r"(?in)((a|ab)(c|bcd))\2",
        r"(?in)(?:(a)|b\1)+",
        r"(?in)(a*)\1",
        r"(?in)^(?:(a+)\1*)\1$",
        r"(?in)(?:^(..)b(|\1){2})",
    ] {
        assert_eq!(translate(pattern, false), Err(COMPLEX), "{pattern}");
        assert_eq!(problem(pattern).as_deref(), Some(COMPLEX), "{pattern}");
    }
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
        ("(?in)[a-[=c=]]", RANGE),
        ("(?in)[[=a=]-c]", RANGE),
        (r"(?in)[\1]", ESCAPE),
        (r"(?in)\x7fffffff", ESCAPE),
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
fn ends_a_match_at_the_deadline() {
    let counted = r"(?:(?!zq)[ -}\n])*(?:[ -}\n]{0,255}){8}[¬]".to_string();
    // These read the text only because of what stands in for nothing.
    let empty = format!("{}¬", "(?=)".repeat(240));
    let first = r"(?=(?:(?:|(?=x)x){60}){2})¬".to_string();
    let never = r"(?=(?:(?:q{0}|(?=x)x){60}){2})¬".to_string();
    for (pattern, text) in [
        (counted, "Draw a card."),
        (empty, "a"),
        (first, "a"),
        (never, "a"),
    ] {
        let t = translate(&pattern, false).unwrap();
        let engine = Engine::compile(&t).unwrap();
        let past = Some(Instant::now());
        let outcome = engine.is_match_by(text.as_bytes(), past);
        assert_eq!(outcome, Err(TooSlow), "{pattern}");
        // An unfinished match leaves nothing behind.
        assert_eq!(engine.is_match(text.as_bytes()), Ok(false), "{pattern}");
    }
}

#[test]
fn answers_long_ordinary_patterns() {
    // The first pattern takes about 24,000 steps on this.
    let text = "Whenever a creature dies, if it was a land, it leaves an artifact. ".repeat(3);
    let sentences = "Exile target creature. ".repeat(42);
    let most = |times: usize| format!(r"(?in)(?=.*creature)(?:.{{0,255}}\.){{{times}}}");
    for (pattern, text, found) in [
        (
            r"(?in)(?<!non)(whenever|when|if|at) .{0,255}\y(creature|planeswalker|artifact|enchantment|land|battle)s?\y.{0,100}\y(enters|leaves|dies|attacks|blocks)\y.{0,100}\y(battlefield|graveyard|hand|library)\y",
            text.as_str(),
            false,
        ),
        (
            r"(?in).{0,100}(?<![0-9])([0-9]+)/([0-9]+) .{0,100}(creature|token)s?.{0,255}(?<![0-9])\1/\2",
            "Create a 1/1 white Soldier creature token. It becomes a 2/2 creature.",
            false,
        ),
        (r"(?in)(?=.*creature)(?:.{0,255}\.){8}", &sentences, true),
        (r"(?in)(?!.*flying)(?:.{0,250}){8}", &sentences, true),
        // Just under the most items.
        (&most(38), &sentences, true),
    ] {
        assert!(translate(pattern, false).unwrap().backtracking);
        assert_eq!(runs(pattern, text), found, "{pattern}");
    }
    let over = translate(&most(39), false).unwrap();
    assert!(matches!(Engine::compile(&over), Err(CompileError::TooBig)));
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
    let deep = format!("{}(?=a){}", "(".repeat(63), ")".repeat(63));
    for pattern in ["(".repeat(5_000), deep] {
        assert_eq!(
            problem(&pattern).as_deref(),
            Some("regular expression is too complex")
        );
    }
    // PostgreSQL reads these, so they're no problem, only too big for the engine here.
    for big in [
        "(?=a)(?:[[:alpha:]]{255}){10}",
        r"(?<=(?:\w{255}){10}a)b",
        r"(?:(?!zq)[ -}\n])*(?:[ -}\n]{0,255}){200}[¬]",
    ] {
        assert_eq!(problem(big), None, "{big}");
        let compiled = Engine::compile(&translate(big, false).unwrap());
        assert!(matches!(compiled, Err(CompileError::TooBig)), "{big}");
    }
}

fn compiled(pattern: &str) -> Result<Engine, CompileError> {
    Engine::compile(&translate(pattern, false).unwrap())
}

#[test]
fn refuses_a_pattern_whose_engines_are_too_big_together() {
    let started = Instant::now();
    let ahead = |k| format!(r"(?=\w{{{}}}a)", 255 - k);
    // `fancy_regex` builds the lookbehinds in each of these again at every level.
    let nested = |levels: usize, inner: &str, after: &str| {
        let (open, close) = ("(?<=".repeat(levels), after.repeat(levels));
        format!("(?in){open}{inner}{close}c")
    };
    for pattern in [
        format!("(?in){}", (0..60).map(ahead).collect::<String>()),
        format!("(?in){}", r"(?<=\w{0,99}a)".repeat(60)),
        nested(14, "a", "(?:a+){0}b)"),
        nested(60, "a", "(?:a+){0}b)"),
        nested(8, &format!("{}(?=x)", r"\w".repeat(380)), "a+)"),
    ] {
        assert_eq!(compiled(&pattern).err(), Some(CompileError::TooBig));
        assert_eq!(problem(&pattern), None, "{pattern}");
    }
    assert!(started.elapsed().as_millis() < 1_000);
}

#[test]
fn compiles_big_repeats_that_take_little() {
    let letters = ('a'..='z').map(|c| format!("(?=.*{c})"));
    for pattern in [
        r"(?in)(\w{1,200}) \1",
        r"(?in)(\w{1,100}) \1 \1 \1",
        r"(?in)(?!x)\w{1,200} \w{1,200}",
        r"(?in)^(?:(?!draw)\w+\W+){0,200}card",
        r"(?in)(?=.*draw)(?=.*card)(?=.*you)(?=.*may)\w{1,200}ing",
        r"(?in)(?<=(?<=(?<=a)b+)c+)d",
        &format!("(?in)^{}", letters.collect::<String>()),
        &format!("(?in){}", r"\y".repeat(400)),
    ] {
        assert!(compiled(pattern).is_ok(), "{pattern}");
    }
}

#[test]
fn counts_every_engine_a_pattern_needs() {
    struct Program<'e>(&'e fancy_regex::Regex);
    impl std::fmt::Display for Program<'_> {
        fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            self.0.debug_print(f)
        }
    }
    for pattern in [
        "(?=a|bc)x(?!d|ef)",
        r"(?!x)(?:a|\w+b){2}(?:c|de)",
        r"(?:(?!x)a+(?:(?:^|$)b{2}c*(?:^|$)){2})+",
        r"(?:(?!x)a+(?:(?:^|$)b{2}c*(?:^|$)){2})?",
        r"(?:b|c){2}(a)\1(?:d|ef)",
        "(?<=a+|bc|d(?!e)f+)g",
        "(?<=a+(?!b)c+(?<=d(?!e)f?)g)h",
        "(?<=(?<=(?<=a(?:a+){0}b)(?:a+){0}b)(?:a+){0}b)c",
        "(?<!(?:a|bc)+(?=d|ef)(?:a|bc))g",
        "(?:(?<=ab?)c)+d?(?:(?<=ab?)c)+(?=e)",
    ] {
        let t = translate(pattern, false).unwrap();
        let Engine::Backtracking(engine, ..) = Engine::compile(&t).unwrap() else {
            panic!("{pattern} is linear");
        };
        let program = Program(&engine).to_string();
        let named = [
            ": Delegate(",
            ": BackwardsDelegate(",
            ": HardVariableLookbehind(",
        ];
        let steps = program.lines();
        let built = steps.filter(|step| named.iter().any(|name| step.contains(name)));
        let (built, counted) = (built.count(), Parts::backtracking(&t.source).unwrap());
        assert!(built > 0, "{pattern} builds none: {program}");
        assert!(built <= counted.engines.len(), "{pattern} builds {built}");
    }
}

#[test]
fn keeps_only_the_groups_a_back_reference_names() {
    let many = format!("(?in)(?:(?:{}){{0,255}}){{0,2}}", "(1)".repeat(325));
    let words = translate(r"(?in)^(\y)*(draw)(\y) (a)", false).unwrap();
    for t in [
        translate(&many, false).unwrap(),
        words.linear_twin().unwrap(),
    ] {
        let Engine::Linear(engine) = Engine::compile(&t).unwrap() else {
            panic!("{} backtracks", t.source);
        };
        assert_eq!(engine.captures_len(), 1);
    }
    assert!(runs(r"(?in)^(\y)*(draw)(\y) (a)", "draw a"));
    assert!(runs(r"(?in)^(a)(b)(c)\2$", "abcb"));
    assert!(!runs(r"(?in)^(a)(b)(c)\2$", "abca"));
    assert!(runs(r"(?in)^(x)(?:($))*(a)(b)\3\4$", "xabab"));
    assert!(runs(r"(?in)^(x)(?:(a)|b\2?)$", "xa"));
    assert!(!runs(r"(?in)^(x)(?:(a)|b\2?)$", "xb"));
}

#[test]
fn extracts_required_literals_from_positive_lookaheads_and_groups() {
    let req = |p: &str| translate(p, false).unwrap().required;
    assert_eq!(req("(?in)(?=.*draw)(?=.*discard)"), vec!["discard", "draw"]);
    assert_eq!(
        req("(?in)(?=.*draw)(?!.*discard)(?=.*exile)"),
        vec!["exile", "draw"]
    );
    assert_eq!(req("(?in)(?:(?=.*draw))?"), Vec::<String>::new());
    assert_eq!(req("(?in)(?:(?=.*draw))+"), vec!["draw"]);
    assert_eq!(req("(?in)(?:(?=.*draw)){0}"), Vec::<String>::new());
    assert_eq!(req("(?in)(?=.*draw)|(?=.*discard)"), Vec::<String>::new());
    assert_eq!(req("(?in)(?=.*(draw|exile))(?=.*card)"), vec!["card"]);
    assert_eq!(
        req("(?in)(?<=draw) a (?=card)"),
        vec!["card", "draw", " a "]
    );
    assert_eq!(req("(?in)(?<!draw)card"), vec!["card"]);
    assert_eq!(req("(?in)abc(def)?ghi"), vec!["abc", "ghi"]);
    assert_eq!(req("(?in)colou?r"), vec!["colo", "r"]);
    assert_eq!(req("(?in)drawn+"), vec!["drawn"]);
}

#[test]
fn required_literals_never_miss_a_match_fuzz() {
    use crate::ci_find::CiFinder;

    let mut seed = 0x5EED_CAFE_1234_5678u64;
    let mut next = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };

    let words = [
        "draw", "discard", "exile", "card", "a", "ab", "b", "c", "12",
    ];
    let quants = ["", "", "?", "*", "+", "{0}", "{0,2}", "{1,2}"];
    let prefixes = ["(?in)", "(?i)", "(?n)", "(?c)", ""];

    // Corpus covering uppercase, lowercase, newlines, punctuation, Unicode.
    let corpus = [
        "",
        "draw",
        "DRAW a CARD",
        "Draw a card, then discard a card.",
        "Exile target card.\nDraw two cards.",
        "discard draw exile",
        "ab c 12",
        "a b c",
        "DRAWN CARD",
        "exile\ndiscard\ndraw",
        "abc12",
        "foo bar baz",
    ];

    for _ in 0..400 {
        let prefix = prefixes[(next() as usize) % prefixes.len()];
        let parts = 1 + (next() as usize) % 4;
        let mut pat = String::from(prefix);
        for p in 0..parts {
            if p > 0 && next() % 6 == 0 {
                pat.push('|');
            }
            let w = words[(next() as usize) % words.len()];
            let q = quants[(next() as usize) % quants.len()];
            match next() % 7 {
                0 => pat.push_str(&format!("(?=.*{w})")),
                1 => pat.push_str(&format!("(?!.*{w})")),
                2 => pat.push_str(&format!("(?<={w})")),
                3 => pat.push_str(&format!("(?<!{w})")),
                4 => pat.push_str(&format!("(?:{w}){q}")),
                5 => {
                    let w2 = words[(next() as usize) % words.len()];
                    pat.push_str(&format!("(?:{w}|{w2}){q}"));
                }
                _ => {
                    pat.push_str(w);
                    if !q.is_empty() {
                        pat.push_str(q);
                    }
                }
            }
            if next() % 3 == 0 {
                pat.push_str(".*");
            }
        }
        let Ok(t) = translate(&pat, false) else {
            continue;
        };
        let Ok(engine) = Engine::compile(&t) else {
            continue;
        };
        let finders: Vec<CiFinder> = t
            .required
            .iter()
            .map(|lit| CiFinder::new(lit.as_bytes()).unwrap())
            .collect();
        for &text in &corpus {
            let Ok(matched) = engine.is_match(text.as_bytes()) else {
                continue;
            };
            if matched {
                for (lit, finder) in t.required.iter().zip(&finders) {
                    assert!(
                        finder.find(text.as_bytes()),
                        "false negative for pattern={pat:?} lit={lit:?} on text={text:?}"
                    );
                }
            }
        }
    }
}

#[test]
fn ascii_twin_matches_unicode_engine_on_ascii_texts_fuzz() {
    let patterns = [
        r"(?in)(\w+)\s+\1",
        r"(?i)(\w+)\s+\1",
        r"(?c)(\w+)\s+\1",
        r"(?in)(\w+)\W+\1",
        r"(?in)(\S+)\s+\1",
        r"(?in)\y(\w+)\y.*\1",
        r"(?in)\m(\w+)\M\s+\1",
        r"(?in)[[:<:]](\w+)[[:>:]]\s+\1",
        r"(?in)(?=.*\w)(?=.*\s)(\w+)\s+\1",
        r"(?in)([\w\s]+)\1",
        r"(?in)([^\W]+)\1",
        r"(?in)([^\S]+)\1",
        r"(?in)([[:alpha:]]+)\s+\1",
        r"(?in)([[:alnum:]]+)\s+\1",
        r"(?c)([[:upper:]]+)\s+\1",
        r"(?c)([[:lower:]]+)\s+\1",
        r"(?in)([[:punct:]]+)\1",
        r"(?in)([[:print:]]+)\1",
        r"(?in)([[:graph:]]+)\1",
        r"(?in)([[:cntrl:]]+)\1",
        r"(?in)([^[:alpha:]]+)\1",
        r"(?in)([^[:punct:]]+)\1",
        r"(?in)([^[:space:]]+)\1",
        r"(?in)(?<=[\w])(\s+)\1",
        r"(?in)(\w)\Y\1",
    ];

    let mut texts: Vec<String> = vec![
        String::new(),
        "Draw a card. Draw a card.".into(),
        "bolt bolt".into(),
        "Bolt BOLT".into(),
        "a\tb  c\nc\r\x0B\x0Cd".into(),
        "foo_123\tfoo_123".into(),
        "--- --- !!! !!!".into(),
        "\x01\x01\x7f\x7f".into(),
        "1/1 creature token 1/1".into(),
        "the the quick brown fox".into(),
    ];
    let mut seed = 0x1234_ABCD_9876_5432u64;
    let mut next = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    let alphabet: Vec<char> = (1u8..=127u8).map(char::from).collect();
    for _ in 0..80 {
        let len = 1 + (next() as usize) % 48;
        let mut s = String::with_capacity(len);
        for _ in 0..len {
            s.push(alphabet[(next() as usize) % alphabet.len()]);
        }
        texts.push(s);
    }

    for pattern in patterns {
        let t = translate(pattern, false).unwrap();
        let twin = t
            .ascii_twin()
            .unwrap_or_else(|| panic!("no ascii_twin for {pattern}"));
        let unicode_engine = Engine::compile(&t).unwrap();
        let ascii_engine = Engine::compile(&twin).unwrap();
        for text in &texts {
            assert!(text.is_ascii());
            assert_eq!(
                unicode_engine.is_match(text.as_bytes()),
                ascii_engine.is_match(text.as_bytes()),
                "mismatch for pattern={pattern:?} on text={text:?}"
            );
        }
    }
}
