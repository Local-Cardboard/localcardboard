// What the name suggester looks up for a typed text. Postgres
// (src/db/search/suggest-candidates.ts) and the search daemon (searchd/src/suggest/) each
// fetch the same lists from it, and src/lib/search/suggest-rank.ts ranks them. Each list is
// "the first N names in popularity order that pass a test", so both fetch the same names.

import {
  britishNormalize,
  consonantSkeleton,
  deletes1,
  KEY_KIND,
  keyRange,
  magicPhonetic,
  type KeyKind,
} from "./suggest-keys";

export interface SuggestQuery {
  typedFolded: string;
  typedSpaced: string;
  readWords: string[];
  markedWords: string[];
  joinedByOr: boolean;
}

export const LIST_SIZE = {
  prefix: 64,
  words: 64,
  outOfOrder: 32,
  infix: 32,
  infixLooked: 400,
  twoLetterInfix: 64,
  fuzzyPool: 64,
} as const;

export const ACRONYM_LETTERS = { fewest: 3, most: 6 } as const;

const FUZZY_WORDS = 8;

const STOPWORDS = new Set([
  "the",
  "of",
  "to",
  "and",
  "in",
  "at",
  "on",
  "for",
  "a",
  "by",
  "with",
  "from",
  "into",
]);

export const isStopword = (word: string) => STOPWORDS.has(word);

// How a word probe finds vocabulary words: the word itself, words it starts (up to a
// count, in word order, longer than it or of any length), or words under a hashed key.
export const PROBE = { word: 0, longer: 1, starting: 2, key: 3 } as const;
export type ProbeHow = (typeof PROBE)[keyof typeof PROBE];

export interface WordProbe {
  word: number;
  spelling: number;
  how: ProbeHow;
  text: string;
  low: string;
  high: string;
  most: number;
  strength: number;
  strong: boolean;
  // Skipped when the spelling is itself a vocabulary word.
  unlessWord: boolean;
  // Skipped when the spelling's strong finds reach this many. 0 never skips.
  strongBelow: number;
  // A stopword's probes stop at the word itself when other typed words aren't stopwords.
  stopword: boolean;
  // The second spelling's probes run only when the British spelling found nothing strong.
  second: boolean;
}

// How a whole-name probe finds names: those folded the same, those under a hashed name key,
// a vocabulary word's names, or the names of vocabulary words under a hashed word key.
export const NAME_PROBE = { folded: 0, nameKey: 1, word: 2, wordKey: 3 } as const;
export type NameProbeHow = (typeof NAME_PROBE)[keyof typeof NAME_PROBE];

export interface NameProbe {
  how: NameProbeHow;
  text: string;
  low: string;
  high: string;
  mostWords: number;
  mostNames: number;
  weight: number;
}

export interface FuzzyPlan {
  words: string[];
  probes: WordProbe[];
  nameProbes: NameProbe[];
  stopwordWords: boolean[];
  anyNonStop: boolean;
  lastWordPrefix: string | null;
}

export interface SuggestPlan {
  typedFolded: string;
  typedSpaced: string;
  words: string[];
  rawWordCount: number;
  readWords: string[];
  markedWords: string[];
  joinedByOr: boolean;
  acronymKey: string | null;
  trigramKeys: string[];
  fuzzy: FuzzyPlan | null;
}

export const NO_LIMIT = 1_000_000;

// The strength of a typed word found as it is.
export const WHOLE_WORD_STRENGTH = 100;

// Weights of a name found by its whole folded text, in millionths. A word's weight is its
// strength in hundredths times its rarity in ten-thousandths, also millionths.
const NAME_WEIGHT = {
  folded: 16_000_000,
  nameDelete: 13_000_000,
  word: 14_000_000,
  wordDelete: 12_000_000,
  deleteFolded: 13_000_000,
  deleteNameDelete: 11_000_000,
  deleteWord: 12_000_000,
  deleteWordDelete: 10_500_000,
  namePhonetic: 11_500_000,
  wordPhonetic: 11_000_000,
  nameSkeleton: 10_500_000,
  wordSkeleton: 10_000_000,
} as const;

export const COVERED_WORD_BONUS = 3_200_000;
export const LAST_WORD_BONUS = 7_500_000;

// How many leading bits of a hashed key a lookup compares, per key kind. The daemon keeps
// only these bits, so Postgres compares no more.
export const KEY_BITS: Partial<Record<KeyKind, number>> = {
  [KEY_KIND.wordDelete]: 30,
  [KEY_KIND.prefixDelete]: 30,
  [KEY_KIND.wordPhonetic]: 28,
  [KEY_KIND.wordSkeleton]: 28,
  [KEY_KIND.skeletonDelete]: 29,
  [KEY_KIND.nameDelete]: 29,
  [KEY_KIND.namePhonetic]: 28,
  [KEY_KIND.nameSkeleton]: 28,
};

// Trigram and acronym keys compare the whole hash.
export const WHOLE_KEY_BITS = 56;

const rangeOf = (kind: KeyKind, text: string) =>
  keyRange(kind, text, KEY_BITS[kind] ?? WHOLE_KEY_BITS);

/** The typed words, each once, in the order first typed. */
export function uniqueWords(spaced: string): string[] {
  return [...new Set(spaced.split(" ").filter((word) => word !== ""))];
}

export function planOf(query: SuggestQuery): SuggestPlan {
  const { typedFolded: tf, typedSpaced: ts, markedWords, joinedByOr } = query;
  const words = uniqueWords(ts);
  const rawWordCount = ts.split(" ").filter((word) => word !== "").length;
  const checksReadWords =
    query.readWords.length !== words.length || query.readWords.some((word, i) => word !== words[i]);
  const readWords = checksReadWords ? [...new Set(query.readWords.filter(Boolean))] : [];
  const acronymFits =
    !joinedByOr && tf.length >= ACRONYM_LETTERS.fewest && tf.length <= ACRONYM_LETTERS.most;
  const trigrams = new Set<string>();
  for (let i = 0; i + 3 <= tf.length; i++) trigrams.add(tf.slice(i, i + 3));
  return {
    typedFolded: tf,
    typedSpaced: ts,
    words,
    rawWordCount,
    readWords,
    markedWords,
    joinedByOr,
    acronymKey: acronymFits ? rangeOf(KEY_KIND.acronym, tf)[0] : null,
    trigramKeys: [...trigrams].map((trigram) => rangeOf(KEY_KIND.trigram, trigram)[0]),
    fuzzy: joinedByOr || tf.length < 2 ? null : fuzzyPlan(tf, words),
  };
}

function fuzzyPlan(tf: string, allWords: string[]): FuzzyPlan {
  const words = allWords.slice(0, FUZZY_WORDS);
  const anyNonStop = words.some((word) => !isStopword(word) && word.length >= 3);
  const probes: WordProbe[] = [];
  words.forEach((word, w) => {
    spellingsOf(word).forEach((text, spelling) =>
      probes.push(...spellingProbes(text, w, spelling, words.length, anyNonStop)),
    );
  });
  const last = words.at(-1)!;
  return {
    words,
    probes,
    nameProbes: spellingsOf(tf).flatMap((text) => nameProbes(text, words.length)),
    stopwordWords: words.map(isStopword),
    anyNonStop,
    lastWordPrefix: words.length >= 2 && last.length <= 4 ? last : null,
  };
}

// The American spelling first. Names are looked up as printed, most in that spelling and a
// few in British.
function spellingsOf(text: string): string[] {
  const american = britishNormalize(text);
  return american === null ? [text] : [american, text];
}

function spellingProbes(
  text: string,
  word: number,
  spelling: number,
  wordCount: number,
  anyNonStop: boolean,
): WordProbe[] {
  const isLast = word + 1 === wordCount;
  const probes: WordProbe[] = [];
  const base = {
    word,
    spelling,
    low: "0",
    high: "0",
    most: NO_LIMIT,
    strong: false,
    unlessWord: false,
    strongBelow: 0,
    stopword: isStopword(text) && anyNonStop,
    second: spelling === 1,
  };
  const add = (probe: Partial<WordProbe> & Pick<WordProbe, "how" | "text" | "strength">) =>
    probes.push({ ...base, ...probe });
  const addKey = (
    kind: KeyKind,
    keyText: string,
    strength: number,
    more: Partial<WordProbe> = {},
  ) => {
    const [low, high] = rangeOf(kind, keyText);
    add({ how: PROBE.key, text: keyText, low, high, strength, ...more });
  };
  probes.push({
    ...base,
    how: PROBE.word,
    text,
    strength: WHOLE_WORD_STRENGTH,
    strong: true,
    stopword: false,
    second: false,
  });
  const l = text.length;
  if (l >= 3) {
    add({ how: PROBE.longer, text, strength: 80, most: l >= 5 ? 36 : l === 4 ? 24 : 14 });
    if (l >= 8)
      add({
        how: PROBE.starting,
        text: text.slice(0, 7),
        strength: 72,
        most: 20,
        unlessWord: true,
      });
    addKey(KEY_KIND.wordDelete, text, 86, { strong: true });
    for (const deleted of deletes1(text)) {
      add({ how: PROBE.word, text: deleted, strength: 86, strong: true });
      addKey(KEY_KIND.wordDelete, deleted, 78, { strong: true });
    }
  }
  if (l >= 5) {
    const start = l <= 6 ? text : text.slice(0, 6);
    addKey(KEY_KIND.prefixDelete, start, 72, { strong: true, unlessWord: !isLast });
    for (const deleted of deletes1(start)) {
      addKey(KEY_KIND.prefixDelete, deleted, 68, { unlessWord: true });
    }
  }
  if (l >= 3) {
    const sound = magicPhonetic(text);
    if (sound.length >= 2) {
      addKey(KEY_KIND.wordPhonetic, sound, 83, { strong: true });
      if (sound.length >= 4) {
        for (const deleted of deletes1(sound)) {
          addKey(KEY_KIND.wordPhonetic, deleted, 66, { unlessWord: true });
        }
      }
    }
    const skeleton = consonantSkeleton(text);
    if (skeleton.length >= 3) {
      addKey(KEY_KIND.wordSkeleton, skeleton, 74, { strong: true });
      addKey(KEY_KIND.skeletonDelete, skeleton, 60, { unlessWord: true });
      if (skeleton.length >= 4) {
        for (const deleted of deletes1(skeleton)) {
          addKey(KEY_KIND.wordSkeleton, deleted, 60, { unlessWord: true });
          const strongBelow = wordCount === 1 ? 0 : 6;
          addKey(KEY_KIND.skeletonDelete, deleted, 58, { unlessWord: true, strongBelow });
        }
      }
    }
  }
  if (l >= 6 && l <= 14) {
    for (const deleted of deletes2(text))
      addKey(KEY_KIND.wordDelete, deleted, 60, { strongBelow: 2 });
  }
  return probes;
}

/** Each text with two letters left out, once per pair of places, like deletes1. */
export function deletes2(word: string): string[] {
  const kept = word.slice(0, 64);
  const out: string[] = [];
  for (let i = 0; i < kept.length; i++) {
    if (i > 0 && kept[i] === kept[i - 1]) continue;
    for (let j = i + 1; j < kept.length; j++) {
      if (j > i + 1 && kept[j] === kept[j - 1]) continue;
      out.push(kept.slice(0, i) + kept.slice(i + 1, j) + kept.slice(j + 1));
    }
  }
  return out;
}

function nameProbes(folded: string, wordCount: number): NameProbe[] {
  if (folded.length < 4 || folded.length > 36) return [];
  const probes: NameProbe[] = [];
  const several = wordCount >= 2;
  const plain = { low: "0", high: "0", mostWords: NO_LIMIT, mostNames: NO_LIMIT };
  const keyed = (kind: KeyKind, text: string) => {
    const [low, high] = rangeOf(kind, text);
    return { text, low, high };
  };
  probes.push({ ...plain, how: NAME_PROBE.folded, text: folded, weight: NAME_WEIGHT.folded });
  probes.push({
    ...plain,
    how: NAME_PROBE.nameKey,
    ...keyed(KEY_KIND.nameDelete, folded),
    weight: NAME_WEIGHT.nameDelete,
  });
  if (several && folded.length <= 24) {
    probes.push({ ...plain, how: NAME_PROBE.word, text: folded, weight: NAME_WEIGHT.word });
    probes.push({
      ...plain,
      how: NAME_PROBE.wordKey,
      ...keyed(KEY_KIND.wordDelete, folded),
      mostNames: 48,
      weight: NAME_WEIGHT.wordDelete,
    });
  }
  if (folded.length <= 20) {
    for (const deleted of deletes1(folded)) {
      probes.push({
        ...plain,
        how: NAME_PROBE.folded,
        text: deleted,
        weight: NAME_WEIGHT.deleteFolded,
      });
      probes.push({
        ...plain,
        how: NAME_PROBE.nameKey,
        ...keyed(KEY_KIND.nameDelete, deleted),
        weight: NAME_WEIGHT.deleteNameDelete,
      });
      if (several) {
        probes.push({
          ...plain,
          how: NAME_PROBE.word,
          text: deleted,
          mostNames: 32,
          weight: NAME_WEIGHT.deleteWord,
        });
        probes.push({
          ...plain,
          how: NAME_PROBE.wordKey,
          ...keyed(KEY_KIND.wordDelete, deleted),
          mostNames: 20,
          weight: NAME_WEIGHT.deleteWordDelete,
        });
      }
    }
  }
  const sound = magicPhonetic(folded);
  if (sound.length >= 3) {
    probes.push({
      ...plain,
      how: NAME_PROBE.nameKey,
      ...keyed(KEY_KIND.namePhonetic, sound),
      mostNames: 32,
      weight: NAME_WEIGHT.namePhonetic,
    });
    if (several) {
      probes.push({
        how: NAME_PROBE.wordKey,
        ...keyed(KEY_KIND.wordPhonetic, sound),
        mostWords: 12,
        mostNames: 24,
        weight: NAME_WEIGHT.wordPhonetic,
      });
    }
  }
  const skeleton = consonantSkeleton(folded);
  if (skeleton.length >= 3) {
    probes.push({
      ...plain,
      how: NAME_PROBE.nameKey,
      ...keyed(KEY_KIND.nameSkeleton, skeleton),
      mostNames: 32,
      weight: NAME_WEIGHT.nameSkeleton,
    });
    if (several) {
      probes.push({
        how: NAME_PROBE.wordKey,
        ...keyed(KEY_KIND.wordSkeleton, skeleton),
        mostWords: 12,
        mostNames: 24,
        weight: NAME_WEIGHT.wordSkeleton,
      });
    }
  }
  return probes;
}
