import fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { search, type SearchWarning } from "@/db/search/engine";
import { readSearch } from "@/lib/search/reader";
import {
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
  watchDatabaseWrites,
  type WatchedDatabase,
} from "./db";
import { expectPlaced } from "./search-data";
import { loadPrintings, searchLines } from "./search-fixtures";

// Where each warning sits in the search text (#179), so M5's page can mark the word:
// an ignored term, a skipped stretch, a display option a later one replaces, and a term
// search keeps that matches nothing (shop:).

let database: TestDatabase;
let writes: WatchedDatabase;

const load = async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadPrintings(database, searchLines);
};

beforeAll(async () => {
  database = await openTestDatabase();
  writes = await watchDatabaseWrites(database);
});

beforeEach(() => writes.loadUnlessHeld(load));

afterAll(async () => {
  await writes.stop();
  await database.close();
});

// The search's warnings, refused or not, each checked to sit where its text is.
async function warnings(text: string): Promise<SearchWarning[]> {
  const result = await search(database.db, { text });
  expectPlaced(text, result.warnings);
  return result.warnings;
}

describe("a warning's place in the search text", () => {
  it("marks each warning in a generated search up to 1,000 characters, and keeps both cards where its brackets pair", async () => {
    const skipped = (text: string) => ({ kind: "skipped" as const, text });
    const malformed = fc.oneof(
      fc.constantFrom(")", "()", "-()", '-""', '!""', '""', "mv=").map(skipped),
      fc.constant({ kind: "invalid" as const, text: "t:/(/" }),
    );
    const connector = fc.option(fc.constantFrom("and", "or"));
    const queries = fc.record({
      left: fc.constantFrom("Shock", "Aether Vial", "Lim-Dûl's Hex"),
      right: fc.constantFrom("Firebolt", "Azorius Signet", "Wasteland"),
      malformed: fc.array(malformed, { minLength: 1, maxLength: 3 }),
      unknownFirst: fc.boolean(),
      leading: connector,
      trailing: connector,
      ending: fc.constantFrom("closed", "open quote", "open bracket"),
      fill: fc.constantFrom("x", "û", "🔥"),
      codePoints: fc.constantFrom(null, 999, 1000, 1001),
    });
    await fc.assert(
      fc.asyncProperty(queries, async (query) => {
        const { left, right, leading, trailing, ending, codePoints } = query;
        const unknown = { kind: "unknown" as const, text: "unknown:🃏" };
        const warnings = query.unknownFirst
          ? [unknown, ...query.malformed]
          : [...query.malformed, unknown];
        const openBracket = ending === "open bracket" ? "(" : "";
        const closeQuote = ending === "open quote" ? "" : '"';
        const tokens: { text: string; kind?: SearchWarning["kind"] }[] = [
          ...(leading ? [skipped(leading)] : []),
          { text: `include:unstocked !"${left}"` },
          ...warnings,
          { text: `or ${openBracket}!"${right}${closeQuote}` },
          ...(trailing && ending !== "open quote" ? [skipped(trailing)] : []),
        ];
        const shortLength = tokens.reduce(
          (length, token) => length + [...token.text].length,
          tokens.length - 1,
        );
        if (codePoints !== null) unknown.text += query.fill.repeat(codePoints - shortLength);

        const text = tokens.map((token) => token.text).join(" ");
        const result = await search(database.db, { text });
        if (codePoints !== null && codePoints > 1000) {
          expect(result).toMatchObject({ ok: false, refusal: "too-long", warnings: [] });
          return;
        }
        // A ) that closes nothing or a ( left open refuses the search, as on Scryfall, with
        // the same warnings (decision 141).
        const unpaired =
          ending === "open bracket" || query.malformed.some(({ text }) => text === ")");
        if (unpaired) expect(result).toMatchObject({ ok: false, refusal: "unpaired-bracket" });
        else if (!result.ok) throw new Error(result.message);
        const expected = [];
        let start = 0;
        for (const { kind, text } of tokens) {
          const end = start + text.length;
          if (kind) expected.push({ kind, text, span: { start, end } });
          start = end + 1;
        }
        expect(result.warnings).toMatchObject(expected);
        if (result.ok) {
          expect(result.cards.map((card) => card.name).sort()).toEqual([left, right].sort());
        }

        const reading = readSearch(text);
        if (!reading.ok) throw new Error(reading.message);
        const skippedTokens = expected
          .filter(({ kind }) => kind === "skipped")
          .map(({ span, text }) => ({ span, text }));
        expect(reading.skipped).toMatchObject(skippedTokens);
      }),
      { seed: 45603, numRuns: 32 },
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
