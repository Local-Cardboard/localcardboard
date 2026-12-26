// Names and words come in folded by foldName and nameAsSpaced: only ASCII letters, digits
// and, in a spaced name, single spaces.

export const ROW_KIND = { card: 0, face: 1, flavorName: 2, printedName: 3 } as const;
export type RowKind = (typeof ROW_KIND)[keyof typeof ROW_KIND];

// The kind is the key's top byte, so keys of two kinds never meet.
export const KEY_KIND = {
  wordDelete: 1,
  prefixDelete: 2,
  wordPhonetic: 3,
  wordSkeleton: 4,
  skeletonDelete: 5,
  trigram: 6,
  nameDelete: 7,
  namePhonetic: 8,
  nameSkeleton: 9,
  acronym: 10,
} as const;
export type KeyKind = (typeof KEY_KIND)[keyof typeof KEY_KIND];

// The search daemon builds its keys in 64-byte buffers that drop what doesn't fit, so a
// key here keeps at most 64 letters too.
const MOST_KEY_LETTERS = 64;

class KeyLetters {
  private letters = "";

  add(letter: string): void {
    if (this.letters.length < MOST_KEY_LETTERS) this.letters += letter;
  }

  addOnce(letter: string): void {
    if (!this.letters.endsWith(letter)) this.add(letter);
  }

  toString(): string {
    return this.letters;
  }
}

// Dropping either letter of a double gives the same word, so only the first is dropped.
export function deletes1(word: string): string[] {
  const kept = word.slice(0, MOST_KEY_LETTERS);
  const deletes: string[] = [];
  for (let i = 0; i < kept.length; i++) {
    if (i > 0 && kept[i] === kept[i - 1]) continue;
    deletes.push(kept.slice(0, i) + kept.slice(i + 1));
  }
  return deletes;
}

const isVowel = (letter: string) => "aeiou".includes(letter);
const isVowelOrY = (letter: string) => "aeiouy".includes(letter);
const softens = (letter: string) => letter !== "" && "eiy".includes(letter);
const SILENT_FIRST = new Set(["kn", "gn", "pn", "wr", "ps"]);

export function magicPhonetic(word: string): string {
  if (word === "x") return "s";
  const out = new KeyLetters();
  const n = word.length;
  let i = 0;
  const start = word.slice(0, 2);
  if (SILENT_FIRST.has(start)) {
    i = 1;
  } else if (start === "ae" || start === "oe") {
    out.addOnce("e");
    i = 2;
  } else if (start === "rh" || start === "wh") {
    out.addOnce(start[0]!);
    i = 2;
  } else if (n >= 2 && word[0] === "x") {
    out.addOnce("s");
    i = 1;
  }
  while (i < n) {
    const c = word[i]!;
    const next = word[i + 1] ?? "";
    const after = word[i + 2] ?? "";
    const pair = c + next;
    if (pair === "ph") {
      out.addOnce("f");
    } else if (pair === "ae" || pair === "oe") {
      out.addOnce("e");
    } else if (pair === "qu") {
      out.addOnce("k");
      out.addOnce("w");
    } else if (pair === "ck" || pair === "ch") {
      out.addOnce("k");
    } else if (pair === "sc" && softens(after)) {
      out.addOnce("s");
    } else if (pair === "gh") {
      if (i === 0 || !isVowelOrY(word[i - 1]!)) out.addOnce("g");
    } else if (pair === "th" || pair === "sh" || pair === "wh") {
      out.addOnce(c);
    } else if (pair === "dg" && softens(after)) {
      out.addOnce("j");
    } else if (c === "x") {
      out.addOnce("k");
      out.addOnce("s");
      i += 1;
      continue;
    } else if (c === "c" || c === "g" || c === "q" || c === "z" || c === "y") {
      out.addOnce(SOUNDS_ALONE[c]!(next));
      i += 1;
      continue;
    } else if ((c === "a" || c === "o") && (next === "w" || next === "u")) {
      out.addOnce("o");
    } else if ((c === "e" && "iyae".includes(next) && next !== "") || pair === "ie") {
      out.addOnce("i");
    } else if (pair === "ai") {
      out.addOnce("e");
    } else if (i + 2 === n && (pair === "le" || pair === "al" || pair === "el")) {
      out.addOnce("l");
      break;
    } else {
      out.addOnce(c);
      i += 1;
      continue;
    }
    i += 2;
  }
  return out.toString();
}

const SOUNDS_ALONE: Record<string, (next: string) => string> = {
  c: (next) => (softens(next) ? "s" : "k"),
  g: (next) => (softens(next) ? "j" : "g"),
  q: () => "k",
  z: () => "s",
  y: () => "i",
};

export function consonantSkeleton(word: string): string {
  if (word === "x") return "s";
  const n = word.length;
  const sounds = new KeyLetters();
  let i = 0;
  const start = word.slice(0, 2);
  if (start === "ae" || start === "oe") {
    sounds.addOnce("e");
    i = 2;
  } else if (n >= 2 && word[0] === "x") {
    sounds.addOnce("s");
    i = 1;
  }
  while (i < n) {
    const c = word[i]!;
    const next = word[i + 1] ?? "";
    if (c === "p" && next === "h") {
      sounds.addOnce("f");
      i += 2;
    } else if (c === "c" && (next === "k" || next === "h")) {
      sounds.addOnce("k");
      i += 2;
    } else if (c === "x") {
      sounds.addOnce("k");
      sounds.addOnce("s");
      i += 1;
    } else {
      sounds.addOnce(SKELETON_LETTER[c] ?? c);
      i += 1;
    }
  }
  const [first = "", ...rest] = sounds.toString();
  return first + rest.filter((letter) => !isVowel(letter)).join("");
}

const SKELETON_LETTER: Record<string, string> = { c: "k", q: "k", z: "s", y: "i" };

const BRITISH_SPELLINGS: { holds: string[]; spellings: [string, string][] }[] = [
  {
    holds: ["ou"],
    spellings: [
      ["plough", "plow"],
      ["armour", "armor"],
      ["harbour", "harbor"],
      ["honour", "honor"],
      ["vigour", "vigor"],
      ["colour", "color"],
      ["favour", "favor"],
      ["flavour", "flavor"],
      ["valour", "valor"],
      ["rumour", "rumor"],
      ["saviour", "savior"],
    ],
  },
  {
    holds: ["re"],
    spellings: [
      ["manoeuvre", "maneuver"],
      ["sceptre", "scepter"],
      ["spectre", "specter"],
      ["centre", "center"],
      ["theatre", "theater"],
    ],
  },
  {
    holds: ["ey", "ll", "ce", "ef"],
    spellings: [
      ["defence", "defense"],
      ["jewelled", "jeweled"],
      ["artefact", "artifact"],
      ["grey", "gray"],
    ],
  },
];

/**
 * The text in American spelling, as most of Magic's names are printed. Returns null when it
 * has no British spelling. The index keeps names as printed. A few are British, such as
 * Gandalf the Grey, so the suggester tries typed text in both spellings.
 */
export function britishNormalize(folded: string): string | null {
  if (folded.length < 4 || folded.length > MOST_KEY_LETTERS) return null;
  let spelled = folded;
  for (const { holds, spellings } of BRITISH_SPELLINGS) {
    if (!holds.some((pair) => folded.includes(pair))) continue;
    for (const [british, american] of spellings) spelled = spelled.replaceAll(british, american);
  }
  return spelled === folded ? null : spelled;
}

export function wordsOf(spaced: string): string[] {
  return spaced.split(" ").filter((word) => word !== "");
}

// Bits 0 to 25 are a to z. The ten digits share bits 26 to 31.
export function firstCharMask(spaced: string): number {
  let mask = 0;
  for (const word of wordsOf(spaced)) {
    const code = word.charCodeAt(0);
    if (code >= 97 && code <= 122) mask |= 1 << (code - 97);
    else if (code >= 48 && code <= 57) mask |= 1 << (26 + ((code - 48) % 6));
  }
  return mask;
}

export function theStripped(spaced: string, folded: string): string | null {
  return spaced.startsWith("the ") && folded.startsWith("the") && folded.length > 3
    ? folded.slice(3)
    : null;
}

const ACRONYM_WORDS = { fewest: 3, most: 6 };

export function acronymsOf(spaced: string): string[] {
  const words = wordsOf(spaced);
  if (words.length < ACRONYM_WORDS.fewest || words.length > ACRONYM_WORDS.most) return [];
  const acronym = words.map((word) => word[0]).join("");
  const spoken = words.map((word) => (word === "and" ? "n" : word[0])).join("");
  return spoken === acronym ? [acronym] : [acronym, spoken];
}

const BASIC_LAND_PRIOR = 5;
const OTHER_BASIC_PRIOR = 150;
const BASIC_LANDS = new Set(["Plains", "Island", "Swamp", "Mountain", "Forest"]);

// EDHREC ranks no basic land, which would put Island behind every ranked card named
// Island-something. A rank below zero is broken data, and the ranker's logarithm never ends
// on one of -50 or less, so it counts as no rank, as it does in the search daemon.
export function priorOf(prior: number | null, basicLand: boolean, name: string): number | null {
  if (prior !== null && prior >= 0) return prior;
  if (!basicLand) return null;
  return BASIC_LANDS.has(name) ? BASIC_LAND_PRIOR : OTHER_BASIC_PRIOR;
}

// The search daemon packs some counts in 16 bits.
const MOST_COUNTED = 0xffff;

export function wordKeys(word: string, add: (kind: KeyKind, text: string) => void): void {
  if (word.length >= 3) for (const text of deletes1(word)) add(KEY_KIND.wordDelete, text);
  for (const letters of [5, 6]) {
    if (word.length <= letters) continue;
    for (const text of deletes1(word.slice(0, letters))) add(KEY_KIND.prefixDelete, text);
  }
  if (word.length < 2) return;
  const sound = magicPhonetic(word);
  if (sound.length >= 2) add(KEY_KIND.wordPhonetic, sound);
  const skeleton = consonantSkeleton(word);
  if (skeleton.length < 2) return;
  add(KEY_KIND.wordSkeleton, skeleton);
  if (skeleton.length < 4) return;
  for (const text of deletes1(skeleton)) add(KEY_KIND.skeletonDelete, text);
}

const NAME_DELETE_LETTERS = { fewest: 4, most: 14 };
const TRIGRAM_STACK_LIMIT = 64;
const trigramSeen = new Int32Array(TRIGRAM_STACK_LIMIT);
const trigramPos = new Int32Array(TRIGRAM_STACK_LIMIT);

function emitTrigramsSet(folded: string, add: (kind: KeyKind, text: string) => void): void {
  const seen = new Set<string>();
  for (let i = 0; i + 3 <= folded.length; i++) {
    const trigram = folded.slice(i, i + 3);
    if (!seen.has(trigram)) {
      seen.add(trigram);
      add(KEY_KIND.trigram, trigram);
    }
  }
}

function hasTwoWords(spaced: string, firstSpace: number): boolean {
  if (
    firstSpace > 0 &&
    spaced.charCodeAt(spaced.length - 1) !== 32 &&
    spaced.charCodeAt(firstSpace + 1) !== 32
  ) {
    return spaced.indexOf(" ", firstSpace + 1) === -1;
  }
  return wordsOf(spaced).length === 2;
}

export function nameKeys(
  row: { folded: string; spaced: string; acronyms: string[] },
  add: (kind: KeyKind, text: string) => void,
): void {
  const { folded, spaced } = row;
  const len = folded.length;
  if (len >= 3) {
    const count = len - 2;
    if (count <= TRIGRAM_STACK_LIMIT) {
      let seenCount = 0;
      let nonAscii = false;
      for (let i = 0; i < count; i++) {
        const c0 = folded.charCodeAt(i);
        const c1 = folded.charCodeAt(i + 1);
        const c2 = folded.charCodeAt(i + 2);
        if ((c0 | c1 | c2) > 0xff) {
          nonAscii = true;
          break;
        }
        const packed = (c0 << 16) | (c1 << 8) | c2;
        let dup = false;
        for (let j = 0; j < seenCount; j++) {
          if (trigramSeen[j] === packed) {
            dup = true;
            break;
          }
        }
        if (!dup) {
          trigramSeen[seenCount] = packed;
          trigramPos[seenCount] = i;
          seenCount++;
        }
      }
      if (!nonAscii) {
        for (let j = 0; j < seenCount; j++) {
          const start = trigramPos[j]!;
          add(KEY_KIND.trigram, folded.slice(start, start + 3));
        }
      } else {
        emitTrigramsSet(folded, add);
      }
    } else {
      emitTrigramsSet(folded, add);
    }
  }
  const firstSpace = spaced.indexOf(" ");
  if (firstSpace !== -1) {
    const { fewest, most } = NAME_DELETE_LETTERS;
    if (len >= fewest && len <= most && hasTwoWords(spaced, firstSpace)) {
      for (const text of deletes1(folded)) add(KEY_KIND.nameDelete, text);
    }
    if (len >= 4) {
      const sound = magicPhonetic(folded);
      if (sound.length >= 3) add(KEY_KIND.namePhonetic, sound);
      const skeleton = consonantSkeleton(folded);
      if (skeleton.length >= 3) add(KEY_KIND.nameSkeleton, skeleton);
    }
  }
  for (const acronym of row.acronyms) add(KEY_KIND.acronym, acronym);
}

// FNV-1a 64's start and prime. The prime is 2^40 + 0x1b3. A JavaScript number holds only
// 53 bits, so the hash is kept as two 32-bit halves.
const FNV_START = { high: 0xcbf29ce4, low: 0x84222325 };
const FNV_PRIME_LOW = 0x1b3;
const TWO_TO_32 = 0x100000000;
const UTF8 = new TextEncoder();

let lastHigh = 0;
let lastLow = 0;

function computeKeyHalves(kind: KeyKind, text: string): void {
  let high = FNV_START.high;
  let low = FNV_START.low;
  const length = text.length;
  for (let i = 0; i < length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0x7f) {
      computeKeyHalvesUtf8(kind, text);
      return;
    }
    low = (low ^ code) >>> 0;
    const product = low * FNV_PRIME_LOW;
    high = (Math.imul(high, FNV_PRIME_LOW) + ((product / TWO_TO_32) | 0) + (low << 8)) >>> 0;
    low = product >>> 0;
  }
  lastHigh = (kind << 24) | (high & 0xffffff);
  lastLow = low;
}

function computeKeyHalvesUtf8(kind: KeyKind, text: string): void {
  const bytes = UTF8.encode(text);
  let high = FNV_START.high;
  let low = FNV_START.low;
  for (let i = 0; i < bytes.length; i++) {
    low = (low ^ bytes[i]!) >>> 0;
    const product = low * FNV_PRIME_LOW;
    high = (Math.imul(high, FNV_PRIME_LOW) + ((product / TWO_TO_32) | 0) + (low << 8)) >>> 0;
    low = product >>> 0;
  }
  lastHigh = (kind << 24) | (high & 0xffffff);
  lastLow = low;
}

/**
 * A JavaScript number can't hold a 64-bit key, so it goes as text for a ::bigint cast.
 * @internal Tests call it. The suggester looks keys up by keyRange.
 */
export function suggestKey(kind: KeyKind, text: string): string {
  computeKeyHalves(kind, text);
  return keyText(lastHigh, lastLow);
}

const HASH_BITS = 56n;

/**
 * The lowest and highest keys of a kind whose hash starts with the same `bits` bits as the
 * text's. The search daemon keeps only a hash's first bits, so a lookup there finds every
 * key in this range, and Postgres looks up the range too.
 */
export function keyRange(kind: KeyKind, text: string, bits: number): [string, string] {
  const key = BigInt(suggestKey(kind, text));
  const below = (1n << (HASH_BITS - BigInt(bits))) - 1n;
  const low = key & ~below;
  return [low.toString(), (low | below).toString()];
}

// Formats an unsigned 64-bit integer (high * 2^32 + low) in base 10 using exact safe
// integer arithmetic (2^32 = 4294 * 10^6 + 967296; max t0 <= 4.155e15 < Number.MAX_SAFE_INTEGER).
function keyText(high: number, low: number): string {
  const h = high >>> 0;
  const low0 = low % 1_000_000;
  const t0 = h * 967_296 + low0;
  const d0 = t0 % 1_000_000;
  const t1 = h * 4_294 + (low - low0) / 1_000_000 + (t0 - d0) / 1_000_000;
  if (t1 === 0) return String(d0);
  return d0 >= 100_000
    ? `${t1}${d0}`
    : d0 >= 10_000
      ? `${t1}0${d0}`
      : d0 >= 1_000
        ? `${t1}00${d0}`
        : d0 >= 100
          ? `${t1}000${d0}`
          : d0 >= 10
            ? `${t1}0000${d0}`
            : `${t1}00000${d0}`;
}

// Power of two (1 << 16) so chunk indexing uses shifts and masks.
const CHUNK_PAIRS = 65_536;

interface PairChunk {
  high: Int32Array;
  low: Uint32Array;
  ids: Int32Array;
  ranks: Int32Array;
}

// A full catalog has about a million keys, too many for one object each in the Scryfall
// import's 256 MB heap, so they go in typed arrays a chunk at a time.
export class KeyPostings {
  private chunks: PairChunk[] = [];
  private current: PairChunk | null = null;
  length = 0;

  add(kind: KeyKind, text: string, id: number, rank = id): void {
    const at = this.length++ & 0xffff;
    if (at === 0) {
      this.current = {
        high: new Int32Array(CHUNK_PAIRS),
        low: new Uint32Array(CHUNK_PAIRS),
        ids: new Int32Array(CHUNK_PAIRS),
        ranks: new Int32Array(CHUNK_PAIRS),
      };
      this.chunks.push(this.current);
    }
    const chunk = this.current!;
    computeKeyHalves(kind, text);
    chunk.high[at] = lastHigh;
    chunk.low[at] = lastLow;
    chunk.ids[at] = id;
    chunk.ranks[at] = rank;
  }

  // All pairs of one key land in the same part, so each part's keys can be grouped on
  // their own. Partitions indices in O(N) into a single flat Int32Array so only one
  // part's string keys live on the heap at a time.
  *parts(size: number): Generator<{ keys: string[]; ids: number[]; ranks: number[] }> {
    const total = this.length;
    if (total === 0) return;
    const count = Math.max(1, Math.ceil(total / size));
    const chunks = this.chunks;
    const chunkCount = chunks.length;

    if (count === 1) {
      const keys = new Array<string>(total);
      const ids = new Array<number>(total);
      const ranks = new Array<number>(total);
      let out = 0;
      for (let c = 0; c < chunkCount; c++) {
        const chunk = chunks[c]!;
        const len = c === chunkCount - 1 ? total - c * CHUNK_PAIRS : CHUNK_PAIRS;
        const { high, low, ids: cIds, ranks: cRanks } = chunk;
        for (let i = 0; i < len; i++) {
          keys[out] = keyText(high[i]!, low[i]!);
          ids[out] = cIds[i]!;
          ranks[out] = cRanks[i]!;
          out++;
        }
      }
      yield { keys, ids, ranks };
      return;
    }

    const counts = new Int32Array(count);
    for (let c = 0; c < chunkCount; c++) {
      const low = chunks[c]!.low;
      const len = c === chunkCount - 1 ? total - c * CHUNK_PAIRS : CHUNK_PAIRS;
      for (let i = 0; i < len; i++) counts[low[i]! % count]!++;
    }

    const offsets = new Int32Array(count + 1);
    const write = new Int32Array(count);
    for (let p = 0; p < count; p++) {
      const off = offsets[p]!;
      write[p] = off;
      offsets[p + 1] = off + counts[p]!;
    }

    const order = new Int32Array(total);
    for (let c = 0; c < chunkCount; c++) {
      const low = chunks[c]!.low;
      const len = c === chunkCount - 1 ? total - c * CHUNK_PAIRS : CHUNK_PAIRS;
      const base = c * CHUNK_PAIRS;
      for (let i = 0; i < len; i++) {
        const part = low[i]! % count;
        order[write[part]!++] = base + i;
      }
    }

    for (let part = 0; part < count; part++) {
      const start = offsets[part]!;
      const len = offsets[part + 1]! - start;
      if (len === 0) continue;
      const keys = new Array<string>(len);
      const ids = new Array<number>(len);
      const ranks = new Array<number>(len);
      for (let j = 0; j < len; j++) {
        const at = order[start + j]!;
        const chunk = chunks[at >>> 16]!;
        const i = at & 0xffff;
        keys[j] = keyText(chunk.high[i]!, chunk.low[i]!);
        ids[j] = chunk.ids[i]!;
        ranks[j] = chunk.ranks[i]!;
      }
      yield { keys, ids, ranks };
    }
  }
}

export interface NameSource {
  cardKey: string;
  name: string;
  face: string;
  folded: string;
  spaced: string;
  nameMatched: string;
  prior: number | null;
  basicLand: boolean;
  rowKind: RowKind;
  facePlace: number | null;
  isFront: boolean;
  sets: number;
  gameChanger: boolean;
}

export interface IndexRow extends Omit<NameSource, "basicLand"> {
  rowId: number;
  namedRank: number;
  nameLength: number;
  faceLength: number;
  theStripped: string | null;
  acronyms: string[];
  firstCharMask: number;
  wordCount: number;
}

const codePoints = (text: string) => [...text].length;

export function indexRows(sources: NameSource[]): IndexRow[] {
  const rows = sources.map(({ basicLand, ...source }, rowId): IndexRow => {
    const prior = priorOf(source.prior, basicLand, source.name);
    const words = wordsOf(source.spaced);
    const named = source.rowKind === ROW_KIND.card && prior !== null;
    return {
      ...source,
      rowId,
      prior,
      namedRank: 0,
      nameLength: codePoints(source.name),
      faceLength: codePoints(source.face),
      theStripped: theStripped(source.spaced, source.folded),
      acronyms: named ? acronymsOf(source.spaced) : [],
      firstCharMask: firstCharMask(source.spaced),
      wordCount: Math.min(words.length, 255),
    };
  });
  const order = [...rows].sort(namedOrder);
  order.forEach((row, rank) => (row.namedRank = rank));
  return rows;
}

const isAlias = (row: IndexRow) => row.rowKind >= ROW_KIND.flavorName;

function namedOrder(a: IndexRow, b: IndexRow): number {
  return (
    Number(isAlias(a)) - Number(isAlias(b)) ||
    nullsLast(a.prior, b.prior) ||
    a.nameLength - b.nameLength ||
    byCodePoint(a.name, b.name) ||
    byCodePoint(a.cardKey, b.cardKey) ||
    a.rowKind - b.rowKind ||
    nullsLast(a.facePlace, b.facePlace) ||
    a.rowId - b.rowId
  );
}

function nullsLast(a: number | null, b: number | null): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  return a - b;
}

// Strings in code point order, which is UTF-8's byte order and the search daemon's.
// JavaScript compares UTF-16 units, which puts a surrogate before U+E000 to U+FFFF.
function byCodePoint(a: string, b: string): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x !== y) return codeUnitRank(x) - codeUnitRank(y);
  }
  return a.length - b.length;
}

const codeUnitRank = (unit: number) =>
  unit < 0xd800 ? unit : unit >= 0xe000 ? unit - 0x800 : unit + 0x2000;

export interface VocabRow {
  wordId: number;
  word: string;
  docFreq: number;
  firstCount: number;
  firstMinPrior: number;
  rowIds: number[];
}

const ALIAS_FIRST_PRIOR = 10_000;

export function vocabOf(rows: IndexRow[]): VocabRow[] {
  const postings = new Map<string, number[]>();
  const firstCards = new Map<string, { cards: Set<string>; prior: number }>();
  const firstAlias = new Map<string, number>();
  for (const row of [...rows].sort((a, b) => a.namedRank - b.namedRank)) {
    const words = wordsOf(row.spaced);
    const first = words[0];
    const prior = row.prior ?? Number.MAX_SAFE_INTEGER;
    if (first !== undefined && !isAlias(row)) {
      const seen = firstCards.get(first) ?? { cards: new Set(), prior };
      seen.cards.add(row.cardKey);
      seen.prior = Math.min(seen.prior, prior);
      firstCards.set(first, seen);
    } else if (first !== undefined) {
      const aliasPrior = Math.max(prior, ALIAS_FIRST_PRIOR);
      firstAlias.set(first, Math.min(firstAlias.get(first) ?? aliasPrior, aliasPrior));
    }
    for (const word of new Set(words)) {
      const rowIds = postings.get(word) ?? [];
      rowIds.push(row.rowId);
      postings.set(word, rowIds);
    }
  }
  const counted = (value: number) => Math.min(Math.max(value, 0), MOST_COUNTED);
  return [...postings.keys()].sort().map((word, wordId) => {
    const rowIds = postings.get(word)!;
    const cards = firstCards.get(word);
    const aliasPrior = firstAlias.get(word);
    const [firstCount, firstMinPrior] = cards
      ? [cards.cards.size, cards.prior]
      : aliasPrior !== undefined
        ? [1, aliasPrior]
        : [0, MOST_COUNTED];
    return {
      wordId,
      word,
      docFreq: rowIds.length,
      firstCount: counted(firstCount),
      firstMinPrior: counted(firstMinPrior),
      rowIds,
    };
  });
}
