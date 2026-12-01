import fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  clearDisplayOption,
  displayOptionsOf,
  setDisplayOption,
} from "@/lib/search/display-options";
import {
  readAnyLength,
  readSearch,
  readSyntax,
  SHORTHANDS,
  SPACE,
  type Part,
  type SearchReading,
  type SyntaxReading,
  type SyntaxTerm,
  type Term,
  unclosedOf,
} from "@/lib/search/reader";
import { canonicalValue, valueAsRead } from "@/lib/search/words";
import { writeSearch } from "@/lib/search/writer";
import { researchNoteIsWords, researchNoteWords } from "./search-words";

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

// Parts without the stretches of text they came from, to compare two readings.
function withoutSpans(part: Part | null): unknown {
  if (!part) return null;
  if (part.type === "term") return { ...part, span: null };
  return { join: part.join, negated: part.negated, parts: part.parts.map(withoutSpans) };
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
      expect(withoutSpans(read(writeSearch(root)).root), text).toEqual(withoutSpans(root));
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

  // Scryfall (Nov 23, 2026): !"Lightning Bolt", !“Lightning Bolt”, !'Lightning Bolt',
  // !‘Lightning Bolt’, !“Lightning Bolt", !”Lightning Bolt“ and !‘Lightning Bolt' each
  // find 2 cards, and !'Lightning Bolt", !"Lightning Bolt' and !“Lightning Bolt’ none.
  // !'Henzie "Toolbox" Torre' and !“Urza's Saga” each find the card, and !'Urza's Saga'
  // and !“Henzie "Toolbox" Torre” don't.
  it("reads curly and single quotes as quotes: one of a kind opens, the next of that kind closes", () => {
    for (const text of [
      "!“Lightning Bolt”",
      "!'Lightning Bolt'",
      "!‘Lightning Bolt’",
      '!“Lightning Bolt"',
      "!”Lightning Bolt“",
      "!‘Lightning Bolt'",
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

  // Scryfall (Nov 23, 2026): 'cause or bolt, ‘cause or bolt, “cause or bolt and
  // "cause or bolt each find the 47 cards cause or bolt finds; o:'em t:sorcery
  // date<2026-11-01 and t:sorcery date<2026-11-01 o:'em find Light 'Em Up, and o:'em up
  // finds it too. With a mark of the kind later, the quote opens: 'cause or bolt o:don't,
  // ‘cause or bolt o:don’t and “cause or bolt o:"don't" find nothing.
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

  // Scryfall (Nov 23, 2026): o:don't t:instant finds the 88 cards o:"don't" t:instant
  // does, urza's the 31 "urza's" does, and !„Lightning Bolt“, !«Lightning Bolt» and
  // !`Lightning Bolt` find nothing.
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
    // Scryfall (Oct 30, 2026): s:atq cn:84a finds 84a to 84d, all named Urza's Power
    // Plant; !"Signal Pest" pow=0e finds it and pow=0q doesn't; pow=0-1 finds it, as
    // pow=0 -1 would; s:atq -(cn:84a) gives 96 printings, leaving out all four.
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
    // Scryfall, each t:creature date<2026-11-01 (Nov 23 and 24, 2026; research note §2):
    // pow=xx and pow=x x give the same 44 cards, pow=*x and pow=* x 44, pow=x1 and
    // pow=x 1 none, pow=x-1 and pow=x -1 1,029, pow=xt:goblin and pow=x t:goblin 19,
    // usd>x1 and usd>x 1 5, cn=xs and cn=x s 1; s:plst cn:XLN-178 finds nothing, where
    // cn:"XLN-178" finds Blossom Dryad.
    expect(outline(read("pow=xx").root)).toBe("and(pow=x, name:x)");
    expect(outline(read("pow=*x").root)).toBe("and(pow=*, name:x)");
    expect(outline(read("pow=**").root)).toBe("and(pow=*, name:*)");
    expect(outline(read("POW=XX").root)).toBe("and(pow=X, name:X)");
    expect(outline(read("pow=x1").root)).toBe("and(pow=x, name:1)");
    expect(outline(read("pow=x-1").root)).toBe("and(pow=x, -name:1)");
    expect(outline(read("pow=xt:goblin").root)).toBe("and(pow=x, t:goblin)");
    expect(outline(read("cn:XLN-178").root)).toBe("and(cn:X, name:LN-178)");
    // Scryfall: prints>xa and prints>x a give 14,718 cards, and so do year>xa, sets>xa,
    // paperprints>xa, papersets>xa, illustrations>xa, artists>xa and cn>xa (Nov 24,
    // 2026). A star ends a value as an X does (pow=*x above).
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
    // Scryfall, each t:creature date<2026-11-01 (Nov 27, 2026): pow=yy and pow=y y give
    // the same 195 cards, pow=zz, pow=yz and pow=z z 38, pow=yx pow=x x's 44,
    // pow=yt:goblin pow=x t:goblin's 19, pow=ya pow=x a's 809, pow>yy and pow>y y 2,933,
    // usd>y1 usd>x 1's 5 and cn=ys Viscera Seer; t:pest or cn:za gives the 10 cards of
    // cn:z a and cn:x a, and t:pest or cn:zzz t:pest's 8; s:plst cn:zen-109 and
    // cn:ZEN-109 find nothing, where cn:"zen-109" finds Ravenous Trap (plst ZEN-109).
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
    // A negated word's value and a quoted one stay whole, as after an X: Scryfall's
    // t:pest -cn:zzz and t:pest or cn:"zzz" give 11 cards, t:pest's 8 with extras.
    expect(outline(read("-cn:zzz").root)).toBe("-cn:zzz");
    expect(outline(read('cn:"zzz"').root)).toBe("cn:zzz");
  });

  it("ends a stat's or the mana value's value after the stat it names, by its longest spelling", () => {
    // Scryfall, each t:creature date<2026-11-01 (Nov 24, 2026): pow>toux and pow>tou x
    // give 163 cards, as do pow>toughnessx and pow>toughness x; pow>touc and pow>tou c
    // 1,512; pow>powtoux and pow>pt x 1; pow>loyal and pow>loy al none; tou>powerx and
    // tou>power x 216; pow>cmca and pow>cmc a 1,109; mv>powx and mv>pow x 492; pow>xtou
    // and pow>x tou 28.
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
    // Scryfall, each t:creature date<2026-11-01 (Nov 24, 2026): usd>toux and usd>tou x
    // give 223 cards, cn:toux and cn:tou x 5, prints>toux and prints>tou x 260.
    expect(outline(read("usd>toux").root)).toBe("and(usd>tou, name:x)");
    expect(outline(read("cn:toux").root)).toBe("and(cn:tou, name:x)");
    expect(outline(read("prints>toux").root)).toBe("and(prints>tou, name:x)");
    expect(outline(read("year>toughnessx").root)).toBe("and(year>toughness, name:x)");
    expect(outline(read("usdfoil<cmca").root)).toBe("and(usdfoil<cmc, name:a)");
    expect(outline(read("-usd>toux").root)).toBe("-usd>toux");
  });

  it("ends a number word's value where its run of digits and dots ends", () => {
    // Scryfall, each t:creature date<2026-11-01 (Nov 24, 2026): pow=.x gives the 44 cards
    // pow=x x does, pow=.a the 809 of pow=x a, pow=..x and pow=-.x 44, pow=.-1 and pow=. -1
    // 1,029, pow>.tou and pow>. tou 28, and pow=1..x the 98 of pow=1. x; pow=..5,
    // pow=0..5 and pow=0.0.5 give pow=0's 1,029 and pow=0.5.5 Little Girl, where pow=. .5,
    // pow=0.0 .5 and pow=0.5 .5 find nothing.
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
    // Scryfall (Oct 30, 2026): !"Shivan Dragon" s:10e, b:10e, g:10e and date=10e find
    // it, as do !"Dark Confidant" s:2xm, oracleid:4457ed35-… (Lightning Bolt),
    // date=2007-07-13, m:3ww (Serra Angel) and o:3rd (Rules of Acquisition); s:atq
    // cn:"84a" finds 84a alone; edhrec<1.5 finds Sol Ring; s:prwk cn:a10 finds A10.
    for (const text of [
      "s:10e",
      "e:2xm",
      "b:10e",
      "g:10e",
      "date=10e",
      "date=2011e",
      "oracleid:4457ed35-7c10-48c8-9776-456485fdf070",
      "date=2007-07-13",
      "m:3ww",
      "o:3rd",
      "t:2e",
      "100a",
      'cn:"84a"',
      "edhrec<1.5",
      "cn:a10",
      "mv=even",
      // Scryfall ignores pow=-xx and pow=?x ("Unknown keyword “pow”") and mv=evenx ("The
      // value must be a number, or “even”/“odd”"), each whole (Nov 23 and 24, 2026).
      "pow=-xx",
      "pow=?x",
      "mv=evenx",
    ]) {
      expect(read(text).terms, text).toHaveLength(1);
    }
  });

  it("keeps whole a number word's value after its own minus sign", () => {
    // Scryfall (Oct 30, 2026): s:atq -cn:84a gives 99 printings, leaving out 84a alone,
    // and t:pest -mv=2e is ignored with "The value must be a number".
    expect(outline(read("-cn:84a").root)).toBe("-cn:84a");
    expect(outline(read("-pow=xx").root)).toBe("-pow=xx");
    expect(outline(read("-mv=2e").root)).toBe("-mv=2e");
  });

  it("reads a colour word's value as plain text, a slash too, up to the next space", () => {
    // Scryfall (Nov 23, 2026): t:dragon c:/b/u gives c:bu's 24 cards and c:/b u/ c:b u's
    // 45, so a slash starts no pattern there; o:/b r/ is one pattern.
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
      expect(writeSearch(read(text).root), text).toBe(text.replace(/[()]/g, ""));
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

describe("writing search text", () => {
  it("writes parts as text that reads back to the same parts", () => {
    const texts = [
      "bolt",
      '!"Lightning Bolt"',
      "-bolt",
      "bolt or shock",
      "(bolt or shock) -fire",
      "a or b c",
      "a (b or c) d",
      "(a or b) or c",
      "a (b c)",
      "-(a b) or c",
      "-(-(a or b))",
      "a and b",
      "  bolt   or   shock  ",
      'o:"enters tapped" t:/land.*creature/ ft:/a\\/b/',
      "type:creature usd>=0.5 pow>tou",
      "not:foil -not:foil has:watermark",
      "++ @@ -++",
      '"lightning bolt',
      "(bolt or shock",
      "cube:vintage foo:bar",
      `!'Henzie "Toolbox" Torre'`,
      "o:“enters tapped” o:'draw a card'",
      `'a ” b`,
      "“cause o:'enters tapped'",
      `'cause o:"draw a card"`,
    ];
    for (const text of texts) {
      const first = read(text).root;
      expect(withoutSpans(read(writeSearch(first)).root), text).toEqual(withoutSpans(first));
    }
  });

  it("writes a quoted term built outside the reader with its kind of quote mark", () => {
    const term: Term = {
      type: "term",
      word: "o",
      typed: "o",
      comparison: ":",
      value: "enters tapped",
      form: "quoted",
      quote: "'",
      exact: false,
      negated: false,
      span: { start: 0, end: 0 },
      treatment: { kind: "searched" },
    };
    expect(writeSearch(term)).toBe("o:'enters tapped'");
    expectTypeOf({ ...term, quote: undefined }).not.toExtend<Term>();
  });

  it("reads a plain name word starting with one minus sign only after a non-breaking hyphen's", () => {
    // After a hyphen's minus sign the two would be an em dash, so only a non-breaking
    // hyphen's, which pairs with none, can come right before one (LOC-27); the writer
    // writes it that way.
    const pieces = ["-", "x", " ", "(", ")", '"', "'", "!", "o:", "‑"];
    const startsWithOneMinus: string[] = [];
    const notAfterNonBreakingHyphen: string[] = [];
    let texts = [""];
    for (let length = 1; length <= 5; length++) {
      texts = texts.flatMap((text) => pieces.map((piece) => text + piece));
      for (const text of texts) {
        const term = read(text).terms.find(
          ({ typed, form, exact, value }) =>
            typed === "" && form === "plain" && !exact && /^-(?!-)/.test(value),
        );
        if (!term) continue;
        startsWithOneMinus.push(text);
        if (!text.slice(term.span.start, term.span.end).includes("‑-")) {
          notAfterNonBreakingHyphen.push(text);
        }
      }
    }
    expect(texts).toHaveLength(10 ** 5);
    expect(startsWithOneMinus).toContain("‑-x");
    expect(notAfterNonBreakingHyphen).toEqual([]);
  });

  it("writes a term whose minus sign a minus sign before its brackets undid so it reads back", () => {
    // Read after a minus sign, these are a name word or, a name word -a, collector
    // number 8a: bare they would be a connector, "not a", and cn:8 then a.
    const texts = ["-(-or)", "-(-AND)", "-((-or", "-(--a)", "-(--)", "-(-cn:8a)", "a -(-or) b"];
    for (const text of texts) {
      const first = read(text).root;
      expect(withoutSpans(read(writeSearch(first)).root), text).toEqual(withoutSpans(first));
    }
  });
});

describe("generated search text", () => {
  const word = fc.constantFrom("bolt", "Lim-Dûl", "🔥", "goblin");
  const phrase = fc.array(word, { minLength: 1, maxLength: 3 }).map((words) => words.join(" "));
  const piece = fc.constantFrom("x", ".*", " ", String.raw`\/`, String.raw`\\`, String.raw`\d`);
  const pattern = fc.array(piece, { minLength: 1, maxLength: 4 }).map((pieces) => pieces.join(""));
  // Every term but a plain name word ends at an opening bracket; a name word runs on
  // through one (LOC-32).
  const endsAtBracket = [
    fc
      .tuple(fc.constantFrom("", "!", "o:"), phrase)
      .map(([prefix, value]) => `${prefix}"${value}"`),
    fc
      .tuple(fc.constantFrom("o:", "t:", "ft:"), pattern)
      .map(([prefix, value]) => `${prefix}/${value}/`),
    fc
      .tuple(
        fc.constantFrom("mv", "cmc", "pow", "usd"),
        fc.constantFrom(":", "=", "!=", "<", "<=", ">", ">="),
        fc.integer({ min: -3, max: 12 }),
      )
      .map(([field, comparison, value]) => `${field}${comparison}${value}`),
    fc.constantFrom("not:foil", "has:watermark", "type:creature"),
  ];
  const term = fc.oneof(word, ...endsAtBracket);
  const join = fc.constantFrom(" ", " and ", " or ", " OR ");
  const open = fc.constantFrom("(", "-(");

  function expression(leaf: fc.Arbitrary<string>, depth: number): fc.Arbitrary<string> {
    let part = fc.tuple(fc.constantFrom("", "-"), leaf).map(([minus, text]) => minus + text);
    for (let level = 0; level < depth; level++) {
      const joined = fc.tuple(part, join, part).map(([left, by, right]) => left + by + right);
      const group = fc.tuple(open, joined).map(([start, body]) => `${start}${body})`);
      part = fc.oneof({ withCrossShrink: true }, part, joined, group);
    }
    return part;
  }

  function withoutTarget(part: Part | null, target: (term: Term) => boolean): Part | null {
    if (!part) return null;
    if (part.type === "term") return target(part) ? null : part;
    const parts = part.parts
      .map((child) => withoutTarget(child, target))
      .filter((child) => child !== null);
    if (parts.length === 0) return null;
    if (parts.length === 1) {
      const only = parts[0]!;
      return { ...only, negated: only.negated !== part.negated };
    }
    return { ...part, parts };
  }

  it("reads a generated search the same way after writing it", () => {
    const leaf = fc.oneof(
      { weight: 5, arbitrary: term },
      fc.constantFrom("++", "@@", "-(-or)", "-(-cn:84a)"),
    );
    const text = expression(leaf, 3);
    fc.assert(
      fc.property(text, (query) => {
        const first = read(query);
        expect(first.skipped, query).toEqual([]);
        expect(first.root, query).not.toBeNull();
        const again = read(writeSearch(first.root));
        expect(again.skipped).toEqual([]);
        expect(withoutSpans(again.root)).toEqual(withoutSpans(first.root));
      }),
      { seed: 45601, numRuns: 80 },
    );
  });

  it("sets and clears a generated display option once, preserving the rest of the search", () => {
    const options = fc.constantFrom(
      { word: "order", spelling: "mv", value: "cmc", old: "-SORT=usd", sibling: "dir:desc" },
      { word: "direction", spelling: "DESC", value: "desc", old: "dir:asc", sibling: "order:name" },
      { word: "prefer", spelling: "oldest", value: "oldest", old: "prefer=newest", sibling: "++" },
      {
        word: "unique",
        spelling: "printings",
        value: "prints",
        old: "@@",
        sibling: "include:extra",
      },
      {
        word: "include",
        spelling: "unstocked",
        value: "unstocked",
        old: "-include:unstocked",
        sibling: "include:extra",
      },
      {
        word: "include",
        spelling: "extra",
        value: "extras",
        old: "INCLUDE:extra",
        sibling: "include:unstocked",
      },
    );
    const edits = options.chain((option) => {
      const target = fc.constantFrom(option.old, `${option.word}:${option.value}`);
      const repeated = fc.tuple(target, join, target).map(([a, by, b]) => a + by + b);
      const bracketed = repeated.map((body) => `(${body})`);
      const adjacent = fc
        .tuple(fc.oneof(...endsAtBracket), bracketed, term)
        .map((parts) => parts.join(""));
      const leaf = fc.oneof(
        term,
        target,
        fc.constant(option.sibling),
        repeated,
        bracketed,
        adjacent,
      );
      const body = expression(leaf, 2);
      const text = fc.oneof(
        body,
        fc.tuple(open, body).map(([start, inner]) => start + inner),
        fc.tuple(body, phrase).map(([inner, value]) => `${inner} o:"${value}`),
      );
      return text.map((text) => ({ ...option, text }));
    });
    fc.assert(
      fc.property(edits, ({ text, word, spelling, value }) => {
        const target = (term: Term) =>
          term.word === word && (word !== "include" || canonicalValue(word, term.value) === value);
        const survivors = (reading: SearchReading) => {
          const { bracketed, replaced } = displayOptionsOf(reading);
          const others = (terms: readonly Term[]) =>
            terms
              .filter((term) => !target(term))
              .map((term) => withoutSpans({ ...term, negated: false }));
          return {
            tree: withoutSpans(withoutTarget(reading.root, target)),
            bracketed: others(bracketed),
            replaced: others(replaced),
          };
        };
        const before = read(text);
        expect(before.skipped).toEqual([]);
        const expected = survivors(before);

        const set = setDisplayOption(text, word, spelling);
        const setReading = read(set);
        expect(setReading.skipped).toEqual([]);
        expect(survivors(setReading)).toEqual(expected);
        expect(setReading.terms.filter(target)).toMatchObject([
          { word, comparison: ":", value, negated: false },
        ]);
        const options = displayOptionsOf(setReading);
        expect(options.bracketed.some(target)).toBe(false);
        const effect =
          word === "include"
            ? { [value === "extras" ? "extrasShown" : "unstockedShown"]: true }
            : { [word]: value };
        expect(options).toMatchObject(effect);
        expect(setDisplayOption(set, word, spelling)).toBe(set);

        const switchValue = word === "include" ? spelling : undefined;
        const cleared = clearDisplayOption(text, word, switchValue);
        const clearReading = read(cleared);
        expect(clearReading.skipped).toEqual([]);
        expect(survivors(clearReading)).toEqual(expected);
        expect(clearReading.terms.some(target)).toBe(false);
        expect(clearDisplayOption(cleared, word, switchValue)).toBe(cleared);
      }),
      { seed: 45602, numRuns: 100 },
    );
  });
});

describe("search words", () => {
  it("recognises every search word and alias in the research note, and our own", () => {
    for (const [typed, word, value] of researchNoteWords) {
      const term = only(`${typed}:${value}`);
      expect(term.word, typed).toBe(word);
      expect(term.treatment.kind, `${typed}:${value}`).not.toBe("unknown");
    }
  });

  it("recognises every is:, has: and not: word in the research note (§4)", () => {
    for (const value of researchNoteIsWords) {
      for (const typed of ["is", "has", "not"]) {
        expect(only(`${typed}:${value}`).treatment.kind, `${typed}:${value}`).not.toBe("unknown");
      }
    }
  });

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
      "s>roe",
      "a<avon",
      "is!=contentwarning",
      'display>""',
      "cube>foo",
      "lore>bar",
    ]) {
      expect(only(text).treatment.kind, text).toBe("searched");
      expect(writeSearch(read(text).root), text).toBe(text);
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
    ] as const) {
      const { root, skipped, unclosed } = read(text);
      expect(outline(root), text).toBe(reading);
      expect(skipped, text).toEqual([]);
      expect(unclosed, text).toBe("");
      expect(unclosedOf(text), text).toBe(unclosed);
      expect(withoutSpans(read(writeSearch(root)).root), text).toEqual(withoutSpans(root));
    }
    expect(only('mv!="even"')).toMatchObject({ form: "quoted", value: "even" });
    expect(only('shop>"gaming hoard"')).toMatchObject({ form: "quoted", value: "gaming hoard" });
    expect(only('include>"unstocked"')).toMatchObject({ form: "quoted", value: "unstocked" });
    expect(read("f>ire(dragon)").skipped.map(({ reason }) => reason)).toEqual([
      "has no opening bracket",
    ]);
  });

  // Scryfall reads a type line, text or name word with any comparison but : and = as the
  // name word of the whole term, as it reads a number word's quoted value: after
  // t:creature date<2026-11-01, t>goblin, T>goblin, t>'goblin' and t>"gob lin" give the 6
  // cards of tgoblin, t>"" and t<"" the 12,053 of t, type>"" 9, o>ath 14, fo>g 12, kw>""
  // 85, ft>"" 881 and name>"" 21, and t>="", t!=goblin and name<bolt nothing, where t:""
  // and o:"" are ignored, "Unknown keyword “t”" (Nov 27, 2026; LOC-138). A pattern after
  // such a comparison is a name word of its own (below).
  it("reads a text or name word with a comparison it doesn't take as a name word", () => {
    for (const typed of ["t", "T", "type", "o", "oracle", "fo", "kw", "ft", "flavor", "name"]) {
      for (const comparison of ["!=", "<", "<=", ">", ">="]) {
        for (const value of ["goblin", '"goblin"', "'goblin'", '""', "“”"]) {
          const text = `${typed}${comparison}${value}`;
          expect(only(text).treatment, text).toEqual({ kind: "searched" });
          expect(writeSearch(read(text).root), text).toBe(text);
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

  // Scryfall reads such a word and comparison with no value as their name word, and a
  // pattern after them as a name word of its own: after t:creature date<2026-11-01, t>
  // gives the 12,053 cards of t, -t> the 6,281 of -t, name> 21 and pow> 19; t>/goblin/
  // the 97 of t /goblin/, -t>/goblin/ the 113 of -t /goblin/, (t>/goblin/ or
  // t:legendary) 3,646, o>/ath/ 301 and pow>/er/ 19; and t>=/goblin/ and kw>/fly/
  // nothing, as no name holds t= (Nov 27, 2026; LOC-167).
  it("reads such a word and comparison with no value as a name word, and a pattern after them as a name word of its own", () => {
    for (const text of [
      "t>",
      "T>",
      "-t>",
      "name>",
      "o<",
      "kw!=",
      "t>=",
      "pow>",
      "pow>=",
      "cn>",
      "s>",
      "is>",
      "not>",
    ]) {
      expect(read(text).skipped, text).toEqual([]);
      expect(only(text), text).toMatchObject({
        comparison: text.replace(/^-?[a-zA-Z]+/, ""),
        value: "",
        form: "plain",
        negated: text.startsWith("-"),
        treatment: { kind: "searched" },
      });
      expect(writeSearch(read(text).root), text).toBe(text);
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

  // Scryfall reads no number word's quoted value as a number: with : or = it ignores the
  // term, and with any other comparison the term finds nothing, with no warning. cn:
  // matches it as a whole collector number, mv: reads even and odd in it, and date: reads
  // it as a date (Nov 24, 2026; research note §2).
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
      'cn:"84a"',
      'number="2461449601"',
      'cn>"104"',
      'date:"2021"',
      'mv:"EVEN"',
      "cmc='odd'",
      'mv!="even"',
    ]) {
      expect(only(text).treatment, text).toEqual({ kind: "searched" });
    }
    expect(only('mv="ev"').treatment).toEqual({ kind: "unknown", reason: 'mv: "ev" is in quotes' });
    // With any other comparison the term is a name word, so eur and tix need no prices
    // for it: t:creature date<2026-11-01 eur>"." gives the name word eur's 35 cards
    // (Nov 26, 2026), where eur="1" is ignored there too.
    for (const text of ['eur>"1"', "tix<'.'", 'eur!="1"']) {
      expect(only(text).treatment, text).toEqual({ kind: "searched" });
    }
    expect(only('eur="1"').treatment).toMatchObject({ kind: "no-data" });
  });

  // Scryfall reads a number word's plain value that is no number or stat as it reads a
  // quoted one: after t:creature date<2026-11-01, pow>er, pow<er, POW>er, pow>-er and
  // pow>e.r give the 17 cards of the name word power, cn>ish Arctic Nishoba, and pow>=er,
  // pow!=er, pow>+er, usd>abc, edhrec>abc, mv>even, mv<odd and mv>"even" nothing, as no
  // name holds pow=er, pow+er, usdabc, edhrecabc, mveven or mvodd, each with no warning;
  // pow:er and pow=er are ignored, "Unknown keyword “pow”", and pow>pow and mv>mv, "The
  // sides of your comparison must be different" (Nov 27, 2026; LOC-69).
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
    // nothing (Ronny, Nov 24, 2026; #625).
    expect(only("mv!=even").treatment).toEqual({ kind: "searched" });
    expect(only('mv!="even"').treatment).toEqual({ kind: "searched" });
  });

  // Empty quotes are a quoted value like any other: after t:creature date<2026-11-01,
  // pow>"", pow<"", pow>'' and pow>“” give the name word pow's 19 cards and mv>"" mv's 11,
  // as pow>"." and mv>"." do, and pow:"", pow="", mv:"", cn:"" and cn="" are ignored
  // with "Unknown keyword" (Nov 27, 2026; LOC-70). date: still skips them, as date>"" is
  // ignored there too, and so do t: and o:, as t:"" and o:"" are.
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
          expect(writeSearch(read(text).root), text).toBe(text);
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
    // An unpaired quote is punctuation in a name word. Scryfall finds the same
    // cards for pow>" and pow, and ignores pow:" (Nov 27, 2026).
    expect(only('pow>"')).toMatchObject({
      value: '"',
      form: "plain",
      treatment: { kind: "searched" },
    });
    expect(read('pow:"').skipped.map(({ text, reason }) => [text, reason])).toEqual([
      ['pow:"', "has no value"],
    ]);
  });

  // Scryfall ignores each number word's value past 2,461,449,600 either side of 0, with
  // "Value out of range": each word with =, pow with every comparison (Nov 23, 2026;
  // research note §2).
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
    // Scryfall reads one as 0, each t:creature date<2026-11-01 (Nov 24, 2026): usd>x,
    // USD>X and usd>* give the 18,281 cards usd>0 does, edhrec>x the 18,025 of edhrec>0,
    // usdfoil>x the 15,836 of usdfoil>0, cn=x and cn:x the 1 of cn=0, and year>x,
    // prints>x, sets>x, paperprints>x, papersets>x, artists>x and illustrations>x all
    // 18,288. usd>-x finds nothing there, with no warning, as the name word usdx does
    // (research note §2; LOC-69).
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
    // Scryfall reads one as 0, each t:creature date<2026-11-01 (Nov 27, 2026): pow=y,
    // pow=z, pow=Y, pow=Z and power=y give the 1,029 cards pow=x does, tou=y and
    // toughness=z tou=0's 423, pt=y and powtou=Z pt=0's 398, mv=z, manavalue=y and cmc=z
    // mv=0's 37, and cn=y, cn=z, cn:Y, number=z and collector:z Viscera Seer alone, as
    // cn=0 does; pow=w is ignored, "Unknown keyword “pow”" (research note §2, "Where a
    // number word's value ends", LOC-142).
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
    // Scryfall reads the run's leading number, or 0 where it has none, each t:creature
    // date<2026-11-01 (Nov 24, 2026): usd>. and usd>..5 give the 18,281 cards usd>0
    // does, edhrec>. the 18,025 of edhrec>0, usdfoil>. the 15,836 of usdfoil>0, cn=.,
    // cn=-. and cn=..5 the 1 of cn=0, and year>., year>-. and artists>. all 18,288;
    // prints<=., sets<=., paperprints<=., papersets<=. and illustrations<=. find nothing.
    // t:pest pow=99999999999.5.5 and pow=2461449600.1.1 are ignored with "Value out of
    // range", and pow=2461449600.0.1 finds nothing, with no warning.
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

  it("reads is=, has= and not= as is:, has: and not:, as Scryfall does", () => {
    for (const text of ["is=contentwarning", "has=contentwarning", "not=contentwarning"]) {
      expect(only(text).treatment, text).toEqual({ kind: "searched" });
    }
  });

  it("searches names, exact names and is:contentwarning", () => {
    for (const text of [
      "bolt",
      '"lightning bolt"',
      "!fire",
      "name:bolt",
      "name=bolt",
      "is:contentwarning",
    ]) {
      expect(only(text).treatment, text).toEqual({ kind: "searched" });
    }
    expect(only("not:contentwarning").treatment).toEqual({ kind: "searched" });
  });
});

// Scryfall drops each `_` and `-` from some words' names and some words' values, but
// not two hyphens together, and takes short spellings of some is: values (research note
// §2, "Underscores, hyphens and short spellings"; measured Nov 23 and 24, 2026, #581).
describe("underscores, hyphens and short spellings", () => {
  it("reads the name of a word Scryfall reads without them", () => {
    // Scryfall: t:pest flavor_text:x, flavor-text:x, fla_vor:x, _flavor:x and flavor-:x
    // give ft:x's 2 cards; t:pest ty-pe:legendary and t-:legendary t:legendary's 3;
    // t:pest set_type:expansion, set-type:expansion and settype:expansion st:expansion's 7.
    const read: [string, string][] = [
      ["na_me:signal", "name"],
      ["ty_pe:legendary", "t"],
      ["ty-pe:legendary", "t"],
      ["t-:legendary", "t"],
      ["o_:dies", "o"],
      ["ora_cle:dies", "o"],
      ["full_oracle:dies", "fo"],
      ["key_word:flying", "kw"],
      ["flavor_text:x", "ft"],
      ["flavor-text:x", "ft"],
      ["fla_vor:x", "ft"],
      ["_flavor:x", "ft"],
      ["flavor-:x", "ft"],
      ["s_et:dtk", "s"],
      ["bl_ock:ktk", "b"],
      ["gr_oup:ecc", "g"],
      ["s_t:expansion", "st"],
      ["set_type:expansion", "st"],
      ["set-type:expansion", "st"],
      ["settype:expansion", "st"],
      ["oracle_id:724f3d2f-0513-4efd-961f-56a7ea7b5731", "oracleid"],
      ["f_:modern", "f"],
      ["for_mat:modern", "f"],
      ["ban_ned:commander", "banned"],
      ["re_stricted:vintage", "restricted"],
      ["ga_me:arena", "game"],
      ["art_ist:avon", "a"],
      ["wa_termark:orzhov", "wm"],
      ["bor_der:borderless", "border"],
      ["fra_me:showcase", "frame"],
      ["sta_mp:triangle", "stamp"],
      ["ne_w:art", "new"],
      ["i_n:lea", "in"],
      ["lay_out:transform", "layout"],
      ["a_tag:fire", "art"],
      ["o_tag:removal", "function"],
      ["la_ng:ja", "lang"],
      ["chea_pest:usd", "cheapest"],
      ["FLAVOR_TEXT:x", "ft"],
    ];
    for (const [text, word] of read) {
      const term = only(text);
      expect(term.word, text).toBe(word);
      expect(term.treatment, text).toEqual({ kind: "searched" });
    }
    for (const text of ["cu_be:vintage", "lo_re:pest"]) {
      expect(only(text).treatment.kind, text).toBe("no-data");
    }
  });

  it("ignores the name of any other word with them in it, as an unknown word", () => {
    // Scryfall: "Unknown keyword “po_w”", and so on; mana_value=3 and cm_c=3 are ignored
    // with "The value must be a number". With > or < an unknown word is a name word of its
    // whole text, which finds nothing (#650).
    const unknown = [
      "i_d:b",
      "c_:b",
      "co_lor:b",
      "colo-r:b",
      "ma_na:b",
      "devo_tion:b",
      "pro_duces:w",
      "po_w=1",
      "pow_er=1",
      "to_u=1",
      "p_t=2",
      "lo_y=3",
      "mana_value=3",
      "cm_c=3",
      "collector_number:1",
      "ra_rity:mythic",
      "h_as:surgefoil",
      "n-ot:surgefoil",
      "i-s:surgefoil",
      "_is:surgefoil",
      "is_:surgefoil",
      "incl_ude:extras",
      "uni_que:prints",
      "or_der:cmc",
      "dir_ection:desc",
      "pre_fer:oldest",
      "dis_play:text",
    ];
    for (const text of unknown) {
      const term = only(text);
      const typed = text.split(/[:=]/)[0]!;
      expect(term.negated, text).toBe(false);
      expect(term.treatment, text).toEqual({
        kind: "unknown",
        reason: `unknown search word "${typed.toLowerCase()}"`,
      });
    }
    const nameWords = [
      "c_n>280",
      "ed_hrec<1000",
      "y_ear>2020",
      "da_te>2020",
      "us_d>1",
      "usd_foil>1",
      "pri_nts>20",
      "se_ts>3",
      "paper-sets>10",
      "illus_trations>1",
      "art_ists>1",
    ];
    for (const text of nameWords) {
      expect(only(text), text).toMatchObject({
        word: "name",
        value: text,
        negated: false,
        treatment: { kind: "searched" },
      });
    }
  });

  it("reads the value of a word Scryfall reads without them", () => {
    // Scryfall: t:dragon date<2026-11-01 is:surge_foil, surge-foil, _surgefoil,
    // surgefoil_, surge__foil, s-u-r-g-e-f-o-i-l, Surge_Foil, has:surge_foil and
    // is=surge_foil give is:surgefoil's 11 cards; t:dragon layout:trans_form and
    // layout:-transform give layout:transform's 8, and t:dragon frame:extended-art
    // frame:extendedart's 75. st:duel-deck and st:du_el_deck give st:dueldeck's 1,248,
    // and !"Lightning Bolt" prefer:old_est and prefer:u-s-d-low are taken with no warning.
    const read: [string, string, string][] = [
      ["is:surge_foil", "is", "surgefoil"],
      ["is:surge-foil", "is", "surgefoil"],
      ["is:_surgefoil", "is", "surgefoil"],
      ["is:surgefoil_", "is", "surgefoil"],
      ["is:surge__foil", "is", "surgefoil"],
      ["is:s-u-r-g-e-f-o-i-l", "is", "surgefoil"],
      ["is:Surge_Foil", "is", "surgefoil"],
      ["IS:SURGE-FOIL", "is", "surgefoil"],
      ["has:surge_foil", "is", "surgefoil"],
      ["not:surge_foil", "is", "surgefoil"],
      ["-is:surge_foil", "is", "surgefoil"],
      ["is=surge_foil", "is", "surgefoil"],
      ["is:buy_a_box", "is", "buyabox"],
      ["is:promo-pack", "is", "promopack"],
      ["is:ser_ial_ized", "is", "serialized"],
      ["is:judge-gift", "is", "judge_gift"],
      ["is:full_art", "is", "full"],
      ["is:first-print", "is", "firstprint"],
      ["is:universes-beyond", "is", "universesbeyond"],
      ["is:shock-land", "is", "shockland"],
      ["is:w_p_n", "is", "wizardsplaynetwork"],
      ["is:b-a-b", "is", "buyabox"],
      ["layout:trans_form", "layout", "transform"],
      ["layout:-transform", "layout", "transform"],
      ["layout:modal-dfc", "layout", "modal_dfc"],
      ["layout:modaldfc", "layout", "modal_dfc"],
      ["layout:to-ken", "layout", "token"],
      ["frame:extended_art", "frame", "extendedart"],
      ["frame:extended-art", "frame", "extendedart"],
      ["frame:show_case", "frame", "showcase"],
      ["frame:20_15", "frame", "2015"],
      ["frame:o_ld", "frame", "old"],
      ["frame:ret-ro", "frame", "old"],
      ["st:duel-deck", "st", "duel_deck"],
      ["st:du_el_deck", "st", "duel_deck"],
      ["st:dueldeck", "st", "duel_deck"],
      ["st:expan_sion", "st", "expansion"],
      ["prefer:old_est", "prefer", "oldest"],
      ["prefer:usd_low", "prefer", "usd-low"],
      ["prefer:u-s-d-low", "prefer", "usd-low"],
      ["prefer:usdlow", "prefer", "usd-low"],
    ];
    for (const [text, word, value] of read) {
      const term = only(text);
      expect(term.treatment, text).toEqual({ kind: "searched" });
      expect(canonicalValue(word, term.value), text).toBe(value);
    }
  });

  it("keeps them in the value of any other word, and keeps every other mark", () => {
    // Scryfall: r:my_thic "Unknown rarity", game:are_na "Unknown game", f:mod_ern and
    // f:t15 "Unknown game format", stamp:tri_angle "Unknown security stamp", order:c_mc
    // "Unknown order choice", unique:pr_ints "Unknown unique mode", cheapest:u_sd
    // "Unknown currency", is:surge_foi "not supported".
    const unknown = [
      "r:my_thic",
      "r:myth-ic",
      "r:m_",
      "game:are_na",
      "game:ar-ena",
      "f:mod_ern",
      "f:standard-brawl",
      "f:t15",
      "banned:com_mander",
      "restricted:vin-tage",
      "stamp:tri_angle",
      "new:ar_t",
      "order:c_mc",
      "order:mana_value",
      "direction:de_sc",
      "unique:pr_ints",
      "include:ex_tras",
      "cheapest:u_sd",
      "is:surge_foi",
    ];
    for (const text of unknown) {
      expect(only(text).treatment.kind, text).toBe("unknown");
    }
    expect(only("f:t1.5").treatment).toEqual({ kind: "searched" });
  });

  it("drops them inside quotes too, but ignores a quoted is:, has: or not: value", () => {
    // Scryfall: t:dragon layout:"trans_form" gives t:dragon layout:"transform"'s 8 cards,
    // and t:dragon frame:"show_case" t:dragon frame:"showcase"'s 73; st:"duel-deck" gives
    // st:"duel_deck"'s 1,248; !"Lightning Bolt" prefer:"old_est" shows
    // prefer:"oldest"'s lea 161; t:dragon is:"surgefoil", is:'surgefoil', has:"surgefoil",
    // not:"surgefoil", -is:"surgefoil" and is:"foil" are ignored with "Unknown keyword
    // “is”" (“has”, “not”, “-is”) (Nov 23, 2026).
    const read: [string, string, string][] = [
      ['layout:"trans_form"', "layout", "transform"],
      ['frame:"show_case"', "frame", "showcase"],
      ['st:"duel-deck"', "st", "duel_deck"],
      ['prefer:"old_est"', "prefer", "oldest"],
    ];
    for (const [text, word, value] of read) {
      const term = only(text);
      expect(term.treatment, text).toEqual({ kind: "searched" });
      expect(canonicalValue(word, term.value), text).toBe(value);
    }
    const quoted = [
      'is:"surgefoil"',
      "is:'surgefoil'",
      'has:"surgefoil"',
      'not:"surgefoil"',
      '-is:"surgefoil"',
      'is:"foil"',
      'is:"surge_foil"',
    ];
    for (const text of quoted) {
      expect(only(text).treatment, text).toEqual({
        kind: "unknown",
        reason: "is: takes no quoted value",
      });
    }
  });

  it("reads two hyphens together as an em dash, which no word's name holds", () => {
    // Scryfall reads `--` as an em dash, pairing hyphens from the left: it ignores
    // is:--surgefoil as “is:—surgefoil” and is:---surgefoil as “is:—-surgefoil”. So
    // t:pest flavor--text:x, flavor---text:x, t--:legendary, __flavor--text__:x and
    // --t:legendary find nothing, as a name would, and -flavor--text:x and -t--:legendary
    // give the 8 Pests; t:pest --blex and ---blex give Blex, as —blex does (Nov 24, 2026).
    const names = [
      "flavor--text:x",
      "flavor---text:x",
      "t--:legendary",
      "__flavor--text__:x",
      "--t:legendary",
      "---t:legendary",
      "--blex",
      "---blex",
    ];
    for (const text of names) {
      expect(only(text), text).toMatchObject({ word: "name", value: text, negated: false });
    }
    expect(only("-t--:legendary")).toMatchObject({ word: "name", value: "t--:legendary" });
    expect(only("-t--:legendary").negated).toBe(true);
    expect(only("-—blex")).toMatchObject({ word: "name", value: "—blex", negated: true });
    // Scryfall: t:dragon frame:extended---art and frame:extended----art give
    // frame:extendedart's 75 cards, layout:trans---form layout:transform's 8 and
    // st:duel---deck st:dueldeck's 17, and !"Lightning Bolt" prefer:old---est is taken.
    const read: [string, string, string][] = [
      ["frame:extended--art", "frame", "extendedart"],
      ["frame:extended----art", "frame", "extendedart"],
      ["layout:trans---form", "layout", "transform"],
      ["st:duel---deck", "st", "duel_deck"],
      ["prefer:old---est", "prefer", "oldest"],
    ];
    for (const [text, word, value] of read) {
      expect(canonicalValue(word, only(text).value), text).toBe(value);
    }
  });

  it("takes Scryfall's other spellings of is: values", () => {
    // Scryfall: each gives the same count as its word, and nothing with a minus sign
    // before its word: is:wpn and is:wizardsplaynetwork 99 cards, is:bab and
    // is:buyabox 96, is:surge and is:surgefoil 1,853, is:canopy and is:canopyland 6.
    const spellings: Record<string, string> = {
      wpn: "wizardsplaynetwork",
      bab: "buyabox",
      baf: "bringafriend",
      fridaynightmagic: "fnm",
      planeswalkerstamp: "stamped",
      pwstamp: "stamped",
      surge: "surgefoil",
      galaxy: "galaxyfoil",
      fracture: "fracturefoil",
      halo: "halofoil",
      ripple: "ripplefoil",
      raised: "raisedfoil",
      rainbow: "rainbowfoil",
      confetti: "confettifoil",
      dragonscale: "dragonscalefoil",
      firstplace: "firstplacefoil",
      chocobotrack: "chocobotrackfoil",
      oilslickfoil: "oilslick",
      doublerainbowfoil: "doublerainbow",
      embossedfoil: "embossed",
      metalfoil: "metal",
      etchedfoil: "etched",
      canopy: "canopyland",
    };
    for (const [spelling, value] of Object.entries(spellings)) {
      expect(only(`is:${spelling}`).treatment, spelling).toEqual({ kind: "searched" });
      expect(canonicalValue("is", spelling), spelling).toBe(value);
    }
    // Scryfall: "Checking if cards are “silver” is not supported", and so on.
    const unknown = `silver singularity cosmic dazzle facet mana neon invisible
      texturedfoil gildedfoil pp bf jg gd sld pwd serial shock fetch check pain bike bond
      tango tri`;
    for (const spelling of unknown.trim().split(/\s+/)) {
      expect(only(`is:${spelling}`).treatment.kind, spelling).toBe("unknown");
    }
  });
});

describe("the marks six words drop from a value, and where an is: value ends (#608)", () => {
  // Every count below is Scryfall's, measured Nov 24, 2026 through npm run
  // scryfall:search, with t:dragon (and date<2026-11-01 for is:).
  const asRead = (text: string) => {
    const term = only(text);
    return valueAsRead(term.word, term.value);
  };

  it("drops a dot, both dashes, quote marks and a space from layout:, st:, s: and in:", () => {
    // layout:trans.form, trans–form, trans—form, trans"form, trans'form, trans“form,
    // layout:"trans form", layout:'trans form', layout:.transform, layout=trans.form,
    // LAYOUT:TRANS.FORM and layout:"trans. —_-form" give layout:transform's 8 cards, and
    // -layout:trans.form -layout:transform's 459; st:duel.deck and st:“duel deck” give
    // st:dueldeck's 17, and st:"from the vault" and st:from.the.vault 13; s:d.tk,
    // s:"d tk", s:‘d—tk’ and s:"dragons of tarkir" give s:dtk's 26; in:l.ea and
    // in:“l ea” give in:lea's 2.
    const read: [string, string, string][] = [
      ["layout:trans.form", "layout", "transform"],
      ["layout:trans–form", "layout", "transform"],
      ["layout:trans—form", "layout", "transform"],
      ['layout:trans"form', "layout", "transform"],
      ["layout:trans'form", "layout", "transform"],
      ["layout:trans“form", "layout", "transform"],
      ['layout:"trans form"', "layout", "transform"],
      ["layout:'trans form'", "layout", "transform"],
      ["layout:.transform", "layout", "transform"],
      ["layout=trans.form", "layout", "transform"],
      ["LAYOUT:TRANS.FORM", "layout", "transform"],
      ['layout:"trans. —_-form"', "layout", "transform"],
      ["-layout:trans.form", "layout", "transform"],
      ["st:duel.deck", "st", "duel_deck"],
      ["st:“duel deck”", "st", "duel_deck"],
      ['st:"from the vault"', "st", "from_the_vault"],
      ["st:from.the.vault", "st", "from_the_vault"],
    ];
    for (const [text, word, value] of read) {
      const term = only(text);
      expect(term.treatment, text).toEqual({ kind: "searched" });
      expect(canonicalValue(word, term.value), text).toBe(value);
    }
    expect(asRead("s:d.tk")).toBe("dtk");
    expect(asRead('s:"d tk"')).toBe("dtk");
    expect(asRead("s:‘d—tk’")).toBe("dtk");
    expect(asRead('s:"dragons of tarkir"')).toBe("dragonsoftarkir");
    expect(asRead("in:l.ea")).toBe("lea");
    expect(asRead("in:“l ea”")).toBe("lea");
  });

  it("drops every space the reader reads as one from them and frame:, a tab and a no-break space too (LOC-150)", () => {
    // Scryfall: t:dragon s:"d<space>tk" gives s:dtk's 26 cards with a tab, a line feed, a
    // vertical tab, a no-break space, U+1680, an em space, a narrow no-break space, an
    // ideographic space, U+FEFF or U+200B; t:dragon layout:"trans<tab>form" gives
    // layout:transform's 8, frame:"show<no-break space>case" frame:showcase's 73,
    // in:"d<no-break space>tk" 26 and st:"duel<no-break space>deck" st:dueldeck's 17
    // (Nov 27, 2026).
    const spaces = [..."\t\n\v\u00a0\u1680\u2003\u202f\u3000\ufeff\u200b"];
    for (const space of spaces) {
      expect(asRead(`s:"d${space}tk"`), JSON.stringify(space)).toBe("dtk");
      expect(asRead(`in:"d${space}tk"`), JSON.stringify(space)).toBe("dtk");
      expect(canonicalValue("layout", only(`layout:"trans${space}form"`).value)).toBe("transform");
      expect(canonicalValue("st", only(`st:"duel${space}deck"`).value)).toBe("duel_deck");
      expect(canonicalValue("frame", only(`frame:"show${space}case"`).value)).toBe("showcase");
    }
    // U+0085 stays, as the reader keeps it in a word (Not followed, #633), though
    // Scryfall's s:"d<U+0085>tk" gives 26 too.
    expect(asRead('s:"d\u0085tk"')).toBe("d\u0085tk");
  });

  it("keeps every other mark in their values", () => {
    // st:duel,deck, st:duel!deck, st:duel+deck, st:duel·deck and st:"duel(deck" are
    // ignored ("Unknown set type"); layout:trans,form, layout:trans·form, s:d,tk,
    // s:d:tk and in:l#ea find nothing.
    for (const text of [
      "st:duel,deck",
      "st:duel!deck",
      "st:duel+deck",
      "st:duel·deck",
      'st:"duel(deck"',
      "layout:trans,form",
      "layout:trans·form",
    ]) {
      expect(only(text).treatment.kind, text).toBe("unknown");
    }
    expect(asRead("s:d,tk")).toBe("d,tk");
    expect(asRead("s:d:tk")).toBe("d:tk");
    expect(asRead("in:l#ea")).toBe("l#ea");
  });

  it("drops every ASCII mark but # + = ^ and ~ from frame:, and both dashes and curly quotes", () => {
    // frame:show<mark>case gives frame:showcase's 73 cards for each of these marks, bare
    // and in double quotes (but “ and ”, which close them), and so do frame:"show case",
    // frame:"show)case" and frame:'show(case'; frame:show#case, show+case, show=case,
    // show^case, show~case and show·case are ignored ("Unknown frame").
    for (const mark of [..."!\"$%&'*,-./:;<>?@[\\]_`{|}–—‘’“”"]) {
      const text = `frame:show${mark}case`;
      expect(canonicalValue("frame", only(text).value), text).toBe("showcase");
    }
    for (const text of ['frame:"show case"', 'frame:"show)case"', "frame:'show(case'"]) {
      expect(canonicalValue("frame", only(text).value), text).toBe("showcase");
    }
    for (const mark of [..."#+=^~·"]) {
      const text = `frame:show${mark}case`;
      expect(only(text).treatment.kind, text).toBe("unknown");
    }
  });

  it("ends an is:, has: or not: value at any character but a letter, digit, _ or lone -", () => {
    // is:b.a.b and is:b--a--b are ignored as is:b ("Checking if cards are “b” is not
    // supported") and give .a.b's 7 cards; is:surgefoil., is:surgefoil—, is:surgefoil',
    // has:surgefoil. and is=surgefoil. give is:surgefoil's 11; -is:surgefoil. and
    // not:surgefoil-- give -is:surgefoil's 467; is:surge---foil finds nothing; and
    // is:surgefoil.or t:legendary gives 2, reading .or as a name.
    expect(outline(read("is:b.a.b").root)).toBe("and(is:b, name:.a.b)");
    expect(outline(read("is:b--a--b").root)).toBe("and(is:b, name:--a--b)");
    expect(outline(read("is:surgefoil.").root)).toBe("and(is:surgefoil, name:.)");
    expect(outline(read("is:surgefoil—").root)).toBe("and(is:surgefoil, name:—)");
    expect(outline(read("is:surgefoil'").root)).toBe("and(is:surgefoil, name:')");
    expect(outline(read("has:surgefoil.").root)).toBe("and(is:surgefoil, name:.)");
    expect(outline(read("is=surgefoil.").root)).toBe("and(is=surgefoil, name:.)");
    expect(outline(read("-is:surgefoil.").root)).toBe("and(-is:surgefoil, name:.)");
    expect(outline(read("not:surgefoil--").root)).toBe("and(-is:surgefoil, name:--)");
    expect(outline(read("is:surge---foil").root)).toBe("and(is:surge, name:---foil)");
    expect(outline(read("is:surgefoil.or").root)).toBe("and(is:surgefoil, name:.or)");
    expect(outline(read("-(is:b.a.b)").root)).toBe("-and(is:b, name:.a.b)");
    const [is, rest] = read("is:b.a.b").terms;
    expect(is!.span).toEqual({ start: 0, end: 4 });
    expect(rest!.span).toEqual({ start: 4, end: 8 });
    // is:zz<mark>dragon gives 151 cards and ignores is:zz for each ASCII mark below but
    // ! # + = ^ and ~, and for – — ‘ ’ “ and ”; for those six and ·, (is:zz<mark> or
    // t:legendary) ignores is:zz, as it does with é, ★, × and …. The rest reads as it
    // would alone. is:zz-dragon and is:zz_dragon are ignored whole (“zz-dragon”,
    // “zz_dragon”).
    for (const mark of [..."!\"#$%&'*+,./:;<=>?@[\\]^`{|}~–—·‘’“”é★×…"]) {
      const text = `is:zz${mark}dragon`;
      const alone = outline(read(`${mark}dragon`).root);
      expect(outline(read(text).root), text).toBe(`and(is:zz, ${alone})`);
    }
    for (const text of ["is:zz-dragon", "is:zz_dragon", "is:s-u-r-g-e-f-o-i-l", "is:surgefoil_"]) {
      expect(read(text).terms, text).toHaveLength(1);
    }
  });

  it("keeps an is: value whole when it starts with such a mark, or with another comparison", () => {
    // is:.surgefoil is ignored whole ("Unknown keyword “is”"), and is:--surgefoil as
    // “is:—surgefoil”; (is>zz. or t:legendary) and (is!=zz. or t:legendary) give
    // t:legendary's 137, with no warning.
    for (const text of ["is:.surgefoil", "is:--surgefoil", "is:--surge__foil--"]) {
      expect(only(text).treatment.kind, text).toBe("unknown");
    }
    expect(only("is>zz.")).toMatchObject({ value: "zz.", treatment: { kind: "searched" } });
    expect(only("is!=zz.")).toMatchObject({ value: "zz.", treatment: { kind: "searched" } });
  });
});

describe("a non-breaking hyphen (#616)", () => {
  const NON_BREAKING_HYPHEN = "\u2011";

  it("reads it as a hyphen wherever it stands", () => {
    // Scryfall, each search with a non-breaking hyphen in place of each hyphen but a
    // date's: t:goblin -c:r and -(c:r) find 65 cards, t:pest -blex 7, t:pest
    // flavor-text:x 2 and -flavor-text:x 8, t:dragon is:surge-foil date<2026-11-01 11,
    // t:creature pow=-1 3, s:plst cn:"XLN-178" Blossom Dryad, t:dragon s:d-tk 26 and
    // t:goblin c:r-g date<2026-11-01 25, as with hyphens; with date<2026-11-01,
    // o:non-human 33, o:"-3:" 103 and fo:non-human 67; t:"assembly-worker" 12,
    // ft:"peat-filled", name:/meta-crisis/ and !"Lim-Dûl's Hex" 1 each, and lim-dul 8.
    // t:goblin - c:r and goblin - find nothing, with a hyphen or not (Nov 24, 2026).
    const texts = [
      "t:goblin -c:r",
      "t:goblin -(c:r)",
      "t:goblin - c:r",
      "goblin -",
      "t:pest -blex",
      "flavor-text:x",
      "-flavor-text:x",
      "is:surge-foil",
      "pow=-1",
      'cn:"XLN-178"',
      "s:d-tk",
      "c:r-g",
      "o:non-human",
      'o:"-3:"',
      "fo:non-human",
      't:"assembly-worker"',
      'ft:"peat-filled"',
      "name:/meta-crisis/",
      '!"Lim-Dûl\'s Hex"',
      "lim-dul",
    ];
    for (const text of texts) {
      const typed = text.replaceAll("-", NON_BREAKING_HYPHEN);
      const [reading, hyphens] = [read(typed), read(text)];
      expect([reading.root, reading.skipped], typed).toEqual([hyphens.root, hyphens.skipped]);
    }
  });

  it("never pairs one with a hyphen into an em dash", () => {
    // Scryfall finds nothing for t:dragon o:"‑‑", o:"-‑", o:‑‑ or o:/‑‑/, where
    // o:"--" finds 43 cards, and t:pest -‑blex gives the 7 Pests but Blex (Nov 24, 2026).
    const pair = `${NON_BREAKING_HYPHEN}${NON_BREAKING_HYPHEN}`;
    expect(only(`o:"${pair}"`).value).toBe(pair);
    expect(only(`o:"-${NON_BREAKING_HYPHEN}"`).value).toBe(`-${NON_BREAKING_HYPHEN}`);
    expect(only(`o:/${pair}/`).value).toBe(pair);
    expect(only(`-${NON_BREAKING_HYPHEN}blex`)).toMatchObject({
      word: "name",
      value: `${NON_BREAKING_HYPHEN}blex`,
      negated: true,
    });
  });

  it("reads the other dashes as marks of their own", () => {
    // Scryfall finds nothing for t:goblin ‐c:r (U+2010), ‒c:r (U+2012) or −c:r (U+2212),
    // nor for t:pest flavor‐text:x, flavor‒text:x or flavor−text:x (Nov 24, 2026).
    for (const dash of ["\u2010", "\u2012", "\u2212"]) {
      expect(only(`${dash}c:r`)).toMatchObject({ word: "name", negated: false });
      expect(only(`flavor${dash}text:x`)).toMatchObject({ word: "name", negated: false });
    }
  });
});

// Scryfall reads a zero-width space (U+200B) as a space wherever it stands. Each search
// with one in place of each space gives the count it gives with spaces: bo lt 60 cards,
// t:goblin c:r date<2026-11-01 482, name:bo lt 60, !lightning bolt and t:goblin
// date<2026-11-01 -go blin nothing, bolt or shock 57, bolt unique:prints 150, and bolt
// with one on each side 40. It reads U+0085 so too, which isn't followed: bo U+0085 lt
// is one name word here (Ronny, Nov 24, 2026; #633). Measured Nov 27, 2026 (LOC-31).
describe("a zero-width space (LOC-31)", () => {
  it("reads it as a space, and U+0085 as part of the word", () => {
    const texts = [
      "bo lt",
      "t:goblin c:r",
      "name:bo lt",
      "!lightning bolt",
      "-go blin",
      "bolt or shock",
      "bolt unique:prints",
      " bolt ",
    ];
    for (const text of texts) {
      const zeroWidth = text.replaceAll(" ", "\u200b");
      expect(read(zeroWidth).root, JSON.stringify(zeroWidth)).toEqual(read(text).root);
    }
    expect(only("bo\u0085lt")).toMatchObject({ word: "name", value: "bo\u0085lt" });
  });
});

// Scryfall reads two typed hyphens together as an em dash first, then each
// non-breaking hyphen (‑ in these comments) as a hyphen, and pairs no more (Nov 27,
// 2026; research note §2, "A non-breaking hyphen"; LOC-27).
describe("a non-breaking hyphen beside a hyphen (LOC-27)", () => {
  const NB = "\u2011";

  it("reads one starting a term as a minus sign", () => {
    // Scryfall: t:pest ‑‑blex, ‑-blex, ‑‑‑blex, -‑‑blex, ‑‑-blex, ‑‑"blex" and ‑‑!blex
    // give the 7 Pests of t:pest -blex, where --blex finds Blex alone; t:goblin ‑‑ finds
    // nothing, as t:goblin - does; t:pest ‑--t:legendary gives all 8, as a name word.
    const read: [string, string][] = [
      [`${NB}${NB}blex`, `${NB}blex`],
      [`${NB}-blex`, "-blex"],
      [`${NB}${NB}${NB}blex`, `${NB}${NB}blex`],
      [`-${NB}${NB}blex`, `${NB}${NB}blex`],
      [`${NB}${NB}-blex`, `${NB}-blex`],
      [`${NB}${NB}"blex"`, `${NB}"blex"`],
      [`${NB}${NB}!blex`, `${NB}!blex`],
      [`${NB}${NB}`, NB],
      [`${NB}--t:legendary`, "--t:legendary"],
    ];
    for (const [text, value] of read) {
      expect(only(text), text).toMatchObject({
        word: "name",
        value,
        negated: true,
        form: "plain",
        exact: false,
      });
    }
    expect(only("--blex")).toMatchObject({ word: "name", value: "--blex", negated: false });
  });

  it("reads a hyphen after that minus sign as the start of a word's name", () => {
    // Scryfall: t:pest ‑‑t:legendary, ‑-t:legendary, -‑t:legendary, ‑‑‑t:legendary,
    // -‑-t:legendary, ‑‑_t:legendary, ‑‑type:legendary, ‑‑t=legendary, ‑‑t:"legendary"
    // and -‑t:/legend/ give the 5 Pests of t:pest -t:legendary; ‑‑flavor:x, ‑‑ft:x and
    // -‑ft:x the 8 of -ft:x, ‑‑o:food the 8 of -o:food and ‑‑name:blex the 7 of -blex.
    const searched: [string, string, string][] = [
      [`${NB}${NB}t:legendary`, "t", "legendary"],
      [`${NB}-t:legendary`, "t", "legendary"],
      [`-${NB}t:legendary`, "t", "legendary"],
      [`${NB}${NB}${NB}t:legendary`, "t", "legendary"],
      [`-${NB}-t:legendary`, "t", "legendary"],
      [`${NB}${NB}_t:legendary`, "t", "legendary"],
      [`${NB}${NB}type:legendary`, "t", "legendary"],
      [`${NB}${NB}t=legendary`, "t", "legendary"],
      [`${NB}${NB}t:"legendary"`, "t", "legendary"],
      [`-${NB}t:/legend/`, "t", "legend"],
      [`${NB}${NB}flavor:x`, "ft", "x"],
      [`${NB}${NB}ft:x`, "ft", "x"],
      [`-${NB}ft:x`, "ft", "x"],
      [`${NB}${NB}o:food`, "o", "food"],
      [`${NB}${NB}name:blex`, "name", "blex"],
    ];
    for (const [text, word, value] of searched) {
      expect(only(text), text).toMatchObject({
        word,
        value,
        negated: true,
        treatment: { kind: "searched" },
      });
    }
  });

  it("ignores a word that keeps that hyphen in its name, as Scryfall does", () => {
    // Scryfall ignores t:goblin ‑‑c:r, -‑c:r and ‑-c:r ("Unknown keyword “--c”"),
    // ‑‑color:r, ‑‑id:r, t:creature ‑‑pow=1, t:dragon ‑‑is:surgefoil and t:pest ‑‑:x,
    // as it ignores -colo-r:r ("Unknown keyword “-colo-r”").
    for (const text of [
      `${NB}${NB}c:r`,
      `-${NB}c:r`,
      `${NB}-c:r`,
      `${NB}${NB}color:r`,
      `${NB}${NB}id:r`,
      `${NB}${NB}pow=1`,
      `${NB}${NB}is:surgefoil`,
      `${NB}${NB}:x`,
    ]) {
      expect(only(text), text).toMatchObject({ negated: true, treatment: { kind: "unknown" } });
    }
  });

  it("reads them as hyphens in a word's name and a value, never paired", () => {
    // Scryfall: t:pest flavor‑‑text:x, flavor-‑text:x and flavor‑-text:x give the 2 cards
    // of ft:x, where flavor--text:x finds nothing; with t:dragon date<2026-11-01,
    // is:surge‑‑foil, is:surge-‑foil, is:‑‑surgefoil and is:surgefoil‑‑ the 11 of
    // is:surgefoil, where is:surge--foil finds nothing and is:--surgefoil is ignored;
    // t:goblin date<2026-11-01 c:r‑‑g and c:r-‑g the 25 of c:r-g; and t:dragon s:d‑‑tk
    // the 26 of s:dtk, layout:trans‑‑form the 8 of layout:transform and
    // frame:show‑‑case the 73 of frame:showcase.
    for (const text of [`flavor${NB}${NB}text:x`, `flavor-${NB}text:x`, `flavor${NB}-text:x`]) {
      expect(only(text), text).toMatchObject({ word: "ft", value: "x", negated: false });
    }
    for (const text of [
      `is:surge${NB}${NB}foil`,
      `is:surge-${NB}foil`,
      `is:${NB}${NB}surgefoil`,
      `is:surgefoil${NB}${NB}`,
    ]) {
      const term = only(text);
      expect(term.treatment, text).toEqual({ kind: "searched" });
      expect(canonicalValue("is", term.value), text).toBe("surgefoil");
    }
    // Two typed hyphens still end the value, and the non-breaking hyphen they leave is a
    // hyphen: Scryfall pairs them first, so is:surgefoil‑-- is is:surgefoil- then —.
    expect(outline(read(`is:surgefoil${NB}--`).root)).toBe("and(is:surgefoil-, name:--)");
    for (const text of [`c:r${NB}${NB}g`, `c:r-${NB}g`]) {
      expect(only(text).treatment, text).toEqual({ kind: "searched" });
    }
    expect(canonicalValue("layout", only(`layout:trans${NB}${NB}form`).value)).toBe("transform");
    expect(canonicalValue("frame", only(`frame:show${NB}${NB}case`).value)).toBe("showcase");
    expect(valueAsRead("s", only(`s:d${NB}${NB}tk`).value)).toBe("dtk");
  });

  it("writes a term that starts with a hyphen so it reads back", () => {
    // Read after a non-breaking hyphen's minus sign, these start with a hyphen; after a
    // hyphen's, the two would be an em dash.
    const texts = [
      `${NB}-blex`,
      `${NB}-t:legendary`,
      `-(${NB}-blex)`,
      `-(${NB}-t:legendary)`,
      `${NB}-`,
      `a ${NB}-c:r b`,
    ];
    for (const text of texts) {
      const first = read(text).root;
      expect(withoutSpans(read(writeSearch(first)).root), text).toEqual(withoutSpans(first));
    }
  });
});

describe("marks after a word that make it a name word (#650, #651)", () => {
  const NAME_WORD = { word: "name", typed: "", comparison: ":", form: "plain", exact: false };

  // Scryfall: t:dragon date<2026-11-01 drag<on, dragon<, drag>on, dragon>, drag<<on,
  // drag<>on, DRAG<ON, dra-g<on and drag<"on" give the 151 cards of dragon, drag<"on
  // ancient" the 5 of dragon ancient, and t:battle def>5 nothing, each with no warning
  // (Nov 27, 2026).
  it("reads a word it doesn't know, then < or >, as a name word up to the next space or bracket", () => {
    const texts = [
      "drag<on",
      "dragon<",
      "drag>on",
      "dragon>",
      "drag<<on",
      "drag<>on",
      "DRAG<ON",
      "dra-g<on",
      'drag<"on"',
      "def>5",
    ];
    for (const text of texts) {
      expect(only(text), text).toMatchObject({
        ...NAME_WORD,
        value: text,
        treatment: { kind: "searched" },
      });
    }
    expect(outline(read('drag<"on ancient"').root)).toBe('and(name:drag<"on, name:ancient")');
    expect(outline(read("-drag<on").root)).toBe("-name:drag<on");
    expect(outline(read("(drag<on or t:legendary)").root)).toBe("or(name:drag<on, t:legendary)");
    const unclosedTexts: [string, string][] = [
      ['drag<"on', ""],
      ['dragon> "a', '"'],
    ];
    for (const [text, unclosed] of unclosedTexts) {
      expect(read(text).unclosed, text).toBe(unclosed);
      expect(unclosedOf(text), text).toBe(unclosed);
    }
  });

  it("warns on unknown words with : and = and searches for names with the other comparisons", () => {
    for (const text of ["drag:on", "drag=on"]) {
      expect(only(text).treatment, text).toEqual({
        kind: "unknown",
        reason: 'unknown search word "drag"',
      });
    }
    for (const text of ["drag<=on", "drag>=on", "drag!=on", "dragon<="]) {
      expect(only(text).treatment.kind, text).toBe("searched");
      expect(writeSearch(read(text).root), text).toBe(text);
    }
    expect(only("pow<3")).toMatchObject({ word: "pow", comparison: "<", value: "3" });
    expect(only("usd>1")).toMatchObject({ word: "usd", comparison: ">", value: "1" });
  });

  // Scryfall: t:dragon date<2026-11-01 name::, name:::, name::dragon, drag::on, dragon::,
  // a::b, t::dragon and c::r find nothing with no warning, where :%:, :.: and name=: give
  // its 428 cards, as one colon does (Nov 27, 2026).
  it("reads two colons after a word as no comparison, so the whole stretch is a name word", () => {
    const texts = [
      "name::",
      "NAME::",
      "name:::",
      "name::dragon",
      "drag::on",
      "dragon::",
      "a::b",
      "t::dragon",
      "c::r",
    ];
    for (const text of texts) {
      expect(only(text), text).toMatchObject({
        ...NAME_WORD,
        value: text,
        treatment: { kind: "searched" },
      });
    }
    expect(outline(read("-c::r").root)).toBe("-name:c::r");
    expect(only("name=:")).toMatchObject({ word: "name", comparison: "=", value: ":" });
    expect(only("name:%:")).toMatchObject({ word: "name", comparison: ":", value: "%:" });
    expect(only("c:r")).toMatchObject({ word: "c", comparison: ":", value: "r" });
  });
});

describe("a bracket after a name word (#656, LOC-32)", () => {
  const NAME_WORD = { word: "name", typed: "", comparison: ":", form: "plain", exact: false };
  const skippedOf = (text: string) =>
    read(text).skipped.map(({ text: skipped, reason }) => [skipped, reason]);
  const STRAY = [")", "has no opening bracket"];

  // Scryfall, each after t:dragon date<2026-11-01 (Nov 27, 2026; research note §2, "A
  // bracket after a name word"): dra(gon and dragon( give the 151 cards of dragon, (dra(gon
  // or t:legendary) the 273 of (dragon or t:legendary), dragon(t:legendary nothing, and
  // suit(used finds Hazmat Suit (Used). dragon(t:legendary), -dragon(t:legendary),
  // dra(gon), dra)gon, drag<on(t:legendary), .dragon(t:legendary), pow=4a(t:legendary) and
  // is:surgefoil.(t:legendary) are refused, "Your search contains unclosed parentheses.",
  // the ) after the name word closing nothing.
  it("reads a name word on through an opening bracket, to the next space or closing bracket", () => {
    for (const text of ["dra(gon", "dragon(", "dragon(t:legendary", "suit(used", "dragon((("]) {
      expect(only(text), text).toMatchObject({ ...NAME_WORD, value: text });
      expect(read(text).skipped, text).toEqual([]);
    }
    expect(outline(read("(dra(gon or t:legendary)").root)).toBe("or(name:dra(gon, t:legendary)");
    expect(read("(dra(gon or t:legendary)").skipped).toEqual([]);
    const strays: [string, string][] = [
      ["dragon(t:legendary)", "name:dragon(t:legendary"],
      ["-dragon(t:legendary)", "-name:dragon(t:legendary"],
      ["dra(gon)", "name:dra(gon"],
      ["drag<on(t:legendary)", "name:drag<on(t:legendary"],
      [".dragon(t:legendary)", "name:.dragon(t:legendary"],
      ["★(t:legendary)", "name:★(t:legendary"],
      ["dragon@(t:legendary)", "name:dragon@(t:legendary"],
      ["'dragon(t:legendary)", "name:'dragon(t:legendary"],
      ["pow=4a(t:legendary)", "and(pow=4, name:a(t:legendary)"],
      ["is:surgefoil.(t:legendary)", "and(is:surgefoil, name:.(t:legendary)"],
      ["dragon( t:legendary)", "and(name:dragon(, t:legendary)"],
      ["(dragon(t:legendary))", "name:dragon(t:legendary"],
    ];
    for (const [text, reading] of strays) {
      expect(outline(read(text).root), text).toBe(reading);
      expect(skippedOf(text), text).toEqual([STRAY]);
    }
    expect(outline(read("dragon((t:legendary))").root)).toBe("name:dragon((t:legendary");
    expect(skippedOf("dragon((t:legendary))")).toEqual([STRAY, STRAY]);
    expect(outline(read("dra)gon").root)).toBe("and(name:dra, name:gon)");
    expect(outline(read("(dragon)t:legendary").root)).toBe("and(name:dragon, t:legendary)");
  });

  // Scryfall, each after t:dragon date<2026-11-01 (Nov 27, 2026): t:( gives the 289 cards
  // of t, !( the 428 of every name and !(dragon the 151 of dragon, and t:(t:legendary),
  // foo:(t:legendary), !(t:legendary) and t=(t:legendary) are refused, "Your search contains
  // unclosed parentheses."; t=( finds nothing, which ours ignores with a warning, as it
  // ignores t= (docs/agents/search-words.md, step 2).
  it("reads a word and its comparison, or a !, with a bracket right after, as a name word that runs on", () => {
    for (const text of ["t:(", "t:(dragon", "foo:(", "!(", "!(dragon", "-t:(dragon"]) {
      expect(read(text).terms, text).toMatchObject([
        { ...NAME_WORD, value: text.replace(/^-/, "") },
      ]);
      expect(read(text).skipped, text).toEqual([]);
    }
    const strays: [string, string][] = [
      ["t:(t:legendary)", "name:t:(t:legendary"],
      ["foo:(t:legendary)", "name:foo:(t:legendary"],
      ["!(t:legendary)", "name:!(t:legendary"],
    ];
    for (const [text, reading] of strays) {
      expect(outline(read(text).root), text).toBe(reading);
      expect(skippedOf(text), text).toEqual([STRAY]);
    }
    expect(skippedOf("t=(")).toEqual([["t=(", "has no value"]]);
    expect(skippedOf("t=(t:legendary)")).toEqual([["t=(t:legendary", "has no value"], STRAY]);
    expect(read("t=(t:legendary)").root).toBeNull();
  });

  // Scryfall, each after t:dragon date<2026-11-01 (Nov 27, 2026): t:dragon(t:legendary)
  // gives the 137 cards of t:dragon t:legendary, as do and(t:legendary) and
  // foo:bar(t:legendary), is:surgefoil(t:legendary) 7, pow=4(t:legendary) 32,
  // "dragon"(t:legendary) and 'dragon'(t:legendary) 15, ++(t:legendary) 601 printings, and
  // t:dragon date<2026-11-01 or(t:legendary) every card of either; !shock(t:instant) finds
  // Shock, and !shock( is refused, the ( closing nothing.
  it("still ends a search word's value, an exact name and a quoted phrase at an opening bracket", () => {
    const readings: [string, string][] = [
      ["t:dragon(t:legendary)", "and(t:dragon, t:legendary)"],
      ["is:surgefoil(t:legendary)", "and(is:surgefoil, t:legendary)"],
      ["pow=4(t:legendary)", "and(pow=4, t:legendary)"],
      ["foo:bar(t:legendary)", "and(foo:bar, t:legendary)"],
      ['"dragon"(t:legendary)', "and(name:dragon, t:legendary)"],
      ["'dragon'(t:legendary)", "and(name:dragon, t:legendary)"],
      ["t:dragon or(t:legendary)", "or(t:dragon, t:legendary)"],
      ["t:dragon and(t:legendary)", "and(t:dragon, t:legendary)"],
      ["++(t:legendary)", "and(unique:prints, t:legendary)"],
      ["@@(t:legendary)", "and(unique:art, t:legendary)"],
    ];
    for (const [text, reading] of readings) {
      expect(outline(read(text).root), text).toBe(reading);
      expect(read(text).skipped, text).toEqual([]);
    }
    expect(read("!shock(t:instant)").terms).toMatchObject([
      { word: "name", value: "shock", exact: true },
      { word: "t", value: "instant" },
    ]);
    expect(read('!"shock"(t:instant)').terms).toMatchObject([
      { word: "name", value: "shock", exact: true, form: "quoted" },
      { word: "t", value: "instant" },
    ]);
  });

  // Ronny's ruling, not followed (Nov 24, 2026; #610): an em dash, typed or as two hyphens,
  // right before a bracket is read as before, though Scryfall refuses t:pest —(blex),
  // --(blex), ----(blex) and pest—(blex). It refuses t:pest –(blex) and ---(blex) too, an
  // en dash and a lone hyphen right before the bracket, which ours follows.
  it("still ends a name word at an opening bracket right after an em dash, typed or as two hyphens", () => {
    const readings: [string, string][] = [
      ["—(blex)", "and(name:—, name:blex)"],
      ["--(blex)", "and(name:--, name:blex)"],
      ["----(blex)", "and(name:----, name:blex)"],
      ["—--(blex)", "and(name:—--, name:blex)"],
      ["pest—(blex)", "and(name:pest—, name:blex)"],
      ["pest--(blex)", "and(name:pest--, name:blex)"],
      ["-—(blex)", "and(-name:—, name:blex)"],
    ];
    for (const [text, reading] of readings) {
      expect(outline(read(text).root), text).toBe(reading);
      expect(read(text).skipped, text).toEqual([]);
    }
    const strays: [string, string][] = [
      ["–(blex)", "name:–(blex"],
      ["---(blex)", "name:---(blex"],
      ["pest-(blex)", "name:pest-(blex"],
      ["pest‑-(blex)", "name:pest‑-(blex"],
    ];
    for (const [text, reading] of strays) {
      expect(outline(read(text).root), text).toBe(reading);
      expect(skippedOf(text), text).toEqual([STRAY]);
    }
  });

  it("leaves no bracket open after one inside a name word", () => {
    const unclosedTexts: [string, string][] = [
      ["dragon(t:legendary", ""],
      ["dra(gon", ""],
      ["dragon(", ""],
      ["a b(c", ""],
      ["!(", ""],
      ["t:(", ""],
      ["-t:(", ""],
      ["x---(", ""],
      ["pest-(", ""],
      ["'a(", ""],
      ["cn:8!(", ""],
      ["pow=4a(t:x", ""],
      ["is:surgefoil.(t:x", ""],
      ["pow=4(t:x", ")"],
      ["-cn:8a(t:x", ")"],
      ["(dragon(", ")"],
      ["((a(", "))"],
      ["a (b", ")"],
      ["-(b", ")"],
      ["a -(b", ")"],
      ["t:dragon(t:legendary", ")"],
      ["t:dragon or(t:legendary", ")"],
      ["t:dragon and(", ")"],
      ["++(t:x", ")"],
      ["!shock(", ")"],
      ["is:surgefoil(", ")"],
      ["—(blex", ")"],
      ["--(blex", ")"],
      ["pest--(blex", ")"],
      ['dragon("a', ""],
      ['t:dragon("a', '")'],
    ];
    for (const [text, unclosed] of unclosedTexts) {
      expect(read(text).unclosed, text).toBe(unclosed);
      expect(unclosedOf(text), text).toBe(unclosed);
    }
  });
});

// unclosedOf keeps its last two answers by text.slice(0, end), so each case checks the
// call with that end, then the slice alone and the slice's own length as the end, both
// ordinary calls that find the answer kept for the slice.
describe("unclosedOf at an end slice rounds, counts from the back or clamps", () => {
  const wrong = (cases: [string, number][]) =>
    cases.flatMap(([text, end]) => {
      // Two calls on other texts push out both kept answers.
      unclosedOf("a (");
      unclosedOf("b (");
      const slice = text.slice(0, end);
      const fresh = readAnyLength(slice).unclosed;
      const got = [unclosedOf(text, end), unclosedOf(slice), unclosedOf(text, slice.length)];
      return got.every((answer) => answer === fresh)
        ? []
        : [`${JSON.stringify(text)} ${end}: ${JSON.stringify(got)}, not ${JSON.stringify(fresh)}`];
    });

  it("answers for the slice at a fractional, negative or NaN end, and so do the calls after it", () => {
    const cases: [string, number][] = [
      ["((", 1.5],
      ["(x", -1],
      ["((", -0.5],
      ["((", NaN],
      ["t:dragon(t:legendary", 8.5],
      ["t:dragon(t:legendary", -10],
      // A non-breaking hyphen, which the scan reads through textAsRead, a curly quote, an
      // ideographic space, and a surrogate pair cut in half.
      ["(\u2011(", -1],
      ["(‘a (", -1],
      ["\u3000((", 2.5],
      ["(😀(", 2.5],
      ["(😀(", -1],
    ];
    expect(wrong(cases)).toEqual([]);
  });

  it("stops at the end of the text at an end past it, Infinity included", () => {
    const cases: [string, number][] = [
      ["((", Infinity],
      ["((", 5],
      ['("a (', Infinity],
      ["(x", -Infinity],
    ];
    expect(wrong(cases)).toEqual([]);
  });
});

describe("the length limit", () => {
  it("refuses text over 1,000 characters (decision 71)", () => {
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

  it("reads every non-ASCII UTF-16 code unit as a space if and only if SPACE matches it", () => {
    const mismatches: string[] = [];
    for (let code = 128; code <= 0xffff; code += 1) {
      const ch = String.fromCharCode(code);
      const split = readAnyLength(`a${ch}b`).terms.length === 2;
      if (split !== SPACE.test(ch)) {
        mismatches.push(`U+${code.toString(16).toUpperCase().padStart(4, "0")}`);
      }
    }
    expect(mismatches).toEqual([]);
  });
});
