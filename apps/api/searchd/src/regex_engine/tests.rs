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
        let Engine::Backtracking(engine, _) = Engine::compile(&t).unwrap() else {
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
fn backref_prefilter_and_finite_expansion_compile_and_match() {
    let finite = translate(r"(?in)(\{[WUBRG]\})\1\1", false).unwrap();
    let exp = finite.expanded.as_ref().expect("finite expansion");
    assert!(!exp.backtracking);
    assert_eq!(exp.alt_literals.as_ref().map(Vec::len), Some(5));
    let eng = Engine::compile(exp).unwrap();
    assert!(eng.is_match(b"{W}{W}{W}").unwrap());
    assert!(!eng.is_match(b"{W}{U}{W}").unwrap());

    let alpha = translate(r"(?in)([a-z])\1\1", false).unwrap();
    let exp_a = alpha.expanded.as_ref().expect("alpha expansion");
    assert!(!exp_a.backtracking);
    assert_eq!(exp_a.alt_literals.as_ref().map(Vec::len), Some(26));

    for pat in [
        r"(?in)([0-9]+)/([0-9]+).*\1/\2",
        r"(?in)\m([a-z]{4,})\M.*\m\1\M",
        r"(?in)(\w+) \1",
    ] {
        let t = translate(pat, false).unwrap();
        let (pre, _) = t
            .backref_prefilter_translated()
            .unwrap_or_else(|| panic!("expected backref_prefilter for {pat}"));
        let pre_eng = Engine::compile(&pre).unwrap_or_else(|e| {
            panic!(
                "prefilter failed to compile for {pat}: {e:?} ({})",
                pre.source
            )
        });
        assert!(matches!(pre_eng, Engine::Linear(_)));
    }

    // Catastrophic quantified capture group must NOT get expanded or prefiltered.
    let cat = translate(r"(?in)(.|.)+\1xx?z", false).unwrap();
    assert!(cat.expanded.is_none());
    assert!(cat.backref_prefilter.is_none());
}

#[test]
fn extracts_sound_required_runs_and_start_prefixes() {
    let samples = [
        "Draw a card.",
        "Whenever ~ enters tapped, draw two cards.",
        "Trample, haste",
        "Strample is not trample",
        "Exile target creature.",
        "Destroy all artifacts.",
        " aaaa ",
        "a ba b",
        "dra",
        "token\nindestructible",
        "Lightning Bolt",
        "lightning\nabzan",
        "Abzan Beastmaster",
        "craterhoof",
        "Æther Vial",
        "",
    ];
    let patterns = [
        r"(?in)draw.*card",
        r"(?in)(draw|exile|destroy)",
        r"(?in)(?<=draw ).*card",
        r"(?in)\ytrample\y",
        r"(?in)^(?!.*creature).*draw",
        r"(?in)token(.|\n)*indestructible",
        r"(?in)draw?",
        r"(?in) a+ ",
        r"(?in)(a b)+",
        r"(?in)draw|",
        r"(?in)^a",
        r"(?in)^lightning",
        r"(?in)^[a-c]",
        r"(?in)^a?b",
        r"(?in)^foo|bar",
        r"(?in)^(a|l)",
        r"(?in)^(?:|a)b",
        r"(?in)^a{2}",
        r"(?in)^$",
        r"(?in)^\d|^[t-z]",
        r"^Abzan",
        r"\AL",
        r"(?q)draw a card",
    ];
    for pat in patterns {
        let t = translate(pat, false).unwrap();
        let eng = Engine::compile(&t).unwrap();
        for &text in &samples {
            if !eng.is_match(text.as_bytes()).unwrap() {
                continue;
            }
            let lowered = text.to_ascii_lowercase();
            for clause in &t.required {
                assert!(
                    clause
                        .iter()
                        .any(|run| lowered.contains(std::str::from_utf8(run).unwrap())),
                    "{pat} matches {text:?} without any of {clause:?}"
                );
            }
            if let Some(sp) = &t.start_prefix
                && (!sp.line_anchor || !text.contains('\n'))
            {
                let first = text.as_bytes().first().copied();
                assert!(
                    first
                        .is_some_and(|b| b < 128
                            && (sp.first_bytes[usize::from(b >> 6)] >> (b & 63)) & 1 == 1),
                    "{pat} matches {text:?}, which doesn't start as {sp:?} says"
                );
                if let Some((prefix, icase)) = &sp.prefix {
                    let start = text.as_bytes().get(..prefix.len());
                    assert!(
                        start.is_some_and(|start| if *icase {
                            start.eq_ignore_ascii_case(prefix)
                        } else {
                            start == prefix
                        }),
                        "{pat} matches {text:?}, which doesn't start with {prefix:?}"
                    );
                }
            }
        }
    }

    let prefix_of = |pat: &str| translate(pat, false).unwrap().start_prefix;
    // A letter in any case doubles the ranges of texts to read, so only two are kept.
    let any_case = prefix_of(r"(?in)^lightning").unwrap();
    assert_eq!(any_case.prefix, Some((b"li".to_vec(), true)));
    assert!(any_case.line_anchor);
    let exact = prefix_of(r"^Lightning Bolt").unwrap();
    assert_eq!(exact.prefix, Some((b"Lightnin".to_vec(), false)));
    assert!(!exact.line_anchor);
    assert!(!prefix_of(r"(?n)\Aa").unwrap().line_anchor);
    let class = prefix_of(r"^[a-c]").unwrap();
    assert_eq!(class.prefix, None);
    assert_eq!(class.first_bytes, [0, 0b111 << (b'a' - 64)]);
    assert_eq!(
        prefix_of(r"^a(?=b)c").unwrap().prefix,
        Some((b"a".to_vec(), false))
    );
    // None where a branch isn't held to the start, may start with nothing, or looks around
    // before its first character: that lookaround runs on every text, and must still run out
    // of steps on one the prefix would skip.
    for pat in [
        r"^foo|bar",
        r"a^b",
        r"^a?b",
        r"^(?:|a)b",
        r"^$",
        r"^.a",
        r"^é",
        r"^[^a]",
        r"^[[:alpha:]]",
        r"^(?=a)a",
        r"(?=a)^a",
        r"^(?!b)a",
        r"^\ma",
        r"^(?=(?:.|.)+xx?z)q",
        r"(?q)^a",
    ] {
        assert_eq!(prefix_of(pat), None, "{pat}");
    }
}

#[test]
fn lru_cache_evicts_at_capacity_and_shared_compile_respects_budget() {
    let mut cache: LruCache<u32, u32> = LruCache::new(2);
    cache.insert(1, 10);
    cache.insert(2, 20);
    assert_eq!(cache.get(&1), Some(10)); // 1 is now MRU, 2 is LRU
    cache.insert(3, 30);
    assert_eq!(cache.get(&2), None);
    assert_eq!(cache.get(&1), Some(10));
    assert_eq!(cache.get(&3), Some(30));

    // Shared compile reuses cached Arc<Engine> across calls and still charges Budget.
    let t = translate_cached(r"(?in)draw.*card", false).unwrap();
    let e1 = Engine::compile_within_shared(&t, &mut Budget::default()).unwrap();
    let e2 = Engine::compile_within_shared(&t, &mut Budget::default()).unwrap();
    assert!(Arc::ptr_eq(&e1, &e2));
    assert_eq!(problem(r"(?in)draw.*card"), None);
}

#[test]
fn lru_cache_stays_bounded_under_adversarial_flood_and_enforces_budget() {
    use std::thread;

    // 4 concurrent threads flooding 400 distinct patterns (> caps) plus oversized patterns.
    let handles: Vec<_> = (0..4)
        .map(|tid| {
            thread::spawn(move || {
                for i in 0..100 {
                    let pat = format!(r"(?in)word{tid}_{i}.*(?:draw|exile)");
                    let t = translate_cached(&pat, false).unwrap();
                    let _ = Engine::compile_within_shared(&t, &mut Budget::default()).unwrap();
                }
                // Oversized pattern (> TRANSLATE_CACHE_MAX_PATTERN_BYTES) compiles without entering translate cache.
                let long_pat = format!(
                    "(?in){}",
                    "a".repeat(TRANSLATE_CACHE_MAX_PATTERN_BYTES + 32)
                );
                let t = translate_cached(&long_pat, false).unwrap();
                let _ = Engine::compile_within_shared(&t, &mut Budget::default()).unwrap();
            })
        })
        .collect();
    for h in handles {
        h.join().unwrap();
    }

    let t_len = TRANSLATE_CACHE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .entries
        .len();
    let e_len = ENGINE_CACHE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .entries
        .len();
    assert!(
        t_len <= TRANSLATE_CACHE_CAP,
        "TRANSLATE_CACHE exceeded cap: {t_len} > {TRANSLATE_CACHE_CAP}"
    );
    assert!(
        e_len <= ENGINE_CACHE_CAP,
        "ENGINE_CACHE exceeded cap: {e_len} > {ENGINE_CACHE_CAP}"
    );

    // Per-search Budget must still reject once exhausted, even when every compile hits ENGINE_CACHE.
    let t = translate_cached(r"(?in)\w{10}draw", false).unwrap();
    let _warm = Engine::compile_within_shared(&t, &mut Budget::default()).unwrap();
    let mut shared_budget = Budget::default();
    let mut plain_budget = Budget::default();
    let mut shared_ok = 0usize;
    let mut plain_ok = 0usize;
    for _ in 0..2000 {
        if Engine::compile_within_shared(&t, &mut shared_budget).is_ok() {
            shared_ok += 1;
        } else {
            break;
        }
    }
    for _ in 0..2000 {
        if Engine::compile_within(&t, &mut plain_budget).is_ok() {
            plain_ok += 1;
        } else {
            break;
        }
    }
    assert!(
        shared_ok > 0 && shared_ok < 2000,
        "budget never exhausted: {shared_ok}"
    );
    assert_eq!(
        shared_ok, plain_ok,
        "cached compile must enforce identical Budget limits"
    );
}

#[test]
fn positive_lookaheads_and_groups_give_required_runs() {
    let req = |p: &str| -> Vec<Vec<String>> {
        let mut clauses: Vec<Vec<String>> = (translate(p, false).unwrap().required.iter())
            .map(|clause| {
                let mut runs: Vec<String> = (clause.iter())
                    .map(|run| String::from_utf8(run.clone()).unwrap())
                    .collect();
                runs.sort();
                runs
            })
            .collect();
        clauses.sort();
        clauses
    };
    let all = |runs: &[&str]| -> Vec<Vec<String>> {
        runs.iter().map(|run| vec![run.to_string()]).collect()
    };
    assert_eq!(
        req("(?in)(?=.*draw)(?=.*discard)"),
        all(&["discard", "draw"])
    );
    assert_eq!(
        req("(?in)(?=.*draw)(?!.*discard)(?=.*exile)"),
        all(&["draw", "exile"])
    );
    assert_eq!(req("(?in)(?:(?=.*draw))?"), all(&[]));
    assert_eq!(req("(?in)(?:(?=.*draw))+"), all(&["draw"]));
    assert_eq!(req("(?in)(?:(?=.*draw)){0}"), all(&[]));
    assert_eq!(
        req("(?in)(?=.*draw)|(?=.*discard)"),
        vec![vec!["discard".to_string(), "draw".to_string()]]
    );
    assert_eq!(
        req("(?in)(?=.*(draw|exile))(?=.*card)"),
        vec![
            vec!["card".to_string()],
            vec!["draw".to_string(), "exile".to_string()]
        ]
    );
    assert_eq!(
        req("(?in)(?<=draw) a (?=card)"),
        all(&["a", "card", "draw"])
    );
    assert_eq!(req("(?in)(?<!draw)card"), all(&["card"]));
    assert_eq!(req("(?in)abc(def)?ghi"), all(&["abc", "ghi"]));
    assert_eq!(req("(?in)colou?r"), all(&["colo", "r"]));
    assert_eq!(req("(?in)drawn+"), all(&["drawn"]));
}

#[test]
fn required_runs_never_miss_a_match_fuzz() {
    let mut next = crate::laws::random(0x5EED_CAFE_1234_5678);
    let words = [
        "draw", "discard", "exile", "card", "a", "ab", "b", "c", "12",
    ];
    let quants = ["", "", "?", "*", "+", "{0}", "{0,2}", "{1,2}"];
    let prefixes = ["(?in)", "(?i)", "(?n)", "(?c)", ""];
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
    let mut with_clauses = 0;
    for _ in 0..crate::property_helpers::runs(400).cases {
        let prefix = prefixes[(next() as usize) % prefixes.len()];
        let parts = 1 + (next() as usize) % 4;
        let mut pat = String::from(prefix);
        for p in 0..parts {
            if p > 0 && next().is_multiple_of(6) {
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
                    pat.push_str(q);
                }
            }
            if next().is_multiple_of(3) {
                pat.push_str(".*");
            }
        }
        let Ok(t) = translate(&pat, false) else {
            continue;
        };
        let Ok(engine) = Engine::compile(&t) else {
            continue;
        };
        with_clauses += usize::from(!t.required.is_empty());
        for &text in &corpus {
            if engine.is_match(text.as_bytes()) != Ok(true) {
                continue;
            }
            let lowered = text.to_ascii_lowercase();
            for clause in &t.required {
                assert!(
                    (clause.iter()).any(|run| lowered.contains(std::str::from_utf8(run).unwrap())),
                    "{pat:?} matches {text:?} without any of {clause:?}"
                );
            }
        }
    }
    assert!(with_clauses > 100, "{with_clauses}");
}

/// Patterns with a lookaround or a back reference and a class that is smaller in ASCII.
const WITH_ASCII_TWINS: [&str; 27] = [
    r"(?in)(\w+)\s+\1",
    r"(?i)(\w+)\s+\1",
    r"(?c)(\w+)\s+\1",
    r"(?in)(\w+)\W+\1",
    r"(?in)(\S+)\s+\1",
    r"(?in)\y(\w+)\y.*\1",
    r"(?in)\y(\w+)\y\s+\1\y",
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
    r"(?in)(?!\w+ing\M)\m\w+\s(?=\w)",
];

#[test]
fn ascii_twin_matches_as_the_engine_does_on_ascii_texts_fuzz() {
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
        "BOLT BOLT bolt bolt".into(),
        "Flying\nWhenever this creature attacks, draw a card, then discard a card.".into(),
    ];
    let mut next = crate::laws::random(0x1234_ABCD_9876_5432);
    let alphabet: Vec<char> = (1u8..=127u8).map(char::from).collect();
    for _ in 0..crate::property_helpers::runs(80).cases {
        let len = 1 + (next() as usize) % 48;
        let pick = |n: u64| alphabet[n as usize % alphabet.len()];
        // Half the texts say a part twice, as a back reference needs.
        let part: String = (0..len).map(|_| pick(next())).collect();
        texts.push(match next() % 2 {
            0 => part,
            _ => format!("{part} {part}"),
        });
    }

    for pattern in WITH_ASCII_TWINS {
        let t = translate(pattern, false).unwrap();
        let twin = t
            .ascii_twin()
            .unwrap_or_else(|| panic!("no twin for {pattern}"));
        assert!(twin.source.is_ascii(), "{pattern}");
        let engine = Engine::compile(&t).unwrap();
        let quicker = Engine::compile(&twin).unwrap();
        assert!(matches!(quicker, Engine::AsciiBacktracking(..)));
        let mut found = 0;
        for text in &texts {
            let answer = engine.is_match(text.as_bytes());
            found += usize::from(answer == Ok(true));
            assert_eq!(
                answer,
                quicker.is_match(text.as_bytes()),
                "{pattern:?} on {text:?}"
            );
        }
        assert!(found > 0 || pattern.contains("cntrl"), "{pattern}");
    }
}

/// A match is stopped by how often it goes back over the text, so a twin that took fewer
/// steps would answer a search that must time out.
#[test]
fn ascii_twin_runs_out_of_steps_where_the_engine_does() {
    let patterns = [
        r"(?in)(\w|\w)+\1xx?z",
        r"(?in)(\w)(?:\w|\s|\w)+\1xx?z",
        r"(?in)(?=(?:\y\w|\w\y|\s)+!)\w",
        r"(?in)(?!(?:\w|\s|\w)+\Y!)\m\w+!!",
        r"(?in)(?<=\y(?:\w\y|\w|\s)+)!!",
        r"(?in)([[:alpha:]])(?:[[:alnum:]]|[[:space:]]|[[:alpha:]])+\1[[:punct:]]{2}",
        r"(?c)([[:lower:]])(?:[[:lower:]]|[[:print:]]|[[:graph:]])+\1[[:cntrl:]]",
        r"(?in)(?=(?:\S|\S|\s)+\Y!)\S",
        r"(?in)[[:<:]](?:\w|\w)+[[:>:]](\s)\1",
    ];
    for pattern in patterns {
        let t = translate(pattern, false).unwrap();
        let twin = t
            .ascii_twin()
            .unwrap_or_else(|| panic!("no twin for {pattern}"));
        let engine = Engine::compile(&t).unwrap();
        let quicker = Engine::compile(&twin).unwrap();
        let (mut answered, mut stopped) = (0, 0);
        for count in 1..48 {
            for (part, end) in [("a", ""), ("ab ", ""), ("marauder ", "!"), ("a", " !")] {
                let text = part.repeat(count) + end;
                let answer = engine.is_match(text.as_bytes());
                match answer {
                    Ok(_) => answered += 1,
                    Err(TooSlow) => stopped += 1,
                }
                assert_eq!(
                    answer,
                    quicker.is_match(text.as_bytes()),
                    "{pattern:?} on {text:?}"
                );
            }
        }
        assert!(
            answered > 0 && stopped > 0,
            "{pattern}: {answered} {stopped}"
        );
    }
}

#[test]
fn gives_an_ascii_twin_only_where_it_reads_the_same() {
    let twin = |pattern: &str| translate(pattern, false).unwrap().ascii_source;
    // A pattern a linear engine runs needs none.
    assert_eq!(twin(r"(?in)\w+\s"), None);
    assert_eq!(twin(r"(?in)\ydraw\y"), None);
    // Nor does one whose classes are the same in ASCII, unless a back reference compares
    // letters in any case.
    assert_eq!(twin(r"(?c)(a|b)c\1[0-9]"), None);
    assert_eq!(twin(r"(?c)(?=a)[a-c]"), None);
    assert!(twin(r"(?in)(a+)\1").is_some());
    // A character beyond ASCII can't be read as bytes.
    assert_eq!(twin(r"(?in)(\w+)é\1"), None);
    assert_eq!(twin(r"(?in)(\w+)[a-é]\1"), None);
    assert_eq!(twin(r"(?in)(\w+)[^\u0100]\1"), None);
    assert_eq!(twin(r"(?in)(\w+)\uFFFF\1"), None);
    assert_eq!(
        twin(r"(?c)(\w+)\s\1").as_deref(),
        Some(r"(?<g1>[A-Za-z0-9_]{1,})[\t\n\x0B\x0C\r ](?:\k<g1>)")
    );
    assert_eq!(
        twin(r"(?c)(a)\1\y").as_deref(),
        Some(concat!(
            r"(?<g1>a)(?:\k<g1>)",
            "(?:(?<=[A-Za-z0-9_])(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?=[A-Za-z0-9_]))"
        ))
    );
    // What matches nothing is written without the characters beyond ASCII.
    assert_eq!(
        twin(r"(?c)(a)\1\w{0}(?:|b)").as_deref(),
        Some(r"(?<g1>a)(?:\k<g1>)[A-Za-z0-9_]{0}[^\x00-\x7F]?(?:[^\x00-\x7F]?|b)")
    );
}
