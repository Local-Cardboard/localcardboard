import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  belowFloors,
  FLOORS,
  GROUPS,
  noSuggestions,
  parseGoldenSet,
  readGoldenSet,
  scoreGoldenSet,
  type Suggest,
  type SuggestAnswer,
} from "../src/tools/eval-suggest";

describe("the suggest golden set", () => {
  const golden = readGoldenSet();

  it("has every group in both parts", () => {
    for (const part of [golden.main, golden.heldOut]) {
      expect(new Set(part.map(({ group }) => group))).toEqual(new Set(GROUPS));
    }
  });

  it("asks nothing in the held-out part that the main part asks", () => {
    const main = new Set(golden.main.map(({ text }) => text.toLowerCase()));
    expect(golden.heldOut.filter(({ text }) => main.has(text.toLowerCase()))).toEqual([]);
  });

  // LOC-76 swaps in suggest() here and raises FLOORS.
  it("scores at or above every floor", async () => {
    expect(belowFloors(await scoreGoldenSet(golden, noSuggestions))).toEqual([]);
  });
});

describe("scoring", () => {
  const golden = parseGoldenSet({
    main: [
      { text: "fire ice", group: "split", top: "Fire // Ice", confident: true },
      { text: "lightn", group: "ambiguous", top: "Lightning Greaves", confident: false },
      { text: "brainstrom", group: "typo-swapped", top: "Brainstorm" },
      { text: "ragavn", group: "typo-missing", top: "Ragavan, Nimble Pilferer" },
      { text: "treasure", group: "extras", confident: false, absent: ["Treasure"] },
      { text: "t:goblin", group: "syntax", mode: "syntax" },
    ],
    heldOut: [],
  });
  const answers: Record<string, SuggestAnswer> = {
    "fire ice": {
      mode: "name",
      names: [{ name: "Fire // Ice" }, { name: "Sword of Fire and Ice" }],
      confident: true,
    },
    lightn: {
      mode: "name",
      names: [{ name: "Lightning Greaves" }, { name: "Lightning Bolt" }],
      confident: true,
    },
    brainstrom: {
      mode: "name",
      names: [{ name: "Brainstone" }, { name: "Brainstorm" }],
      confident: false,
    },
    ragavn: { mode: "name", names: [], confident: false },
    treasure: {
      mode: "name",
      names: [{ name: "Treasure Cruise" }, { name: "Treasure" }],
      confident: false,
    },
    "t:goblin": { mode: "syntax" },
  };
  const suggest: Suggest = async (text) => {
    const answer = answers[text];
    if (!answer) throw new Error(`no answer for ${text}`);
    return answer;
  };

  it("scores the first row, the expected name's place and the confident answers", async () => {
    const { main } = await scoreGoldenSet(golden, suggest);
    expect(main.overall).toEqual({
      queries: 6,
      top1: { total: 2, count: 4 },
      recall5: { total: 3, count: 4 },
      mrr: { total: 2.5, count: 4 },
      confidentPrecision: { total: 1, count: 2 },
      confidentCoverage: { total: 1, count: 1 },
      met: { total: 2, count: 6 },
    });
    expect([...main.groups.keys()]).toEqual([
      "typo-missing",
      "typo-swapped",
      "split",
      "ambiguous",
      "syntax",
      "extras",
    ]);
    expect(main.groups.get("extras")?.met).toEqual({ total: 0, count: 1 });
  });

  it("names each score under its floor, with nothing to average as 0", async () => {
    const report = await scoreGoldenSet(golden, suggest);
    const floors = {
      main: { ...FLOORS.main, top1: 0.6 },
      heldOut: { ...FLOORS.heldOut, met: 0.1 },
    };
    expect(belowFloors(report, floors)).toEqual([
      "main top-1 0.500 is under its floor 0.6",
      "held-out met 0.000 is under its floor 0.1",
    ]);
  });

  it("refuses a name query that expects nothing, and a syntax query with a top", () => {
    const nothing = { text: "bolt", group: "ambiguous" };
    const syntaxTop = { text: "t:goblin", group: "syntax", mode: "syntax", top: "Goblin Guide" };
    expect(() => parseGoldenSet({ main: [nothing], heldOut: [] })).toThrow();
    expect(() => parseGoldenSet({ main: [syntaxTop], heldOut: [] })).toThrow();
  });
});

describe("npm run eval:suggest", () => {
  it("prints both parts and exits 0 at the floors", () => {
    const result = spawnSync(resolve("node_modules/.bin/tsx"), ["src/tools/eval-suggest.ts"], {
      encoding: "utf8",
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^main, \d+ queries$/m);
    expect(result.stdout).toMatch(/^held-out, \d+ queries$/m);
  });
});
