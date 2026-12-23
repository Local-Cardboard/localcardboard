import { PgDialect } from "drizzle-orm/pg-core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { marksAsRead, nameWordAsMatched } from "@/db/fold";
import { textMatcher } from "@/db/search/daemon-ops";
import { termCondition } from "@/db/search/engine";
import { exactNameInput } from "@/db/search/exact-name-check";
import { termPattern } from "@/db/search/sql-helpers";
import { readAnyLength, type Term } from "@/lib/search/reader";
import { runs } from "./runs";

// How the marks of a typed name word or text value are read against a card's, with no
// database: reader-words-results.test.ts shows both engines agree. The marks are written
// out here, as measured on Scryfall (#615, #616, #617), never read from fold.ts.

// What a name word drops: spaces, every ASCII mark but # + = ^ and ~, and these others.
const DROPPED = [
  ..."!\"$%&'()*,-./:;<>?@[\\]_`{|}",
  ..."…«»¿¡®꞉、–—‘’“”\u2011\u0085\u200b \t\u00a0",
];
// Some of what it keeps, so a name must hold it too.
const KEPT = [..."#+=^~·★†•©™°½∞−×§´¨"];
const CURLY = ["‘", "’", "“", "”"];

const LETTERS = [..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"];
// Letters with accents, and letters Scryfall reads as others, each as a name word reads it.
const READ_AS = new Map([
  ...[...LETTERS].map((letter): [string, string] => [letter, letter.toLowerCase()]),
  ...[...KEPT].map((mark): [string, string] => [mark, mark]),
  ...[...DROPPED].map((mark): [string, string] => [mark, ""]),
  ...(["é e", "û u", "Ö o", "e\u0301 e", "ø o", "Æ ae", "ß ss", "ł l"].map((pair) =>
    pair.split(" "),
  ) as [string, string][]),
]);

const matched = (typed: string) => nameWordAsMatched(marksAsRead(typed));
// Two colons together aren't dropped: no name holds them (#651).
const hasPairedColons = (pieces: readonly string[]) => /::/.test(pieces.join(""));

const pieces = (letters: readonly string[], marks: readonly string[], maxLength = 10) =>
  fc.array(
    fc.oneof(
      { arbitrary: fc.constantFrom(...letters), weight: 3 },
      { arbitrary: fc.constantFrom(...marks), weight: 2 },
    ),
    { maxLength },
  );

describe("the marks in a name word", () => {
  it("are dropped where Scryfall drops them and kept where it keeps them (#615, #616, #617)", () => {
    const typed = pieces([...READ_AS.keys()], [...DROPPED, ...KEPT, "\u2011", "-", "–"]);
    fc.assert(
      fc.property(typed, (word) => {
        fc.pre(!hasPairedColons(word));
        const left = word.map((piece) => READ_AS.get(piece)).join("");
        expect(matched(word.join(""))).toBe(left);
        expect(exactNameInput(word.join("")).matched).toBe(left);
      }),
      {
        ...runs(500),
        examples: [
          [["f", "i", "r", "e", "、", "i", "c", "e"]],
          [["d", "r", "a", "g", "·", "o", "n"]],
          [["\u2011", "\u2011", "b", "l", "e", "x"]],
          [["b", "l", "\u2011", "-", "e", "x"]],
          [["U", "r", "z", "a", "’", "s"]],
          [["+"]],
        ],
      },
    );
  });

  it("each vanish wherever they stand, alone too, so a word of them matches every name (#558, #598, #617)", () => {
    for (const mark of DROPPED) {
      expect(matched(mark), mark).toBe("");
      for (const typed of [`${mark}bolt`, `bo${mark}lt`, `bolt${mark}`]) {
        expect(matched(typed), typed).toBe("bolt");
      }
    }
  });

  it("each stay when Scryfall keeps them, so no word of them matches every name (#615)", () => {
    for (const mark of KEPT) {
      expect(matched(mark), mark).toBe(mark);
      expect(matched(`dra${mark}gon`), mark).toBe(`dra${mark}gon`);
    }
  });

  it("read each run of hyphens and dashes as nothing (#616)", () => {
    const dashes = fc.string({ unit: fc.constantFrom("-", "–", "—", "\u2011"), maxLength: 5 });
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.constantFrom("b", "ol", "T", "2"), dashes)), (parts) => {
        expect(matched(parts.map((part) => part.join("")).join(""))).toBe(
          parts.map(([letters]) => letters.toLowerCase()).join(""),
        );
      }),
      { ...runs(200), examples: [[[["b", "\u2011\u2011"]]], [[["b", "\u2011-\u2011"]]]] },
    );
  });
});

describe("the marks in a text value", () => {
  const dialect = new PgDialect();
  // The SQL a term runs, with its parameters.
  const condition = (term: Term) => {
    const { sql, params } = dialect.sqlToQuery(
      termCondition(term, "printing", { hiddenTags: [], area: undefined }),
    );
    return { sql, params };
  };

  function only(text: string): Term {
    const { root, skipped } = readAnyLength(text);
    if (root?.type !== "term" || skipped.length > 0) throw new Error(`${text} isn't one term`);
    return root;
  }

  // The other ways to type each mark a card's text holds.
  const TYPED: Record<string, readonly string[]> = {
    "'": ["'", "‘", "’"],
    '"': ['"', "“", "”"],
    "—": ["—", "–", "--"],
  };
  const written = fc.array(
    fc.oneof(
      { arbitrary: fc.constantFrom("'", '"', "—"), weight: 3 },
      {
        arbitrary: fc.constantFrom(
          ...["urza", "s", "don", "t", "creature", "elf", " ", "eminence", "2", ",", ".", "~"],
        ),
        weight: 4,
      },
    ),
    { minLength: 1, maxLength: 8 },
  );
  const respelled = written.chain((parts) =>
    fc.tuple(
      fc.constant(parts.join("")),
      fc
        .tuple(...parts.map((part) => fc.constantFrom(...(TYPED[part] ?? [part]))))
        .map((typed) => typed.join("")),
    ),
  );
  const FORMS = {
    quoted: (word: string, value: string) => `${word}:"${value}"`,
    "in single quotes": (word: string, value: string) => `${word}:'${value}'`,
    pattern: (word: string, value: string) => `${word}:/${value}/`,
  };
  const DOUBLE = /["“”]/;
  const SINGLE = /['‘’]/;

  it("search for the straight quote mark and the em dash, however they were typed (#558, #572, #598, #609)", () => {
    let changed = 0;
    let runsMade = 0;
    fc.assert(
      fc.property(
        fc.constantFrom("o", "fo", "ft", "t", "name"),
        fc.constantFrom(...(Object.keys(FORMS) as (keyof typeof FORMS)[])),
        respelled,
        (word, form, [value, typed]) => {
          // A value can't hold the quote marks round it.
          fc.pre(value.trim() !== "" && !(form === "quoted" && DOUBLE.test(value)));
          fc.pre(!(form === "in single quotes" && SINGLE.test(value)));
          runsMade += 1;
          if (typed !== value) changed += 1;
          const plain = only(FORMS[form](word, value));
          const other = only(FORMS[form](word, typed));
          expect(condition(other)).toEqual(condition(plain));
          expect(textMatcher(other)).toEqual(textMatcher(plain));
          if (form === "pattern") {
            expect(termPattern(other)).toBe(termPattern(plain));
            expect(termPattern(other)).not.toMatch(/[‘’“”–]|--/);
          }
        },
      ),
      {
        ...runs(300),
        examples: [
          ["o", "quoted", ["can't be blocked", "can’t be blocked"]],
          ["ft", "quoted", ["don't", "don‘t"]],
          ["t", "quoted", ["urza's", "urza’s"]],
          ["t", "quoted", ["creature — elf", "creature – elf"]],
          ["o", "quoted", ["eminence — whenever", "eminence -- whenever"]],
          ["name", "pattern", ["lim-dûl's", "lim-dûl’s"]],
        ],
      },
    );
    expect(changed / runsMade).toBeGreaterThan(0.3);
  });

  it("pair typed hyphens from the left, each pair an em dash, and never one with a non-breaking hyphen (#609, LOC-27)", () => {
    const run = fc.integer({ min: 1, max: 7 });
    const text = fc.constantFrom("a", " ", "[", "]", "x y", "\u2011", "–", "—");
    fc.assert(
      fc.property(fc.array(fc.tuple(text, run), { maxLength: 4 }), run, (parts, last) => {
        const typed = parts.map(([piece, hyphens]) => piece + "-".repeat(hyphens));
        const paired = (hyphens: number) => "—".repeat(hyphens / 2) + "-".repeat(hyphens % 2);
        const readAs = parts.map(([piece, hyphens]) => {
          const mark = piece === "\u2011" ? "-" : piece === "–" ? "—" : piece;
          return mark + paired(hyphens);
        });
        expect(marksAsRead("-".repeat(last) + typed.join(""))).toBe(paired(last) + readAs.join(""));
      }),
      {
        ...runs(200),
        examples: [
          [[], 2],
          [[["x", 3]], 1],
        ],
      },
    );
  });

  it("never reach a card's text curly", () => {
    fc.assert(
      fc.property(pieces(["a", " "], [...CURLY, "'", '"']), (typed) => {
        const straight = typed.map((piece) =>
          "‘’".includes(piece) ? "'" : "“”".includes(piece) ? '"' : piece,
        );
        expect(marksAsRead(typed.join(""))).toBe(straight.join(""));
      }),
      runs(100),
    );
  });
});
