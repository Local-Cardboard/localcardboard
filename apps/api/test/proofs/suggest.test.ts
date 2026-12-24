// What the name suggester takes for granted in its own steps, checked on every input of a
// bounded domain, or on random ones. LCB_PROOFS=full runs the wider ones.
// Covers src/lib/search/suggest-{distance,keys,plan,rank}.ts. The search daemon's side is
// proved by the Kani harnesses in searchd/src/suggest/**/proofs.rs, and the two languages
// are compared by suggest-twins.test.ts and searchd/tests/suggest_twins.rs.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { foldName, nameAsSpaced } from "@/db/search/daemon-ops";
import {
  distances,
  distancesWithin,
  fullDistance,
  NOT_WITHIN,
  steadyLn,
  type Distances,
} from "@/lib/search/suggest-distance";
import {
  consonantSkeleton,
  deletes1,
  indexRows,
  KEY_KIND,
  KeyPostings,
  keyRange,
  magicPhonetic,
  ROW_KIND,
  suggestKey,
  type KeyKind,
  type NameSource,
} from "@/lib/search/suggest-keys";
import { deletes2, KEY_BITS, planOf, WHOLE_KEY_BITS } from "@/lib/search/suggest-plan";
import {
  rank,
  TIER,
  WORD_LIST,
  wireTier,
  type Candidates,
  type NameRow,
  type Tier,
} from "@/lib/search/suggest-rank";
import { ownCode } from "./own-code";

const FULL = process.env.LCB_PROOFS === "full";
const LIMIT = { timeout: FULL ? 600_000 : 5_000 };
const LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";

// Every word of one letter to `most`, over these letters.
function words(letters: string, most: number): string[] {
  const all: string[] = [];
  let last = [""];
  for (let length = 1; length <= most; length++) {
    last = last.flatMap((word) => [...letters].map((letter) => word + letter));
    for (const word of last) all.push(word);
  }
  return all;
}

// One word for each way letters can repeat in a word: a, aa, ab, aaa, aab, aba, abb, abc...
// Code that only compares a word's letters with each other treats every word as one of these.
function shapes(most: number): string[] {
  const all: string[] = [];
  let last = [{ word: "", used: 0 }];
  for (let length = 1; length <= most; length++) {
    last = last.flatMap(({ word, used }) =>
      Array.from({ length: used + 1 }, (_, i) => ({
        word: word + LETTERS[i]!,
        used: Math.max(used, i + 1),
      })),
    );
    for (const { word } of last) all.push(word);
  }
  return all;
}

// The first few inputs that break a law. Asserting inside a loop of millions is too slow.
class Broken {
  readonly inputs: unknown[] = [];

  unless(holds: boolean, ...input: unknown[]): void {
    if (!holds && this.inputs.length < 5) this.inputs.push(input);
  }
}

function broken(check: (found: Broken) => void): unknown[] {
  const found = new Broken();
  check(found);
  return found.inputs;
}

interface DistanceCode {
  wholeTable(a: string, b: string): Distances;
  boundedWithinBand(a: string, b: string, most: number): Distances;
  fullWithinBand(a: string, b: string, most: number): number;
}
const distanceCode = await ownCode<DistanceCode>("src/lib/search/suggest-distance.ts", {
  names: ["wholeTable", "boundedWithinBand", "fullWithinBand"],
});

describe("edit distances", () => {
  // These letters meet at every cost to swap one for another: 40 (a e), 55 (d t), 60 (a s,
  // e s, e d, s d) and 100.
  const COSTS_APART = "aesdt";
  const bounded = (cost: number, most: number) => (cost <= most ? cost : NOT_WITHIN);

  // Each cost, and each 40 the band's width counts, is a multiple of 5, so budgets between
  // two multiples act alike.
  function checkBand(typed: string[], found: Broken): void {
    const longest = Math.max(...typed.map((word) => word.length));
    const budgets = [19_995, 20_000, 65_535];
    for (let most = 0; most <= longest * 100 + 40; most += 5) budgets.push(most);
    for (const a of typed) {
      for (const b of typed) {
        const whole = distanceCode.wholeTable(a, b);
        for (const most of budgets) {
          const { full, prefix, prefixEnd } = distanceCode.boundedWithinBand(a, b, most);
          found.unless(
            full === bounded(whole.full, most) &&
              prefix === bounded(whole.prefix, most) &&
              (prefix === NOT_WITHIN || prefixEnd === whole.prefixEnd) &&
              distanceCode.fullWithinBand(a, b, most) === full,
            a,
            b,
            most,
          );
        }
      }
    }
  }

  it("cost the same in the band as in the whole table, for short words", () => {
    expect(broken((found) => checkBand(words(COSTS_APART, 2), found))).toEqual([]);
    expect(broken((found) => checkBand(words("aed", 3), found))).toEqual([]);
  });

  it.runIf(FULL)("cost the same in the band as in the whole table, for longer words", LIMIT, () => {
    expect(broken((found) => checkBand(words(COSTS_APART, 4), found))).toEqual([]);
    expect(broken((found) => checkBand(words("aed", 5), found))).toEqual([]);
    expect(broken((found) => checkBand(words("ab", 7), found))).toEqual([]);
  });

  it("cost at least 40 for each letter one text has and the other lacks", LIMIT, () => {
    const missing = (a: string, b: string) =>
      new Set([...a].filter((letter) => !b.includes(letter))).size;
    const typed = words(COSTS_APART, FULL ? 5 : 3);
    const wrong = broken((found) => {
      for (const a of typed) {
        for (const b of FULL ? words(COSTS_APART, 3) : typed) {
          const { full, prefix } = distanceCode.wholeTable(a, b);
          const least = Math.max(missing(a, b), a.length - b.length);
          found.unless(prefix >= 40 * least, a, b);
          found.unless(full >= 40 * Math.max(least, missing(b, a), b.length - a.length), a, b);
        }
      }
    });
    expect(wrong).toEqual([]);
  });

  it("swap two letters for 40, 55, 60 or 100 either way round, and keep one for nothing", () => {
    const wrong = broken((found) => {
      for (const a of LETTERS) {
        for (const b of LETTERS) {
          const cost = distances(a, b).full;
          found.unless(cost === distances(b, a).full, a, b);
          found.unless(a === b ? cost === 0 : [40, 55, 60, 100].includes(cost), a, b, cost);
        }
      }
    });
    expect(wrong).toEqual([]);
  });

  // The band holds 16-bit costs in the daemon, and 9999 stands for no cost.
  it("never cost what stands for no distance, up to the longest texts the band takes", () => {
    const wrong = broken((found) => {
      for (const [a, b] of [
        ["b", "x"],
        ["ab", "xy"],
        ["a", "e"],
        ["aab", "bba"],
      ] as const) {
        for (const m of [1, 2, 60, 188, 189]) {
          for (const n of [1, 2, 23, 24, 62, 63]) {
            const [typed, name] = [a.repeat(m).slice(0, m), b.repeat(n).slice(0, n)];
            const whole = distanceCode.wholeTable(typed, name);
            const got = distances(typed, name);
            found.unless(whole.full <= 100 * Math.max(m, n) && whole.full % 5 === 0, typed, name);
            found.unless(got.full === whole.full && got.prefix === whole.prefix, typed, name);
          }
        }
      }
    });
    expect(wrong).toEqual([]);
  });

  it("fall back to the whole table for longer texts, with the same bound", () => {
    const [long, longer] = ["ab".repeat(40), "abc".repeat(64)];
    for (const [a, b] of [
      [long, long.slice(1)],
      [longer, "abc"],
      ["ae", long],
    ] as const) {
      const whole = distanceCode.wholeTable(a, b);
      expect(distancesWithin(a, b, 0)).toEqual(whole);
      expect(fullDistance(a, b, whole.full)).toBe(whole.full);
      expect(fullDistance(a, b, whole.full - 1)).toBe(NOT_WITHIN);
    }
  });
});

describe("the popularity penalty", () => {
  const UNRANKED = 40_000;

  // rank() takes 0.0065 * steadyLn(prior + 50) from a misspelled name's fit.
  it("rises with every rank, so of two equal fits the more popular card is listed first", () => {
    const wrong = broken((found) => {
      let last = steadyLn(50);
      for (let prior = 1; prior <= (FULL ? 5_000_000 : 200_000); prior++) {
        const next = steadyLn(prior + 50);
        found.unless(next > last, prior);
        last = next;
      }
    });
    expect(wrong).toEqual([]);
  });

  // Holds while EDHREC ranks at most 40,000 cards. It ranked 32,726 in December 2026.
  it("is never more for a ranked card than for an unranked one, up to rank 40,000", () => {
    expect(steadyLn(UNRANKED + 50)).toBeGreaterThan(steadyLn(UNRANKED - 1 + 50));
    const order = (prior: number) => {
      const ranked = nameRow({ rowId: 2, cardKey: "ranked", face: "Boldra", prior });
      const unranked = nameRow({ rowId: 1, cardKey: "unranked", face: "Boldro", prior: null });
      const pool = [unranked, ranked].map((row) => ({ row, score: 1, firstWord: null }));
      return rank(planFor("boldr"), { ...NONE, pool }, false).names.map(({ cardKey }) => cardKey);
    };
    expect(order(UNRANKED - 1)).toEqual(["ranked", "unranked"]);
    expect(order(UNRANKED + 1)).toEqual(["unranked", "ranked"]);
  });
});

interface RankCode {
  soundFirstLetter(word: string): string;
  skeletonFirstLetter(word: string): string;
  cardOrder(a: Placed, b: Placed): number;
  faceOrder(a: Placed, b: Placed): number;
  listOrder(a: Placed, b: Placed): number;
}
interface Placed {
  row: NameRow;
  tier: Tier;
  listedKey: number | null;
}
const rankCode = await ownCode<RankCode>("src/lib/search/suggest-rank.ts", {
  names: ["soundFirstLetter", "skeletonFirstLetter", "cardOrder", "faceOrder", "listOrder"],
});

describe("how a word sounds", () => {
  // The two rankers skip a name whose sound starts with another letter than the typed text's.
  function checkFirstLetters(typed: string[], found: Broken): void {
    for (const word of typed) {
      found.unless(
        rankCode.soundFirstLetter(word) === magicPhonetic(word).slice(0, 1) &&
          rankCode.skeletonFirstLetter(word) === consonantSkeleton(word).slice(0, 1),
        word,
      );
    }
  }

  it("starts with the letter the shortcut gives, for words of up to 3 letters", () => {
    expect(broken((found) => checkFirstLetters(["", ...words(LETTERS, 3)], found))).toEqual([]);
  });

  // Only gh after a vowel is silent and read past, so a word's first sound can come later
  // only after a run of those. b and 1 stand for the letters no rule names.
  it("starts with the letter the shortcut gives, past any silent letters", LIMIT, () => {
    const later = words("gheiaowcy", FULL ? 7 : 4).map((word) => `gh${word}`);
    const silent = words("aeiouyghknpwrsx", FULL ? 5 : 3).map((word) => `igh${word}`);
    expect(broken((found) => checkFirstLetters([...later, ...silent], found))).toEqual([]);
  });

  it.runIf(FULL)("starts with the letter the shortcut gives, for longer words", LIMIT, () => {
    expect(broken((found) => checkFirstLetters(words(LETTERS, 4), found))).toEqual([]);
    const ruled = "aceghiklnoprstuwxyqzdb1";
    expect(broken((found) => checkFirstLetters(words(ruled, 5), found))).toEqual([]);
  });
});

describe("dropped letters", () => {
  const without = (word: string, at: number) => word.slice(0, at) + word.slice(at + 1);
  const eachDropped = (word: string) =>
    new Set(Array.from(word, (_letter, at) => without(word, at)));

  it("give every word one letter shorter once, however a word's letters repeat", LIMIT, () => {
    const wrong = broken((found) => {
      for (const word of shapes(FULL ? 11 : 8)) {
        const dropped = deletes1(word);
        const want = eachDropped(word);
        found.unless(dropped.length === want.size && dropped.every((text) => want.has(text)), word);
      }
    });
    expect(wrong).toEqual([]);
  });

  it("give every word two letters shorter, however a word's letters repeat", LIMIT, () => {
    const wrong = broken((found) => {
      for (const word of shapes(FULL ? 10 : 7).slice(1)) {
        const dropped = new Set(deletes2(word));
        const want = new Set(deletes1(word).flatMap((shorter) => [...eachDropped(shorter)]));
        found.unless(
          dropped.size === want.size && [...dropped].every((text) => want.has(text)),
          word,
        );
      }
    });
    expect(wrong).toEqual([]);
  });

  it("come from a word's first 64 letters, as the daemon's do", () => {
    const long = LETTERS.repeat(2);
    expect(deletes1(long.slice(0, 64))).toHaveLength(64);
    expect(deletes1(long)).toEqual(deletes1(long.slice(0, 64)));
    expect(deletes2(long)).toEqual(deletes2(long.slice(0, 64)));
  });
});

describe("a suggest key", () => {
  const KINDS = Object.values(KEY_KIND);
  const typedText = fc.oneof(
    fc.string({ unit: fc.constantFrom(...LETTERS), maxLength: 70 }),
    fc.string({ unit: "binary", maxLength: 12 }),
  );

  // The split multiply is proved for every hash and byte in verify-invariants/smt/suggest.py.
  it("is 64-bit FNV-1a's first 56 bits under the kind", () => {
    const fnv = (text: string) =>
      new TextEncoder()
        .encode(text)
        .reduce(
          (hash, byte) => BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n),
          0xcbf29ce484222325n,
        );
    fc.assert(
      fc.property(fc.constantFrom(...KINDS), typedText, (kind, text) => {
        const key = (BigInt(kind) << 56n) | BigInt.asUintN(56, fnv(text));
        expect(suggestKey(kind, text)).toBe(key.toString());
      }),
      { numRuns: FULL ? 50_000 : 1_000 },
    );
  });

  it("shares a range with exactly the keys of its kind that start with the same bits", () => {
    const bits = (kind: KeyKind) => KEY_BITS[kind] ?? WHOLE_KEY_BITS;
    const flip = fc.integer({ min: 0, max: 63 });
    fc.assert(
      fc.property(fc.constantFrom(...KINDS), typedText, flip, (kind, text, flipped) => {
        const [low, high] = keyRange(kind, text, bits(kind)).map(BigInt);
        const key = BigInt(suggestKey(kind, text));
        const other = key ^ (1n << BigInt(flipped));
        expect(low! <= key && key <= high!).toBe(true);
        expect(low! <= other && other <= high!).toBe(flipped < 56 - bits(kind));
      }),
      { numRuns: FULL ? 50_000 : 1_000 },
    );
  });
});

describe("key postings", () => {
  type Pair = [text: string, id: number];
  const postingsOf = (pairs: Pair[]) => {
    const postings = new KeyPostings();
    for (const [text, id] of pairs) postings.add(KEY_KIND.trigram, text, id, id * 10);
    return postings;
  };

  // Each part is inserted on its own, so a key in two parts would be stored twice.
  function checkParts(pairs: Pair[], size: number, found: Broken): void {
    const stored: string[] = [];
    const partOf = new Map<string, number>();
    for (const [part, { keys, ids, ranks }] of [...postingsOf(pairs).parts(size)].entries()) {
      keys.forEach((key, i) => {
        found.unless((partOf.get(key) ?? part) === part, pairs.length, size, key);
        partOf.set(key, part);
        stored.push(`${key} ${ids[i]} ${ranks[i]}`);
      });
    }
    const added = pairs.map(
      ([text, id]) => `${suggestKey(KEY_KIND.trigram, text)} ${id} ${id * 10}`,
    );
    found.unless(stored.sort().join() === added.sort().join(), pairs.length, size);
  }

  it("keep every pair once with a key's pairs in one part, for a few in any order", LIMIT, () => {
    const choices = ["sol", "rin", "ing"].flatMap((text): Pair[] => [
      [text, 0],
      [text, 1],
    ]);
    const wrong = broken((found) => {
      let last: Pair[][] = [[]];
      for (let length = 1; length <= (FULL ? 5 : 3); length++) {
        last = last.flatMap((pairs) => choices.map((pair) => [...pairs, pair]));
        for (const pairs of last) {
          for (let size = 1; size <= length + 1; size++) checkParts(pairs, size, found);
        }
      }
    });
    expect(wrong).toEqual([]);
  });

  it("keep every pair past the 65,536 a chunk holds", () => {
    const pairs = Array.from({ length: 65_537 }, (_, i): Pair => [
      LETTERS.slice(i % 20, (i % 20) + 3),
      i,
    ]);
    expect(broken((found) => checkParts(pairs, 50_000, found))).toEqual([]);
  });
});

describe("the order names are ranked in", () => {
  const source = (name: string, more: Partial<NameSource> = {}): NameSource => ({
    cardKey: "00000000-0000-4000-8000-000000000000",
    name,
    face: name,
    folded: "",
    spaced: "",
    nameMatched: "",
    prior: null,
    basicLand: false,
    rowKind: ROW_KIND.card,
    facePlace: null,
    isFront: true,
    sets: 1,
    gameChanger: false,
    ...more,
  });
  const byRank = (sources: NameSource[]) =>
    indexRows(sources)
      .sort((a, b) => a.namedRank - b.namedRank)
      .map(({ name }) => name);

  // Around where UTF-16 and UTF-8 sort differently: the surrogates and what follows them.
  const EDGES = [0x20, 0x41, 0x7f, 0x80, 0x7ff, 0x800, 0xd7ff, 0xe000, 0xffff, 0x10000, 0x10ffff];

  it("puts texts in UTF-8's byte order, as COLLATE C and the daemon do", () => {
    const edges = EDGES.map((point) => String.fromCodePoint(point));
    const pairs = edges.flatMap((first) => edges.map((second) => first + second));
    for (const texts of [edges, pairs]) {
      const bytes = [...texts].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
      expect(byRank([...texts].reverse())).toEqual(bytes);
    }
    function byRank(names: string[]) {
      return indexRows(names.map((name) => source(name)))
        .sort((a, b) => a.namedRank - b.namedRank)
        .map(({ name }) => name);
    }
  });

  it.runIf(FULL)("puts every code point in UTF-8's byte order", LIMIT, async () => {
    const { byCodePoint } = await ownCode<{ byCodePoint(a: string, b: string): number }>(
      "src/lib/search/suggest-keys.ts",
      { names: ["byCodePoint"] },
    );
    const wrong = broken((found) => {
      for (let point = 1; point <= 0x10ffff; point++) {
        if (point === 0xd800) point = 0xe000;
        const before = String.fromCodePoint(point === 0xe000 ? 0xd7ff : point - 1);
        const text = String.fromCodePoint(point);
        found.unless(byCodePoint(before, text) < 0 && byCodePoint(text, before) > 0, point);
      }
    });
    expect(wrong).toEqual([]);
  });

  it("is the same whatever order the names arrive in", () => {
    const sources = [null, 5, 90].flatMap((prior) =>
      ["Bolt", "Bolt // Ice", "Zap"].flatMap((name) =>
        [ROW_KIND.card, ROW_KIND.face, ROW_KIND.flavorName].map((rowKind) =>
          source(name, { prior, rowKind, facePlace: rowKind === ROW_KIND.face ? 1 : null }),
        ),
      ),
    );
    const want = byRank(sources);
    const key = ({ name, prior, rowKind }: NameSource) => `${name} ${prior} ${rowKind}`;
    const ranks = (order: NameSource[]) =>
      new Map(indexRows(order).map((row) => [key({ ...row, basicLand: false }), row.namedRank]));
    const first = ranks(sources);
    expect(new Set(first.values())).toEqual(new Set(sources.keys()));
    fc.assert(
      fc.property(fc.shuffledSubarray(sources, { minLength: sources.length }), (shuffled) => {
        expect(byRank(shuffled)).toEqual(want);
        expect(ranks(shuffled)).toEqual(first);
      }),
      { numRuns: 200 },
    );
  });
});

// The ranker on hand-made lists.
function nameRow(more: Partial<NameRow> = {}): NameRow {
  const face = more.face ?? "Bolder";
  return {
    rowId: 1,
    cardKey: "card",
    name: face,
    face,
    folded: foldName(face),
    spaced: nameAsSpaced(face),
    prior: 1000,
    namedRank: more.rowId ?? 1,
    rowKind: ROW_KIND.card,
    facePlace: null,
    faceLength: face.length,
    isFront: true,
    sets: 1,
    gameChanger: false,
    wordCount: nameAsSpaced(face).split(" ").length,
    ...more,
  };
}

const NONE: Candidates = {
  exact: [],
  prefix: [],
  sharedFaces: [],
  theStripped: [],
  spacedPrefix: false,
  acronyms: [],
  words: [],
  infix: [],
  pool: [],
};

function planFor(text: string) {
  return planOf({
    typedFolded: foldName(text),
    typedSpaced: nameAsSpaced(text),
    readWords: nameAsSpaced(text).split(" ").filter(Boolean),
    markedWords: [],
    joinedByOr: false,
  });
}

describe("the ranker's sort orders", () => {
  type Field = number | null;
  // Each order as the fields it compares, first to last, lowest first and none last.
  const alias = ({ row }: Placed) => Number(row.rowKind >= ROW_KIND.flavorName);
  const highest = ({ listedKey }: Placed) => (listedKey === null ? null : -listedKey);
  const ORDERS = {
    cardOrder: (p: Placed): Field[] => [
      p.tier,
      highest(p),
      alias(p),
      p.row.faceLength,
      p.row.rowKind,
      p.row.facePlace,
      p.row.namedRank,
    ],
    faceOrder: (p: Placed): Field[] => [
      p.row.rowKind,
      p.row.isFront ? 0 : 1,
      p.row.prior,
      p.row.namedRank,
    ],
    listOrder: (p: Placed): Field[] => [p.tier, highest(p), p.row.namedRank],
  };

  // Comparing fields one by one, the last of them unique, is a strict total order, so both
  // languages' sorts give one answer.
  it("compare field by field and end at the unique popularity rank", LIMIT, () => {
    const placed: Placed[] = [];
    for (const tier of [TIER.word, TIER.fuzzy])
      for (const listedKey of [null, -0.5, 0.25])
        for (const rowKind of Object.values(ROW_KIND))
          for (const facePlace of [null, 1, 2])
            for (const isFront of [true, false])
              for (const prior of [null, 0, 7])
                for (const faceLength of [3, 4]) {
                  const row = nameRow({ rowKind, facePlace, isFront, prior, faceLength });
                  placed.push({ row, tier, listedKey });
                }
    // Ranks in another order than the fields', each once.
    placed.forEach(({ row }, i) => (row.namedRank = (i * 7919) % placed.length));
    const byFields = (a: Field[], b: Field[]) => {
      const at = a.findIndex((field, i) => field !== b[i]);
      if (at < 0) return 0;
      return (a[at] ?? Infinity) < (b[at] ?? Infinity) ? -1 : 1;
    };
    const wrong = broken((found) => {
      for (const name of ["cardOrder", "faceOrder", "listOrder"] as const) {
        const fields = placed.map(ORDERS[name]);
        const step = FULL ? 1 : 3;
        for (let i = 0; i < placed.length; i += step) {
          for (let j = 0; j < placed.length; j++) {
            const got = Math.sign(rankCode[name](placed[i]!, placed[j]!));
            found.unless(got === byFields(fields[i]!, fields[j]!), name, i, j);
          }
        }
      }
    });
    expect(wrong).toEqual([]);
  });
});

describe("a suggest plan", () => {
  const lengths = (text: string) => {
    const plan = planFor(text);
    const fuzzy = plan.fuzzy;
    return [
      ...plan.words,
      ...plan.readWords,
      ...(fuzzy?.words ?? []),
      ...(fuzzy?.probes ?? []).map((probe) => probe.text),
      ...(fuzzy?.nameProbes ?? []).map((probe) => probe.text),
    ].map((word) => word.length);
  };

  // An empty text would match every name, or make Postgres refuse the statement.
  it("never looks up an empty word, for every short text", LIMIT, () => {
    const wrong = broken((found) => {
      for (const text of words("a1 ", FULL ? 9 : 6)) {
        if (foldName(text).length < 2) continue;
        const plan = planFor(text);
        found.unless(plan.words.length > 0 && plan.fuzzy!.words.length > 0, text);
        found.unless(Math.min(...lengths(text)) > 0, text);
      }
      for (const text of words(FULL ? LETTERS : "aeghkwxy1", 2)) {
        for (const padded of [text, `${text}x`, `xq${text}gh`]) {
          if (padded.length > 1) found.unless(Math.min(...lengths(padded)) > 0, padded);
        }
      }
    });
    expect(wrong).toEqual([]);
  });

  it("reads the same letters spaced and folded, whatever is typed", LIMIT, () => {
    const character = fc.oneof(
      fc.string({ unit: "binary" }),
      fc.constantFrom(...LETTERS, " ", "'"),
    );
    fc.assert(
      fc.property(fc.array(character, { maxLength: 8 }), (typed) => {
        const text = typed.join("");
        const [folded, spaced] = [foldName(text), nameAsSpaced(text)];
        expect(folded).toMatch(/^[a-z0-9]*$/);
        expect(spaced).toMatch(/^([a-z0-9]+( [a-z0-9]+)*)?$/);
        expect(spaced.replaceAll(" ", "")).toBe(folded);
      }),
      { numRuns: FULL ? 200_000 : 2_000 },
    );
  });
});

describe("an answer", () => {
  const FACES = ["Bolt", "Bolder", "Bolt of Ice", "Solder Bolt", "The Bolt", "Bolt Bender"];
  const row = fc
    .record({
      card: fc.integer({ min: 0, max: 14 }),
      face: fc.constantFrom(...FACES, ...FACES.map((face) => `${face} Two`)),
      rowKind: fc.constantFrom(...Object.values(ROW_KIND)),
      prior: fc.option(fc.integer({ min: 0, max: 40_000 })),
      isFront: fc.boolean(),
      facePlace: fc.option(fc.integer({ min: 1, max: 2 })),
      sets: fc.integer({ min: 0, max: 9 }),
      gameChanger: fc.boolean(),
    })
    .map(({ card, ...more }) => nameRow({ ...more, cardKey: `card ${card}` }));

  // Any rows in any lists, reachable or not. Each list is in popularity order, as fetched.
  const candidates = fc
    .record({
      rows: fc.array(row, { minLength: 1, maxLength: 40 }),
      picks: fc.array(fc.array(fc.nat(39), { maxLength: 40 }), { minLength: 8, maxLength: 8 }),
      spacedPrefix: fc.boolean(),
      flags: fc.array(fc.boolean(), { minLength: 40, maxLength: 40 }),
    })
    .map(({ rows, picks, spacedPrefix, flags }): Candidates => {
      rows.forEach((row, i) => Object.assign(row, { rowId: i, namedRank: i }));
      const list = (k: number) =>
        [...new Set(picks[k]!)].filter((i) => i < rows.length).sort((a, b) => a - b);
      const picked = (k: number) => list(k).map((i) => rows[i]!);
      const lists = Object.values(WORD_LIST);
      return {
        exact: picked(0),
        prefix: picked(1),
        sharedFaces: picked(2),
        theStripped: picked(3),
        spacedPrefix,
        acronyms: list(4).map((i) => ({ row: rows[i]!, spoken: flags[i]! })),
        words: list(5).map((i) => ({ row: rows[i]!, list: lists[i % 4]!, whole: flags[i]! })),
        infix: picked(6),
        pool: list(7).map((i, place) => ({ row: rows[i]!, score: 1000 - place, firstWord: null })),
      };
    });

  const WIRE = ["exact", "prefix", "word", "infix", "fuzzy"];

  it("lists at most ten names, each card and face once, best tiers first", LIMIT, () => {
    const typed = fc.constantFrom("bo", "bol", "bolt", "boldr", "bolt ice", "solder blot", "tbt");
    fc.assert(
      fc.property(typed, candidates, fc.boolean(), (text, lists, every) => {
        const { names, confident } = rank(planFor(text), lists, every);
        const rows = [...lists.pool, ...lists.words, ...lists.acronyms]
          .map((hit) => hit.row)
          .concat(lists.exact, lists.prefix, lists.sharedFaces, lists.theStripped, lists.infix);
        const faceKeys = names.map(({ cardKey, name, face }) => {
          const kinds = rows
            .filter((row) => row.cardKey === cardKey && row.name === name && row.face === face)
            .map((row) => row.rowKind >= ROW_KIND.flavorName);
          return new Set(kinds).size === 1 ? `${kinds[0]} ${face}` : `${cardKey} ${face}`;
        });
        expect(names.length).toBeLessThanOrEqual(10);
        expect(new Set(names.map(({ cardKey }) => cardKey)).size).toBe(names.length);
        expect(new Set(faceKeys).size).toBe(names.length);
        const tiers = names.map(({ tier }) => WIRE.indexOf(tier));
        expect(tiers).toEqual([...tiers].sort((a, b) => a - b));
        if (confident) expect(names.length > 0 && foldName(text).length >= 3).toBe(true);
      }),
      { numRuns: FULL ? 100_000 : 500 },
    );
  });

  // With ten names starting with the typed text the ranker reads no other list. Any name it
  // would add ranks below those, except an acronym of a popular card, which it checks first.
  it("is the same when the ranker stops at ten names", LIMIT, async () => {
    const slow = await ownCode<{ rank: typeof rank }>("src/lib/search/suggest-rank.ts", {
      names: [],
      without: ["early.litFaces >= MOST_NAMES", "false"],
    });
    const names = fc.record({
      starting: fc.integer({ min: 7, max: 13 }),
      aliases: fc.integer({ min: 0, max: 4 }),
      acronyms: fc.array(fc.integer({ min: 0, max: 9 }), { maxLength: 3 }),
      holding: fc.integer({ min: 0, max: 3 }),
      exact: fc.integer({ min: 0, max: 1 }),
      first: fc.integer({ min: 0, max: 5 }),
      scale: fc.constantFrom(1, 40, 3000),
    });
    let stopped = 0;
    fc.assert(
      fc.property(names, ({ starting, aliases, acronyms, holding, exact, first, scale }) => {
        const faces = [
          ...acronyms.map((sets) => ({ face: `Swords to Otters ${sets}`, sets })),
          ...Array.from({ length: starting }, (_, i) => ({ face: `Stone${i} Wall` })),
          ...Array.from({ length: aliases }, (_, i) => ({
            face: `Stork${i}`,
            rowKind: ROW_KIND.flavorName,
          })),
          ...Array.from({ length: holding }, (_, i) => ({ face: `Old Stone${i}` })),
          ...Array.from({ length: exact }, () => ({ face: "Sto" })),
        ];
        const rows = faces
          .map((row, i) =>
            nameRow({ ...row, cardKey: `card ${i}`, prior: ((i + first) % faces.length) * scale }),
          )
          .sort((a, b) => a.prior! - b.prior!);
        rows.forEach((row, i) => Object.assign(row, { rowId: i, namedRank: i }));
        const holds = rows.filter(({ folded }) => folded.includes("sto"));
        const plan = planFor("sto");
        const lists: Candidates = {
          ...NONE,
          exact: holds.filter(({ folded }) => folded === "sto"),
          prefix: holds.filter(({ folded }) => folded.startsWith("sto") && folded !== "sto"),
          spacedPrefix: true,
          acronyms: rows
            .filter(({ face }) => face.startsWith("Swords"))
            .map((row) => ({ row, spoken: false })),
          words: holds
            .filter(({ spaced }) => ` ${spaced}`.includes(" sto"))
            .map((row) => ({ row, list: WORD_LIST.one, whole: row.folded === "sto" })),
          infix: holds,
        };
        expect(rank(plan, lists, false)).toEqual(slow.rank(plan, lists, false));
        stopped += Number(starting >= 10);
      }),
      { numRuns: FULL ? 50_000 : 500 },
    );
    expect(stopped).toBeGreaterThan(100);
  });

  it("isn't confident of a name two cards share", () => {
    for (const rowKind of [ROW_KIND.card, ROW_KIND.face]) {
      const exact = [1, 2].map((rowId) => nameRow({ rowId, cardKey: `card ${rowId}`, rowKind }));
      const { names, confident } = rank(planFor("bolder"), { ...NONE, exact }, false);
      expect(names).toHaveLength(1);
      expect(confident).toBe(false);
    }
  });

  it("gives each tier and kind of name one place on the wire", () => {
    for (const tier of Object.values(TIER)) {
      expect(wireTier(tier, ROW_KIND.printedName)).toBe(4);
      for (const kind of [ROW_KIND.card, ROW_KIND.face, ROW_KIND.flavorName]) {
        expect(WIRE[wireTier(tier, kind)]).toBeDefined();
      }
    }
    expect(wireTier(TIER.exact, ROW_KIND.card)).toBe(0);
  });
});
