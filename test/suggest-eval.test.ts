import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { Suggestion, SuggestResponse } from "@/lib/search/suggest-types";
import {
  checkNames,
  GROUPS,
  loadGoldenList,
  readGoldenList,
  scoreSuggest,
  suggestNothing,
  type GoldenEntry,
  type ScoreName,
  type Scores,
} from "@/tools/suggest-eval";
import { database, searchData } from "./search-data";
import { extrasLines, extrasSetLines, searchLines } from "./search-fixtures";

const golden = await loadGoldenList();

describe("the golden list", () => {
  it("has tuning and held-out entries in every group", () => {
    const groupsWith = (heldOut: boolean) =>
      new Set(
        golden.filter((entry) => Boolean(entry.heldOut) === heldOut).map(({ group }) => group),
      );
    expect([...groupsWith(false)].sort()).toEqual(Object.keys(GROUPS).sort());
    expect([...groupsWith(true)].sort()).toEqual(Object.keys(GROUPS).sort());
  });

  it("holds out about a fifth of its entries", () => {
    const share = golden.filter((entry) => entry.heldOut).length / golden.length;
    expect(share).toBeGreaterThanOrEqual(0.15);
    expect(share).toBeLessThanOrEqual(0.25);
  });

  it("types each text once, whatever its capitals and outer spaces", () => {
    const texts = golden.map((entry) => entry.text.trim().toLowerCase());
    expect(texts.filter((text, i) => texts.indexOf(text) !== i)).toEqual([]);
  });
});

describe("reading a golden list", () => {
  const plain = { text: "bolt", name: "Lightning Bolt", mode: "name", confident: false };

  it("reads a list of entries", () => {
    expect(readGoldenList([{ ...plain, group: "ambiguous", heldOut: true }])).toEqual([
      { ...plain, group: "ambiguous", heldOut: true },
    ]);
  });

  it.each([
    ["a group it doesn't list", { ...plain, group: "middles" }],
    ["a field it doesn't know", { ...plain, group: "ambiguous", expected: "Lightning Bolt" }],
    ["syntax with a card", { ...plain, mode: "syntax", group: "syntax" }],
    [
      "confidence about no card",
      { ...plain, name: null, confident: "either", group: "two-letters" },
    ],
    ["heldOut: false", { ...plain, group: "ambiguous", heldOut: false }],
  ])("refuses %s", (_, bad) => {
    expect(() => readGoldenList([bad])).toThrow();
  });
});

function answering(answers: Record<string, SuggestResponse>) {
  return async (text: string) => answers[text] ?? { mode: "syntax" };
}

const named = (confident: boolean, ...names: string[]): SuggestResponse => ({
  mode: "name",
  query: "",
  confident,
  names: names.map((name): Suggestion => ({ name, face: name, cardKey: name, tier: "prefix" })),
});

const entry = (fields: Partial<GoldenEntry> & Pick<GoldenEntry, "text" | "group">) =>
  readGoldenList([{ name: null, mode: "name", confident: false, ...fields }])[0]!;

describe("scoring a suggest", () => {
  const list = [
    entry({ text: "sol ring", name: "Sol Ring", confident: true, group: "exact" }),
    entry({ text: "bolt", name: "Lightning Bolt", group: "ambiguous" }),
    entry({ text: "tarmogyf", name: "Tarmogoyf", confident: true, group: "typo-missing" }),
    entry({ text: "t:goblin", mode: "syntax", group: "syntax" }),
    entry({ text: "-bolt", mode: "syntax", group: "syntax" }),
    entry({ text: "lightning", neverSuggested: ["Lightning"], group: "never-suggested" }),
    entry({
      text: "brainstrom",
      name: "Brainstorm",
      confident: "either",
      group: "typo-swapped",
      heldOut: true,
    }),
    entry({
      text: "treasure",
      neverSuggested: ["Treasure"],
      group: "never-suggested",
      heldOut: true,
    }),
  ];

  const suggest = answering({
    "sol ring": named(true, "Sol Ring"),
    bolt: named(true, "Lightning Bolt", "Firebolt"),
    tarmogyf: named(
      false,
      "Tarmogoyf Nest",
      "Lhurgoyf",
      "Nethergoyf",
      "Barrowgoyf",
      "Pyrogoyf",
      "Tarmogoyf",
    ),
    "-bolt": named(false),
    lightning: named(false, "Lightning Greaves", "Lightning"),
    brainstrom: named(true, "Brainstone", "Brainstorm"),
    treasure: named(false, "Treasure Cruise"),
  });

  it("scores the tuning entries", async () => {
    const { tuning } = await scoreSuggest(list, suggest);
    expect(tuning).toEqual({
      entries: 6,
      top1: { value: 2 / 3, of: 3 },
      recallAt5: { value: 2 / 3, of: 3 },
      meanReciprocalRank: { value: expect.closeTo((1 + 1 + 1 / 6) / 3), of: 3 },
      confidentPrecision: { value: 1 / 2, of: 2 },
      confidentCoverage: { value: 1 / 2, of: 2 },
      mode: { value: 5 / 6, of: 6 },
      keptOut: { value: 0, of: 1 },
    } satisfies Scores);
  });

  it("scores the held-out entries apart", async () => {
    const { heldOut } = await scoreSuggest(list, suggest);
    expect(heldOut).toEqual({
      entries: 2,
      top1: { value: 0, of: 1 },
      recallAt5: { value: 1, of: 1 },
      meanReciprocalRank: { value: 1 / 2, of: 1 },
      confidentPrecision: { value: 0, of: 1 },
      confidentCoverage: { value: null, of: 0 },
      mode: { value: 1, of: 2 },
      keptOut: { value: 1, of: 1 },
    } satisfies Scores);
  });

  it("scores each group on its tuning entries", async () => {
    const { byGroup } = await scoreSuggest(list, suggest);
    expect(Object.keys(byGroup)).toEqual(Object.keys(GROUPS));
    expect(byGroup.syntax.mode).toEqual({ value: 1 / 2, of: 2 });
    expect(byGroup.syntax.top1).toEqual({ value: null, of: 0 });
    expect(byGroup["typo-swapped"].mode).toEqual({ value: null, of: 0 });
  });
});

const FLOORS: Record<ScoreName, number> = {
  top1: 0,
  recallAt5: 0,
  meanReciprocalRank: 0,
  confidentPrecision: 0,
  confidentCoverage: 0,
  mode: 0,
  keptOut: 0,
};

describe("the suggest npm run eval:suggest scores", () => {
  it("keeps every floor on the golden list", async () => {
    const { tuning, heldOut } = await scoreSuggest(golden, suggestNothing);
    for (const [part, scores] of Object.entries({ tuning, heldOut })) {
      for (const [score, floor] of Object.entries(FLOORS) as [ScoreName, number][]) {
        const value = scores[score].value ?? 0;
        expect(value, `${part} ${score}`).toBeGreaterThanOrEqual(floor);
      }
    }
  });

  it("prints the tuning and held-out scores, then each group's", () => {
    const tsx = resolve("node_modules/.bin/tsx");
    const result = spawnSync(tsx, [resolve("src/tools/suggest-eval.ts")], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    const firsts = result.stdout.split("\n").map((line) => line.trim().split(/\s{2,}/)[0]);
    for (const row of ["tuning", "held out", ...Object.keys(GROUPS)]) {
      expect(firsts, row).toContain(row);
    }
  });
});

describe("checking the list's names against the cards", () => {
  searchData({
    sets: extrasSetLines,
    printings: [...searchLines, ...extrasLines],
    control: "Shock",
  });

  it("passes names search shows a card by, and names never to suggest that it doesn't", async () => {
    const list = [
      entry({ text: "bolt", name: "Lightning Bolt", group: "ambiguous" }),
      entry({ text: "fire ice", name: "Fire // Ice", confident: true, group: "split-cards" }),
      entry({ text: "lim duls hex", name: "Lim-Dûl's Hex", confident: true, group: "accents" }),
      // A scheme, which is an extra, and a card with a content warning.
      entry({ text: "all in", neverSuggested: ["All in Good Time"], group: "never-suggested" }),
      entry({ text: "invoke", neverSuggested: ["Invoke Prejudice"], group: "never-suggested" }),
    ];
    expect(await checkNames(database.db, list)).toEqual([]);
  });

  it("names each entry whose names don't hold", async () => {
    const list = [
      entry({ text: "lim dul hex", name: "Lim-Dul's Hex", confident: true, group: "accents" }),
      entry({ text: "lightning bolt", name: "Lightning Bolt // Lightning Bolt", group: "exact" }),
      entry({ text: "shock", neverSuggested: ["Shock"], group: "never-suggested" }),
      entry({
        text: "barrin",
        neverSuggested: ["Barrin, Master Wizard"],
        group: "never-suggested",
      }),
    ];
    expect(await checkNames(database.db, list)).toEqual([
      { text: "lim dul hex", problem: "search shows no card named Lim-Dul's Hex" },
      {
        text: "lightning bolt",
        problem: "search shows no card named Lightning Bolt // Lightning Bolt",
      },
      { text: "shock", problem: "search shows a card named Shock, never to suggest" },
      { text: "barrin", problem: "no printing is named Barrin, Master Wizard" },
    ]);
  });
});
