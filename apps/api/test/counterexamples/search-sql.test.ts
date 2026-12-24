import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { rows, type Db } from "@/db/query";
import * as engine from "@/db/search/engine";
import { answerSearch } from "@/db/search/search-endpoint";
import { openTestDatabase, type TestDatabase } from "../db";
import { inPassing, insertPrintings } from "../proofs/search-sql-rows";
import { syntheticId } from "../scryfall-fixtures";
import { editedLine, searchLine } from "../search-fixtures";

// Laws the search breaks today. Each it.fails states the right behaviour and goes red when
// someone fixes it. Turn it into a plain test then.

describe("a search on Postgres", () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await openTestDatabase();
  });
  afterAll(() => database.close());

  // Works on Shock, Lightning Bolt and printings like Shock but for `changes`, which the
  // import takes.
  const shock = searchLine("Shock");
  const having = (changes: Record<string, unknown>[], work: (db: Db) => Promise<void>) =>
    inPassing(database, async (tx) => {
      const lines = changes.map((change, n) => editedLine(shock, n + 1, change));
      await rows(tx, insertPrintings([shock, searchLine("Lightning Bolt", "m11"), ...lines]));
      await work(tx);
    });

  const numbers = async (db: Db, text: string) => {
    const result = await engine.search(db, { text, includeUnstocked: true });
    if (!result.ok) throw new Error(`${text}: ${result.message}`);
    expect(result.warnings, text).toEqual([]);
    return result.cards.map(({ printing }) => printing.collectorNumber);
  };

  // The index's test for "is also a" minds capitals, and the full test doesn't.
  it.fails("finds a type the rules text gives, whatever its capitals", async () => {
    const change = { oracle_id: syntheticId(90), oracle_text: "This card Is also a Cleric." };
    await having([change], async (db) => {
      expect(await numbers(db, "o:/^~ is also a cleric/")).toEqual(["s1"]);
      expect(await numbers(db, "t:cleric")).toEqual(["s1"]);
    });
  });

  // The list of joke cards comes from an index that doesn't say which printings are missing,
  // and the card_name view reads it, so the fix needs a migration.
  it.fails("calls a card a joke only by a printing Scryfall still lists", async () => {
    const card = { oracle_id: syntheticId(91), legalities: { vintage: "not_legal" } };
    await having([{ ...card, border_color: "silver" }, card], async (db) => {
      await rows(
        db,
        sql`UPDATE card_printing SET missing_since = '2026-10-30' WHERE collector_number = 's1'`,
      );
      expect(await numbers(db, "is:funny")).toEqual([]);
    });
  });
});
describe("players waiting for a search", () => {
  const nowhere = {} as Parameters<typeof answerSearch>[0];
  const empty: engine.SearchResult = {
    ok: true,
    cards: [],
    coverage: { status: "no-shops", countedShops: 0, shopsWithArrivals: 0 },
    leftOut: 0,
    page: 1,
    pageSize: 175,
    total: 0,
    warnings: [],
  };

  // With a search on Postgres, 4 searches may run. Without one, 24 may.
  it.fails("start as soon as the last search on Postgres ends", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    vi.stubEnv("LCB_SEARCH_SOCKET", "@main");
    vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", "@standby");
    const started: string[] = [];
    const lookup = vi
      .spyOn(engine, "searchWithTimeLimit")
      .mockImplementation(async (_, { text }, _ms, beforePostgres) => {
        started.push(text);
        if (text === "postgres") beforePostgres!();
        const ms = text === "postgres" ? 100 : 1_000;
        await new Promise((resolve) => setTimeout(resolve, ms));
        return empty;
      });
    const ask = (q: string) =>
      answerSearch(nowhere, new Request(`https://test.invalid/api/search?q=${q}`));
    const answers: ReturnType<typeof ask>[] = [];
    try {
      for (const q of ["a", "b", "c", "d", "postgres", "waiting"]) {
        answers.push(ask(q));
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(started).not.toContain("waiting");
      await vi.advanceTimersByTimeAsync(101);
      expect(started).toContain("waiting");
    } finally {
      await vi.advanceTimersByTimeAsync(5_000);
      await Promise.all(answers);
      lookup.mockRestore();
      vi.unstubAllEnvs();
      vi.useRealTimers();
    }
  });
});
