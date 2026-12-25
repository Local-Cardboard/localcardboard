import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import type { SearchResult } from "@/db/search/engine";
import { type ListedSearch, runOursOnly, runSideBySide } from "@/db/search/side-by-side";
import { mapConcurrent, readConcurrency } from "@/lib/concurrency";
import type { SearchAnswer } from "@/lib/scryfall/search";
import { type EvalEntry, GROUPS, scoreSuggest } from "@/tools/suggest-eval";

const okSearch = (total: number): SearchResult => ({
  ok: true,
  cards: [],
  coverage: { status: "no-shops", countedShops: 0, shopsWithArrivals: 0 },
  total,
  leftOut: 0,
  page: 1,
  pageSize: 175,
  warnings: [],
});

const okScryfall = (total: number): SearchAnswer => ({
  total,
  warnings: [],
  cards: [],
});

describe("readConcurrency", () => {
  it("returns fallback when unset and validates whole numbers from 1 to 50", () => {
    expect(readConcurrency(undefined, 8)).toBe(8);
    expect(readConcurrency("1", 8)).toBe(1);
    expect(readConcurrency("50", 8)).toBe(50);
    for (const bad of ["0", "51", "-1", "2.5", "ten", ""]) {
      expect(() => readConcurrency(bad, 8), bad).toThrow("--concurrency");
    }
  });
});

describe("mapConcurrent", () => {
  it("runs up to the concurrency limit and preserves input order", async () => {
    const items = [0, 1, 2, 3, 4, 5, 6, 7];
    let inFlight = 0;
    let peak = 0;
    const output = await mapConcurrent(items, 3, async (item) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      // Reverse delays so later items complete before earlier ones.
      await delay((items.length - item) * 4);
      inFlight -= 1;
      return item * 10;
    });
    expect(output).toEqual([0, 10, 20, 30, 40, 50, 60, 70]);
    expect(peak).toBe(3);
  });

  it("stops starting new items when one fails and waits for active workers to settle", async () => {
    const started: number[] = [];
    let settled = 0;
    const boom = new Error("stop here");
    await expect(
      mapConcurrent([0, 1, 2, 3, 4, 5], 2, async (item) => {
        started.push(item);
        if (item === 0) {
          await delay(5);
          throw boom;
        }
        await delay(25);
        settled += 1;
        return item;
      }),
    ).rejects.toBe(boom);
    // Worker 1 (item 1) finished before rejection settled; later items were never started.
    expect(started).toEqual([0, 1]);
    expect(settled).toBe(1);
  });
});

describe("concurrent side-by-side and suggest-eval", () => {
  const searches: ListedSearch[] = [
    { label: "first", query: "t:goblin", includeExtras: false },
    { label: "second", query: "t:elf", includeExtras: false },
    { label: "third", query: "t:merfolk", includeExtras: false },
    { label: "fourth", query: "t:zombie", includeExtras: false },
  ];

  it("prints runOursOnly in deterministic order while running queries concurrently", async () => {
    let inFlight = 0;
    let peak = 0;
    const lines: string[] = [];
    await runOursOnly(
      searches,
      async (text) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        const index = searches.findIndex((s) => text.startsWith(s.query));
        await delay((searches.length - index) * 6);
        inFlight -= 1;
        return okSearch((index + 1) * 10);
      },
      (line) => lines.push(line),
      4,
    );
    expect(peak).toBeGreaterThan(1);
    expect(lines).toEqual(["first   10", "second  20", "third   30", "fourth  40"]);
  });

  it("parallelizes only local ours queries in runSideBySide and keeps Scryfall strictly serial", async () => {
    let ourInFlight = 0;
    let ourPeak = 0;
    let scryfallInFlight = 0;
    let scryfallPeak = 0;
    const scryfallOrder: string[] = [];
    const lines: string[] = [];

    await runSideBySide(
      searches,
      {
        ours: async (text) => {
          ourInFlight += 1;
          ourPeak = Math.max(ourPeak, ourInFlight);
          const index = searches.findIndex((s) => text.startsWith(s.query));
          await delay((searches.length - index) * 6);
          ourInFlight -= 1;
          return okSearch((index + 1) * 10);
        },
        scryfall: async (query) => {
          scryfallInFlight += 1;
          scryfallPeak = Math.max(scryfallPeak, scryfallInFlight);
          scryfallOrder.push(query);
          await delay(5);
          scryfallInFlight -= 1;
          return okScryfall(scryfallOrder.length * 10);
        },
      },
      (line) => lines.push(line),
      new Date(2026, 11, 25, 2, 30),
      4,
    );

    expect(ourPeak).toBeGreaterThan(1);
    expect(scryfallPeak).toBe(1);
    expect(scryfallOrder).toEqual([
      "(t:goblin) game:paper",
      "(t:elf) game:paper",
      "(t:merfolk) game:paper",
      "(t:zombie) game:paper",
    ]);
    const rows = lines.slice(2, 6);
    expect(rows.map((row) => row.split(/\s+/)[0])).toEqual(["first", "second", "third", "fourth"]);
    expect(lines.at(-1)).toBe("4 searches: 4 the same, 0 different, 0 refused");
  });

  it("scores suggest entries identically with concurrency > 1", async () => {
    const entries: EvalEntry[] = [
      { text: "bolt", group: "exact", mode: "name", name: "Lightning Bolt", confident: true },
      { text: "sol", group: "start-of-name", mode: "name", name: "Sol Ring", confident: true },
      { text: "t:goblin", group: "syntax", mode: "syntax", name: null, confident: false },
      {
        text: "birds",
        group: "start-of-name",
        mode: "name",
        name: "Birds of Paradise",
        confident: false,
      },
    ];
    let inFlight = 0;
    let peak = 0;
    const fakeSuggest = async (text: string) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await delay(text === "bolt" ? 20 : 5);
      inFlight -= 1;
      if (text === "t:goblin") return { mode: "syntax" as const, query: text };
      const match = entries.find((e) => e.text === text);
      return {
        mode: "name" as const,
        query: text,
        confident: match?.mode === "name" && match.confident === true,
        names: match?.name
          ? [
              {
                name: match.name,
                face: match.name,
                cardKey: "00000000-0000-4000-8000-000000000001",
                tier: "exact" as const,
              },
            ]
          : [],
      };
    };

    const serial = await scoreSuggest(entries, fakeSuggest, GROUPS, 1);
    peak = 0;
    const parallel = await scoreSuggest(entries, fakeSuggest, GROUPS, 4);
    expect(peak).toBeGreaterThan(1);
    expect(parallel).toEqual(serial);
  });
});
