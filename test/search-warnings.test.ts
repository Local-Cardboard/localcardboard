import fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { search, type SearchWarning } from "@/db/search/engine";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { expectPlaced, placeAfter } from "./search-data";
import { loadPrintings, searchLines } from "./search-fixtures";

// Where each warning sits in the search text (#179), so M5's page can mark the word:
// an ignored term, a skipped stretch, a display option a later one replaces, and a term
// search keeps that matches nothing (shop:).

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadPrintings(database, searchLines);
});

afterAll(async () => {
  await database.close();
});

// The search's warnings, refused or not, each checked to sit where its text is.
async function warnings(text: string): Promise<SearchWarning[]> {
  const result = await search(database.db, { text });
  expectPlaced(text, result.warnings);
  return result.warnings;
}

describe("a warning's place in the search text", () => {
  it("keeps both cards and marks each warning in a generated search up to 1,000 characters", async () => {
    const queries = fc.record({
      left: fc.constantFrom("Shock", "Aether Vial", "Lim-Dûl's Hex"),
      right: fc.constantFrom("Firebolt", "Azorius Signet", "Wasteland"),
      skipped: fc.constantFrom(")", "()", "-", "!", '""', "mv>="),
      fill: fc.constantFrom("x", "û", "🔥"),
      codePoints: fc.option(fc.integer({ min: 999, max: 1001 })),
    });
    await fc.assert(
      fc.asyncProperty(queries, async ({ left, right, skipped, fill, codePoints }) => {
        const before = `include:unstocked !"${left}" `;
        const after = ` ${skipped} or !"${right}"`;
        const short = "unknown:🃏";
        const shortLength = [...(before + short + after)].length;
        const unknown = short + fill.repeat((codePoints ?? shortLength) - shortLength);
        const text = before + unknown + after;
        const result = await search(database.db, { text });
        if (codePoints !== null && codePoints > 1000) {
          expect(result).toMatchObject({ ok: false, refusal: "too-long", warnings: [] });
          return;
        }
        if (!result.ok) throw new Error(result.message);
        expect(result.warnings).toEqual([
          {
            kind: "unknown",
            text: unknown,
            span: placeAfter(before, unknown),
            reason: expect.any(String),
          },
          {
            kind: "skipped",
            text: skipped,
            span: placeAfter(before + unknown + " ", skipped),
            reason: expect.any(String),
          },
        ]);
        expect(result.cards.map((card) => card.name).sort()).toEqual([left, right].sort());
      }),
      { seed: 45603, numRuns: 16 },
    );
  });

  it("is its ignored term's", async () => {
    expect(await warnings("t:goblin kw:fly")).toEqual([
      {
        text: "kw:fly",
        kind: "unknown",
        reason: 'unknown keyword "fly"',
        span: { start: 9, end: 15 },
      },
    ]);
  });

  it("is its skipped stretch's", async () => {
    expect(await warnings("t:goblin or")).toEqual([
      {
        text: "or",
        kind: "skipped",
        reason: "has nothing on one side",
        span: { start: 9, end: 11 },
      },
    ]);
  });

  it("is a kept term's, for shop:", async () => {
    expect(await warnings("shop:nowhere t:goblin")).toEqual([
      {
        text: "shop:nowhere",
        kind: "no-such-shop",
        reason: 'no shop matches "nowhere"',
        span: { start: 0, end: 12 },
      },
    ]);
  });

  it("is a replaced display option's", async () => {
    expect(await warnings("order:cmc order:usd")).toEqual([
      {
        text: "order:cmc",
        kind: "replaced",
        reason: "a later order: replaces it",
        span: { start: 0, end: 9 },
      },
    ]);
  });

  it("takes in the brackets and minus sign of a term alone in them, as its text does", async () => {
    // The whole bracketed part is what search leaves out.
    expect(await warnings("t:goblin -(kw:fly) t:elf")).toEqual([
      expect.objectContaining({ text: "-(kw:fly)", span: { start: 9, end: 18 } }),
    ]);
  });

  it("keeps the order of the text", async () => {
    const found = await warnings("shop:nowhere kw:fly ) order:cmc order:name or");
    expect(found.map(({ text, span }) => [text, span.start])).toEqual([
      ["shop:nowhere", 0],
      ["kw:fly", 13],
      [")", 20],
      ["order:cmc", 22],
      ["or", 43],
    ]);
  });
});
