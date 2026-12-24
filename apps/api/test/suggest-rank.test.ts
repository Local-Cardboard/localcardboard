import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { foldName, nameAsSpaced } from "@/db/search/daemon-ops";
import {
  distances,
  distancesWithin,
  fullDistance,
  NOT_WITHIN,
} from "@/lib/search/suggest-distance";
import { ROW_KIND, type RowKind } from "@/lib/search/suggest-keys";
import { planOf } from "@/lib/search/suggest-plan";
import {
  rank,
  TIER,
  WORD_LIST,
  wireTier,
  type Candidates,
  type NameRow,
} from "@/lib/search/suggest-rank";

// The ranker on hand-made lists, with no database. Postgres and the search daemon fetch
// these lists, and both rank them with these steps.
let rows = 0;

function nameRow(
  name: string,
  { card = name, prior = 1000, kind = ROW_KIND.card as RowKind, face = name } = {},
): NameRow {
  rows++;
  return {
    rowId: rows,
    cardKey: card,
    name,
    face,
    folded: foldName(face),
    spaced: nameAsSpaced(face),
    prior,
    namedRank: rows,
    rowKind: kind,
    facePlace: null,
    faceLength: face.length,
    isFront: true,
    sets: 1,
    gameChanger: false,
    wordCount: nameAsSpaced(face).split(" ").length,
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

const listed = (ranked: ReturnType<typeof rank>) =>
  ranked.names.map(({ name, tier }) => `${name} ${tier}`);

describe("rank", () => {
  it.each([
    [600, true],
    [10, false],
  ])(
    "lists the whole name before a more popular one starting it, sure unless that one is a staple (prior %i)",
    (prior, confident) => {
      const solRing = nameRow("Sol Ring", { prior: 900 });
      const solRingDrake = nameRow("Sol Ring Drake", { prior });
      const ranked = rank(
        planFor("sol ring"),
        {
          ...NONE,
          exact: [solRing],
          prefix: [solRingDrake, solRing],
          spacedPrefix: true,
        },
        false,
      );
      expect(listed(ranked)).toEqual(["Sol Ring exact", "Sol Ring Drake prefix"]);
      expect(ranked.confident).toBe(confident);
    },
  );

  it("lists a card once when its card and face rows both match", () => {
    const card = nameRow("Fire // Ice", { card: "fire-ice" });
    const face = nameRow("Fire // Ice", {
      card: "fire-ice",
      face: "Fire",
      kind: ROW_KIND.face,
    });
    const ranked = rank(planFor("fire"), { ...NONE, exact: [face], prefix: [face, card] }, false);
    expect(ranked.names.map(({ cardKey }) => cardKey)).toEqual(["fire-ice"]);
  });

  it("says fuzzy for a name only printed in another language", () => {
    const printed = nameRow("Brainstorm", {
      face: "Lluvia de ideas",
      kind: ROW_KIND.printedName,
    });
    const ranked = rank(planFor("lluvia de ideas"), { ...NONE, exact: [printed] }, false);
    expect(listed(ranked)).toEqual(["Brainstorm fuzzy"]);
    expect(wireTier(TIER.exact, ROW_KIND.printedName)).toBe(4);
    expect(wireTier(TIER.exact, ROW_KIND.card)).toBe(0);
  });

  it("lists names holding the typed words in order before more popular ones out of order", () => {
    const inOrder = nameRow("Jace, the Mind Sculptor", { prior: 5000 });
    const outOfOrder = nameRow("Sculptor of the Mind", { prior: 20 });
    const ranked = rank(
      planFor("mind sculptor"),
      {
        ...NONE,
        words: [
          { row: outOfOrder, list: WORD_LIST.outOfOrder, whole: true },
          { row: inOrder, list: WORD_LIST.word, whole: true },
        ],
      },
      false,
    );
    expect(listed(ranked)).toEqual(["Jace, the Mind Sculptor word", "Sculptor of the Mind word"]);
  });

  it("finds a name typed with two letters swapped, and is sure of it", () => {
    const brainstorm = nameRow("Brainstorm", { prior: 5 });
    const brainstormer = nameRow("Brain Stormer", { prior: 4000 });
    const ranked = rank(
      planFor("brainstrom"),
      {
        ...NONE,
        pool: [
          { row: brainstorm, score: 900, firstWord: null },
          { row: brainstormer, score: 400, firstWord: null },
        ],
      },
      false,
    );
    expect(listed(ranked)[0]).toBe("Brainstorm fuzzy");
    expect(ranked.confident).toBe(true);
  });

  it("lists ten cards, however many close names the first ones have", () => {
    const closest = Array.from({ length: 9 }, (_, n) => `Brainstorm ${n}`);
    const faces = closest.flatMap((card) =>
      [..."abcd"].map((end) => nameRow(card, { face: `${card}${end}`, kind: ROW_KIND.face })),
    );
    const last = nameRow("Brainy Storm", { prior: 30_000 });
    const pool = [...faces, last].map((row) => ({ row, score: 500, firstWord: null }));
    const ranked = rank(planFor("brainstrom"), { ...NONE, pool }, false);
    expect(ranked.names.map(({ name }) => name)).toEqual([...closest, "Brainy Storm"]);
  });

  it("reads every card it scored only when asked for every one", () => {
    const listedRow = nameRow("Counterspell");
    const scored = nameRow("Counterflux", { prior: 90_000 });
    const candidates: Candidates = {
      ...NONE,
      exact: [listedRow],
      prefix: [listedRow],
      pool: [{ row: scored, score: 10, firstWord: null }],
    };
    const plan = planFor("counterspell");
    expect(rank(plan, candidates, true).readKeys).toEqual(["Counterspell", "Counterflux"]);
    expect(rank(plan, candidates, false).names.map(({ name }) => name)).toEqual(["Counterspell"]);
  });

  it("ranks nothing under two letters", () => {
    const x = nameRow("X");
    expect(rank(planFor("x"), { ...NONE, exact: [x] }, true)).toEqual({
      syntax: false,
      names: [],
      confident: false,
      readKeys: [],
    });
  });
});

describe("suggest-distance", () => {
  it("keeps adjacent swaps under tight bounds", () => {
    expect(fullDistance("brainstrom", "brainstorm", 60)).toBe(60);
    expect(fullDistance("brainstrom", "brainstorm", 59)).toBe(NOT_WITHIN);
    expect(distancesWithin("brainstrom", "brainstorm", 60)).toEqual({
      full: 60,
      prefix: 60,
      prefixEnd: 10,
    });
    expect(distancesWithin("brianstrom", "brainstorm", 150)).toEqual({
      full: 120,
      prefix: 120,
      prefixEnd: 10,
    });
    expect(fullDistance("brianstrom", "brainstorm", 120)).toBe(120);
    expect(fullDistance("brianstrom", "brainstorm", 119)).toBe(NOT_WITHIN);
    expect(fullDistance("ab", "ba", 60)).toBe(60);
    expect(fullDistance("ab", "ba", 59)).toBe(NOT_WITHIN);
  });

  it("matches the unbounded table whenever a pair fits within the bound", () => {
    const word = fc.string({ unit: fc.constantFrom(..."abcdrstoee"), minLength: 1, maxLength: 12 });
    fc.assert(
      fc.property(word, word, fc.integer({ min: 0, max: 400 }), (a, b, bound) => {
        const exact = distances(a, b);
        const wantFull = exact.full <= bound ? exact.full : NOT_WITHIN;
        const wantPrefix = exact.prefix <= bound ? exact.prefix : NOT_WITHIN;
        expect(fullDistance(a, b, bound)).toBe(wantFull);
        const got = distancesWithin(a, b, bound);
        expect(got.full).toBe(wantFull);
        expect(got.prefix).toBe(wantPrefix);
        if (wantPrefix !== NOT_WITHIN) expect(got.prefixEnd).toBe(exact.prefixEnd);
      }),
      { numRuns: 1000 },
    );
  });
});
