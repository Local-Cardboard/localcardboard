import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { colourValueTest } from "@/db/search/daemon-ops";
import { colourComparison } from "@/db/search/sql-helpers";
import { readColours, withoutMarks } from "@/lib/search/colours";
import { readValue } from "@/lib/search/read";
import type { Comparison } from "@/lib/search/reader";
import { asked, COMPARISONS, only } from "./reader-syntax-helpers";
import { inAnyCapitals, runs } from "./runs";

const COLOUR_WORDS = {
  c: ["c", "color", "colors", "colour", "colours"],
  id: ["id", "identity", "ci", "commander"],
  produces: ["produces"],
} as const;
type ColourWord = keyof typeof COLOUR_WORDS;
const TYPED_COLOUR_WORDS = Object.entries(COLOUR_WORDS).flatMap(([word, spellings]) =>
  spellings.map((typed) => ({ word: word as ColourWord, typed })),
);

// Scryfall's names, each with its letters.
const NAMED: Record<string, string> = {
  ...{ white: "w", blue: "u", black: "b", red: "r", green: "g" },
  ...{ azorius: "wu", dimir: "ub", rakdos: "br", gruul: "rg", selesnya: "gw" },
  ...{ orzhov: "wb", izzet: "ur", golgari: "bg", boros: "rw", simic: "gu" },
  ...{ silverquill: "wb", prismari: "ur", witherbloom: "bg", lorehold: "rw", quandrix: "gu" },
  ...{ bant: "gwu", esper: "wub", grixis: "ubr", jund: "brg", naya: "rgw" },
  ...{ abzan: "wbg", jeskai: "urw", sultai: "bgu", mardu: "rwb", temur: "gur" },
  ...{ chaos: "ubrg", aggression: "brgw", altruism: "rgwu", growth: "gwub", artifice: "wubr" },
};
const MULTICOLOUR = [
  ...["m", "multi", "multicolor", "multicolour", "multicolored", "multicoloured"],
];
const COLOURLESS = ["c", "colorless", "colourless"];

// What Scryfall drops from a colour word's value: 25 marks and every space.
const DROPPED_MARKS = [...`!"$%&'*,-./:;<>?@[\\]_\`{|}`];
const DROPPED_SPACES = [
  ...["\t", "\n", "\v", "\f", "\r", " ", "\u00a0", "\u1680", "\u2009", "\u2028", "\u202f"],
  ...["\u205f", "\u3000", "\ufeff", "\u200b"],
];
const KEPT_MARKS = [..."#+=^~"];
const DROPPED = new Set([...DROPPED_MARKS, ...DROPPED_SPACES, "\u2011"]);

type Expected = { same: string } | { reason: string };

// How Scryfall reads a colour word's value: as the simplest value that asks for the same, or
// why it ignores it.
function expectedOf(word: ColourWord, typed: string): Expected {
  const value = [...typed].filter((character) => !DROPPED.has(character)).join("");
  const lower = value.toLowerCase();
  if (Object.hasOwn(NAMED, lower)) return { same: NAMED[lower]! };
  if (MULTICOLOUR.includes(lower)) return { same: "m" };
  if (word !== "produces" && COLOURLESS.includes(lower)) return { same: "c" };
  const counts = word === "produces" ? "0123456" : "012345";
  if (value.length === 1 && counts.includes(value)) return { same: value };
  const unknown = [...value.toUpperCase()].filter((letter) => !"WUBRGC".includes(letter));
  if (unknown.length > 0) {
    const [lowest] = unknown.sort((a, b) => a.codePointAt(0)! - b.codePointAt(0)!);
    const kind = word === "produces" ? "mana colour" : "colour";
    return { reason: `${word}: unknown ${kind} "${lowest!.toLowerCase()}"` };
  }
  if (word !== "produces" && lower.includes("c")) {
    return { reason: `${word}: a card can't be both coloured and colourless` };
  }
  return { same: lower || "." };
}

async function expectRead(
  { word, typed }: (typeof TYPED_COLOUR_WORDS)[number],
  comparison: Comparison,
  value: string,
  quotes: readonly [string, string] = ["", ""],
) {
  const text = `${typed}${comparison}${quotes.join(value)}`;
  const term = only(text);
  expect(term.value.replaceAll("\u2011", "-"), text).toBe(value.replaceAll("\u2011", "-"));
  const expected = expectedOf(word, value);
  if ("reason" in expected) {
    expect(term.treatment, text).toEqual({ kind: "unknown", reason: expected.reason });
    return;
  }
  expect(term.treatment, text).toEqual({ kind: "searched" });
  expect(await asked(text), text).toEqual(await asked(`${word}${comparison}${expected.same}`));
}

const typedWord = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(...TYPED_COLOUR_WORDS) },
  { weight: 1, arbitrary: fc.constant({ word: "produces", typed: "produces" } as const) },
);
const comparison = fc.constantFrom(...COMPARISONS);

describe("a colour word's value", () => {
  it("takes every name of a colour, a colour group, multicolour and colourless (#559)", async () => {
    const nearMisses = ["multicolors", "multicolou", "colorles", "whit", "azoriu", "cm", "mc"];
    const values = [...Object.keys(NAMED), ...MULTICOLOUR, ...COLOURLESS, ...nearMisses];
    for (const word of TYPED_COLOUR_WORDS) {
      for (const op of COMPARISONS) {
        for (const value of values) {
          await expectRead(word, op, value);
          await expectRead(word, op, value[0]!.toUpperCase() + value.slice(1));
        }
      }
    }
    expect(expectedOf("produces", "colourless")).toEqual({
      reason: 'produces: unknown mana colour "e"',
    });
  }, 60_000);

  it("is a number of colours only as one digit, and else names its lowest unknown character", async () => {
    const digits = fc.oneof(
      fc.constantFrom("0", "5", "6", "7", "9", "00", "05", "06", "10", "55", "66"),
      fc.integer({ min: 100, max: 400 }).map((length) => "9".repeat(length)),
      fc.string({ unit: fc.constantFrom(..."0123456789"), minLength: 1, maxLength: 40 }),
    );
    // ß is SS in capitals, and the last two are past ASCII and past 16 bits.
    const mixed = fc.string({
      unit: fc.constantFrom(..."wubrgcWUBRGCmxaz0529#+^~éß\uff41🔥"),
      minLength: 1,
      maxLength: 8,
    });
    await fc.assert(
      fc.asyncProperty(typedWord, comparison, fc.oneof(digits, mixed), (word, op, value) =>
        expectRead(word, op, value),
      ),
      {
        ...runs(300),
        examples: [
          [{ word: "c", typed: "c" }, "=", "6"],
          [{ word: "c", typed: "c" }, "=", "05"],
          [{ word: "c", typed: "c" }, "=", "9".repeat(400)],
          [{ word: "produces", typed: "produces" }, "=", "7"],
          [{ word: "c", typed: "c" }, "=", "52"],
          [{ word: "c", typed: "c" }, ":", "xwa"],
          [{ word: "c", typed: "c" }, ":", "ß^"],
        ],
      },
    );
  });

  it("is read as if the marks and spaces Scryfall drops weren't there, and no others", async () => {
    const valid = fc.oneof(
      fc.string({ unit: fc.constantFrom(..."wubrg"), minLength: 1, maxLength: 4 }),
      fc.constantFrom(...Object.keys(NAMED), ...MULTICOLOUR, ...COLOURLESS).chain(inAnyCapitals),
      fc.constantFrom(..."0123456"),
      fc.constant(""),
    );
    const inserted = fc.oneof(
      { weight: 8, arbitrary: fc.constantFrom(...DROPPED_MARKS, "\u2011") },
      { weight: 8, arbitrary: fc.constantFrom(...DROPPED_SPACES, "\u200b", "\u200b") },
      { weight: 1, arbitrary: fc.constantFrom(...KEPT_MARKS, "\u0085", "(") },
    );
    const marked = fc
      .tuple(valid, fc.array(fc.tuple(inserted, fc.nat(12)), { minLength: 1, maxLength: 5 }))
      .map(([value, marks]) =>
        marks.reduce((text, [mark, at]) => text.slice(0, at) + mark + text.slice(at), value),
      );
    const quotes = fc.constantFrom(["", ""], ['"', '"'], ["'", "'"], ["“", "”"] as const);
    await fc.assert(
      fc.asyncProperty(typedWord, comparison, marked, quotes, async (word, op, value, [p, q]) => {
        // A plain value ends at a space or bracket, starts with no quote mark, and none that
        // joins the comparison. A quoted one ends at a mark of its kind.
        if (p === "") fc.pre(!/[\s\u200b()]/.test(value) && !/^[:="']/.test(value));
        else fc.pre(!value.includes(p === "'" ? "'" : '"'));
        await expectRead(word, op, value, [p, q]);
      }),
      {
        ...runs(400),
        examples: [
          [{ word: "c", typed: "c" }, ":", "rak.dos", ["", ""]],
          [{ word: "c", typed: "c" }, "=", "-1", ["", ""]],
          [{ word: "c", typed: "c" }, ":", 'b"r', ["", ""]],
          [{ word: "c", typed: "c" }, ":", "b r", ['"', '"']],
          [{ word: "c", typed: "c" }, ":", "b\u200br", ['"', '"']],
          [{ word: "produces", typed: "produces" }, ":", "w\u200bu", ["'", "'"]],
          [{ word: "c", typed: "c" }, ":", "r\u2011--g", ["", ""]],
          // Not a pattern (#580).
          [{ word: "id", typed: "id" }, ":", "/b/", ["", ""]],
        ],
      },
    );
  });

  it("finds a card of any colours with c: when it is marks alone", () => {
    const marks = fc.array(fc.constantFrom(...DROPPED), { minLength: 1, maxLength: 4 });
    fc.assert(
      fc.property(marks, (typed) => {
        const inner = typed.filter((mark) => mark !== '"').join("") || " ";
        const term = only(`c:"${inner}"`);
        expect(term.treatment).toEqual({ kind: "searched" });
        const value = readValue(readColours(withoutMarks(term.value)), "colour");
        const finds = colourValueTest(colourComparison(term, value), value);
        for (let colours = 0; colours < 32; colours += 1) expect(finds(colours)).toBe(true);
      }),
      runs(100),
    );
  });
});
