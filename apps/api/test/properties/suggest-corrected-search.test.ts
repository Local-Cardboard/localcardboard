import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { correction, typedNameWords } from "@/db/search/names";
import { readText } from "@/db/search/refusals";
import { displayOptionsOf } from "@/lib/search/display-options";
import { readAnyLength, readSearch, type Part, type Term } from "@/lib/search/reader";
import { suggestCardLines } from "../search-fixtures";
import { runs } from "./runs";

// The search a "Did you mean" link runs, checked without a database: each generated search
// knows which of its pieces the link must keep.

function rootOf(text: string): Part {
  const read = readText(text);
  if (!("reading" in read) || !read.reading.root) throw new Error(`${text} reads as nothing`);
  // The keywords are in the database, which marks an unknown one ignored.
  for (const term of read.reading.terms) {
    if (term.word === "kw" && term.value === "fly") {
      term.treatment = { kind: "unknown", reason: "no printing lists it" };
    }
  }
  return read.reading.root;
}

function correctedSearch(text: string, name: string): string | undefined {
  const root = rootOf(text);
  return correction(root, text, typedNameWords(root), name)?.search;
}

const SPELLED: [name: string, spelled: string][] = [
  ["Lightning Bolt", "lightning bolt"],
  ["Jace, the Mind Sculptor", "jace, the mind sculptor"],
  ["Fire // Ice", "fire // ice"],
  ['Henzie "Toolbox" Torre', "henzie toolbox torre"],
  ["Circle of Protection: Red", "circle of protection red"],
  ["Fact or Fiction", '"fact or fiction"'],
  ["Light 'Em Up", `"light 'em up"`],
];

// How a piece may touch the one after it: after a closing quote mark or bracket the next
// piece needs no space, and a search word's plain value ends at an opening bracket.
type End = "closed" | "word" | "open";
type Piece = { text: string; kept: boolean; end: End };

const pieces = (kept: boolean, end: End, ...texts: string[]) =>
  fc.constantFrom(...texts).map((text): Piece => ({ text, kept, end }));

const nameWords = fc.oneof(
  pieces(false, "word", "lightening", "Boltt", "o>rmendahl", "prnce", "it's", "BOLT,"),
  pieces(false, "closed", '"lightening bolt"', '"circle of protecton: red"', "(lightening)"),
);
const searchedTerms = fc.oneof(
  pieces(true, "open", "t:instant", "-t:creature", "c:r", "T:Elf"),
  pieces(true, "word", "mv<=3", "-shock", "name:bolt", "!wasteland", "usd>=1.50", "name:/x/"),
  pieces(true, "closed", 'o:"draw a card"', `o:"it's"`, '!"sol ring"', '-"giant growth"'),
  // Name words in brackets stay as typed, and so does an ignored term beside a used one.
  pieces(true, "closed", "(lightening boltt)", "(shock or t:elf)", "-(t:elf c:g)"),
  pieces(true, "closed", "(foo:bar t:elf)", "(t:elf or (cube:vintage c:g))"),
);
const displayOptions = pieces(
  ...([true, "word"] as const),
  ...["order:usd", "ORDER:cmc", "sort:name", "direction:desc", "dir:asc", "prefer:oldest"],
  ...["unique:art", "unique:prints", "++", "@@", "include:unstocked", "include:extras"],
);
const ignoredTerms = fc.oneof(
  pieces(false, "word", "kw:fly", "foo:bar", "cube:vintage", "-is:fwb", "r:nosuch"),
  pieces(false, "word", "order:nosuch", "unique=prints", "mv=", "-cube:vintage"),
  pieces(false, "closed", 'is:"foil"', "(foo:bar cube:vintage)", "(kw:fly or (is:fwb foo:bar))"),
  pieces(false, "closed", "()", '-""'),
);

const separators = fc.constantFrom(" ", " ", "  ", "\t", " / ", " and ", " AND ", "\u200b", "");

// Separators are chosen apart from the pieces, so an empty one is used only where it fits.
const joined = (parts: readonly Piece[], between: readonly string[]) =>
  parts.reduce((text, piece, i) => {
    if (i === 0) return piece.text;
    const previous = parts[i - 1]!;
    const touches =
      previous.end === "closed" || (previous.end === "open" && piece.text.startsWith("("));
    const separator = between[i % between.length]!;
    return `${text}${separator === "" && !touches ? " " : separator}${piece.text}`;
  }, "");

const typedSearches = fc
  .record({
    names: fc.array(nameWords, { minLength: 1, maxLength: 3 }),
    others: fc.array(
      fc.oneof(
        { arbitrary: searchedTerms, weight: 3 },
        { arbitrary: displayOptions, weight: 3 },
        { arbitrary: ignoredTerms, weight: 2 },
      ),
      { minLength: 1, maxLength: 5 },
    ),
    places: fc.array(fc.nat(), { minLength: 3, maxLength: 3 }),
    between: fc.array(separators, { minLength: 7, maxLength: 7 }),
  })
  .map(({ names, others, places, between }) => {
    const parts = [...others];
    names.forEach((piece, i) => parts.splice(places[i]! % (parts.length + 1), 0, piece));
    return { parts, text: joined(parts, between), others };
  });

describe("the corrected search", () => {
  // #180, and the display options (#575): a link that dropped include:unstocked could find
  // nothing.
  it("is the name, then each other term the search used, as typed and in its order", () => {
    const example = (text: string, ...kept: string[]) => ({
      parts: [],
      text,
      others: kept.map((term): Piece => ({ text: term, kept: true, end: "word" })),
    });
    fc.assert(
      fc.property(
        typedSearches,
        fc.constantFrom(...SPELLED),
        ({ text, others }, [name, spelled]) => {
          const kept = others.filter((piece) => piece.kept).map((piece) => piece.text);
          expect(correctedSearch(text, name)).toBe([spelled, ...kept].join(" "));
        },
      ),
      {
        ...runs(1000),
        examples: [
          [example('lightening"bolt" t:instant', "t:instant"), SPELLED[0]!],
          [example("t:instant lightening bolt", "t:instant"), SPELLED[0]!],
          [
            example("(lightening bolt) t:instant boltt", "(lightening bolt)", "t:instant"),
            SPELLED[0]!,
          ],
          [example("t:instant and lightening and bolt", "t:instant"), SPELLED[0]!],
          [example("lightening bolt kw:fly"), SPELLED[0]!],
          [
            example(
              "lightening bolt include:unstocked order:usd",
              "include:unstocked",
              "order:usd",
            ),
            SPELLED[0]!,
          ],
        ],
      },
    );
  });

  it("shows its cards as the typed search asked, and ignores nothing", () => {
    const shownAs = (text: string) => {
      const { order, direction, prefer, unique, unstockedShown, extrasShown } = displayOptionsOf(
        readAnyLength(text),
      );
      return { order, direction, prefer, unique, unstockedShown, extrasShown };
    };
    fc.assert(
      fc.property(typedSearches, fc.constantFrom(...SPELLED), ({ text, others }, [name]) => {
        // An ignored term beside a used one in brackets stays, so it is still ignored.
        fc.pre(!others.some((piece) => /\((foo|t:elf or)/.test(piece.text) && piece.kept));
        const link = correctedSearch(text, name)!;
        expect(shownAs(link)).toEqual(shownAs(text));
        const { terms, skipped } = readAnyLength(link);
        expect(skipped).toEqual([]);
        expect(terms.filter((term) => term.treatment.kind !== "searched")).toEqual([]);
      }),
      runs(300),
    );
  });

  // A comparison with a quoted value can be read as a name word (LCB-168). The mark that closed
  // its value then opens no quote, and with other words in front it can again.
  it("asks for what the rest of the typed search asks for, whatever quote marks it holds", () => {
    const marks = fc.constantFrom(
      ...['o>"rmendahl', 'f>"ire', 'drag>"on', "boltt", "x", 'x"', '"', '-"', '("', '")', "(", ")"],
      ...['o:"', 'o:"draw', '"a', 'b"', '"a b"', "t:elf", "'em", "o:don't", "f>'ire", "c:g)"],
    );
    const asked = (terms: Term[]) =>
      terms.map(({ typed, comparison, value, form, exact, negated }) => [
        ...[typed, comparison, value, form, exact, negated],
      ]);
    fc.assert(
      fc.property(
        fc.array(marks, { minLength: 2, maxLength: 7 }).map((parts) => parts.join(" ")),
        fc.constantFrom(...SPELLED),
        (text, [name, spelled]) => {
          const read = readText(text);
          fc.pre("reading" in read && read.reading.root !== null);
          const words = typedNameWords(rootOf(text));
          fc.pre(words.length > 0);
          const link = correctedSearch(text, name);
          fc.pre(link !== undefined);
          const starts = new Set(words.map(({ span }) => span.start));
          const rest = readAnyLength(text).terms.filter(({ span }) => !starts.has(span.start));
          const kept = readAnyLength(link!).terms.filter(({ span }) => span.start > spelled.length);
          expect(asked(kept), link).toEqual(asked(rest));
        },
      ),
      {
        ...runs(1000),
        examples: [
          ['o>"rmendahl prnce" o:"draw', SPELLED[0]!],
          ['(f>"ire x) "a b" o:"draw', SPELLED[0]!],
          ['o>"rmendahl prnce ("t:creature)', SPELLED[0]!],
        ],
      },
    );
  });

  // #791: a link one character too long was refused when followed.
  it("is one that search reads, or is left out, however near the length limit", () => {
    const LIMIT = 1000;
    fc.assert(
      fc.property(
        fc.constantFrom(...SPELLED),
        fc.constantFrom("lig", "x", '"li"', "boltt lig"),
        fc.oneof(fc.constantFrom(-1, 0, 1, 2), fc.integer({ min: -100, max: 12 })),
        fc.constantFrom("z", "û", "🔥"),
        ([name, spelled], words, past, fill) => {
          const lengthOf = (rest: string) => [...`${spelled} ${rest}`].length;
          const rest = `-o:"${fill.repeat(LIMIT + past - lengthOf('-o:""'))}"`;
          const text = `${words} ${rest}`;
          fc.pre([...text].length <= LIMIT);
          const link = correctedSearch(text, name);
          expect(link).toBe(past > 0 ? undefined : `${spelled} ${rest}`);
          if (link !== undefined) expect(readSearch(link).ok).toBe(true);
        },
      ),
      { ...runs(100), examples: [[SPELLED[0]!, "boltt lig", 1, "z"]] },
    );
  });
});

const folded = (text: string) =>
  text
    .replace(/[Ææ]/g, "ae")
    .normalize("NFD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

// Whether plain words and one quoted phrase find a name, as names.ts says they match.
function findsByName(link: string, name: string): boolean {
  const { root, skipped } = readAnyLength(link);
  const parts = root?.type === "group" && root.join === "and" ? root.parts : [root];
  return (
    skipped.length === 0 &&
    root?.negated === false &&
    parts.every(
      (part) =>
        part?.type === "term" &&
        part.word === "name" &&
        part.typed === "" &&
        !part.negated &&
        !part.exact &&
        (part.form === "quoted"
          ? name.toLowerCase().includes(part.value)
          : part.form === "plain" && folded(name).includes(folded(part.value))),
    )
  );
}

describe("a suggested name in the corrected search", () => {
  const cardNames = suggestCardLines.map((line) => (JSON.parse(line) as { name: string }).name);
  const realNames = [...new Set(cardNames.flatMap((name) => [name, ...name.split(" // ")]))];

  const wrote = (name: string) => correctedSearch("lightening", name);
  // As plain words, a link holds none of the name's own quote marks and colons.
  const markFree = (link: string) => /^(["']).*\1$/.test(link) || !/[":]/.test(link);

  it("finds the card, for every name in the test cards", () => {
    const wrong = realNames.filter((name) => !findsByName(wrote(name)!, name));
    expect(wrong).toEqual([]);
    expect(realNames.filter((name) => !markFree(wrote(name)!))).toEqual([]);
  });

  // #180: henzie "toolbox" torre in quotes, and protection: as a search word, found nothing.
  it("finds the card, wherever its own quote marks and colons stand", () => {
    const words = fc.constantFrom(
      ...["Red", "Name", "is", "T", "Order", "Toolbox", "Lim-Dûl", "Æther", "+2", "R&D", "Run!"],
      ...["Urza's", "o'-Wisp", "//", "of", "100,000", "Sculptor,"],
    );
    // Each makes a name one that is written in quotes.
    const joiners = fc.constantFrom("or", "and", "not", "'Em", "(Used)", "-1");
    const marked = fc
      .tuple(words, fc.constantFrom("", ":", '"', '":'))
      .chain(([word, end]) => fc.constantFrom("", '"').map((start) => `${start}${word}${end}`));
    const names = fc.oneof(
      fc.array(fc.oneof(words, marked), { minLength: 1, maxLength: 5 }),
      fc
        .tuple(fc.array(fc.oneof(words, marked), { minLength: 1, maxLength: 4 }), joiners, fc.nat())
        .map(([rest, joiner, at]) => rest.toSpliced(at % (rest.length + 1), 0, joiner)),
    );
    fc.assert(
      fc.property(
        names.map((parts) => parts.join(" ")).filter((name) => folded(name) !== ""),
        (name) => {
          const link = wrote(name);
          // Neither kind of quote mark can hold a name with both, and its plain words read as
          // something else.
          if (link === undefined) {
            expect(name).toMatch(/".*'|'.*"/);
            return;
          }
          expect(markFree(link), link).toBe(true);
          expect(findsByName(link, name), link).toBe(true);
        },
      ),
      {
        ...runs(500),
        examples: [
          ['Henzie "Toolbox" Torre'],
          ["Circle of Protection: Red"],
          ["Name: Red"],
          ["Fact or Fiction"],
          ['Meet and Greet "Sisay"'],
          ["Bounty: Gorra Tash and Silas"],
          [`Ravens 'Neath "Moonlit" Sky`],
        ],
      },
    );
  });
});

type Tree =
  | { kind: "term"; text: string; isNameWord: boolean; negated: boolean }
  | { kind: "group"; join: "and" | "or"; negated: boolean; parts: Tree[] };

describe("the name words a suggestion replaces", () => {
  const term = (text: string, isNameWord: boolean, negated = false): Tree => ({
    kind: "term",
    text,
    isNameWord,
    negated,
  });
  const nameWord = fc
    .constantFrom("lightening", '"lightening bolt"', "o>rmendahl", "pow>er", "ca<rd")
    .chain((text) => fc.nat(3).map((n) => term(text, true, n === 0)));
  const otherTerm = fc
    .constantFrom(
      ...["!boltt", '!"lightening bolt"', "name:boltt", "name:/bolt/"],
      ...["t:instant", "foo:bar", "order:usd"],
    )
    .chain((text) => fc.boolean().map((negated) => term(text, false, negated)));
  const { tree } = fc.letrec<{ tree: Tree; group: Tree }>((tie) => ({
    group: fc.record({
      kind: fc.constant("group" as const),
      join: fc.constantFrom("and", "and", "or"),
      negated: fc.boolean(),
      parts: fc.array(tie("tree"), { minLength: 1, maxLength: 3 }),
    }),
    tree: fc.oneof(
      { maxDepth: 3 },
      { arbitrary: nameWord, weight: 3 },
      { arbitrary: otherTerm, weight: 2 },
      { arbitrary: tie("group"), weight: 3 },
    ),
  }));
  const searches = fc.record({
    join: fc.constantFrom<("and" | "or")[]>("and", "and", "and", "or"),
    parts: fc.array(tree, { minLength: 1, maxLength: 4 }),
  });

  const written = (part: Tree): string => {
    const minus = part.negated ? "-" : "";
    if (part.kind === "term") return `${minus}${part.text}`;
    const inside = part.parts.map(written).join(part.join === "or" ? " or " : " ");
    return `${minus}(${inside})`;
  };
  // Brackets around one part are read as that part, and two minus signs cancel.
  const read = (part: Tree, flipped = false): { part: Tree; negated: boolean } => {
    const negated = flipped !== part.negated;
    if (part.kind === "group" && part.parts.length === 1) return read(part.parts[0]!, negated);
    return { part, negated };
  };

  // #180: `(lightening bolt) -t:creature` offered Lightning Bolt. LOC-169: o>rmendahl is the
  // name word ormendahl.
  it("are those the whole search needs: not in brackets, under or, negated or exact", () => {
    fc.assert(
      fc.property(searches, ({ join, parts }) => {
        const text = parts.map(written).join(join === "or" ? " or " : " ");
        const whole = read({ kind: "group", join, negated: false, parts });
        const top =
          whole.part.kind === "group" && whole.part.join === "and" && !whole.negated
            ? whole.part.parts.map((part) => read(part))
            : [whole];
        const wanted = top.flatMap(({ part, negated }) =>
          part.kind === "term" && part.isNameWord && !negated ? [part.text] : [],
        );
        const got = typedNameWords(readAnyLength(text).root!);
        const typed = got.map(({ span }) => text.slice(span.start, span.end));
        expect(typed.map((word) => word.replace(/^[-(]+|\)+$/g, ""))).toEqual(wanted);
      }),
      {
        ...runs(500),
        examples: [
          [
            {
              join: "and",
              parts: [
                {
                  kind: "group",
                  join: "and",
                  negated: false,
                  parts: [term("lightening", true), term("bolt", true)],
                },
                term("t:creature", false, true),
              ],
            },
          ],
        ],
      },
    );
  });
});
