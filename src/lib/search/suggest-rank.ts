// Ranks the names Postgres fetched for a suggest plan (src/lib/search/suggest-plan.ts).
// The search daemon ranks its own lists with the same steps in Rust
// (searchd/src/suggest/rank.rs), and both must give the same answer, so each sort here
// is total and each number is computed in the same order there.

import {
  distances,
  distancesWithin,
  fullDistance,
  likeness,
  NOT_WITHIN,
  steadyLn,
  trigramSet,
} from "./suggest-distance";
import { isStopword, type SuggestPlan } from "./suggest-plan";
import {
  britishNormalize,
  consonantSkeleton,
  magicPhonetic,
  ROW_KIND,
  type RowKind,
} from "./suggest-keys";
import type { Suggestion } from "./suggest-types";

export const MOST_NAMES = 10;
const FUZZY_KEEP = 32;
const UNRANKED = 40_000;
const WHOLE_FLOOR = 0.4;
const CONFIDENT_LETTERS = 3;
const PREFIX_CARDS = 16;
const WORD_CARDS = 16;
const FUZZY_TOP = 14;
const ACRONYM = {
  promoteMostPrior: 350,
  promoteFewestPrefixPrior: 2000,
  confidentMostPrior: 2000,
  confidentLead: 5,
} as const;
const NO_PRIOR = 2_147_483_647;
const MOST_COUNTED = 65_535;

// Lower is better. The wire tier each maps to is in wireTier.
export const TIER = {
  exact: 1,
  theExact: 2,
  acronymTop: 3,
  prefix: 4,
  aliasTheExact: 5,
  word: 6,
  acronym: 7,
  infix: 8,
  outOfOrderAll: 9,
  outOfOrder: 10,
  wordPart: 11,
  fuzzy: 12,
} as const;
export type Tier = (typeof TIER)[keyof typeof TIER];

export interface NameRow {
  rowId: number;
  cardKey: string;
  name: string;
  face: string;
  folded: string;
  spaced: string;
  prior: number | null;
  namedRank: number;
  rowKind: RowKind;
  facePlace: number | null;
  faceLength: number;
  isFront: boolean;
  sets: number;
  gameChanger: boolean;
  wordCount: number;
}

export interface FirstWord {
  firstCount: number;
  firstMinPrior: number;
}

export const WORD_LIST = { one: 0, word: 1, part: 2, outOfOrder: 3 } as const;
export type WordList = (typeof WORD_LIST)[keyof typeof WORD_LIST];

/** The lists Postgres or the daemon fetched. Each list is in named_rank order. */
export interface Candidates {
  exact: NameRow[];
  prefix: NameRow[];
  sharedFaces: NameRow[];
  theStripped: NameRow[];
  spacedPrefix: boolean;
  acronyms: { row: NameRow; spoken: boolean }[];
  words: { row: NameRow; list: WordList; whole: boolean }[];
  infix: NameRow[];
  pool: { row: NameRow; score: number; firstWord: FirstWord | null }[];
}

export interface Ranked {
  syntax: boolean;
  names: Suggestion[];
  confident: boolean;
  readKeys: string[];
}

interface FuzzyMeta {
  qual: number;
  wordMatch: number;
  rankKey: number;
  foldedCost: number;
  foldedLikeness: number;
  allWordsCovered: boolean;
  allWordsExact: boolean;
  soundsLikeFirstWord: boolean;
  matchedFirstWord: boolean;
  matchedFirstWordStart: boolean;
  bestSingleCost: number;
  nameWordCount: number;
  wholeFoldedMatch: boolean;
  hasExtraWords: boolean;
  hasExtraNonStop: boolean;
  mostShortWordCost: number;
  firstWord: FirstWord | null;
}

const NO_META: FuzzyMeta = {
  qual: 0,
  wordMatch: 0,
  rankKey: 0,
  foldedCost: 0,
  foldedLikeness: 0,
  allWordsCovered: false,
  allWordsExact: false,
  soundsLikeFirstWord: false,
  matchedFirstWord: false,
  matchedFirstWordStart: false,
  bestSingleCost: 0,
  nameWordCount: 0,
  wholeFoldedMatch: false,
  hasExtraWords: false,
  hasExtraNonStop: false,
  mostShortWordCost: 0,
  firstWord: null,
};

interface Placed {
  row: NameRow;
  tier: Tier;
  listedKey: number | null;
  shared: boolean;
  meta: FuzzyMeta | null;
  whole: boolean;
}

const isAlias = (row: NameRow) => row.rowKind >= ROW_KIND.flavorName;

const faceKey = (row: NameRow) => `${isAlias(row) ? 1 : 0}\u0000${row.face}`;

function nullsLast(a: number | null, b: number | null): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  return Math.sign(a - b);
}

function higherFirst(a: number | null, b: number | null): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  return Math.sign(b - a);
}

// Which of one card's names to list: its own name before an alias, a shorter face, then
// the earlier face.
function preferred(a: NameRow, b: NameRow): number {
  return (
    Number(isAlias(a)) - Number(isAlias(b)) ||
    Math.sign(a.faceLength - b.faceLength) ||
    a.rowKind - b.rowKind ||
    nullsLast(a.facePlace, b.facePlace)
  );
}

function cardOrder(a: Placed, b: Placed): number {
  return (
    a.tier - b.tier ||
    higherFirst(a.listedKey, b.listedKey) ||
    preferred(a.row, b.row) ||
    a.row.namedRank - b.row.namedRank
  );
}

function faceOrder(a: Placed, b: Placed): number {
  return (
    a.row.rowKind - b.row.rowKind ||
    Number(b.row.isFront) - Number(a.row.isFront) ||
    nullsLast(a.row.prior, b.row.prior) ||
    a.row.namedRank - b.row.namedRank
  );
}

function listOrder(a: Placed, b: Placed): number {
  return (
    a.tier - b.tier || higherFirst(a.listedKey, b.listedKey) || a.row.namedRank - b.row.namedRank
  );
}

/**
 * The first k cards of a list in rank order, each by its preferred name. A card's later,
 * more preferred name takes its place, and a whole-word fit of the same card marks it.
 */
function topCards<T extends { row: NameRow; whole: boolean }>(items: T[], k: number): T[] {
  const top: T[] = [];
  const at = new Map<string, number>();
  for (const item of items) {
    const i = at.get(item.row.cardKey);
    if (i !== undefined) {
      if (preferred(item.row, top[i]!.row) < 0) top[i] = { ...item };
      else if (item.whole) top[i] = { ...top[i]!, whole: true };
      continue;
    }
    at.set(item.row.cardKey, top.length);
    top.push({ ...item });
    if (top.length === k) break;
  }
  return top;
}

interface Deduped {
  placed: Placed[];
  litFaces: number;
  strongAnchor: boolean;
}

// One name per card, then one per face: a face several cards share is listed once.
function dedup(rows: Placed[]): Deduped {
  const byCard = new Map<string, Placed>();
  for (const row of rows) {
    const held = byCard.get(row.row.cardKey);
    if (held === undefined || cardOrder(row, held) < 0) byCard.set(row.row.cardKey, { ...row });
  }
  for (const row of rows) {
    const held = byCard.get(row.row.cardKey)!;
    if (row.whole && row.tier === held.tier) held.whole = true;
  }
  const faces = new Map<string, { best: Placed; count: number; wholeCount: number }>();
  for (const row of byCard.values()) {
    const key = faceKey(row.row);
    const isWhole = row.row.rowKind === ROW_KIND.card ? 1 : 0;
    const group = faces.get(key);
    if (group === undefined) {
      faces.set(key, { best: row, count: 1, wholeCount: isWhole });
      continue;
    }
    group.count++;
    group.wholeCount += isWhole;
    if (faceOrder(row, group.best) < 0) group.best = row;
  }
  const placed: Placed[] = [];
  let litFaces = 0;
  let strongAnchor = false;
  for (const { best, count, wholeCount } of faces.values()) {
    const row = { ...best, shared: count !== 1 && wholeCount !== 1 };
    if (row.tier < TIER.fuzzy) {
      litFaces++;
      if (
        row.tier <= TIER.aliasTheExact ||
        row.tier === TIER.acronym ||
        row.tier === TIER.outOfOrderAll ||
        row.tier === TIER.outOfOrder ||
        (row.tier === TIER.word && row.whole)
      ) {
        strongAnchor = true;
      }
    }
    placed.push(row);
  }
  return { placed, litFaces, strongAnchor };
}

const fit = (row: NameRow, tier: Tier, more: Partial<Placed> = {}): Placed => ({
  row,
  tier,
  listedKey: null,
  shared: false,
  meta: null,
  whole: false,
  ...more,
});

// Rarer acronyms first: a card printed in many sets is better known.
function acronymKey(row: NameRow, spoken: boolean): number {
  const prior = row.prior === null ? UNRANKED : row.prior + 1;
  const sets = Math.max(row.sets, 1);
  return -(prior / (sets * sets * Math.sqrt(sets)) + (spoken ? 1e9 : 0));
}

interface Ranking {
  plan: SuggestPlan;
  candidates: Candidates;
  every: boolean;
}

/** Ranks the fetched lists into the names to list and whether the first is surely meant. */
export function rank(plan: SuggestPlan, candidates: Candidates, every: boolean): Ranked {
  const tf = plan.typedFolded;
  if (tf.length < 2) return { syntax: false, names: [], confident: false, readKeys: [] };
  const ranking: Ranking = { plan, candidates, every };
  const c = candidates;
  const rows: Placed[] = [];
  const noMarks = plan.markedWords.length === 0;
  if (noMarks && c.exact.length + c.prefix.length > 0) {
    foldedPrefix(ranking, rows);
    rows.push(...theStripped(c));
    const early = dedup(rows);
    if (!every && early.litFaces >= MOST_NAMES && !couldPromoteAcronym(ranking, early.placed)) {
      return finish(ranking, early, []);
    }
  } else {
    rows.push(...c.exact.map((row) => fit(row, TIER.exact)));
    rows.push(...c.prefix.map((row) => fit(row, TIER.prefix)));
    rows.push(...theStripped(c));
  }
  let strongCount = rows.length;
  strongCount += wordFits(ranking, rows);
  if (strongCount < 12) infixFits(ranking, rows, strongCount);
  if (!plan.joinedByOr && noMarks && plan.rawWordCount === 1) acronymFits(ranking, rows);
  const literal = dedup(rows);
  if (plan.joinedByOr) {
    if (literal.litFaces === 0) return { syntax: true, names: [], confident: false, readKeys: [] };
    return finish(ranking, literal, []);
  }
  const exactOrSpaced =
    c.spacedPrefix ||
    literal.placed.some(
      ({ tier }) =>
        tier === TIER.exact ||
        tier === TIER.theExact ||
        tier === TIER.aliasTheExact ||
        tier === TIER.acronymTop ||
        tier === TIER.outOfOrderAll,
    );
  const skipsFuzzy =
    noMarks &&
    (exactOrSpaced || (literal.litFaces >= MOST_NAMES && (literal.strongAnchor || tf.length <= 4)));
  if (skipsFuzzy && !every) return finish(ranking, literal, []);
  const fuzzy = fuzzyFits(ranking);
  return finish(ranking, dedup([...rows, ...fuzzy]), fuzzy);
}

function theStripped(c: Candidates): Placed[] {
  return c.theStripped.map((row) => fit(row, isAlias(row) ? TIER.aliasTheExact : TIER.theExact));
}

function foldedPrefix({ plan, candidates: c }: Ranking, rows: Placed[]): void {
  rows.push(...c.exact.map((row) => fit(row, TIER.exact)));
  if (c.prefix.length === 0) return;
  if (plan.joinedByOr || c.prefix.length <= PREFIX_CARDS * 2) {
    rows.push(...c.prefix.map((row) => fit(row, TIER.prefix)));
    return;
  }
  const top = topCards(
    c.prefix.map((row) => ({ row, whole: false })),
    PREFIX_CARDS,
  );
  const held = new Set(rows.map(({ row }) => row.rowId));
  for (const { row } of top) {
    if (held.has(row.rowId)) continue;
    held.add(row.rowId);
    rows.push(fit(row, TIER.prefix));
  }
  const sharing = new Map<string, NameRow[]>();
  for (const row of c.sharedFaces) {
    const key = faceKey(row);
    sharing.set(key, [...(sharing.get(key) ?? []), row]);
  }
  for (const { row } of [...rows]) {
    for (const other of sharing.get(faceKey(row)) ?? []) {
      if (held.has(other.rowId)) continue;
      held.add(other.rowId);
      const tier = other.folded.length === plan.typedFolded.length ? TIER.exact : TIER.prefix;
      rows.push(fit(other, tier));
    }
  }
}

// A three-letter acronym of a popular card can go before prefix fits that are few and rare.
function couldPromoteAcronym({ plan, candidates: c }: Ranking, placed: Placed[]): boolean {
  return (
    !plan.joinedByOr &&
    plan.words.length === 1 &&
    plan.typedFolded.length === 3 &&
    c.acronyms.length > 0 &&
    !placed.some(({ tier }) => tier === TIER.exact || tier === TIER.theExact) &&
    placed.filter(({ tier, row }) => tier === TIER.prefix && !isAlias(row)).length < MOST_NAMES
  );
}

function wordFits({ plan, candidates: c }: Ranking, rows: Placed[]): number {
  const held = new Set(rows.map(({ row }) => row.rowId));
  const fresh = c.words.filter(({ row }) => !held.has(row.rowId));
  if (plan.words.length === 1) {
    const top = topCards(fresh, WORD_CARDS);
    rows.push(...top.map(({ row, whole }) => fit(row, TIER.word, { whole })));
    return top.length;
  }
  const top: { row: NameRow; whole: boolean }[] = [];
  const at = new Map<string, number>();
  for (const { row, list, whole } of fresh) {
    if (list === WORD_LIST.word) {
      const i = at.get(row.cardKey);
      if (i !== undefined) {
        if (preferred(row, top[i]!.row) < 0) top[i] = { row, whole };
        else if (whole) top[i] = { ...top[i]!, whole: true };
        continue;
      }
      at.set(row.cardKey, top.length);
      top.push({ row, whole });
      if (top.length === WORD_CARDS) break;
    } else if (list === WORD_LIST.part) {
      rows.push(fit(row, TIER.wordPart));
    } else if (!plan.joinedByOr) {
      const all = row.wordCount === plan.words.length;
      rows.push(fit(row, all ? TIER.outOfOrderAll : TIER.outOfOrder));
    }
  }
  rows.push(...top.map(({ row, whole }) => fit(row, TIER.word, { whole })));
  return top.length;
}

function infixFits({ plan, candidates: c }: Ranking, rows: Placed[], strongCount: number): void {
  const held = new Set(rows.filter(({ tier }) => tier <= TIER.infix).map(({ row }) => row.rowId));
  const fresh = c.infix.filter((row) => !held.has(row.rowId));
  if (plan.typedFolded.length >= 3) {
    let added = 0;
    for (const row of fresh) {
      rows.push(fit(row, TIER.infix));
      added++;
      if (strongCount + added >= 20) break;
    }
    return;
  }
  const most = Math.max(20 - strongCount, 1);
  const top = topCards(
    fresh.map((row) => ({ row, whole: false })),
    most,
  );
  rows.push(...top.map(({ row }) => fit(row, TIER.infix)));
}

function acronymFits({ plan, candidates: c }: Ranking, rows: Placed[]): void {
  const tf = plan.typedFolded;
  if (c.acronyms.length === 0) return;
  const hasExact = rows.some(({ tier }) => tier === TIER.exact || tier === TIER.theExact);
  let prefixCount = 0;
  let bestPrefixPrior = NO_PRIOR;
  for (const { tier, row } of rows) {
    if (tier !== TIER.prefix || isAlias(row)) continue;
    prefixCount++;
    if (row.prior !== null) bestPrefixPrior = Math.min(bestPrefixPrior, row.prior);
  }
  const canPromote = !hasExact && prefixCount > 0 && prefixCount < MOST_NAMES && tf.length === 3;
  for (const { row, spoken } of c.acronyms) {
    const prior = row.prior ?? NO_PRIOR;
    const promote =
      canPromote &&
      ((prior <= ACRONYM.promoteMostPrior && bestPrefixPrior >= ACRONYM.promoteFewestPrefixPrior) ||
        (row.gameChanger && prior < bestPrefixPrior));
    rows.push(
      fit(row, promote ? TIER.acronymTop : TIER.acronym, { listedKey: acronymKey(row, spoken) }),
    );
  }
}

const alphaMask = (text: string) => {
  let mask = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 97 && c <= 122) mask |= 1 << (c - 97);
  }
  return mask >>> 0;
};

const bitCount = (mask: number) => {
  let v = mask >>> 0;
  let count = 0;
  while (v !== 0) {
    v &= v - 1;
    count++;
  }
  return count;
};

const priorPenalty = (row: NameRow) => {
  const raw = row.prior ?? UNRANKED;
  const prior = isAlias(row) ? Math.max(raw, 10_000) : raw;
  return 0.0065 * steadyLn(prior + 50);
};

interface TypedWords {
  tf: string;
  british: string | null;
  evalMask: number;
  sound: string;
  skeleton: string;
  words: string[];
  britishWords: (string | null)[];
  masks: number[];
  sounds: string[];
  soundMasks: number[];
  skeletons: string[];
  totalWeight: number;
}

function typedWords(plan: SuggestPlan): TypedWords {
  const tf = plan.typedFolded;
  const words = plan.fuzzy!.words;
  const british = britishNormalize(tf);
  const evalText = (british ?? tf).slice(0, 48);
  const britishWords = words.map(britishNormalize);
  const read = words.map((word, i) => britishWords[i] ?? word);
  return {
    tf,
    british,
    evalMask: alphaMask(evalText),
    sound: magicPhonetic(evalText),
    skeleton: consonantSkeleton(evalText),
    words,
    britishWords,
    masks: words.map((word, i) => (alphaMask(word) | alphaMask(read[i]!)) >>> 0),
    sounds: read.map(magicPhonetic),
    soundMasks: read.map((word) => alphaMask(magicPhonetic(word))),
    skeletons: read.map(consonantSkeleton),
    totalWeight: words.reduce((sum, word) => sum + (word.length + 1), 0),
  };
}

function fuzzyFits({ plan, candidates: c }: Ranking): Placed[] {
  if (plan.fuzzy === null || c.pool.length === 0) return [];
  const typed = typedWords(plan);
  const tf = plan.typedFolded;
  const top: { key: number; face: string }[] = [];
  const allowEarlyStop = (typed.words.at(-1)?.length ?? 0) >= 3;
  let best = { qual: 0, allCovered: false, extraNonStop: true, likeness: 0, score: 0 };
  const qualMin = tf.length >= 10 ? 0.44 : 0.48;
  const found: Placed[] = [];
  for (const [i, { row, score, firstWord }] of c.pool.entries()) {
    if (
      allowEarlyStop &&
      i >= 16 &&
      top.length >= MOST_NAMES &&
      best.qual >= 0.95 &&
      best.allCovered &&
      !best.extraNonStop &&
      best.likeness >= 0.72 &&
      score < 0.85 * best.score
    ) {
      break;
    }
    const penalty = priorPenalty(row);
    const bonus = (row.isFront ? 0.006 : 0) + (row.rowKind === ROW_KIND.card ? 0.007 : 0);
    const kth = top.length === FUZZY_TOP ? top[FUZZY_TOP - 1]!.key : -Infinity;
    const needed = Math.max(Math.max(kth + penalty - bonus, qualMin - bonus) - 1e-4, 0);
    if (needed > 1.0801) continue;
    const meta = scoreFuzzy(row, typed, needed, penalty, bonus);
    if (meta.qual < qualMin) continue;
    meta.firstWord = firstWord;
    if (meta.qual > best.qual) {
      best = {
        qual: meta.qual,
        allCovered: meta.allWordsCovered,
        extraNonStop: meta.hasExtraNonStop,
        likeness: meta.foldedLikeness,
        score,
      };
    }
    keepTop(top, meta.rankKey, faceKey(row));
    found.push(fit(row, TIER.fuzzy, { listedKey: meta.rankKey, meta }));
  }
  found.sort((a, b) => higherFirst(a.listedKey, b.listedKey) || a.row.namedRank - b.row.namedRank);
  return found.slice(0, FUZZY_KEEP);
}

// The best FUZZY_TOP keys, one per face, highest first.
function keepTop(top: { key: number; face: string }[], key: number, face: string): void {
  const held = top.findIndex((entry) => entry.face === face);
  let at: number;
  if (held >= 0) {
    if (key <= top[held]!.key) return;
    top[held]!.key = key;
    at = held;
  } else if (top.length < FUZZY_TOP) {
    top.push({ key, face });
    at = top.length - 1;
  } else if (key > top[FUZZY_TOP - 1]!.key) {
    top[FUZZY_TOP - 1] = { key, face };
    at = FUZZY_TOP - 1;
  } else {
    return;
  }
  while (at > 0 && top[at]!.key > top[at - 1]!.key) {
    [top[at], top[at - 1]] = [top[at - 1]!, top[at]!];
    at--;
  }
}

function mostConfidentWordCost(length: number): number {
  if (length <= 2) return 60;
  if (length <= 4) return 100;
  if (length <= 6) return 160;
  if (length <= 9) return 210;
  return 260;
}

interface WordPair {
  sim: number;
  cost: number;
  typed: number;
  named: number;
  start: boolean;
  sound: boolean;
}

const NAME_WORDS = 12;

function scoreFuzzy(
  row: NameRow,
  typed: TypedWords,
  needed: number,
  penalty: number,
  bonus: number,
): FuzzyMeta {
  const cf = row.folded.slice(0, 60);
  const tfc = typed.tf.slice(0, 48);
  const qWords = typed.words;
  const qLen = Math.min(qWords.length, 8);
  const lenDiff = Math.abs(tfc.length - cf.length);
  const foldedAlways = qLen === 1 || lenDiff <= 4;
  const foldedIfGood = foldedAlways || lenDiff <= 8 || (cf.length > tfc.length && tfc.length <= 14);

  const cWords = row.spaced
    .split(" ")
    .filter((word) => word !== "")
    .slice(0, NAME_WORDS);
  const cMasks = cWords.map(alphaMask);
  const cLen = cWords.length;
  const qUsed = new Array<boolean>(qLen).fill(false);
  const cUsed = new Array<boolean>(cLen).fill(false);
  const qMatch = new Array<number | null>(qLen).fill(null);
  const qSim = new Array<number>(qLen).fill(0);
  const qCost = new Array<number>(qLen).fill(9999);
  const qStart = new Array<boolean>(qLen).fill(false);
  const qSound = new Array<boolean>(qLen).fill(false);
  let unmatchedQ = qLen;
  let unmatchedC = cLen;
  for (let cj = 0; cj < cLen; cj++) {
    for (let qi = 0; qi < qLen; qi++) {
      if (!qUsed[qi] && qWords[qi] === cWords[cj]) {
        qUsed[qi] = true;
        cUsed[cj] = true;
        qMatch[qi] = cj;
        qSim[qi] = 1;
        qCost[qi] = 0;
        unmatchedQ--;
        unmatchedC--;
        break;
      }
    }
  }

  if (unmatchedQ > 0 && unmatchedC > 0) {
    const cSounds = new Array<{ sound: string; mask: number } | null>(cLen).fill(null);
    const cSkeletons = new Array<string | null>(cLen).fill(null);
    const pairs: WordPair[] = [];
    let mostSum = typed.totalWeight;
    for (let qi = 0; qi < qLen; qi++) {
      if (qUsed[qi]) continue;
      const raw = qWords[qi]!;
      const british = typed.britishWords[qi]!;
      const qw = british ?? raw;
      const britishCost = british !== null ? 5 : 0;
      const qm = typed.masks[qi]!;
      const qSoundText = typed.sounds[qi]!;
      const qSoundMask = typed.soundMasks[qi]!;
      const qSkeleton = typed.skeletons[qi]!;
      const isLast = qi + 1 === qLen;
      let qBest = 0;
      for (let cj = 0; cj < cLen; cj++) {
        if (cUsed[cj]) continue;
        const cw = cWords[cj]!;
        const cm = cMasks[cj]!;
        if (britishCost > 0 && qw === cw) {
          pairs.push({ sim: 0.99, cost: 5, typed: qi, named: cj, start: false, sound: false });
          qBest = Math.max(qBest, 0.99);
          continue;
        }
        if (qw.length <= 2 && isLast && cw.startsWith(qw)) {
          const tail = Math.min((cw.length - qw.length) * 0.01, 0.08);
          const sim = 0.92 - tail;
          pairs.push({ sim, cost: 12, typed: qi, named: cj, start: true, sound: false });
          qBest = Math.max(qBest, sim);
          continue;
        }
        const shared = bitCount(qm & cm);
        if (shared === 0 && qw.length >= 2 && cw.length >= 2) continue;
        if (qLen > 1 && qw.length >= 4 && cw.length >= 4) {
          const fewest = Math.min(qw.length, cw.length);
          if (!isLast) {
            if (qw.length > cw.length + 4 || cw.length > qw.length + 5) continue;
            if (shared * 3 < fewest) continue;
          } else if (qw.length > cw.length + 4) {
            continue;
          } else if (shared * 3 < fewest) {
            continue;
          }
        }
        const wordBound = Math.min(Math.max(qw.length, cw.length) * 78 + 80, 800);
        const exactStart = qw.length < cw.length && cw.startsWith(qw);
        const needsStart =
          !exactStart && qw.length < cw.length && (isLast || qLen === 1) && qw.length >= 3;
        let fd: number;
        let pd: number;
        let startEnd: number;
        if (exactStart) {
          let d = 0;
          for (let k = qw.length; k < cw.length; k++) d += cw[k] === cw[k - 1] ? 40 : 100;
          fd = d <= wordBound ? d : NOT_WITHIN;
          pd = 0;
          startEnd = qw.length;
        } else if (needsStart) {
          ({ full: fd, prefix: pd, prefixEnd: startEnd } = distancesWithin(qw, cw, wordBound));
        } else {
          const skipFull =
            britishCost === 0 && Math.max(bitCount(qm & ~cm), bitCount(cm & ~qm)) * 40 > wordBound;
          fd = skipFull ? NOT_WITHIN : fullDistance(qw, cw, wordBound);
          pd = NOT_WITHIN;
          startEnd = 0;
        }
        let fullCost = fd < NOT_WITHIN ? fd + britishCost : NOT_WITHIN;
        const startCost = pd < NOT_WITHIN ? pd + britishCost : NOT_WITHIN;

        let soundExact = false;
        let bestFullCost = fullCost;
        if (
          fullCost > 35 &&
          qw.length >= 3 &&
          cw.length >= 3 &&
          Math.abs(qw.length - cw.length) <= 4
        ) {
          const canSoundEqual = qSoundText !== "" && soundFirstLetter(cw) === qSoundText[0];
          const canSoundNear = canSoundEqual && fullCost > 120 && qw.length >= 4 && cw.length >= 4;
          if (canSoundEqual || canSoundNear) {
            const cSound = (cSounds[cj] ??= {
              sound: magicPhonetic(cw),
              mask: alphaMask(magicPhonetic(cw)),
            });
            if (canSoundEqual && qSoundText === cSound.sound) {
              soundExact = true;
              if (fullCost >= NOT_WITHIN) fullCost = distances(qw, cw).full + britishCost;
              bestFullCost = Math.min(bestFullCost, 35 + Math.floor(fullCost / 6));
            } else if (
              canSoundNear &&
              Math.abs(qSoundText.length - cSound.sound.length) <= 2 &&
              bitCount(qSoundMask & ~cSound.mask) <= 3 &&
              bitCount(cSound.mask & ~qSoundMask) <= 3
            ) {
              const soundCost = fullDistance(qSoundText, cSound.sound, 150);
              if (soundCost <= 150) bestFullCost = Math.min(bestFullCost, 65 + soundCost);
            }
          }
          if (!soundExact && qSkeleton.length >= 3 && skeletonFirstLetter(cw) === qSkeleton[0]) {
            const cSkeleton = (cSkeletons[cj] ??= consonantSkeleton(cw));
            if (qSkeleton === cSkeleton) {
              if (fullCost >= NOT_WITHIN) fullCost = distances(qw, cw).full + britishCost;
              bestFullCost = Math.min(bestFullCost, 55 + Math.floor(fullCost / 3));
            }
          }
        }

        const fullDenom = Math.max(qw.length, cw.length, 2);
        const fullSim =
          bestFullCost < NOT_WITHIN ? Math.max(1 - bestFullCost / 100 / fullDenom, 0) : 0;
        let bestSim = fullSim;
        let bestCost = bestFullCost;
        let usedStart = false;
        if (qw.length < cw.length) {
          if (exactStart) {
            const startPrice = isLast || qLen === 1 ? 12 : 24;
            const tail = Math.min((cw.length - qw.length) * 0.01, 0.08);
            const sim = Math.max(1 - startPrice / 100 / Math.max(qw.length, 2) - tail, 0);
            if (sim > bestSim) {
              bestSim = sim;
              bestCost = startPrice;
              usedStart = true;
            }
          } else if (needsStart && startEnd >= 3 && startCost < NOT_WITHIN) {
            const startPrice = startCost + 45;
            const denom = Math.max(qw.length, startEnd, 3);
            const tail = Math.min(Math.max(cw.length - startEnd, 0) * 0.016, 0.09);
            const sim = Math.max(1 - startPrice / 100 / denom - tail, 0);
            if (sim > bestSim) {
              bestSim = sim;
              bestCost = startPrice;
              usedStart = true;
            }
          }
        }
        if (bestSim > 0.15) {
          pairs.push({
            sim: bestSim,
            cost: bestCost,
            typed: qi,
            named: cj,
            start: usedStart,
            sound: soundExact,
          });
          if (bestSim > qBest) qBest = bestSim;
        }
      }
      if (qLen >= 2 && needed > 0) {
        mostSum -= (raw.length + 1) * (1 - qBest);
        const mostWordQual = mostSum / typed.totalWeight + 0.075;
        const foldedRuledOut = !foldedIfGood || (!foldedAlways && mostWordQual < 0.45);
        if (foldedRuledOut && 0.97 * mostWordQual < needed) return { ...NO_META };
      }
    }
    pairs.sort(
      (a, b) =>
        Math.sign(b.sim - a.sim) || a.cost - b.cost || a.named - b.named || a.typed - b.typed,
    );
    for (const pair of pairs) {
      if (qUsed[pair.typed] || cUsed[pair.named]) continue;
      qUsed[pair.typed] = true;
      cUsed[pair.named] = true;
      qMatch[pair.typed] = pair.named;
      qSim[pair.typed] = pair.sim;
      qCost[pair.typed] = pair.cost;
      qStart[pair.typed] = pair.start;
      qSound[pair.typed] = pair.sound;
    }
  }

  let weightedSum = 0;
  let totalWeight = 0;
  let allCovered = true;
  let allExact = qLen > 0;
  let mostShortWordCost = 0;
  for (let qi = 0; qi < qLen; qi++) {
    const length = qWords[qi]!.length;
    const weight = length + 1;
    totalWeight += weight;
    weightedSum += weight * qSim[qi]!;
    const most = mostConfidentWordCost(length);
    if (length >= 3) {
      if (qSim[qi]! < 0.6 || (qCost[qi]! > most && !qSound[qi])) allCovered = false;
    } else if (length === 2 && qCost[qi]! > 65) {
      allCovered = false;
    }
    if (length <= 4 && qCost[qi]! > mostShortWordCost) mostShortWordCost = qCost[qi]!;
    if (qCost[qi]! > 0 || qStart[qi]) allExact = false;
  }
  const wordMatch = totalWeight > 0 ? weightedSum / totalWeight : 0;

  let extraPenalty = 0;
  let hasExtraWords = false;
  let hasExtraNonStop = false;
  for (let cj = 0; cj < cLen; cj++) {
    if (cUsed[cj]) continue;
    hasExtraWords = true;
    if (isStopword(cWords[cj]!)) {
      extraPenalty += 0.002;
    } else {
      hasExtraNonStop = true;
      extraPenalty += 0.008;
    }
  }
  let wordQual = Math.max(wordMatch - Math.min(extraPenalty, 0.036), 0);
  if (qLen > 0 && qMatch[0] === 0 && qSim[0]! >= 0.55) wordQual += 0.05;
  if (qLen >= 2) {
    let inOrder = true;
    let previous = 0;
    let seenAny = false;
    for (let qi = 0; qi < qLen; qi++) {
      const cj = qMatch[qi]!;
      if (cj === null) continue;
      if (seenAny && cj <= previous) {
        inOrder = false;
        break;
      }
      previous = cj;
      seenAny = true;
    }
    if (inOrder && seenAny) wordQual += 0.025;
  }

  const folded = foldedScore(cf, tfc, typed, qLen, wordQual, needed, foldedAlways, foldedIfGood);
  const extraF = Math.max(cf.length - folded.prefixEnd, 0);
  let foldedStartSim = 0;
  if (tfc.length >= 3 && folded.prefixEnd >= 3 && folded.prefixCost < NOT_WITHIN) {
    const raw = Math.max(1 - folded.prefixCost / 100 / Math.max(tfc.length, folded.prefixEnd), 0);
    foldedStartSim = Math.max(raw - Math.min(0.01 * extraF, 0.11), 0);
  }
  const wholeBonus = folded.likeness >= 0.8 ? 0.045 : 0;
  const foldedQual = Math.max(folded.likeness + wholeBonus, foldedStartSim);
  const [primary, secondary] =
    wordQual >= foldedQual ? [wordQual, foldedQual] : [foldedQual, wordQual];
  const secondaryWeight = folded.likeness >= 0.7 ? 0.14 : 0.03;
  const qual =
    Math.min(
      (1 - secondaryWeight) * primary + secondaryWeight * secondary + 0.04 * secondary,
      1.08,
    ) + bonus;

  let soundsLikeFirstWord = false;
  let matchedFirstWord = false;
  let matchedFirstWordStart = false;
  let bestSingleCost = folded.fullCost;
  if (qLen === 1) {
    const cj = qMatch[0];
    if (cj !== null && cj !== undefined) {
      bestSingleCost = Math.min(bestSingleCost, qCost[0]!);
      if (cj === 0) {
        matchedFirstWord = true;
        matchedFirstWordStart = qStart[0]!;
        if (qSound[0]) soundsLikeFirstWord = true;
      }
    }
  }
  const wholeFoldedMatch =
    qLen >= 2
      ? folded.likeness >= 0.8 && (folded.fullCost <= 120 || folded.soundExact)
      : folded.likeness >= 0.76 &&
        (folded.fullCost <= 210 ||
          (tfc.length >= 10 && folded.fullCost <= 300) ||
          folded.soundExact);

  return {
    qual,
    wordMatch,
    rankKey: qual - penalty,
    foldedCost: folded.fullCost,
    foldedLikeness: folded.likeness,
    allWordsCovered: allCovered,
    allWordsExact: allExact,
    soundsLikeFirstWord,
    matchedFirstWord,
    matchedFirstWordStart,
    bestSingleCost,
    nameWordCount: cLen,
    wholeFoldedMatch,
    hasExtraWords,
    hasExtraNonStop,
    mostShortWordCost,
    firstWord: null,
  };
}

interface FoldedScore {
  fullCost: number;
  prefixCost: number;
  prefixEnd: number;
  likeness: number;
  soundExact: boolean;
}

function foldedScore(
  cf: string,
  tfc: string,
  typed: TypedWords,
  qLen: number,
  wordQual: number,
  needed: number,
  foldedAlways: boolean,
  foldedIfGood: boolean,
): FoldedScore {
  const out: FoldedScore = {
    fullCost: NOT_WITHIN,
    prefixCost: NOT_WITHIN,
    prefixEnd: 0,
    likeness: 0,
    soundExact: false,
  };
  if (!(foldedAlways || (wordQual >= 0.65 && foldedIfGood))) return out;
  const tfEval = typed.british !== null ? typed.british.slice(0, 48) : tfc;
  const maxLength = Math.max(tfEval.length, cf.length, 1);
  let bound = Math.min(maxLength * (qLen >= 2 ? 58 : 68) + 120, 1200);
  if (1.04 * wordQual < needed) {
    const least = Math.min((needed - 0.07 * wordQual) / 0.97, (needed - 0.18 * wordQual) / 0.86);
    if (least > 1.045) return out;
    const neededSim = Math.max(least - 0.045, 0);
    const dynamic = Math.ceil(Math.max(1 - neededSim, 0) * maxLength * 100) + 5;
    if (dynamic < bound) bound = dynamic;
  }
  const cfMask = alphaMask(cf);
  const missingTyped = bitCount(typed.evalMask & ~cfMask);
  const shorter = Math.max(tfEval.length - cf.length, 0);
  const useFull = qLen >= 2 && (cf.length <= tfEval.length + 2 || wordQual >= 0.55);
  let fd = NOT_WITHIN;
  let fp = NOT_WITHIN;
  let fj = 0;
  if (Math.max(missingTyped, shorter) * 40 > bound) {
    // Too many letters differ for any distance within the bound.
  } else if (useFull) {
    const missingName = bitCount(cfMask & ~typed.evalMask);
    fd = missingName * 40 > bound ? NOT_WITHIN : fullDistance(tfEval, cf, bound);
  } else {
    ({ full: fd, prefix: fp, prefixEnd: fj } = distancesWithin(tfEval, cf, bound));
  }
  const britishCost = typed.british !== null ? 5 : 0;
  out.fullCost = fd < NOT_WITHIN ? fd + britishCost : NOT_WITHIN;
  out.prefixCost = fp < NOT_WITHIN ? fp + britishCost : NOT_WITHIN;
  out.prefixEnd = fj;
  out.likeness = out.fullCost < NOT_WITHIN ? Math.max(1 - out.fullCost / 100 / maxLength, 0) : 0;
  if (out.fullCost > 60 && tfEval.length >= 4 && Math.abs(tfEval.length - cf.length) <= 8) {
    let matchedSound = false;
    if (typed.sound !== "" && soundFirstLetter(cf) === typed.sound[0]) {
      if (typed.sound === magicPhonetic(cf)) {
        matchedSound = true;
        out.soundExact = true;
        if (out.fullCost >= NOT_WITHIN) out.fullCost = distances(tfEval, cf).full + britishCost;
        const soundSim = Math.max(0.91 - 0.015 * (out.fullCost / 100), 0.84);
        if (soundSim > out.likeness) out.likeness = soundSim;
      }
    }
    if (
      !matchedSound &&
      typed.skeleton.length >= 4 &&
      skeletonFirstLetter(cf) === typed.skeleton[0] &&
      typed.skeleton === consonantSkeleton(cf)
    ) {
      if (out.fullCost >= NOT_WITHIN) out.fullCost = distances(tfEval, cf).full + britishCost;
      const discounted = Math.min(55 + Math.floor(out.fullCost / 3), out.fullCost);
      const skeletonSim = Math.max(1 - discounted / 100 / maxLength, 0);
      if (skeletonSim > out.likeness) out.likeness = skeletonSim;
    }
  }
  return out;
}

const softens = (letter: string | undefined) => letter === "e" || letter === "i" || letter === "y";
const isVowelOrY = (letter: string | undefined) =>
  letter !== undefined && "aeiouy".includes(letter);

// The first letter magicPhonetic would give, worked out without the rest.
function soundFirstLetter(word: string): string {
  const n = word.length;
  if (n === 0) return "";
  let i = 0;
  if (n >= 2) {
    const start = word.slice(0, 2);
    if (["kn", "gn", "pn", "wr", "ps"].includes(start)) i = 1;
    else if (start === "ae" || start === "oe") return "e";
    else if (start === "rh") return "r";
    else if (start === "wh") return "w";
    else if (word[0] === "x") return "s";
  } else if (word[0] === "x") {
    return "s";
  }
  while (i < n) {
    const c = word[i]!;
    const next = word[i + 1];
    const after = word[i + 2];
    if (c === "p" && next === "h") return "f";
    if ((c === "a" || c === "o") && next === "e") return "e";
    if (c === "q" && next === "u") return "k";
    if (c === "c" && (next === "k" || next === "h")) return "k";
    if (c === "s" && next === "c" && softens(after)) return "s";
    if (c === "g" && next === "h") {
      if (i > 0 && isVowelOrY(word[i - 1])) {
        i += 2;
        continue;
      }
      return "g";
    }
    if (c === "t" && next === "h") return "t";
    if (c === "s" && next === "h") return "s";
    if (c === "w" && next === "h") return "w";
    if (c === "d" && next === "g" && softens(after)) return "j";
    if (c === "x") return "k";
    if (c === "c") return softens(next) ? "s" : "k";
    if (c === "g") return softens(next) ? "j" : "g";
    if (c === "q") return "k";
    if (c === "z") return "s";
    if (c === "y") return "i";
    if ((c === "a" || c === "o") && (next === "w" || next === "u")) return "o";
    if (
      (c === "e" && (next === "i" || next === "y" || next === "a" || next === "e")) ||
      (c === "i" && next === "e")
    ) {
      return "i";
    }
    if (c === "a" && next === "i") return "e";
    if (
      i + 2 === n &&
      ((c === "l" && next === "e") || ((c === "a" || c === "e") && next === "l"))
    ) {
      return "l";
    }
    return c;
  }
  return "";
}

// The first letter consonantSkeleton would give, worked out without the rest.
function skeletonFirstLetter(word: string): string {
  const n = word.length;
  if (n === 0) return "";
  if (n >= 2) {
    const start = word.slice(0, 2);
    if (start === "ae" || start === "oe") return "e";
    if (word[0] === "x") return "s";
    if (start === "ph") return "f";
    if (start === "ck" || start === "ch") return "k";
  } else if (word[0] === "x") {
    return "s";
  }
  const first = word[0]!;
  if (first === "c" || first === "q") return "k";
  if (first === "z") return "s";
  if (first === "y") return "i";
  return first;
}

function finish(ranking: Ranking, { placed, litFaces }: Deduped, fuzzy: Placed[]): Ranked {
  const { plan, candidates, every } = ranking;
  const tf = plan.typedFolded;
  if (placed.length === 0) {
    return {
      syntax: false,
      names: [],
      confident: false,
      readKeys: every ? poolKeys(candidates, []) : [],
    };
  }
  const hasStrong = placed.some(({ tier }) => tier <= TIER.aliasTheExact || tier === TIER.acronym);
  const hasWholeWord = placed.some(
    ({ tier, whole }) =>
      (tier === TIER.word && whole) || tier === TIER.outOfOrderAll || tier === TIER.outOfOrder,
  );
  const hasWord = placed.some(({ tier }) => tier === TIER.word || tier === TIER.wordPart);
  const qWordCount = plan.rawWordCount;
  placed.sort(listOrder);
  let promoted = false;
  if (!hasStrong && !hasWholeWord) {
    const at = placed.findIndex(({ tier }) => tier === TIER.fuzzy);
    const meta = at >= 0 ? placed[at]!.meta : null;
    if (meta !== null) {
      const singleClose =
        qWordCount === 1 &&
        ((meta.foldedCost <= 100 && meta.foldedLikeness >= 0.8) ||
          (meta.soundsLikeFirstWord && tf.length >= 4));
      const overInfix = !hasWord && singleClose;
      const overPart = hasWord && (singleClose || (qWordCount >= 2 && meta.allWordsExact));
      if (overInfix || overPart) {
        const [moved] = placed.splice(at, 1);
        placed.unshift(moved!);
        promoted = true;
      }
    }
  }
  const strongInOrder = placed.filter(({ tier }) => tier <= TIER.infix).length;
  const inOrderOrFolded = placed.filter(
    ({ tier }) => tier <= TIER.infix || tier === TIER.wordPart,
  ).length;
  const kept = placed.slice(0, MOST_NAMES);
  const confident = isConfident(ranking, kept, {
    litFaces,
    promoted,
    strongInOrder,
    inOrderOrFolded,
  });
  const names: Suggestion[] = [];
  let previous = 0;
  for (const { row, tier } of kept) {
    const wire = Math.max(wireTier(tier, row.rowKind), previous);
    previous = wire;
    names.push({ name: row.name, face: row.face, cardKey: row.cardKey, tier: WIRE_TIERS[wire]! });
  }
  const readKeys = every ? poolKeys(candidates, [...kept, ...placed, ...fuzzy]) : [];
  return { syntax: false, names, confident, readKeys };
}

function poolKeys(c: Candidates, placed: Placed[]): string[] {
  const keys = new Set<string>();
  for (const { row } of placed) keys.add(row.cardKey);
  for (const { row } of c.pool) keys.add(row.cardKey);
  return [...keys];
}

const WIRE_TIERS: readonly Suggestion["tier"][] = ["exact", "prefix", "word", "infix", "fuzzy"];

/** The wire tier's place in WIRE_TIERS. A printed name always says fuzzy. */
export function wireTier(tier: Tier, kind: RowKind): number {
  if (kind === ROW_KIND.printedName) return 4;
  switch (tier) {
    case TIER.exact:
      return 0;
    case TIER.theExact:
    case TIER.aliasTheExact:
    case TIER.prefix:
      return 1;
    case TIER.outOfOrderAll:
    case TIER.word:
    case TIER.outOfOrder:
    case TIER.wordPart:
      return 2;
    case TIER.infix:
      return 3;
    case TIER.acronymTop:
    case TIER.acronym:
    case TIER.fuzzy:
      return 4;
  }
}

interface Counts {
  litFaces: number;
  promoted: boolean;
  strongInOrder: number;
  inOrderOrFolded: number;
}

function isConfident(ranking: Ranking, kept: Placed[], counts: Counts): boolean {
  const { plan } = ranking;
  const tf = plan.typedFolded;
  const ts = plan.typedSpaced;
  const first = kept[0];
  if (first === undefined || first.shared || tf.length < CONFIDENT_LETTERS) return false;
  if (
    plan.joinedByOr &&
    first.tier !== TIER.exact &&
    first.tier !== TIER.theExact &&
    first.tier !== TIER.prefix
  ) {
    return false;
  }
  const next = kept[1];
  const qWordCount = plan.rawWordCount;
  switch (first.tier) {
    case TIER.exact:
      return next === undefined || exactLeads(first, next, kept, tf);
    case TIER.theExact:
    case TIER.aliasTheExact:
      if (next === undefined) return true;
      if (
        next.tier === TIER.theExact ||
        next.tier === TIER.aliasTheExact ||
        next.tier === TIER.acronymTop
      ) {
        return false;
      }
      return next.tier === TIER.prefix ? !isAlias(first.row) && isAlias(next.row) : true;
    case TIER.acronymTop:
    case TIER.acronym:
      return acronymLeads(first, next, tf);
    case TIER.prefix:
      return (
        !counts.promoted &&
        (counts.inOrderOrFolded === 1 ||
          (qWordCount >= 2 && counts.strongInOrder === 1 && first.row.spaced.startsWith(ts)))
      );
    case TIER.word:
      return !counts.promoted && counts.inOrderOrFolded === 1;
    case TIER.infix:
      return !counts.promoted && counts.inOrderOrFolded === 1 && infixLeads(first, kept, tf, ts);
    case TIER.outOfOrderAll:
    case TIER.outOfOrder:
    case TIER.wordPart:
      return !counts.promoted && counts.litFaces === 1;
    case TIER.fuzzy: {
      if (counts.litFaces !== 0 && !counts.promoted) return false;
      const runnerUp = kept.slice(1).find(({ tier }) => tier === TIER.fuzzy);
      return fuzzyLeads(first, runnerUp, tf, ts, qWordCount);
    }
  }
}

function exactLeads(first: Placed, next: Placed, kept: Placed[], tf: string): boolean {
  if (next.tier === TIER.exact) return false;
  if (next.tier !== TIER.prefix) return true;
  if (!isAlias(first.row) && isAlias(next.row)) return true;
  const ep = first.row.prior ?? NO_PRIOR;
  const np = next.row.prior ?? NO_PRIOR;
  if (np >= ep) return true;
  const cleanWhole =
    first.row.rowKind === ROW_KIND.card &&
    tf.length >= 6 &&
    /^[\p{Alphabetic}\p{N}]/u.test(first.row.name);
  if (!cleanWhole) return false;
  const staplePrefix = np <= 1500 && np * 4 < ep;
  const morePopular = kept
    .slice(1)
    .filter(
      ({ tier, row }) => tier === TIER.prefix && !isAlias(row) && (row.prior ?? NO_PRIOR) < ep,
    ).length;
  return !staplePrefix && morePopular < 2;
}

function acronymLeads(first: Placed, next: Placed | undefined, tf: string): boolean {
  if (tf.length < 4) return false;
  const firstPrior = first.row.prior ?? NO_PRIOR;
  if (firstPrior > ACRONYM.confidentMostPrior) return false;
  if (next === undefined) return true;
  if (next.tier !== TIER.acronym && next.tier !== TIER.acronymTop) return true;
  return (next.row.prior ?? NO_PRIOR) >= firstPrior * ACRONYM.confidentLead;
}

function infixLeads(first: Placed, kept: Placed[], tf: string, ts: string): boolean {
  const typed = trigramSet(ts);
  const own = likeness(typed, first.row.spaced);
  let bestWhole = own;
  for (const { row } of kept) {
    const other = likeness(typed, row.spaced);
    if (other > bestWhole) bestWhole = other;
  }
  if (own >= WHOLE_FLOOR && own >= bestWhole) return true;
  const cf = first.row.folded;
  const fd = distances(tf, cf).full;
  const sim = 1 - fd / 100 / Math.max(tf.length, cf.length, 1);
  return tf.length >= 6 && fd <= 100 && sim >= 0.85;
}

function fuzzyLeads(
  first: Placed,
  second: Placed | undefined,
  tf: string,
  ts: string,
  qWordCount: number,
): boolean {
  const meta = first.meta;
  if (meta === null || tf.length < 6) return false;
  let singleWordCost = meta.foldedCost;
  let firstWord: FirstWord | null = null;
  let firstWordLength = 0;
  if (qWordCount === 1 && meta.matchedFirstWord) {
    if (meta.matchedFirstWordStart) return false;
    const nameWord = first.row.spaced.split(" ").find((word) => word !== "") ?? "";
    firstWord = meta.firstWord;
    firstWordLength = nameWord.length;
    const typedWord = ts.split(" ").find((word) => word !== "") ?? tf;
    const { full, prefix, prefixEnd } = distances(typedWord, nameWord);
    singleWordCost = full;
    if (typedWord.length < nameWord.length && prefixEnd < nameWord.length && prefix + 40 <= full) {
      return false;
    }
  }
  const other = second?.meta ?? NO_META;
  const qualMargin = second !== undefined ? meta.qual - other.qual : 1;
  const rankMargin = second !== undefined ? meta.rankKey - other.rankKey : 1;
  const garbleClear =
    qWordCount >= 2 &&
    tf.length >= 12 &&
    meta.foldedLikeness >= 0.82 &&
    meta.wordMatch >= 0.82 &&
    meta.mostShortWordCost <= 140 &&
    qualMargin >= 0.22;
  if (!meta.wholeFoldedMatch && !meta.allWordsCovered && !garbleClear) return false;
  if (
    qWordCount >= 2 &&
    meta.hasExtraWords &&
    meta.mostShortWordCost >= 95 &&
    !meta.wholeFoldedMatch &&
    !garbleClear
  ) {
    return false;
  }
  const qualFloor = tf.length >= 12 && qWordCount >= 2 ? 0.66 : 0.76;
  if (meta.qual < qualFloor) return false;
  if (qWordCount === 1 && !meta.wholeFoldedMatch && meta.wordMatch < 0.74) return false;
  if (qWordCount === 1 && !meta.wholeFoldedMatch) {
    if (firstWord === null) return false;
    if (meta.nameWordCount >= 2) {
      if (firstWord.firstCount > 1 || firstWordLength < 7) return false;
      if (!meta.soundsLikeFirstWord && singleWordCost > 160) return false;
    }
  }
  if (qWordCount === 1 && meta.nameWordCount === 1 && firstWord !== null) {
    const ownPrior =
      first.row.prior === null
        ? MOST_COUNTED
        : Math.min(Math.max(first.row.prior, 0), MOST_COUNTED);
    if (firstWord.firstCount >= 3 && firstWord.firstMinPrior < ownPrior) return false;
  }
  if (second === undefined) return true;
  const wholeCard = first.row.rowKind === ROW_KIND.card;
  const wholeOverPart =
    wholeCard &&
    meta.wholeFoldedMatch &&
    meta.foldedLikeness >= 0.84 &&
    other.foldedLikeness < meta.foldedLikeness - 0.14;
  if (
    qWordCount >= 2 &&
    !wholeOverPart &&
    qualMargin < 0.07 &&
    other.wordMatch >= meta.wordMatch - 0.015
  ) {
    return false;
  }
  if (
    qWordCount === 1 &&
    meta.nameWordCount === 1 &&
    meta.bestSingleCost >= 98 &&
    other.qual >= 0.8 &&
    qualMargin < 0.16
  ) {
    return false;
  }
  const tightWholeLead =
    wholeCard &&
    meta.wholeFoldedMatch &&
    meta.foldedCost <= 100 &&
    other.foldedCost >= meta.foldedCost + 140 &&
    qualMargin >= 0.025;
  const hasMargin =
    qualMargin >= 0.065 ||
    (wholeOverPart && qualMargin > 0) ||
    tightWholeLead ||
    (qualMargin >= 0.025 && rankMargin >= 0.045);
  if (!hasMargin) return false;
  if (qWordCount === 1 && meta.bestSingleCost >= 90) {
    const typed = trigramSet(ts);
    const own = likeness(typed, first.row.spaced);
    const theirs = likeness(typed, second.row.spaced);
    if (theirs >= own - 0.08 && theirs >= 0.45) return false;
  }
  return true;
}
