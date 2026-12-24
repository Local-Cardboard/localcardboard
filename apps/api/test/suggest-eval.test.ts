import { describe, expect, it } from "vitest";
import { suggest } from "@/db/search/suggest";
import {
  checkNames,
  GROUPS,
  loadGoldenList,
  scoreSuggest,
  type ScoreName,
} from "@/tools/suggest-eval";
import { syntheticPrinting } from "./scryfall-fixtures";
import { database, searchData } from "./search-data";
import { suggestCardLines, suggestSetLines } from "./search-fixtures";

const golden = await loadGoldenList();

// On the test cards alone, suggest is confident on Mikaeus, the Lunarch for this entry.
// The Monarch is a token there, which suggest never lists, and the test cards lack the
// other names the full database lists for the text. The floors leave the entry out.
const WRONG_ON_TEST_CARDS = "the monarch";

const FLOORS: Record<"tuning" | "heldOut", Record<ScoreName, number>> = {
  tuning: {
    top1: 121 / 122,
    recallAt5: 1,
    meanReciprocalRank: 121.5 / 122,
    confidentPrecision: 1,
    confidentCoverage: 101 / 102,
    mode: 1,
    keptOut: 1,
  },
  heldOut: {
    top1: 1,
    recallAt5: 1,
    meanReciprocalRank: 1,
    confidentPrecision: 1,
    confidentCoverage: 1,
    mode: 1,
    keptOut: 1,
  },
};

describe("suggest golden list floors", { timeout: 30_000 }, () => {
  searchData({ sets: suggestSetLines, printings: suggestCardLines, control: "Sol Ring" });

  it("keeps every accuracy floor on the golden list's test cards", async () => {
    const list = golden.filter(({ text }) => text !== WRONG_ON_TEST_CARDS);
    const report = await scoreSuggest(list, (text) => suggest(database.db, text), GROUPS);
    for (const part of ["tuning", "heldOut"] as const) {
      for (const [score, floor] of Object.entries(FLOORS[part]) as [ScoreName, number][]) {
        const value = report[part][score].value ?? 0;
        expect(value, `${part} ${score}`).toBeGreaterThanOrEqual(floor - 1e-9);
      }
      expect(report[part].emptyOnNamed, `${part} emptyOnNamed`).toBe(0);
    }
  });
});

describe("the check of the golden list's names", () => {
  const name = 'Henzie "Toolbox" Torre';
  searchData({ sets: [], printings: [syntheticPrinting(1, { name })], control: name });

  // Search syntax has no escape, so a double quote in a name ended it early.
  it("finds a card with quotes in its name", async () => {
    const entry = { text: "henzie", group: "exact", mode: "name", confident: true } as const;
    expect(await checkNames(database.db, [{ ...entry, name }])).toEqual([]);
    const missing = { ...entry, name: 'Henzie "Toolbox" Smith' };
    expect(await checkNames(database.db, [missing])).toHaveLength(1);
  });
});
