import { describe, expect, expectTypeOf, it } from "vitest";
import {
  readAnyLength,
  readSearch,
  readSyntax,
  type Part,
  type SearchReading,
  type SyntaxReading,
  type SyntaxTerm,
  type Term,
  unclosedOf,
} from "@/lib/search/reader";
import { readNumberValue } from "@/lib/search/stats";

function read(text: string): SearchReading {
  const reading = readSearch(text);
  if (!reading.ok) throw new Error(reading.message);
  return reading;
}

function only(text: string): Term {
  const { root } = read(text);
  if (root?.type !== "term") throw new Error(`${text} didn't read into one term`);
  return root;
}

// A reading's structure in brief: `or(name:a, and(name:b, -name:c))`.
function outline(part: Part | null): string {
  if (!part) return "";
  const sign = part.negated ? "-" : "";
  if (part.type === "term") return `${sign}${part.word}${part.comparison}${part.value}`;
  const outlined = part.parts.map(outline);
  return `${sign}${part.join}(${outlined.join(", ")})`;
}

describe("reading search text", () => {
  it("reads a plain word as a name word", () => {
    expect(only("bolt")).toEqual({
      type: "term",
      word: "name",
      typed: "",
      comparison: ":",
      value: "bolt",
      form: "plain",
      exact: false,
      negated: false,
      span: { start: 0, end: 4 },
      treatment: { kind: "searched" },
    });
  });

  it("ends a name word at an attached slash and reads what follows as more search text", () => {
    for (const [text, reading] of [
      ["power/x/", "and(name:power, name:x)"],
      ["pow>er/x/", "and(pow>er, name:x)"],
      ["power/x/y", "and(name:power, name:x, name:y)"],
      ["power/x", "and(name:power, name:x)"],
      ['"power"/x/', "and(name:power, name:x)"],
      ["-power/x/", "and(-name:power, name:x)"],
      ["power/x/t:god", "and(name:power, name:x, t:god)"],
      ["s>ro/e/", "and(s>ro, name:e)"],
      ["s>/roe/", "and(s>, name:roe)"],
      ['order>""/x/', 'and(order>"", name:x)'],
      ["power/x/or bolt", "or(and(name:power, name:x), name:bolt)"],
      ["power/or/bolt", "or(name:power, name:bolt)"],
      ["power/t:god/", "and(name:power, t:god/)"],
    ] as const) {
      const { root, skipped } = read(text);
      expect(outline(root), text).toBe(reading);
      expect(skipped, text).toEqual([]);
    }

    const text = "power/x/(t:god";
    expect(read(text).unclosed).toBe(")");
    expect(unclosedOf(text)).toBe(")");

    expect(only("shop>ro/e/")).toMatchObject({ value: "ro/e/", treatment: { kind: "unknown" } });
    expect(only("o:foo/bar")).toMatchObject({ value: "foo/bar", form: "plain" });
  });

  it("reads a quoted phrase as one name word, and ! before it as an exact name", () => {
    expect(only('"lightning bolt"')).toMatchObject({
      word: "name",
      value: "lightning bolt",
      form: "quoted",
      exact: false,
    });
    expect(only('!"Lightning Bolt"')).toMatchObject({
      word: "name",
      value: "Lightning Bolt",
      form: "quoted",
      exact: true,
      span: { start: 0, end: 17 },
    });
    expect(only("!fire")).toMatchObject({ value: "fire", form: "plain", exact: true });
  });

  it("reads a quote mark with no mark of its kind after it as part of the word", () => {
    expect(outline(read("'cause or bolt").root)).toBe("or(name:'cause, name:bolt)");
    expect(outline(read("“cause or bolt").root)).toBe("or(name:“cause, name:bolt)");
    expect(outline(read("o:'em t:sorcery date<2026-11-01").root)).toBe(
      "and(o:'em, t:sorcery, date<2026-11-01)",
    );
    expect(outline(read("t:sorcery date<2026-11-01 o:'em").root)).toBe(
      "and(t:sorcery, date<2026-11-01, o:'em)",
    );
    expect(outline(read("o:'em up").root)).toBe("and(o:'em, name:up)");
    expect(read(`!'Lightning Bolt"`).terms[0]).toMatchObject({
      value: "'Lightning",
      form: "plain",
      exact: true,
    });
    expect(outline(read("“cause o:'enters tapped'").root)).toBe(
      "and(name:“cause, o:enters tapped)",
    );
    expect(outline(read("'cause or bolt o:don't").root)).toBe(
      "and(name:cause or bolt o:don, name:t)",
    );
    expect(outline(read("‘cause or bolt o:don’t").root)).toBe(
      "and(name:cause or bolt o:don, name:t)",
    );
  });

  it("reads an apostrophe inside a word, and other marks, as part of the word", () => {
    expect(only("o:don't")).toMatchObject({ value: "don't", form: "plain" });
    expect(outline(read("urza's saga").root)).toBe("and(name:urza's, name:saga)");
    expect(read("!«Lightning Bolt»").terms[0]).toMatchObject({
      value: "«Lightning",
      form: "plain",
    });
    expect(read("!`Lightning Bolt`").terms[0]).toMatchObject({
      value: "`Lightning",
      form: "plain",
    });
  });

  it("reads a minus sign as negation", () => {
    expect(only("-bolt")).toMatchObject({
      value: "bolt",
      negated: true,
      span: { start: 0, end: 5 },
    });
  });

  it("reads or, and, brackets and minus signs", () => {
    expect(outline(read("bolt or shock").root)).toBe("or(name:bolt, name:shock)");
    expect(outline(read("bolt OR shock").root)).toBe("or(name:bolt, name:shock)");
    expect(outline(read("bolt and shock").root)).toBe("and(name:bolt, name:shock)");
    expect(outline(read("(bolt or shock) -fire").root)).toBe(
      "and(or(name:bolt, name:shock), -name:fire)",
    );
    expect(outline(read("-(bolt or shock)").root)).toBe("-or(name:bolt, name:shock)");
  });

  it("binds and tighter than or", () => {
    expect(outline(read("a or b c").root)).toBe("or(name:a, and(name:b, name:c))");
    expect(outline(read("a b or c").root)).toBe("or(and(name:a, name:b), name:c)");
  });

  it("keeps each term's search word, canonical and as typed, its comparison and its value", () => {
    expect(only("type:creature")).toMatchObject({
      word: "t",
      typed: "type",
      comparison: ":",
      value: "creature",
    });
    expect(only("T:creature")).toMatchObject({ word: "t", typed: "T" });
    expect(only("usd>=0.5")).toMatchObject({ word: "usd", comparison: ">=", value: "0.5" });
    expect(only("pow>tou")).toMatchObject({ word: "pow", comparison: ">", value: "tou" });
    expect(only("mv!=3")).toMatchObject({ word: "mv", comparison: "!=", value: "3" });
    expect(only("c<=bg")).toMatchObject({ word: "c", comparison: "<=", value: "bg" });
    expect(only('o:"enters tapped"')).toMatchObject({
      word: "o",
      value: "enters tapped",
      form: "quoted",
    });
    expect(only("t:/land.*creature/")).toMatchObject({
      word: "t",
      value: "land.*creature",
      form: "regex",
    });
    // A pattern runs to the next / that isn't written \/, spaces and all.
    expect(only(String.raw`o:/one\/two three/`)).toMatchObject({
      value: String.raw`one\/two three`,
      form: "regex",
    });
  });

  it("keeps the stretch of text each part came from", () => {
    const text = 'bolt  -t:creature (o:"draw a card" or ++)';
    const { root, terms } = read(text);
    expect(terms.map((term) => text.slice(term.span.start, term.span.end))).toEqual([
      "bolt",
      "-t:creature",
      'o:"draw a card"',
      "++",
    ]);
    const group = root?.type === "group" ? root.parts[2] : undefined;
    expect(group && text.slice(group.span.start, group.span.end)).toBe('(o:"draw a card" or ++)');
  });

  it("keeps whole a value Scryfall doesn't split", () => {
    for (const text of [
      ...["s:10e", "e:2xm", "b:10e", "g:10e", "date=10e", "date=2011e"],
      ...["oracleid:4457ed35-7c10-48c8-9776-456485fdf070", "date=2007-07-13", "m:3ww", "o:3rd"],
      ...["t:2e", "100a", 'cn:"84a"', "edhrec<1.5", "cn:a10", "mv=even", "pow=-xx", "pow=?x"],
      ...["mv=evenx"],
    ]) {
      expect(read(text).terms, text).toHaveLength(1);
    }
  });

  it("reads a colour word's value as plain text, a slash too, up to the next space", () => {
    expect(outline(read("c:/b/u").root)).toBe("c:/b/u");
    expect(outline(read("c:/b r/").root)).toBe("and(c:/b, name:r)");
    for (const text of ["c:/b/", "colour:/b/", "ID:/B/", "ci=/b/", "produces>=/wu/", "-c:/"]) {
      expect(only(text).form, text).toBe("plain");
    }
    expect(only("o:/b r/")).toMatchObject({ value: "b r", form: "regex" });
  });

  it("reads not:x as a negated is:x, and has:x as is:x", () => {
    expect(only("not:foil")).toMatchObject({
      word: "is",
      typed: "not",
      value: "foil",
      negated: true,
    });
    expect(only("-not:foil")).toMatchObject({ word: "is", typed: "not", negated: false });
    expect(only("has:watermark")).toMatchObject({ word: "is", typed: "has", negated: false });
  });

  it("skips what it can't read, says so, and reads the rest", () => {
    const reading = read(") bolt or");
    expect(outline(reading.root)).toBe("name:bolt");
    expect(reading.skipped.map((skipped) => skipped.text)).toEqual([")", "or"]);
    const dangling = read("a and or b");
    expect(outline(dangling.root)).toBe("or(name:a, name:b)");
    expect(dangling.skipped.map((skipped) => skipped.text)).toEqual(["and"]);
    expect(outline(read("(bolt or shock").root)).toBe("or(name:bolt, name:shock)");
    expect(only('"lightning bolt')).toMatchObject({ value: "lightning bolt", form: "quoted" });
    expect(read('"lightning bolt').unclosed).toBe('"');
    expect(read("'lightning bolt").unclosed).toBe("");
    expect(read("“lightning bolt").unclosed).toBe("");
  });
});

describe("search words", () => {
  it("ignores words we have no data for, with the reason", () => {
    const reason = (text: string) => {
      const { treatment } = only(text);
      return treatment.kind === "searched" ? "" : treatment.reason;
    };
    expect(reason("cube:vintage")).toMatch(/cube/);
    expect(reason("eur<5")).toMatch(/euro/);
    expect(reason("in:ru")).toMatch(/language/);
    expect(reason("lore:pest")).toMatch(/name/);
  });

  it("says which words it doesn't know", () => {
    for (const text of ["foo:bar", "is:foo", "order:foo"]) {
      const { treatment } = only(text);
      expect(treatment.kind, text).toBe("unknown");
      expect(treatment.kind !== "searched" && treatment.reason, text).toMatch(/foo/);
    }
  });

  it("warns of a shop with a comparison it doesn't take", () => {
    for (const text of ["shop>okc", "shop>/okc/"]) {
      const { treatment } = only(text);
      expect(treatment.kind, text).toBe("unknown");
      expect(treatment.kind !== "searched" && treatment.reason, text).toMatch(/only ":"/);
    }
  });

  it("reads quotes inside a comparison that searches a name as part of the bare word", () => {
    for (const [text, reading] of [
      ['f>"ire dragon"', 'and(f>"ire, name:dragon")'],
      ['f>"ire"dragon', 'f>"ire"dragon'],
      ["f>'ire dragon'", "and(f>'ire, name:dragon')"],
      ["f>“ire dragon”", "and(f>“ire, name:dragon”)"],
      ['pow>"er x"', 'and(pow>"er, name:x")'],
      ['t>"he"x', 't>"he"x'],
      ['f>"ire x', 'and(f>"ire, name:x)'],
      ['f>"ire /x/"', 'and(f>"ire, name:x)'],
      ['f>"ire x " t:phoenix', 'and(f>"ire, name:x, t:phoenix)'],
      ['drag>"on x " t:phoenix', 'and(name:drag>"on, name:x, t:phoenix)'],
      ['drag<"on" t:phoenix', 'and(name:drag<"on", t:phoenix)'],
      ['f>"ire -" t:phoenix', 'and(f>"ire, -name:", t:phoenix)'],
      ['f>"ire !" t:phoenix', 'and(f>"ire, name:", t:phoenix)'],
      ['f>"ire o:" t:phoenix', 'and(f>"ire, o:", t:phoenix)'],
      ['f>"ire o:"a b" t:phoenix', 'and(f>"ire, o:a b, t:phoenix)'],
    ] as const) {
      const { root, skipped, unclosed } = read(text);
      expect(outline(root), text).toBe(reading);
      expect(skipped, text).toEqual([]);
      expect(unclosed, text).toBe("");
      expect(unclosedOf(text), text).toBe(unclosed);
    }
    // Only the mark that closed the cut value opens no quote. A later one still runs to the
    // end of the text (#165).
    for (const [text, reading] of [
      ['o>"sol ring" o:"add {c}', 'and(o>"sol, name:ring", o:add {c})'],
      ['drag>"on x" o:"add {c}', 'and(name:drag>"on, name:x", o:add {c})'],
      ['f>"ire dragon" "sol ring', 'and(f>"ire, name:dragon", name:sol ring)'],
    ] as const) {
      expect(outline(read(text).root), text).toBe(reading);
      expect(unclosedOf(text), text).toBe('"');
    }
    expect(only('mv!="even"')).toMatchObject({ form: "quoted", value: "even" });
    expect(only('shop>"gaming hoard"')).toMatchObject({ form: "quoted", value: "gaming hoard" });
    expect(only('include>"unstocked"')).toMatchObject({ form: "quoted", value: "unstocked" });
    expect(read("f>ire(dragon)").skipped.map(({ reason }) => reason)).toEqual([
      "has no opening bracket",
    ]);
  });

  it("reads no number word's quoted value as a number", () => {
    const typedWords = [
      ...["mv", "cmc", "pow", "POW", "power", "tou", "pt", "loy", "year", "edhrec"],
      ...["prints", "sets", "paperprints", "papersets", "artists", "illustrations"],
      ...["usd", "usdfoil", "shopprice"],
    ];
    for (const typed of typedWords) {
      for (const value of ['"1"', "'1'", "“1”", '"abc"']) {
        for (const comparison of [":", "="]) {
          const term = only(`${typed}${comparison}${value}`);
          expect(term.treatment, `${typed}${comparison}${value}`).toEqual({
            kind: "unknown",
            reason: `${term.word}: "${term.value}" is in quotes`,
          });
        }
        for (const comparison of ["!=", "<", "<=", ">", ">="]) {
          const text = `${typed}${comparison}${value}`;
          expect(only(text).treatment, text).toEqual({ kind: "searched" });
        }
      }
    }
    for (const text of [
      ...['cn:"84a"', 'number="2461449601"', 'cn>"104"', 'date:"2021"', 'mv:"EVEN"', "cmc='odd'"],
      ...['mv!="even"'],
    ]) {
      expect(only(text).treatment, text).toEqual({ kind: "searched" });
    }
    expect(only('mv="ev"').treatment).toEqual({ kind: "unknown", reason: 'mv: "ev" is in quotes' });
    for (const text of ['eur>"1"', "tix<'.'", 'eur!="1"']) {
      expect(only(text).treatment, text).toEqual({ kind: "searched" });
    }
    expect(only('eur="1"').treatment).toMatchObject({ kind: "no-data" });
  });

  it("reads a number word's plain value that is no number or stat as a name word", () => {
    const typedWords = [
      ...["mv", "cmc", "pow", "POW", "power", "tou", "pt", "loy", "cn", "number", "year"],
      ...["edhrec", "prints", "artists", "usd", "usdfoil", "eur", "tix", "shopprice"],
    ];
    for (const typed of typedWords) {
      for (const comparison of ["!=", "<", "<=", ">", ">="]) {
        for (const value of ["er", "-er", "e.r", "+er", "even", "-x"]) {
          const text = `${typed}${comparison}${value}`;
          expect(only(text), text).toMatchObject({ typed, value, treatment: { kind: "searched" } });
        }
      }
    }
    for (const [text, reason] of [
      ["pow:er", 'pow: "er" isn\'t a number or a stat'],
      ["pow=er", 'pow: "er" isn\'t a number or a stat'],
      ["pow=w", 'pow: "w" isn\'t a number or a stat'],
      ["usd:abc", 'usd: "abc" isn\'t a number or a stat'],
      ["mv=ev", 'mv: "ev" isn\'t a number, even or odd'],
      ["pow>2461449601", 'pow: "2461449601" is out of range'],
    ] as const) {
      expect(only(text).treatment, text).toEqual({ kind: "unknown", reason });
    }
    // mv!=even reads as "not even", as Scryfall's guide reads !=, where its search finds
    // nothing (Nov 24, 2026, #625).
    expect(only("mv!=even").treatment).toEqual({ kind: "searched" });
  });

  it("ignores a number word's value out of Scryfall's range", () => {
    const typedWords = [
      ...["mv", "cmc", "pow", "POW", "power", "tou", "pt", "loy", "cn", "number", "year"],
      ...["edhrec", "prints", "sets", "paperprints", "papersets", "artists", "illustrations"],
      ...["usd", "usdfoil", "shopprice"],
    ];
    const outside = [
      "2461449601",
      "-2461449601",
      "2461449600.0001",
      "002461449601",
      "9".repeat(400),
    ];
    const inside = ["2461449600", "-2461449600", "2461449600.0", "0002461449600", "0"];
    for (const typed of typedWords) {
      for (const value of outside) {
        const term = only(`${typed}=${value}`);
        expect(term.treatment, `${typed}=${value}`).toEqual({
          kind: "unknown",
          reason: `${term.word}: "${value}" is out of range`,
        });
      }
      for (const value of inside) {
        expect(only(`${typed}=${value}`).treatment, `${typed}=${value}`).toEqual({
          kind: "searched",
        });
      }
    }
    for (const comparison of [":", "!=", "<", "<=", ">", ">="]) {
      expect(only(`pow${comparison}2461449601`).treatment.kind, comparison).toBe("unknown");
    }
    const [number, name] = read("cn:2461449601a").terms;
    expect(number!.treatment).toEqual({
      kind: "unknown",
      reason: 'cn: "2461449601" is out of range',
    });
    expect(name!.treatment).toEqual({ kind: "searched" });
    // A quoted collector number is matched whole: Scryfall's cn:"2461449601" finds
    // nothing, with no warning.
    expect(only('cn:"2461449601"').treatment).toEqual({ kind: "searched" });
  });

  it("ignores a run of digits and dots out of Scryfall's range", () => {
    for (const value of ["99999999999.5.5", "2461449600.1.1"]) {
      expect(only(`pow=${value}`).treatment, value).toEqual({
        kind: "unknown",
        reason: `pow: "${value}" is out of range`,
      });
    }
    expect(only("pow=2461449600.0.1").treatment).toEqual({ kind: "searched" });
  });

  // A pattern that tries each place the number could end takes seconds on each value, as its
  // time grows with the square of the digits. A search reads such a value many times over.
  it.each([
    ["digits", "1".repeat(100_000)],
    ["a minus sign and digits", `-${"1".repeat(100_000)}`],
    ["digits on both sides of a dot", `${"1".repeat(50_000)}.${"1".repeat(50_000)}`],
  ])("finds no number in under 50 ms where a letter follows %s", (_, run) => {
    const start = performance.now();
    expect(readNumberValue(`${run}b`).ok).toBe(false);
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe("a bracket after a name word (#656, LOC-32)", () => {
  it("reads a name word on through an opening bracket, while ending search words and quoted phrases at one", () => {
    expect(outline(read("t:dragon(t:legendary)").root)).toBe("and(t:dragon, t:legendary)");
    expect(outline(read('"dragon"(t:legendary)').root)).toBe("and(name:dragon, t:legendary)");
    expect(read("dragon(t:legendary").unclosed).toBe("");
    expect(unclosedOf("t:dragon(t:legendary")).toBe(")");
  });
});

describe("the length limit", () => {
  it("refuses text over 1,000 characters", () => {
    expect(readSearch("a".repeat(1000)).ok).toBe(true);
    expect(readSearch("a".repeat(1001))).toMatchObject({ ok: false, reason: "too-long" });
    // Characters, not bytes or UTF-16 units: each of these is one character.
    expect(readSearch("û".repeat(1000)).ok).toBe(true);
    expect(readSearch("🔥".repeat(1000)).ok).toBe(true);
    expect(readSearch("🔥".repeat(1001)).ok).toBe(false);
  });
});

describe("syntax readings and shorthands", () => {
  it("narrows readSyntax to SyntaxReading without treatment while preserving quote typing", () => {
    expectTypeOf(readSyntax('o:"enters tapped"')).toEqualTypeOf<SyntaxReading>();
    expectTypeOf(readSyntax("bolt")).not.toExtend<SearchReading>();
    expectTypeOf(readAnyLength("bolt")).toEqualTypeOf<SearchReading>();
    const term = readSyntax('o:"enters tapped"').terms[0]!;
    expectTypeOf(term).toEqualTypeOf<SyntaxTerm>();
    if (term.form === "quoted") {
      expectTypeOf(term.quote).toEqualTypeOf<'"' | "'">();
      expect(term.quote).toBe('"');
    }
  });
});
