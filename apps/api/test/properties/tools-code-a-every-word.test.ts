import { PgDialect } from "drizzle-orm/pg-core";
import { sql, type SQL } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import type { Finish } from "@/db/schema";
import { runSearchCommand } from "@/db/search/command";
import { search } from "@/db/search/engine";
import { readText, searchedPart } from "@/db/search/refusals";
import { loadShops } from "@/db/shops";
import { everyWordSearch, searchWords } from "@/lib/search/words";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "../db";
import {
  criteriaLines,
  loadPrintings,
  loadStock,
  lookLines,
  searchLines,
  setsLines,
  testShops,
  type TestStockLine,
} from "../search-fixtures";
import { runs } from "./runs";

beforeEach(() => {
  vi.stubEnv("LCB_SEARCH_SOCKET", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

type Outcome = { cards: number } | "timed out";

const dialect = new PgDialect();

// A database with no shop stock that knows every value, and answers its nth search with the
// nth outcome: that many cards, all of them unstocked, or a statement Postgres stops.
function databaseWithoutStock(outcomeOf: (search: number) => Outcome) {
  let searches = 0;
  const execute = async (query: SQL) => {
    const { sql: text, params } = dialect.sqlToQuery(query);
    if (/ AS known$/.test(text)) return [{ known: true }];
    const [, shown] =
      /AS total,[^$]*NOT \(results\.in_stock OR \$(\d+)\)\) AS left_out/.exec(text) ?? [];
    if (!shown) return [];
    const outcome = outcomeOf(searches++);
    if (outcome === "timed out") throw Object.assign(new Error("canceled"), { code: "57014" });
    const { cards } = outcome;
    const unstockedShown = params[Number(shown) - 1] === true;
    return [
      {
        total: unstockedShown ? cards : 0,
        left_out: unstockedShown ? 0 : cards,
        counted_shops: 0,
        shops_with_arrivals: 0,
        display: null,
      },
    ];
  };
  const tx = { execute };
  const db = { ...tx, transaction: (work: (db: typeof tx) => Promise<unknown>) => work(tx) };
  return db as unknown as Db;
}

// Each search `npm run search -- --every-word` runs, with what it found, and its summary.
async function everyWord(outcomeOf: (search: number) => Outcome) {
  const printed: string[] = [];
  await runSearchCommand(["--every-word"], {
    withDb: (work) => work(databaseWithoutStock(outcomeOf)),
    print: (line) => printed.push(line),
  });
  const end = printed.findIndex((line) => /^\d+ searches: /.test(line));
  const searches = printed.slice(0, end).map((line) => {
    const read = /^(SLOW)? *\d+\.\d\d s {2}(\d+ cards?|refused \([a-z-]+\))(.*?) {2}(.*)$/.exec(
      line,
    );
    if (!read) throw new Error(`not a search's line: ${line}`);
    const [, slow, found, notes, text] = read;
    return { slow: slow === "SLOW", found: found!, notes: notes!, text: text! };
  });
  return { searches, summary: printed[end] };
}

describe("npm run search -- --every-word", () => {
  // Each word's values the search answers, as word:value.
  const built = Object.entries(searchWords).flatMap(([word, { values = {} }]) =>
    Object.entries(values)
      .filter(([, value]) => value.built && !value.noData)
      .map(([value]) => `${word}:${value}`),
  );

  // #48: display options were left out, so unique:art's time-out went unseen. LCB-269: on a
  // database with no stock, 402 of 433 searches found 0 cards and timed nothing.
  it("runs one search for each value the search answers, display options too, and each finds its cards with no stock (#48, LCB-269)", async () => {
    const { searches, summary } = await everyWord(() => ({ cards: 7 }));

    expect(new Set(searches.map(({ text }) => text)).size).toBe(searches.length);
    expect(searches).toHaveLength(built.length);
    const words = new Set(searches.flatMap(({ text }) => text.split(" ")));
    expect(built.filter((value) => !words.has(value))).toEqual([]);

    for (const { text, found, notes } of searches) {
      expect({ text, found, notes }).toEqual({ text, found: "7 cards", notes: "" });
      const typed = readText(text);
      if (!("reading" in typed)) throw new Error(`${text}: ${typed.message}`);
      expect(searchedPart(typed.reading, typed.displayOptions, []), text).toHaveProperty("type");
    }
    expect(summary).toBe(`${searches.length} searches: 0 slow, 0 refused, 0 found 0 cards`);
  });

  it("counts the searches that found no card, and apart from them the ones that ran out of time (LCB-269)", async () => {
    const outcome = fc.oneof(
      { arbitrary: fc.record({ cards: fc.constantFrom(0, 1, 2, 5_000) }), weight: 9 },
      { arbitrary: fc.constant("timed out" as const), weight: 1 },
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(outcome, { minLength: built.length, maxLength: built.length, size: "max" }),
        async (outcomes) => {
          const { searches, summary } = await everyWord((n) => outcomes[n]!);
          const late = outcomes.filter((each) => each === "timed out").length;
          const empty = outcomes.filter((each) => each !== "timed out" && each.cards === 0).length;
          expect(summary).toBe(
            `${built.length} searches: ${late} slow, ${late} refused, ${empty} found 0 cards`,
          );
          expect(searches.map(({ found }) => found)).toEqual(
            outcomes.map((each) =>
              each === "timed out"
                ? "refused (timed-out)"
                : `${each.cards} ${each.cards === 1 ? "card" : "cards"}`,
            ),
          );
        },
      ),
      runs(3),
    );
  });
});

describe.runIf(hasRealPostgres)("a search of --every-word", () => {
  let database: TestDatabase;
  const lines = [...searchLines, ...criteriaLines, ...lookLines, ...setsLines];
  // One copy of each printing in each finish it is sold in. A shop that lists a finish Scryfall
  // doesn't have for a printing adds a copy, and is:nonfoil then finds it.
  type Printed = { id: string; lang: string; finishes: Finish[] };
  const copies = [
    ...new Map<string, TestStockLine>(
      lines
        .map((line) => JSON.parse(line) as Printed)
        .flatMap(({ id, lang, finishes }) =>
          finishes.map((finish) => [
            `${id} ${finish}`,
            { shop: "test-downtown", scryfallId: id, lang, finish },
          ]),
        ),
    ).values(),
  ];

  beforeAll(async () => {
    database = await openTestDatabase();
    await resetShops(database);
    await resetScryfall(database);
    await loadShops(database.db, testShops);
    await loadPrintings(database, lines);
  });

  afterAll(async () => {
    await resetShops(database);
    await database.close();
  });

  it("finds as many cards with no stock as with any (LCB-269)", async () => {
    const texts = everyWordSearch();
    let found = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.nat(texts.length - 1), { minLength: 10, maxLength: 10, size: "max" }),
        fc.subarray(copies),
        async (chosen, stocked) => {
          const count = async () => {
            const totals = [];
            for (const n of chosen) {
              const result = await search(database.db, { text: texts[n]! });
              totals.push([texts[n], result.ok ? result.total : result.refusal]);
            }
            return totals;
          };
          await database.rows(sql`TRUNCATE stock_line, dropped_stock_line, stock_arrival`);
          const without = await count();
          await loadStock(database, stocked);
          expect(await count()).toEqual(without);
          found += without.filter(([, total]) => total !== 0).length;
        },
      ),
      runs(4),
    );
    expect(found).toBeGreaterThan(0);
  }, 30_000);
});
