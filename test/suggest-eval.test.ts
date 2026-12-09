import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { suggest } from "@/db/search/suggest";
import type { Suggestion, SuggestResponse } from "@/lib/search/suggest-types";
import {
  ADVERSARIAL_GROUPS,
  checkNames,
  compositeScore,
  GROUPS,
  loadGoldenList,
  loadList,
  readList,
  scoreSuggest,
  type EvalEntry,
  type ScoreName,
  type Scores,
  type SuiteName,
} from "@/tools/suggest-eval";
import { hasRealPostgres } from "./db";
import { database, searchData } from "./search-data";
import {
  extrasLines,
  extrasSetLines,
  searchLines,
  suggestCardLines,
  suggestSetLines,
} from "./search-fixtures";

const golden = await loadGoldenList();
const adversarial = await loadList("adversarial");

const groupsWith = (list: readonly EvalEntry[], heldOut: boolean) =>
  [
    ...new Set(
      list.filter((entry) => Boolean(entry.heldOut) === heldOut).map(({ group }) => group),
    ),
  ].sort();

const repeatedTexts = (list: readonly EvalEntry[]) => {
  const texts = list.map((entry) => entry.text.trim().toLowerCase());
  return texts.filter((text, i) => texts.indexOf(text) !== i);
};

describe("the golden list", () => {
  it("has tuning and held-out entries in every group", () => {
    expect(groupsWith(golden, false)).toEqual(Object.keys(GROUPS).sort());
    expect(groupsWith(golden, true)).toEqual(Object.keys(GROUPS).sort());
  });

  it("holds out about a fifth of its entries", () => {
    const share = golden.filter((entry) => entry.heldOut).length / golden.length;
    expect(share).toBeGreaterThanOrEqual(0.15);
    expect(share).toBeLessThanOrEqual(0.25);
  });

  it("types each text once, whatever its capitals and outer spaces", () => {
    expect(repeatedTexts(golden)).toEqual([]);
  });
});

describe("the adversarial list", () => {
  it("has tuning and held-out entries in each of its 23 groups", () => {
    expect(Object.keys(ADVERSARIAL_GROUPS)).toHaveLength(23);
    expect(groupsWith(adversarial, false)).toEqual(Object.keys(ADVERSARIAL_GROUPS).sort());
    expect(groupsWith(adversarial, true)).toEqual(Object.keys(ADVERSARIAL_GROUPS).sort());
  });

  it("holds out about three tenths of its entries", () => {
    const share = adversarial.filter((entry) => entry.heldOut).length / adversarial.length;
    expect(share).toBeGreaterThanOrEqual(0.25);
    expect(share).toBeLessThanOrEqual(0.35);
  });

  it("types each text once, whatever its capitals and outer spaces", () => {
    expect(repeatedTexts(adversarial)).toEqual([]);
  });
});

describe("reading a list", () => {
  const plain = { text: "bolt", name: "Lightning Bolt", mode: "name", confident: false };

  it("reads a list of entries", () => {
    expect(readList("golden", [{ ...plain, group: "ambiguous", heldOut: true }])).toEqual([
      { ...plain, group: "ambiguous", heldOut: true },
    ]);
  });

  it("reads only the groups of the list it reads", () => {
    const phonetic = { ...plain, group: "phonetic" };
    expect(readList("adversarial", [phonetic])).toEqual([phonetic]);
    expect(() => readList("golden", [phonetic])).toThrow();
    expect(() => readList("adversarial", [{ ...plain, group: "start-of-name" }])).toThrow();
  });

  it("reads names as right as the entry's own", () => {
    const either = { ...plain, group: "infix", acceptableNames: ["Firebolt", "Lightning Bolt"] };
    expect(readList("adversarial", [either])).toEqual([either]);
  });

  it.each([
    ["acceptable names without its name", ["Firebolt", "Fireblast"], "Lightning Bolt"],
    ["one acceptable name", ["Lightning Bolt"], "Lightning Bolt"],
    ["acceptable names for no one card", ["Firebolt", "Lightning Bolt"], null],
  ])("refuses %s", (_, acceptableNames, name) => {
    const bad = { ...plain, name, acceptableNames, group: "infix" };
    expect(() => readList("adversarial", [bad])).toThrow();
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
    expect(() => readList("golden", [bad])).toThrow();
  });
});

function answering(answers: Record<string, SuggestResponse>) {
  return async (text: string) => answers[text] ?? { mode: "syntax", query: text };
}

const named = (confident: boolean, ...names: string[]): SuggestResponse => ({
  mode: "name",
  query: "",
  confident,
  names: names.map((name): Suggestion => ({ name, face: name, cardKey: name, tier: "prefix" })),
});

const entry = (
  fields: Partial<EvalEntry> & Pick<EvalEntry, "text" | "group">,
  suite: SuiteName = "golden",
) => readList(suite, [{ name: null, mode: "name", confident: false, ...fields }])[0]!;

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
    const { tuning } = await scoreSuggest(list, suggest, GROUPS);
    expect(tuning).toEqual({
      entries: 6,
      emptyOnNamed: 0,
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
    const { heldOut } = await scoreSuggest(list, suggest, GROUPS);
    expect(heldOut).toEqual({
      entries: 2,
      emptyOnNamed: 0,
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
    const { byGroup } = await scoreSuggest(list, suggest, GROUPS);
    expect(Object.keys(byGroup)).toEqual(Object.keys(GROUPS));
    expect(byGroup.syntax.mode).toEqual({ value: 1 / 2, of: 2 });
    expect(byGroup.syntax.top1).toEqual({ value: null, of: 0 });
    expect(byGroup["typo-swapped"].mode).toEqual({ value: null, of: 0 });
  });

  it("scores all the entries together", async () => {
    const { all } = await scoreSuggest(list, suggest, GROUPS);
    expect(all.entries).toBe(8);
    expect(all.top1).toEqual({ value: 2 / 4, of: 4 });
    expect(all.keptOut).toEqual({ value: 1 / 2, of: 2 });
  });
});

describe("scoring a suggest on the adversarial list", () => {
  const list = [
    entry(
      {
        text: "phel",
        name: "Phelddagrif",
        acceptableNames: ["Phelia, Exuberant Shepherd", "Phelddagrif"],
        group: "prefix-early",
      },
      "adversarial",
    ),
    entry(
      { text: "wog", name: "Wrath of God", confident: true, group: "initials-acronyms" },
      "adversarial",
    ),
    entry({ text: "zzzzzzzzz", group: "never-suggested-and-garbage" }, "adversarial"),
    entry(
      {
        text: "brain strom",
        name: "Brainstorm",
        confident: true,
        group: "space-typo",
        heldOut: true,
      },
      "adversarial",
    ),
  ];

  const suggest = answering({
    phel: named(false, "Phelia, Exuberant Shepherd", "Phelddagrif"),
    wog: named(false),
    zzzzzzzzz: named(false),
    "brain strom": named(true, "Brainstorm"),
  });

  it("takes any acceptable name as right", async () => {
    const { byGroup } = await scoreSuggest(list, suggest, ADVERSARIAL_GROUPS);
    expect(byGroup["prefix-early"].top1).toEqual({ value: 1, of: 1 });
  });

  it("scores each of its groups on their tuning entries", async () => {
    const { byGroup } = await scoreSuggest(list, suggest, ADVERSARIAL_GROUPS);
    expect(Object.keys(byGroup)).toEqual(Object.keys(ADVERSARIAL_GROUPS));
    expect(byGroup["initials-acronyms"]).toMatchObject({
      entries: 1,
      emptyOnNamed: 1,
      top1: { value: 0, of: 1 },
      confidentCoverage: { value: 0, of: 1 },
    });
    expect(byGroup["never-suggested-and-garbage"]).toMatchObject({ entries: 1, emptyOnNamed: 0 });
    expect(byGroup["space-typo"].entries).toBe(0);
  });

  it("counts the entries naming a card that got no names", async () => {
    const report = await scoreSuggest(list, suggest, ADVERSARIAL_GROUPS);
    expect([
      report.tuning.emptyOnNamed,
      report.heldOut.emptyOnNamed,
      report.all.emptyOnNamed,
    ]).toEqual([1, 0, 1]);
  });
});

describe("the composite score", () => {
  const scored = (values: Record<ScoreName, number | null>): Scores => {
    const each = Object.entries(values).map(([name, value]) => [name, { value, of: 1 }]);
    return { entries: 1, emptyOnNamed: 0, ...Object.fromEntries(each) };
  };
  const unscored: Record<ScoreName, null> = {
    top1: null,
    recallAt5: null,
    meanReciprocalRank: null,
    confidentPrecision: null,
    confidentCoverage: null,
    mode: null,
    keptOut: null,
  };

  it("weighs top-1 0.40, MRR 0.20, recall@5 0.15, coverage 0.15 and precision 0.10", () => {
    const scores = scored({
      top1: 0.5,
      meanReciprocalRank: 0.6,
      recallAt5: 0.75,
      confidentCoverage: 0.8,
      confidentPrecision: 0.9,
      mode: 0,
      keptOut: 0,
    });
    const expected = 0.4 * 0.5 + 0.2 * 0.6 + 0.15 * 0.75 + 0.15 * 0.8 + 0.1 * 0.9;
    expect(compositeScore(scores)).toBeCloseTo(expected, 12);
  });

  it("counts a score no entry applies to as full marks", () => {
    expect(compositeScore(scored(unscored))).toBeCloseTo(1, 12);
    expect(compositeScore(scored({ ...unscored, top1: 0 }))).toBeCloseTo(0.6, 12);
  });
});

// On the test cards alone, suggest is confident on Mikaeus, the Lunarch for this entry.
// The Monarch is a token there, which suggest never lists, and the test cards lack the
// other names the full database lists for the text. The floors leave the entry out.
const WRONG_ON_TEST_CARDS = "the monarch";

// What suggest reaches on the golden list, on the full card database and on its test
// cards alike (npm run eval:suggest; Dec 9, 2026), as shares of the entries each score
// applies to. A change that lowers one fails; one that raises one raises its floor.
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

// Both tests score the whole golden list, one in a process of its own, so they have a
// command test's time.
describe("the scores npm run eval:suggest gives suggest", { timeout: 30_000 }, () => {
  searchData({ sets: suggestSetLines, printings: suggestCardLines, control: "Sol Ring" });

  it("keeps every floor on the golden list's test cards", async () => {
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

  it(`is confident on another card for ${JSON.stringify(WRONG_ON_TEST_CARDS)} on the test cards`, async () => {
    const list = golden.filter(({ text }) => text === WRONG_ON_TEST_CARDS);
    const { tuning } = await scoreSuggest(list, (text) => suggest(database.db, text), GROUPS);
    expect(tuning.confidentPrecision).toEqual({ value: 0, of: 1 });
    const answer = await suggest(database.db, WRONG_ON_TEST_CARDS);
    expect(answer.mode === "name" && answer.names[0]?.name).toBe("Mikaeus, the Lunarch");
  });

  const evalSuggest = (...args: string[]) =>
    spawnSync(resolve("node_modules/.bin/tsx"), [resolve("src/tools/suggest-eval.ts"), ...args], {
      encoding: "utf8",
    });
  const firstCells = (stdout: string) =>
    stdout.split("\n").map((line) => line.trim().split(/\s{2,}/)[0]);

  // The command reaches the database through a connection of its own.
  it.skipIf(!hasRealPostgres)("prints the tuning and held-out scores, then each group's", () => {
    const result = evalSuggest();
    expect(result.status, result.stderr).toBe(0);
    const firsts = firstCells(result.stdout);
    for (const row of ["tuning", "held out", "all entries", ...Object.keys(GROUPS)]) {
      expect(firsts, row).toContain(row);
    }
    expect(result.stdout).not.toContain("suggest-adversarial.json");
  });

  it.skipIf(!hasRealPostgres)(
    "with --suite all, prints the golden list's scores, then the adversarial list's",
    () => {
      const result = evalSuggest("--suite", "all");
      expect(result.status, result.stderr).toBe(0);
      const goldenAt = result.stdout.indexOf(`${golden.length} entries`);
      const adversarialAt = result.stdout.indexOf(
        `${adversarial.length} entries, ${adversarial.filter((e) => e.heldOut).length} held out (test/fixtures/suggest-adversarial.json)`,
      );
      expect(goldenAt).toBe(0);
      expect(adversarialAt).toBeGreaterThan(goldenAt);
      const firsts = firstCells(result.stdout.slice(adversarialAt));
      for (const row of ["tuning", "held out", "all entries", ...Object.keys(ADVERSARIAL_GROUPS)]) {
        expect(firsts, row).toContain(row);
      }
    },
  );

  it("refuses a suite it doesn't have", () => {
    const result = evalSuggest("--suite", "longtail");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("--suite takes golden, adversarial or all, not longtail");
  });
});

const reversibleOnly = (name: string) => ({
  printing: suggestCardLines.find((line) => line.includes(`"name":"${name} // ${name}"`))!,
  set: suggestSetLines.find((line) => line.includes('"code":"sld"'))!,
});

describe("checking the list's names against the cards", () => {
  const commandTower = reversibleOnly("Command Tower");
  searchData({
    sets: [...extrasSetLines, commandTower.set],
    printings: [...searchLines, ...extrasLines, commandTower.printing],
    control: "Shock",
  });

  it("passes a name search shows only by a reversible printing, which names it twice", async () => {
    const list = [
      entry({ text: "command tower", name: "Command Tower", confident: true, group: "exact" }),
    ];
    expect(await checkNames(database.db, list)).toEqual([]);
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
