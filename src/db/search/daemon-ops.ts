import { escapesAsRead, foldAeLigature, marksAsRead, nameLettersAsRead } from "@/db/fold";
import type { ColourValue } from "@/lib/search/colours";
import { postgresPattern } from "@/lib/search/patterns";
import { readValue } from "@/lib/search/read";
import type { Comparison, Part, Term } from "@/lib/search/reader";
import { readNumberValue, type Side, type StatValue } from "@/lib/search/stats";
import { asNameWord, canonicalValue } from "@/lib/search/words";

// The pieces of a search the search daemon runs (decision 159), each the JavaScript twin
// of the SQL the word's module in src/db/search writes. One term becomes one op, its
// leaf; the search's ands and ors become a tree of leaves.

export type Op = Record<string, unknown>;

// The tables the daemon's meta op sends: what a client needs of the snapshot to turn a
// search into ops. Sets and shops are columns, one entry a set or shop.
export interface Meta {
  generation: string;
  timeZone: string;
  sets: {
    code: string[];
    squashed: string[];
    type: (string | null)[];
    released: number[];
    blockCode: (string | null)[];
    parent: (string | null)[];
    current: number[];
  };
  keywords: string[];
  cardTypes: string[];
  shops: { slug: string[]; name: string[]; lat: number[]; lng: number[]; listed: number[] };
  closedKeys: string[];
  printingSetCodes: string[];
  extraSetCodes: string[];
}

export type SetTable = Meta["sets"];

// A leaf's answer for every printing: false, true, or null (SQL's three values).
export const F = 0;
export const T = 1;
export const NUL = 2;

// The words the snapshot holds every value of as one set of printings (closed-sql.ts).
export const CLOSED_WORDS = new Set([
  "is",
  "f",
  "banned",
  "restricted",
  "r",
  "game",
  "frame",
  "stamp",
  "st",
  "layout",
  "new",
  "cheapest",
]);

// A release day the snapshot has none for.
export const NULL_DAY = -2147483648;

const COPY_IS = new Set(["foil", "nonfoil", "etched"]);
const TEXT_WORDS = new Set(["o", "fo", "ft", "t", "a", "kw", "wm", "name"]);

export const constant = (v: number): Op => ({ op: "const", v });

// JSON has no Infinity or NaN; the daemon reads them back from strings.
const jsonNumber = (x: number): number | string => (Number.isFinite(x) ? x : String(x));

export function numberOrStat(value: StatValue): Op {
  return value.kind === "number" ? { n: jsonNumber(Number(value.number)) } : { stat: value.stat };
}

export function numberOp(col: string, cmp: Comparison, value: StatValue): Op {
  return { op: "num", col, cmp, ...numberOrStat(value) };
}

export function sideOp(side: Side, value: StatValue, cmp: Comparison): Op {
  return { op: "side", side, cmp, ...numberOrStat(value) };
}

export function priceOp(col: "price" | "priceFoil", term: Term): Op {
  const value = readValue(readNumberValue(term.value), "number");
  return { op: "price", col, cmp: term.comparison, ...numberOrStat(value) };
}

export function setIn(codes: Iterable<string>): Op {
  return { op: "setIn", codes: [...codes] };
}

// A test's answer for each of the 256 values of a byte of bits.
export function truthTable(test: (bits: number) => boolean): string {
  let out = "";
  for (let v = 0; v < 256; v++) out += test(v) ? "1" : "0";
  return out;
}

// A test of one text as text.ts's textMatches makes it: a pattern, or ILIKE.
export function textMatcher(term: Term): Op {
  const read = foldAeLigature(marksAsRead(term.value));
  const value = term.form === "regex" ? postgresPattern(read) : read;
  const reachesMinusSigns = term.form === "regex" || /[-−]/.test(value);
  const minus = term.word === "o" && reachesMinusSigns;
  if (term.form === "regex") return reMatcher(value, false, minus);
  const typed = escapesAsRead(value);
  if (typed === null) return { k: "false" };
  // ILIKE with the typed text taken literally; the daemon folds case as the "iu" RegExp does.
  return { k: "ilike", s: typed.replace(/\s+/g, " "), minus };
}

// A PostgreSQL pattern (`~`, or `~*` when icase); the daemon finds the text every match holds.
export function reMatcher(src: string, icase: boolean, minus: boolean): Op {
  return { k: "re", src, icase, minus };
}

export const COMPARE: Record<Comparison, (a: number, b: number) => boolean> = {
  ":": (a, b) => a === b,
  "=": (a, b) => a === b,
  "!=": (a, b) => a !== b,
  "<": (a, b) => a < b,
  "<=": (a, b) => a <= b,
  ">": (a, b) => a > b,
  ">=": (a, b) => a >= b,
};

export const MULTICOLOUR_AS_COUNT: Record<Comparison, [Comparison, number]> = {
  ":": [">=", 2],
  "=": [">=", 2],
  ">": [">=", 2],
  ">=": [">=", 2],
  "<": ["<", 2],
  "!=": ["<", 2],
  "<=": [">=", 0],
};

export function compareSets(comparison: Comparison, wanted: number): (bits: number) => boolean {
  const hasAll = (b: number) => (b & wanted) === wanted;
  const hasNoOthers = (b: number) => (b & ~wanted) === 0;
  const same = (b: number) => b === wanted;
  switch (comparison) {
    case ":":
    case "=":
      return same;
    case "!=":
      return (b) => !same(b);
    case ">=":
      return hasAll;
    case ">":
      return (b) => hasAll(b) && !same(b);
    case "<=":
      return hasNoOthers;
    case "<":
      return (b) => hasNoOthers(b) && !same(b);
  }
}

export function colourValueTest(
  comparison: Comparison,
  value: ColourValue,
): (bits: number) => boolean {
  if (value.kind === "colourless") return compareSets(comparison, 0);
  if (value.kind === "colours") return compareSets(comparison, value.bits);
  const count = (b: number) => popcount(b & 31);
  if (value.kind === "count") return (b) => COMPARE[comparison](count(b), value.count);
  const [asCmp, asCount] = MULTICOLOUR_AS_COUNT[comparison];
  return (b) => COMPARE[asCmp](count(b), asCount);
}

export function popcount(v: number): number {
  let c = 0;
  while (v) {
    v &= v - 1;
    c++;
  }
  return c;
}

// set-lookup.ts: the sets b: and g: name with set n.
export function blockRelated(s: SetTable, m: number, n: number): boolean {
  const mb = s.blockCode[m];
  const nb = s.blockCode[n];
  if (mb !== null && nb !== null && mb === nb) return true;
  return (
    nb === null && (s.code[m] === s.code[n] || (s.parent[n] !== null && s.code[m] === s.parent[n]))
  );
}

export function groupRelated(s: SetTable, m: number, n: number): boolean {
  const named = [s.code[n], s.parent[n]].filter((x) => x !== null);
  return named.includes(s.code[m]!) || (s.parent[m] !== null && named.includes(s.parent[m]!));
}

// The copy word a term is, if any: one a shop's stock line answers (copies.ts).
export function copyWordOf(term: Term): string | undefined {
  if (term.word === "is") {
    const v = canonicalValue("is", term.value);
    return v !== undefined && COPY_IS.has(v) ? "is" : undefined;
  }
  return ["usd", "shopprice", "lang", "shop"].includes(term.word) ? term.word : undefined;
}

export function collectorNumberCompared(term: Term): boolean {
  return term.form === "plain" && readNumberValue(term.value).ok;
}

export function otherPlaceNamed(term: Term): boolean {
  if (canonicalValue("game", term.value) !== undefined) return true;
  if (canonicalValue("st", term.value) !== undefined) return true;
  const rarity = canonicalValue("r", term.value);
  return rarity !== undefined && rarity === term.value.toLowerCase();
}

// A rough cost of working a part out: precomputed sets first, scans of numbers next, text
// last. Only the order of an "and" or "or" depends on it, never its answer.
export function costOf(part: Part): number {
  if (part.type === "group") return 5 + Math.max(...part.parts.map(costOf));
  const term = asNameWord(part) ?? part;
  if (CLOSED_WORDS.has(term.word)) return 0;
  if (term.form === "regex") return 4;
  if (term.word === "t" || term.word === "name") return 2;
  if (TEXT_WORDS.has(term.word)) return 3;
  return 1;
}

// One key for terms that read alike, so a search holding a term twice sends one leaf.
export function termKey(t: Term): string {
  return [t.word, t.comparison, t.form, t.exact ? 1 : 0, t.typed, t.value].join("\u0000");
}

// fold.ts's SQL folds, in JavaScript: unaccentedLower, foldLettersAndDigits, foldName and
// nameAsSpaced.
export function unaccentedLower(text: string): string {
  return text
    .replace(/[Ææ]/g, "ae")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export function foldLettersAndDigits(text: string): string {
  return unaccentedLower(text).replace(/[^a-z0-9]/g, "");
}

export function foldName(text: string): string {
  return foldLettersAndDigits(nameLettersAsRead(text));
}

export function nameAsSpaced(text: string): string {
  const words = unaccentedLower(nameLettersAsRead(text)).replace(/['‘’]/g, "");
  return words.replace(/[^a-z0-9]+/g, " ").replace(/^ +| +$/g, "");
}

export function hasTrigram(matched: string): boolean {
  return matched.replace(/[^a-z0-9]/g, "").length >= 3;
}

// tags.ts's squashed, in JavaScript.
export function squashTag(value: string): string {
  return value
    .normalize("NFD")
    .toLowerCase()
    .replace(/[^\p{Alphabetic}\p{Nd}]/gu, "");
}

// Days since 1970-01-01 of a YYYY-MM-DD date, proleptic Gregorian.
export function dayOfIso(iso: string): number {
  const [year = 0, month = 1, day = 1] = iso.split("-").map(Number);
  const y = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

// pg_trgm's similarity, as PostgreSQL computes it (contrib/pg_trgm/trgm_op.c): a text's
// words are its runs of letters and digits, each padded with two spaces before and one
// after and cut into every run of three characters. Scores are float4, as there.
function trigramSet(text: string): Set<string> {
  const out = new Set<string>();
  for (const [word] of text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
    const characters = [" ", " ", ...word, " "];
    for (let i = 0; i + 3 <= characters.length; i++) out.add(characters.slice(i, i + 3).join(""));
  }
  return out;
}

export function similarity(a: string, b: string): number {
  const [x, y] = [trigramSet(a), trigramSet(b)];
  if (x.size === 0 || y.size === 0) return 0;
  let shared = 0;
  for (const t of x) if (y.has(t)) shared++;
  return Math.fround(shared / (x.size + y.size - shared));
}
