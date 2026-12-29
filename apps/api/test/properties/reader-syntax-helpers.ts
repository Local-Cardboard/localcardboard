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
import { inAnyCapitals } from "./runs";

// What the reader-syntax and reader-words property tests share. The search words are written
// out here, never read from words.ts: a law that takes its list from the table still holds when
// the table loses an entry.

export const COMPARISONS = [":", "=", "!=", "<", "<=", ">", ">="] as const;
export const EQUALITIES = [":", "="] as const;
export const INEQUALITIES = ["!=", "<", "<=", ">", ">="] as const;

export const isEquality = (comparison: Comparison) => comparison === ":" || comparison === "=";

export const list = (text: string) => text.trim().split(/\s+/);

// Every search word, by the name the site gives it, with the other names Scryfall takes.
export const NAMES: Record<string, string[]> = {
  name: ["name"],
  c: list("c color colors colour colours"),
  id: list("id identity ci commander"),
  m: list("m mana"),
  mv: list("mv manavalue cmc"),
  devotion: ["devotion"],
  produces: ["produces"],
  pow: list("pow power"),
  tou: list("tou toughness"),
  pt: list("pt powtou"),
  loy: list("loy loyalty"),
  t: list("t type"),
  o: list("o oracle"),
  fo: list("fo fulloracle"),
  kw: list("kw keyword"),
  ft: list("ft flavor flavour flavortext flavourtext"),
  s: list("s e set edition"),
  cn: list("cn number collector collectornumber"),
  st: list("st settype"),
  oracleid: ["oracleid"],
  b: list("b block"),
  g: list("g group"),
  r: list("r rarity"),
  edhrec: list("edhrec edhrecrank"),
  f: list("f format legal"),
  banned: ["banned"],
  restricted: ["restricted"],
  game: ["game"],
  year: ["year"],
  date: ["date"],
  a: list("a artist"),
  artists: ["artists"],
  wm: list("wm watermark"),
  border: ["border"],
  frame: ["frame"],
  stamp: ["stamp"],
  prints: ["prints"],
  sets: ["sets"],
  paperprints: ["paperprints"],
  papersets: ["papersets"],
  illustrations: ["illustrations"],
  new: ["new"],
  in: ["in"],
  layout: ["layout"],
  is: list("is has not"),
  art: list("art atag arttag"),
  function: list("function otag oracletag"),
  lang: list("lang language"),
  usd: ["usd"],
  usdfoil: list("usdfoil foilusd"),
  shopprice: ["shopprice"],
  shop: ["shop"],
  cube: ["cube"],
  lore: ["lore"],
  eur: ["eur"],
  tix: ["tix"],
  order: list("order sort"),
  direction: list("direction dir"),
  prefer: ["prefer"],
  unique: ["unique"],
  cheapest: ["cheapest"],
  include: ["include"],
  display: ["display"],
};
export const WORDS = Object.keys(NAMES);
export const EVERY_NAME = WORDS.flatMap((word) => NAMES[word]!.map((typed) => ({ typed, word })));
export const namesOf = (words: readonly string[]) =>
  EVERY_NAME.filter(({ word }) => words.includes(word));
export const namesButOf = (words: readonly string[]) =>
  EVERY_NAME.filter(({ word }) => !words.includes(word));

export const OPTIONS = list("order direction prefer unique include display");
export const COLOUR_WORDS = list("c id produces");
export const STATS = list("mv pow tou pt loy");
export const NO_DATA_NUMBERS = list("eur tix");
export const NUMBER_WORDS = [
  ...STATS,
  ...list("cn edhrec year artists prints sets paperprints papersets illustrations"),
  ...list("usd usdfoil shopprice"),
  ...NO_DATA_NUMBERS,
];
// The words that take only `:` and `=`. The display options take only `:`.
export const EQUALS_ONLY = list(
  `name t o fo kw ft s st oracleid b g f banned restricted game a wm border frame stamp new
   in layout is art function lang shop cube lore cheapest`,
);
// The words whose names Scryfall reads without each `_` and lone `-` typed in them.
export const DROPS_MARKS = list(
  `name t o fo kw ft s st oracleid b g f banned restricted game a wm border frame stamp new
   in layout art function lang cube lore cheapest`,
);

const spellingsOf = (words: readonly string[]) => namesOf(words).map(({ typed }) => typed);

export const NUMBER_WORD_SPELLINGS = spellingsOf(NUMBER_WORDS);

// Each spelling of a stat or the mana value, which number words can be compared with, and the
// word it stands for.
export const SIDE_OF: Record<string, string> = Object.fromEntries(
  namesOf(STATS).map(({ typed, word }) => [typed, word]),
);

// Words that aren't number words and still take every comparison.
export const WORDS_TAKING_ANY_COMPARISON = spellingsOf(list("c id m devotion produces r date"));

// Words that take : and = alone, so any other comparison makes a name word. `shop` takes
// the same two, but stays an unknown term with another.
export const WORDS_TAKING_EQUALITY = spellingsOf(EQUALS_ONLY.filter((word) => word !== "shop"));

// Display options take a colon alone.
export const DISPLAY_OPTION_WORDS = spellingsOf(OPTIONS);

export const ALL_WORDS = spellingsOf(WORDS);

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
export const render = (condition: SQL) => {
  const { sql, params } = dialect.sqlToQuery(condition);
  return { sql, params };
};

// Answers each check a search makes of the database (does a kw: keyword exist?) with yes.
const everythingIsKnown = (async () => true) as unknown as TimedRead;

// What the search asks Postgres for, or its refusal. Two texts that ask for the same find
// the same printings, whatever the printings are.
export async function asked(text: string) {
  const prepared = await prepareSqlSearch(everythingIsKnown, text, { hiddenTags: [] });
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

export const spelled = (words: readonly string[]) =>
  fc.constantFrom(...words).chain((word) => fc.oneof(fc.constant(word), inAnyCapitals(word)));
