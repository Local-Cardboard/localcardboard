import { describe, expect, expectTypeOf, it } from "vitest";
import {
  readAnyLength,
  readSearch,
  readSyntax,
  SHORTHANDS,
  type Part,
  type SearchReading,
  type SyntaxReading,
  type SyntaxTerm,
  type Term,
  unclosedOf,
} from "@/lib/search/reader";
import { readNumberValue } from "@/lib/search/stats";
import { canonicalValue, valueAsRead } from "@/lib/search/words";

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

// Parts without the stretches of text they came from.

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

  it("reads curly and single quotes as quotes: one of a kind opens, the next of that kind closes", () => {
    for (const text of [
      ...["!“Lightning Bolt”", "!'Lightning Bolt'", "!‘Lightning Bolt’", '!“Lightning Bolt"'],
      ...["!”Lightning Bolt“", "!‘Lightning Bolt'"],
    ]) {
      expect(only(text), text).toMatchObject({
        value: "Lightning Bolt",
        form: "quoted",
        exact: true,
        span: { start: 0, end: text.length },
      });
    }
    expect(only("o:“enters tapped”")).toMatchObject({ word: "o", value: "enters tapped" });
    expect(only("o:'enters tapped'")).toMatchObject({ word: "o", value: "enters tapped" });
    expect(only(`!'Henzie "Toolbox" Torre'`)).toMatchObject({ value: 'Henzie "Toolbox" Torre' });
    expect(only("!“Urza's Saga”")).toMatchObject({ value: "Urza's Saga" });
    expect(read("!'Urza's Saga'").terms[0]).toMatchObject({ value: "Urza", form: "quoted" });
    expect(read('!“Henzie "Toolbox" Torre”').terms[0]).toMatchObject({ value: "Henzie " });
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

  it("splits a number word's value where its number ends, reading the rest as more text", () => {
    expect(outline(read("cn:84a").root)).toBe("and(cn:84, name:a)");
    expect(outline(read("pow=0-1").root)).toBe("and(pow=0, -name:1)");
    expect(outline(read("cmc>=1.5e").root)).toBe("and(mv>=1.5, name:e)");
    expect(outline(read("pow>-1★").root)).toBe("and(pow>-1, name:★)");
    expect(outline(read("-(cn:84a)").root)).toBe("-and(cn:84, name:a)");
    for (const word of ["mv", "pow", "tou", "pt", "loy", "year", "usd", "eur", "tix", "edhrec"]) {
      expect(outline(read(`${word}=2q`).root), word).toBe(`and(${word}=2, name:q)`);
    }
    for (const word of ["prints", "sets", "paperprints", "papersets", "illustrations", "artists"]) {
      expect(outline(read(`${word}>=1q`).root), word).toBe(`and(${word}>=1, name:q)`);
    }
    const [number, name] = read("cn:84a").terms;
    expect(number!.span).toEqual({ start: 0, end: 5 });
    expect(name!.span).toEqual({ start: 5, end: 6 });
  });

  it("ends a number word's value after a lone star or X, as after a number", () => {
    expect(outline(read("pow=xx").root)).toBe("and(pow=x, name:x)");
    expect(outline(read("pow=*x").root)).toBe("and(pow=*, name:x)");
    expect(outline(read("pow=**").root)).toBe("and(pow=*, name:*)");
    expect(outline(read("POW=XX").root)).toBe("and(pow=X, name:X)");
    expect(outline(read("pow=x1").root)).toBe("and(pow=x, name:1)");
    expect(outline(read("pow=x-1").root)).toBe("and(pow=x, -name:1)");
    expect(outline(read("pow=xt:goblin").root)).toBe("and(pow=x, t:goblin)");
    expect(outline(read("cn:XLN-178").root)).toBe("and(cn:X, name:LN-178)");
    const numberWords = [
      ...["mv", "pow", "tou", "pt", "loy", "cn", "year", "edhrec", "usd", "usdfoil"],
      ...["shopprice", "eur", "tix", "prints", "sets", "paperprints", "papersets"],
      ...["illustrations", "artists"],
    ];
    for (const word of numberWords) {
      expect(outline(read(`${word}>xa`).root), word).toBe(`and(${word}>x, name:a)`);
      expect(outline(read(`${word}>=*a`).root), word).toBe(`and(${word}>=*, name:a)`);
    }
    const [stat, name] = read("pow=xx").terms;
    expect(stat!.span).toEqual({ start: 0, end: 5 });
    expect(name!.span).toEqual({ start: 5, end: 6 });
  });

  it("ends a number word's value after a lone Y or Z, as after a lone X (LOC-142)", () => {
    expect(outline(read("pow=yy").root)).toBe("and(pow=y, name:y)");
    expect(outline(read("pow=yz").root)).toBe("and(pow=y, name:z)");
    expect(outline(read("pow=yx").root)).toBe("and(pow=y, name:x)");
    expect(outline(read("POW=ZY").root)).toBe("and(pow=Z, name:Y)");
    expect(outline(read("pow=yt:goblin").root)).toBe("and(pow=y, t:goblin)");
    expect(outline(read("cn:zzz").root)).toBe("and(cn:z, name:zz)");
    expect(outline(read("cn:ZEN-109").root)).toBe("and(cn:Z, name:EN-109)");
    const numberWords = [
      ...["mv", "pow", "tou", "pt", "loy", "cn", "year", "edhrec", "usd", "usdfoil"],
      ...["shopprice", "eur", "tix", "prints", "sets", "paperprints", "papersets"],
      ...["illustrations", "artists"],
    ];
    for (const word of numberWords) {
      expect(outline(read(`${word}>ya`).root), word).toBe(`and(${word}>y, name:a)`);
      expect(outline(read(`${word}>=Za`).root), word).toBe(`and(${word}>=Z, name:a)`);
    }
    expect(outline(read("-cn:zzz").root)).toBe("-cn:zzz");
    expect(outline(read('cn:"zzz"').root)).toBe("cn:zzz");
  });

  it("ends a stat's or the mana value's value after the stat it names, by its longest spelling", () => {
    expect(outline(read("pow>toux").root)).toBe("and(pow>tou, name:x)");
    expect(outline(read("pow>toughnessx").root)).toBe("and(pow>toughness, name:x)");
    expect(outline(read("pow>touc").root)).toBe("and(pow>tou, name:c)");
    expect(outline(read("pow>powtoux").root)).toBe("and(pow>powtou, name:x)");
    expect(outline(read("pow>loyal").root)).toBe("and(pow>loy, name:al)");
    expect(outline(read("tou>powerx").root)).toBe("and(tou>power, name:x)");
    expect(outline(read("pow>TOUx").root)).toBe("and(pow>TOU, name:x)");
    expect(outline(read("pow>cmca").root)).toBe("and(pow>cmc, name:a)");
    expect(outline(read("mv>powx").root)).toBe("and(mv>pow, name:x)");
    expect(outline(read("pow>xtou").root)).toBe("and(pow>x, name:tou)");
  });

  it("ends every other number word's value after the stat it names", () => {
    expect(outline(read("usd>toux").root)).toBe("and(usd>tou, name:x)");
    expect(outline(read("cn:toux").root)).toBe("and(cn:tou, name:x)");
    expect(outline(read("prints>toux").root)).toBe("and(prints>tou, name:x)");
    expect(outline(read("year>toughnessx").root)).toBe("and(year>toughness, name:x)");
    expect(outline(read("usdfoil<cmca").root)).toBe("and(usdfoil<cmc, name:a)");
    expect(outline(read("-usd>toux").root)).toBe("-usd>toux");
  });

  it("ends a number word's value where its run of digits and dots ends", () => {
    expect(outline(read("pow=.x").root)).toBe("and(pow=., name:x)");
    expect(outline(read("pow=-.x").root)).toBe("and(pow=-., name:x)");
    expect(outline(read("pow=..x").root)).toBe("and(pow=.., name:x)");
    expect(outline(read("pow=.-1").root)).toBe("and(pow=., -name:1)");
    expect(outline(read("pow>.tou").root)).toBe("and(pow>., name:tou)");
    expect(outline(read("pow=1..x").root)).toBe("and(pow=1.., name:x)");
    for (const text of ["pow=..5", "pow=0..5", "pow=0.0.5", "pow=0.5.5", "pow=-..5", "cn=..5"]) {
      expect(read(text).terms, text).toHaveLength(1);
    }
    const numberWords = [
      ...["mv", "pow", "tou", "pt", "loy", "cn", "year", "edhrec", "usd", "usdfoil"],
      ...["shopprice", "eur", "tix", "prints", "sets", "paperprints", "papersets"],
      ...["illustrations", "artists"],
    ];
    for (const word of numberWords) {
      expect(outline(read(`${word}>.a`).root), word).toBe(`and(${word}>., name:a)`);
    }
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

  it("keeps whole a number word's value after its own minus sign", () => {
    expect(outline(read("-cn:84a").root)).toBe("-cn:84a");
    expect(outline(read("-pow=xx").root)).toBe("-pow=xx");
    expect(outline(read("-mv=2e").root)).toBe("-mv=2e");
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

  it("reads ++ and @@ as unique:prints and unique:art", () => {
    expect(only("++")).toMatchObject({ word: "unique", typed: "++", value: "prints" });
    expect(only("@@")).toMatchObject({ word: "unique", typed: "@@", value: "art" });
  });

  it("reads a lone ! as an exact name of nothing, and a lone minus sign as a negated name word of nothing", () => {
    const nothing = { word: "name", value: "", form: "plain" };
    expect(only("!")).toMatchObject({ ...nothing, exact: true, negated: false });
    expect(only("-!")).toMatchObject({ ...nothing, exact: true, negated: true });
    expect(only("-")).toMatchObject({ ...nothing, exact: false, negated: true });
    expect(outline(read("bolt - or (shock !)").root)).toBe(
      "or(and(name:bolt, -name:), and(name:shock, name:))",
    );
    for (const text of ["!", "-", "bolt -", "(bolt !)"]) {
      expect(read(text).skipped, text).toEqual([]);
    }
    expect(read('!""').skipped.map((skipped) => skipped.text)).toEqual(['!""']);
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
    const noData = [
      "cube:vintage",
      "eur<5",
      "tix>=1",
      "order:eur",
      "order:tix",
      "order:review",
      "prefer:eur-low",
      "prefer:eur-high",
      "prefer:tix-low",
      "prefer:tix-high",
      "cheapest:eur",
      "cheapest:tix",
      "display:grid",
      "in:ru",
      "in:japanese",
      "new:language",
      ...["artistmisprint", "invitational", "covered", "worthy", "spellbook", "spikey"].map(
        (word) => `is:${word}`,
      ),
      ...["translucent", "conjureonly", "oddframe", "newinpauper", "rebalanced"].map(
        (word) => `is:${word}`,
      ),
      "not:spikey",
      "lore:pest",
    ];
    for (const text of noData) {
      const { treatment } = only(text);
      expect(treatment.kind, text).toBe("no-data");
      expect(treatment.kind !== "searched" && treatment.reason, text).toMatch(/\w{3}/);
    }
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

  it("searches a name for an unsupported comparison and keeps the warnings for shops", () => {
    for (const text of [
      ...["s>roe", "a<avon", "is!=contentwarning", 'display>""', "cube>foo", "lore>bar"],
    ]) {
      expect(only(text).treatment.kind, text).toBe("searched");
    }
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

  it("reads a text or name word with a comparison it doesn't take as a name word", () => {
    for (const typed of ["t", "T", "type", "o", "oracle", "fo", "kw", "ft", "flavor", "name"]) {
      for (const comparison of ["!=", "<", "<=", ">", ">="]) {
        for (const value of ["goblin", '"goblin"', "'goblin'", '""', "“”"]) {
          const text = `${typed}${comparison}${value}`;
          expect(only(text).treatment, text).toEqual({ kind: "searched" });
        }
      }
      for (const comparison of [":", "="]) {
        const text = `${typed}${comparison}""`;
        expect(read(text).skipped.map(({ text, reason }) => [text, reason])).toEqual([
          [text, "has no value"],
        ]);
      }
    }
  });

  it("reads such a word and comparison with no value as a name word, and a pattern after them as a name word of its own", () => {
    for (const text of [
      ...["t>", "T>", "-t>", "name>", "o<", "kw!=", "t>=", "pow>", "pow>=", "cn>", "s>", "is>"],
      ...["not>"],
    ]) {
      expect(read(text).skipped, text).toEqual([]);
      expect(only(text), text).toMatchObject({
        comparison: text.replace(/^-?[a-zA-Z]+/, ""),
        value: "",
        form: "plain",
        negated: text.startsWith("-"),
        treatment: { kind: "searched" },
      });
    }
    for (const [text, reading] of [
      ["t>/goblin/", "and(t>, name:goblin)"],
      ["-t>/goblin/", "and(-t>, name:goblin)"],
      ["t>=/goblin/", "and(t>=, name:goblin)"],
      ["pow>/er/", "and(pow>, name:er)"],
      ["(t>/goblin/ or t:legendary)", "or(and(t>, name:goblin), t:legendary)"],
    ] as const) {
      expect(outline(read(text).root), text).toBe(reading);
      expect(read(text).skipped, text).toEqual([]);
      const kinds = read(text).terms.map((term) => term.treatment.kind);
      expect(new Set(kinds), text).toEqual(new Set(["searched"]));
    }
    expect(read("t=").skipped.map(({ text, reason }) => [text, reason])).toEqual([
      ["t=", "has no value"],
    ]);
    expect(only("t:/goblin/")).toMatchObject({ comparison: ":", value: "goblin", form: "regex" });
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
        for (const value of ["er", "-er", "e.r", "+er", "even"]) {
          const text = `${typed}${comparison}${value}`;
          expect(only(text), text).toMatchObject({ typed, value, treatment: { kind: "searched" } });
        }
      }
    }
    for (const [text, reason] of [
      ["pow:er", 'pow: "er" isn\'t a number or a stat'],
      ["pow=er", 'pow: "er" isn\'t a number or a stat'],
      ["usd:abc", 'usd: "abc" isn\'t a number or a stat'],
      ["mv=ev", 'mv: "ev" isn\'t a number, even or odd'],
      ["pow>pow", "pow: the two sides compare the same stat"],
      ["mv>cmc", "mv: the two sides compare the same stat"],
      ["pow>2461449601", 'pow: "2461449601" is out of range'],
    ] as const) {
      expect(only(text).treatment, text).toEqual({ kind: "unknown", reason });
    }
    // mv!=even reads as "not even", as Scryfall's guide reads !=, where its search finds
    // nothing (Nov 24, 2026, #625).
    expect(only("mv!=even").treatment).toEqual({ kind: "searched" });
    expect(only('mv!="even"').treatment).toEqual({ kind: "searched" });
  });

  it("reads a number word's empty quotes as its value with any comparison but : and =", () => {
    const typedWords = [
      ...["mv", "cmc", "pow", "POW", "power", "tou", "pt", "loy", "cn", "number", "year"],
      ...["edhrec", "sets", "usd", "eur", "tix", "shopprice"],
    ];
    for (const typed of typedWords) {
      for (const quotes of ['""', "''", "“”"]) {
        for (const comparison of ["!=", "<", "<=", ">", ">="]) {
          const text = `${typed}${comparison}${quotes}`;
          expect(only(text), text).toMatchObject({
            typed,
            comparison,
            value: quotes,
            form: "plain",
            treatment: { kind: "searched" },
          });
        }
        for (const comparison of [":", "="]) {
          const text = `${typed}${comparison}${quotes}`;
          expect(read(text).skipped.map(({ text, reason }) => [text, reason])).toEqual([
            [text, "has no value"],
          ]);
        }
      }
    }
    for (const text of ['date>""', 'date<""', 't:""', 'o:""']) {
      expect(read(text).skipped.map(({ text, reason }) => [text, reason])).toEqual([
        [text, "has no value"],
      ]);
    }
    expect(only('pow>"')).toMatchObject({
      value: '"',
      form: "plain",
      treatment: { kind: "searched" },
    });
    expect(read('pow:"').skipped.map(({ text, reason }) => [text, reason])).toEqual([
      ['pow:"', "has no value"],
    ]);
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

  it("reads a lone star or X as a number in every number word", () => {
    const typedWords = [
      ...["mv", "cmc", "pow", "power", "tou", "pt", "loy", "cn", "number", "year"],
      ...["edhrec", "prints", "sets", "paperprints", "papersets", "artists", "illustrations"],
      ...["usd", "USD", "usdfoil", "shopprice"],
    ];
    for (const typed of typedWords) {
      for (const value of ["x", "X", "*"]) {
        expect(only(`${typed}>${value}`).treatment, `${typed}>${value}`).toEqual({
          kind: "searched",
        });
      }
    }
    expect(only("usd>-x").treatment).toEqual({ kind: "searched" });
  });

  it("reads a lone Y or Z as a number in every number word, as a lone X (LOC-142)", () => {
    const typedWords = [
      ...["mv", "cmc", "pow", "power", "tou", "pt", "loy", "cn", "number", "year"],
      ...["edhrec", "prints", "sets", "paperprints", "papersets", "artists", "illustrations"],
      ...["usd", "USD", "usdfoil", "shopprice"],
    ];
    for (const typed of typedWords) {
      for (const value of ["y", "Y", "z", "Z"]) {
        expect(only(`${typed}=${value}`).treatment, `${typed}=${value}`).toEqual({
          kind: "searched",
        });
      }
    }
    expect(only("pow=w").treatment).toEqual({
      kind: "unknown",
      reason: 'pow: "w" isn\'t a number or a stat',
    });
  });

  it("reads a run of digits and dots as a number in every number word", () => {
    const typedWords = [
      ...["mv", "cmc", "pow", "power", "tou", "pt", "loy", "cn", "number", "year"],
      ...["edhrec", "prints", "sets", "paperprints", "papersets", "artists", "illustrations"],
      ...["usd", "USD", "usdfoil", "shopprice"],
    ];
    for (const typed of typedWords) {
      for (const value of [".", "-.", "..", "..5", "0.5.5"]) {
        expect(only(`${typed}<=${value}`).treatment, `${typed}<=${value}`).toEqual({
          kind: "searched",
        });
      }
    }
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

  it("reads is=, has= and not= as is:, has: and not:, as Scryfall does", () => {
    for (const text of ["is=contentwarning", "has=contentwarning", "not=contentwarning"]) {
      expect(only(text).treatment, text).toEqual({ kind: "searched" });
    }
  });

  it("searches names, exact names and is:contentwarning", () => {
    for (const text of [
      ...["bolt", '"lightning bolt"', "!fire", "name:bolt", "name=bolt", "is:contentwarning"],
    ]) {
      expect(only(text).treatment, text).toEqual({ kind: "searched" });
    }
    expect(only("not:contentwarning").treatment).toEqual({ kind: "searched" });
  });
});

describe("underscores, hyphens and value marks", () => {
  it("reads word names and values without underscores or hyphens where Scryfall does", () => {
    for (const [text, word] of [
      ["ty_pe:legendary", "t"],
      ["flavor-text:x", "ft"],
      ["set_type:expansion", "st"],
      ["o_tag:removal", "function"],
    ] as const) {
      expect(only(text), text).toMatchObject({ word, treatment: { kind: "searched" } });
    }
    for (const text of ["c_:b", "pow_er=1", "i-s:surgefoil", "or_der:cmc"]) {
      expect(only(text).treatment.kind, text).toBe("unknown");
    }
    for (const [text, word, value] of [
      ["is:surge_foil", "is", "surgefoil"],
      ["is:w_p_n", "is", "wizardsplaynetwork"],
      ["layout:modal-dfc", "layout", "modal_dfc"],
      ["frame:extended_art", "frame", "extendedart"],
      ["st:duel-deck", "st", "duel_deck"],
      ["prefer:usd_low", "prefer", "usd-low"],
    ] as const) {
      const term = only(text);
      expect(term.treatment, text).toEqual({ kind: "searched" });
      expect(canonicalValue(word, term.value), text).toBe(value);
    }
    expect(only("r:my_thic").treatment.kind).toBe("unknown");
    expect(only('is:"surgefoil"').treatment).toEqual({
      kind: "unknown",
      reason: "is: takes no quoted value",
    });
    expect(only("flavor--text:x")).toMatchObject({ word: "name", value: "flavor--text:x" });
  });

  it("drops punctuation and spaces from set/layout/frame values and ends is: values at punctuation", () => {
    expect(valueAsRead("s", only('s:"d. tk"').value)).toBe("dtk");
    expect(canonicalValue("layout", only("layout:trans.form").value)).toBe("transform");
    expect(canonicalValue("frame", only("frame:show.case").value)).toBe("showcase");
    expect(only("frame:show#case").treatment.kind).toBe("unknown");
    expect(outline(read("is:b.a.b").root)).toBe("and(is:b, name:.a.b)");
    expect(outline(read("is:surgefoil--").root)).toBe("and(is:surgefoil, name:--)");
    expect(only("is:.surgefoil").treatment.kind).toBe("unknown");
  });

  it("reads a zero-width space as a space and keeps U+0085 in the word", () => {
    expect(read("bolt\u200bor\u200bshock").root).toEqual(read("bolt or shock").root);
    expect(only("bo\u0085lt")).toMatchObject({ word: "name", value: "bo\u0085lt" });
  });
});

describe("marks after a word that make it a name word (#650, #651)", () => {
  const NAME_WORD = { word: "name", typed: "", comparison: ":", form: "plain", exact: false };

  it("reads unknown words with < or > or :: as name words, while warning on : and =", () => {
    for (const text of ["drag<on", "drag>on", "name::dragon", "c::r"]) {
      expect(only(text), text).toMatchObject({
        ...NAME_WORD,
        value: text,
        treatment: { kind: "searched" },
      });
    }
    expect(only("drag<=on").treatment.kind).toBe("searched");
    for (const text of ["drag:on", "drag=on"]) {
      expect(only(text).treatment, text).toEqual({
        kind: "unknown",
        reason: 'unknown search word "drag"',
      });
    }
    expect(only("pow<3")).toMatchObject({ word: "pow", comparison: "<", value: "3" });
  });
});

describe("a bracket after a name word (#656, LOC-32)", () => {
  const NAME_WORD = { word: "name", typed: "", comparison: ":", form: "plain", exact: false };
  const skippedOf = (text: string) =>
    read(text).skipped.map(({ text: skipped, reason }) => [skipped, reason]);
  const STRAY = [")", "has no opening bracket"];

  it("reads a name word on through an opening bracket, while ending search words and quoted phrases at one", () => {
    expect(only("dra(gon")).toMatchObject({ ...NAME_WORD, value: "dra(gon" });
    // A slash ends it as it ends any name word (LCB-221).
    for (const word of ["fire", "!", "t:", "t>"]) {
      const { terms, skipped } = read(`${word}(fire/ice`);
      expect(terms.map(({ span }) => span.start)).toEqual([0, word.length + 6]);
      expect(skipped).toEqual([]);
    }
    expect(outline(read("dragon(t:legendary)").root)).toBe("name:dragon(t:legendary");
    expect(skippedOf("dragon(t:legendary)")).toEqual([STRAY]);
    expect(outline(read("t:dragon(t:legendary)").root)).toBe("and(t:dragon, t:legendary)");
    expect(outline(read('"dragon"(t:legendary)').root)).toBe("and(name:dragon, t:legendary)");
    expect(outline(read("—(blex)").root)).toBe("and(name:—, name:blex)");
    expect(read("dragon(t:legendary").unclosed).toBe("");
    expect(unclosedOf("t:dragon(t:legendary")).toBe(")");
  });
});

describe("deep brackets", () => {
  // Any reader that recurses once per bracket overflows the call stack at this depth.
  const depth = 10_000;

  it("reads a term inside 10,000 brackets", () => {
    const text = `${"(".repeat(depth)}t:goblin${")".repeat(depth)}`;
    for (const reading of [readSyntax(text), readAnyLength(text)]) {
      expect(reading.root).toMatchObject({ value: "goblin", span: { start: 0, end: text.length } });
      expect(reading.brackets).toHaveLength(depth);
      expect(reading.unclosed).toBe("");
    }
  });

  it("closes 10,000 open brackets", () => {
    expect(unclosedOf("(".repeat(depth))).toBe(")".repeat(depth));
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

  it("refuses text over 1,000 characters that holds a NUL for the NUL", () => {
    for (const text of [`${"a".repeat(1000)}\0`, `\0${"a".repeat(1000)}`]) {
      expect(readSearch(text)).toMatchObject({ ok: false, reason: "nul-character" });
    }
  });
});

describe("syntax readings and shorthands", () => {
  it("reads every shorthand in SHORTHANDS as its listed word and value", () => {
    for (const [shorthand, target] of SHORTHANDS) {
      expect(only(shorthand)).toMatchObject({
        word: target.word,
        typed: shorthand,
        value: target.value,
      });
    }
  });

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
