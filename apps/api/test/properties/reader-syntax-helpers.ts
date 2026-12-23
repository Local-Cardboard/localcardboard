import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import fc from "fast-check";
import { expect } from "vitest";
import type { TimedRead } from "@/db/query";
import { prepareSqlSearch } from "@/db/search/engine";
import {
  readSearch,
  type Comparison,
  type Part,
  type SearchReading,
  type Term,
} from "@/lib/search/reader";

// What the reader-syntax property tests share. The search words are written out here, not
// read from the words table, so a mistake in that table fails a test.

export const COMPARISONS = [":", "=", "!=", "<", "<=", ">", ">="] as const;
export const EQUALITIES = [":", "="] as const;
export const INEQUALITIES = ["!=", "<", "<=", ">", ">="] as const;

export const isEquality = (comparison: Comparison) => comparison === ":" || comparison === "=";

// Each number word with its other spellings.
export const NUMBER_WORDS = {
  mv: ["manavalue", "cmc"],
  pow: ["power"],
  tou: ["toughness"],
  pt: ["powtou"],
  loy: ["loyalty"],
  cn: ["number", "collector", "collectornumber"],
  year: [],
  edhrec: ["edhrecrank"],
  artists: [],
  prints: [],
  sets: [],
  paperprints: [],
  papersets: [],
  illustrations: [],
  usd: [],
  usdfoil: ["foilusd"],
  shopprice: [],
  eur: [],
  tix: [],
} as const;

// Each spelling of a stat or the mana value, which number words can be compared with, and the
// word it stands for.
export const SIDE_OF: Record<string, string> = {
  pow: "pow",
  power: "pow",
  tou: "tou",
  toughness: "tou",
  pt: "pt",
  powtou: "pt",
  loy: "loy",
  loyalty: "loy",
  mv: "mv",
  manavalue: "mv",
  cmc: "mv",
};

// Words that aren't number words and still take every comparison.
export const WORDS_TAKING_ANY_COMPARISON = [
  ...["c", "color", "colors", "colour", "colours", "id", "identity", "ci", "commander"],
  ...["m", "mana", "devotion", "produces", "r", "rarity", "date"],
];

// Words that take : and = alone, so any other comparison makes a name word. `shop` takes
// the same two, but stays an unknown term with another.
export const WORDS_TAKING_EQUALITY = [
  ...["name", "t", "type", "o", "oracle", "fo", "fulloracle", "kw", "keyword"],
  ...["ft", "flavor", "flavour", "flavortext", "flavourtext"],
  ...["s", "e", "set", "edition", "st", "settype", "oracleid", "b", "block", "g", "group"],
  ...["f", "format", "legal", "banned", "restricted", "game", "a", "artist", "wm", "watermark"],
  ...["border", "frame", "stamp", "new", "in", "layout", "is", "has", "not"],
  ...["art", "atag", "arttag", "function", "otag", "oracletag", "lang", "language"],
  ...["cube", "lore", "cheapest"],
];

// Display options take a colon alone.
export const DISPLAY_OPTION_WORDS = [
  ...["order", "sort", "direction", "dir", "prefer", "unique", "include", "display"],
];

export const NUMBER_WORD_SPELLINGS = Object.entries(NUMBER_WORDS).flatMap(([word, spellings]) => [
  word,
  ...spellings,
]);

export const ALL_WORDS = [
  ...NUMBER_WORD_SPELLINGS,
  ...WORDS_TAKING_ANY_COMPARISON,
  ...WORDS_TAKING_EQUALITY,
  ...DISPLAY_OPTION_WORDS,
  "shop",
];

export function read(text: string): SearchReading {
  const reading = readSearch(text);
  if (!reading.ok) throw new Error(`${JSON.stringify(text)}: ${reading.message}`);
  return reading;
}

export function only(text: string): Term {
  const { root, terms } = read(text);
  if (root?.type !== "term" || terms.length !== 1) {
    throw new Error(`${JSON.stringify(text)} didn't read into one term`);
  }
  return root;
}

type Meaning =
  | Omit<Term, "span">
  | { join: string; negated: boolean; parts: Meaning[] }
  | "the first term";

// What a reading says, apart from where in the text it says it, and apart from its first
// term when `first` is "any".
export function meaning(text: string, first: "as read" | "any" = "as read") {
  const { root, terms, skipped, unclosed } = read(text);
  const meaningOf = (part: Part): Meaning => {
    if (part.type === "group") {
      return { join: part.join, negated: part.negated, parts: part.parts.map(meaningOf) };
    }
    if (first === "any" && part === terms[0]) return "the first term";
    const { span: _, ...term } = part;
    return term;
  };
  return {
    root: root && meaningOf(root),
    skipped: skipped.map(({ text: piece, reason }) => ({ piece, reason })),
    unclosed,
  };
}

// The reading of a text with one more character put in at `at`.
function withRoomAt(reading: SearchReading, at: number) {
  const { root, terms, skipped, brackets, unclosed } = reading;
  const shifted: unknown = JSON.parse(
    JSON.stringify({ root, terms, skipped, brackets, unclosed }),
    (_, value) =>
      typeof value?.start === "number" && typeof value.end === "number"
        ? {
            start: value.start >= at ? value.start + 1 : value.start,
            end: value.end > at ? value.end + 1 : value.end,
          }
        : value,
  );
  return shifted;
}

// Whether the text reads the same with a space put in at `at`.
export function expectSameWithSpaceAt(text: string, at: number) {
  const spaced = read(`${text.slice(0, at)} ${text.slice(at)}`);
  expect(withRoomAt(read(text), at), text).toEqual(withRoomAt(spaced, Infinity));
}

const dialect = new PgDialect();
const render = (condition: SQL) => {
  const { sql, params } = dialect.sqlToQuery(condition);
  return { sql, params };
};

// Answers each check a search makes of the database (does a kw: keyword exist?) with yes.
const everythingIsKnown = (async () => true) as unknown as TimedRead;

// What the search asks Postgres for, or its refusal. Two texts that ask for the same find
// the same printings, whatever the printings are.
export async function asked(text: string, database: TimedRead = everythingIsKnown) {
  const prepared = await prepareSqlSearch(database, text, { hiddenTags: [] });
  if (!prepared.ok) return { refusal: prepared.refusal, message: prepared.message };
  const { printing, pair, extras, result, preference, displayOptions } = prepared;
  const { order, direction, unstockedShown } = displayOptions;
  return {
    printing: render(printing),
    pair: pair && render(pair),
    extras: render(extras),
    result: render(result),
    preference,
    order,
    direction,
    unstockedShown,
  };
}

// The text in random capitals, one choice per letter.
export const inAnyCapitals = (text: string) =>
  fc
    .array(fc.boolean(), { minLength: text.length, maxLength: text.length })
    .map((upper) =>
      [...text].map((letter, i) => (upper[i] ? letter.toUpperCase() : letter)).join(""),
    );

export const spelled = (words: readonly string[]) =>
  fc.constantFrom(...words).chain((word) => fc.oneof(fc.constant(word), inAnyCapitals(word)));
