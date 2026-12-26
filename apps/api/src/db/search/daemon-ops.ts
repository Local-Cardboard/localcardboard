import {
  escapesAsRead,
  foldAeLigature,
  lettersLowered,
  marksAsRead,
  nameLettersAsRead,
  nameWordAsMatched,
  straightQuoteMarks,
} from "@/db/fold";
import type { ColourValue } from "@/lib/search/colours";
import { readValue } from "@/lib/search/read";
import { SPACE, type Comparison, type Part, type Term } from "@/lib/search/reader";
import { readNumberValue, type Side, type StatValue } from "@/lib/search/stats";
import { asNameWord, canonicalValue, setsNamed, valueAsRead } from "@/lib/search/words";
import type { Tables } from "./daemon-client";
import { extrasCheck } from "./extras";
import { setNicknameOf, squashed as squashedSetValue } from "./set-nicknames";
import { MULTICOLOUR_AS_COUNT, textValue } from "./sql-helpers";

export type Op = Record<string, unknown>;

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
  shops: {
    slug: string[];
    name: string[];
    lat: number[];
    lng: number[];
    listed: number[];
    arrived: boolean[];
  };
  closedKeys: string[];
  printingSetCodes: string[];
  extraSetCodes: string[];
}

export type SetTable = Meta["sets"];

export const F = 0;
export const T = 1;
export const NUL = 2;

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

// The key of a closed term's condition in the snapshot (closed-sql.ts).
export function closedKey(word: string, comparison: string, canonical: string | undefined) {
  return `${word}|${comparison === "=" ? ":" : comparison}|${canonical}`;
}

export const NULL_DAY = -2147483648;

export const COPY_IS = new Set(["foil", "nonfoil", "etched"]);
export const COPY_WORDS = new Set(["usd", "shopprice", "lang", "shop"]);
const TEXT_WORDS = new Set(["o", "fo", "ft", "t", "a", "kw", "wm", "name"]);

export const constant = (v: number): Op => ({ op: "const", v });

export function numberOrStat(value: StatValue): Op {
  return value.kind === "number" ? { n: value.number } : { stat: value.stat };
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

export function truthTable(test: (bits: number) => boolean): string {
  let out = "";
  for (let v = 0; v < 256; v++) out += test(v) ? "1" : "0";
  return out;
}

export function textMatcher(term: Term): Op {
  const { value, minus } = textValue(term);
  if (term.form === "regex") return reMatcher(value, false, minus);
  const typed = escapesAsRead(value);
  if (typed === null) return { k: "false" };
  return { k: "ilike", s: typed.replace(/\s+/g, " "), minus };
}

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

export function copyWordOf(term: Term): string | undefined {
  if (term.word === "is") {
    const v = canonicalValue("is", term.value);
    return v !== undefined && COPY_IS.has(v) ? "is" : undefined;
  }
  return COPY_WORDS.has(term.word) ? term.word : undefined;
}

export function costOf(part: Part): number {
  if (part.type === "group") return 5 + Math.max(...part.parts.map(costOf));
  const term = asNameWord(part) ?? part;
  if (CLOSED_WORDS.has(term.word)) return 0;
  if (term.form === "regex") return 4;
  if (term.word === "t" || term.word === "name") return 2;
  if (TEXT_WORDS.has(term.word)) return 3;
  return 1;
}

export function termKey(t: Term): string {
  return [t.word, t.comparison, t.form, t.exact ? 1 : 0, t.typed, t.value].join("\u0000");
}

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

// The typed words holding something but letters and digits, which a suggested name must
// hold as typed (suggest.ts).
export function markedWords(text: string): string[] {
  return text
    .split(SPACE)
    .map((word) => nameWordAsMatched(marksAsRead(word)))
    .filter((word) => /[^a-z0-9]/.test(word));
}

// As squashed_tag_name in Postgres folds a tag's name, whose digits are 0 to 9 alone.
export function squashTag(value: string): string {
  return lettersLowered(value.normalize("NFD")).replace(/[^\p{Alphabetic}0-9]/gu, "");
}

export function dayOfIso(iso: string): number {
  const [year = 0, month = 1, day = 1] = iso.split("-").map(Number);
  const y = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

// As pg_trgm splits a text: ² and ½ are no part of a word, and a vowel mark that Unicode
// counts as alphabetic is.
export function trigramSet(text: string): Set<string> {
  const out = new Set<string>();
  for (const [word] of text.toLowerCase().matchAll(/[\p{Alphabetic}\p{Nd}]+/gu)) {
    const characters = [" ", " ", ...word, " "];
    for (let i = 0; i + 3 <= characters.length; i++) out.add(characters.slice(i, i + 3).join(""));
  }
  return out;
}

// Takes the typed text's trigrams, so scoring many names builds them once. A search can hold
// thousands, so only the name's are walked.
export function similarity(typed: ReadonlySet<string>, name: string): number {
  const other = trigramSet(name);
  if (typed.size === 0 || other.size === 0) return 0;
  let shared = 0;
  for (const t of other) if (typed.has(t)) shared++;
  return Math.fround(shared / (typed.size + other.size - shared));
}

// ASCII code table for pg_trgm's word characters: '0'-'9' -> 1..10, 'a'-'z'/'A'-'Z' -> 11..36,
// everything else -> 0. Packing three 0..36 codes into base 37 fits in 0..50,652.
const ASCII_CODE = new Uint8Array(128);
for (let c = 48; c <= 57; c++) ASCII_CODE[c] = c - 47;
for (let c = 65; c <= 90; c++) ASCII_CODE[c] = c - 54;
for (let c = 97; c <= 122; c++) ASCII_CODE[c] = c - 86;

// A string of length L has at most L + 1 trigrams, so <= 480 chars has <= 481 unique trigrams,
// keeping the 1,024-slot open-addressed table under 50% load.
const MAX_ASCII_TRIGRAM_LEN = 480;
const SEEN_MASK = 1023;
const typedBits = new Uint32Array(1584); // ceil(37^3 / 32)
const typedCodes = new Int32Array(512);
const seenKey = new Int32Array(1024);
const seenStamp = new Int32Array(1024);
let seenEpoch = 0;

function nextEpoch(): number {
  if (seenEpoch >= 0x7fffffff) {
    seenStamp.fill(0);
    seenEpoch = 1;
  } else {
    seenEpoch++;
  }
  return seenEpoch;
}

export interface AsciiTrigramMatcher {
  size: number;
  // Scores text[start..end] without allocating when it is ASCII and within the length bound;
  // returns -1 when the caller must fall back to the Unicode trigram path.
  score(text: string, start: number, end: number, minTrigrams: number): number;
  release(): void;
}

// Builds a zero-alloc ASCII trigram matcher for already-lowered `typedLetters`.
// Returns null if `typedLetters` contains any non-ASCII character or exceeds the bound.
// Callers MUST call release() synchronously before returning (in a finally block).
export function openAsciiTrigramMatcher(typedLetters: string): AsciiTrigramMatcher | null {
  const len = typedLetters.length;
  if (len > MAX_ASCII_TRIGRAM_LEN) return null;
  let size = 0;
  let prev2 = 0;
  let prev1 = 0;
  let inWord = false;
  const addTyped = (tri: number) => {
    const word = tri >>> 5;
    const bit = 1 << (tri & 31);
    if ((typedBits[word]! & bit) === 0) {
      typedBits[word]! |= bit;
      typedCodes[size++] = tri;
    }
  };
  for (let i = 0; i < len; i++) {
    const c = typedLetters.charCodeAt(i);
    if (c >= 128) {
      for (let k = 0; k < size; k++) typedBits[typedCodes[k]! >>> 5] = 0;
      return null;
    }
    const code = ASCII_CODE[c]!;
    if (code !== 0) {
      addTyped((prev2 * 37 + prev1) * 37 + code);
      prev2 = prev1;
      prev1 = code;
      inWord = true;
    } else if (inWord) {
      addTyped((prev2 * 37 + prev1) * 37);
      prev2 = 0;
      prev1 = 0;
      inWord = false;
    }
  }
  if (inWord) addTyped((prev2 * 37 + prev1) * 37);

  return {
    size,
    score(text: string, start: number, end: number, minTrigrams: number): number {
      const sliceLen = end - start;
      if (sliceLen > MAX_ASCII_TRIGRAM_LEN) return -1;
      if (sliceLen + 1 < minTrigrams) {
        for (let i = start; i < end; i++) {
          if (text.charCodeAt(i) >= 128) return -1;
        }
        return 0;
      }
      const epoch = nextEpoch();
      let p2 = 0;
      let p1 = 0;
      let inside = false;
      let otherSize = 0;
      let shared = 0;
      for (let i = start; i < end; i++) {
        const c = text.charCodeAt(i);
        if (c >= 128) return -1;
        const code = ASCII_CODE[c]!;
        if (code !== 0) {
          const tri = (p2 * 37 + p1) * 37 + code;
          let slot = (Math.imul(tri, 2654435761) >>> 22) & SEEN_MASK;
          for (;;) {
            if (seenStamp[slot] !== epoch) {
              seenStamp[slot] = epoch;
              seenKey[slot] = tri;
              otherSize++;
              if ((typedBits[tri >>> 5]! >>> (tri & 31)) & 1) shared++;
              break;
            }
            if (seenKey[slot] === tri) break;
            slot = (slot + 1) & SEEN_MASK;
          }
          p2 = p1;
          p1 = code;
          inside = true;
        } else if (inside) {
          const tri = (p2 * 37 + p1) * 37;
          let slot = (Math.imul(tri, 2654435761) >>> 22) & SEEN_MASK;
          for (;;) {
            if (seenStamp[slot] !== epoch) {
              seenStamp[slot] = epoch;
              seenKey[slot] = tri;
              otherSize++;
              if ((typedBits[tri >>> 5]! >>> (tri & 31)) & 1) shared++;
              break;
            }
            if (seenKey[slot] === tri) break;
            slot = (slot + 1) & SEEN_MASK;
          }
          p2 = 0;
          p1 = 0;
          inside = false;
        }
      }
      if (inside) {
        const tri = (p2 * 37 + p1) * 37;
        let slot = (Math.imul(tri, 2654435761) >>> 22) & SEEN_MASK;
        for (;;) {
          if (seenStamp[slot] !== epoch) {
            seenStamp[slot] = epoch;
            seenKey[slot] = tri;
            otherSize++;
            if ((typedBits[tri >>> 5]! >>> (tri & 31)) & 1) shared++;
            break;
          }
          if (seenKey[slot] === tri) break;
          slot = (slot + 1) & SEEN_MASK;
        }
      }
      if (size === 0 || otherSize === 0 || shared === 0) return 0;
      return Math.fround(shared / (size + otherSize - shared));
    },
    release(): void {
      for (let k = 0; k < size; k++) typedBits[typedCodes[k]! >>> 5] = 0;
    },
  };
}

export function setsOf(
  sets: SetTable,
  values: readonly string[],
  related: (member: number, named: number) => boolean,
): Set<string> {
  const out = new Set<string>();
  for (const n of namedSets(sets, values)) {
    for (let m = 0; m < sets.code.length; m++) {
      if (sets.current[m] && related(m, n)) out.add(sets.code[m]!);
    }
  }
  return out;
}

export function aSetNamed(sets: SetTable, value: string): boolean {
  return namedSets(sets, [value]).length > 0;
}

function namedSets(sets: SetTable, values: readonly string[]): number[] {
  const lookups = values.map((v) => {
    const code = straightQuoteMarks(v);
    return {
      code: lettersLowered(code),
      name: squashedSetValue(code),
      nickname: setNicknameOf(code),
    };
  });
  const codes = new Set(lookups.map((l) => l.code));
  const names = new Set(lookups.map((l) => l.name));
  const nicknames = new Set(lookups.flatMap((l) => (l.nickname === undefined ? [] : [l.nickname])));
  const out: number[] = [];
  for (let k = 0; k < sets.code.length; k++) {
    if (!sets.current[k]) continue;
    const code = sets.code[k]!;
    if (codes.has(code) || names.has(sets.squashed[k]!) || nicknames.has(code)) out.push(k);
  }
  return out;
}

export function extrasShow(tables: Tables, part: Part): boolean {
  const check = extrasCheck(part);
  if (check === true) return true;
  const sets = tables.meta.sets;
  return check.some(({ kind, term }) => {
    if (kind === "s") return setCodesShow(tables, term.value);
    const related = kind === "b" ? blockRelated : groupRelated;
    return anyExtraIn(
      tables,
      setsOf(sets, [term.value], (m, n) => related(sets, m, n)),
    );
  });
}

function anyExtraIn(tables: Tables, codes: Set<string>): boolean {
  for (const code of codes) if (tables.extraSetCodes.has(code)) return true;
  return false;
}

function setCodesShow(tables: Tables, value: string): boolean {
  const typed = readValue(setsNamed(value), "s");
  const sets = tables.meta.sets;
  const currentCode = (code: string) => sets.code.some((c, k) => c === code && sets.current[k]);
  const eligible = typed
    .map((v) => {
      const printingCode = foldAeLigature(valueAsRead("s", v));
      const code = straightQuoteMarks(printingCode);
      return {
        typedCode: lettersLowered(v),
        printingCode: lettersLowered(printingCode),
        setCode: lettersLowered(code),
        setName: squashedSetValue(code),
        nickname: setNicknameOf(code),
      };
    })
    .filter((e) => currentCode(e.typedCode) || tables.printingSetCodes.has(e.typedCode));
  if (eligible.length === 0) return false;
  const codes = new Set(eligible.map((e) => e.printingCode));
  for (let k = 0; k < sets.code.length; k++) {
    if (!sets.current[k]) continue;
    const code = sets.code[k]!;
    const named = (e: (typeof eligible)[number]) =>
      code === e.setCode || sets.squashed[k] === e.setName || code === e.nickname;
    if (eligible.some(named)) codes.add(code);
  }
  return anyExtraIn(tables, codes);
}
