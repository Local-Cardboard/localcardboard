import { sql } from "drizzle-orm";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { rows, type Db } from "@/db/query";
import { search } from "@/db/search/engine";
import {
  markSearchFactsFresh,
  readSearchFactsFreshness,
  refreshCheapestUsd,
  refreshSearchFacts,
} from "@/db/search-facts";
import { createHttpClient } from "@/lib/http-client";
import { importScryfall } from "@/lib/scryfall/import";
import { hasRealPostgres, resetScryfall } from "./db";
import { dayAfter, withTestDatabase } from "./import-helpers";
import { fakeScryfall } from "./scryfall-fixtures";
import { rolledBack } from "./properties/shops-stock-helpers";
import {
  digitalHistoryLines,
  digitalHistorySetLines,
  editedLine,
  historyDigitalLines,
  historyId,
  historyLines,
  importSnapshot,
  loadPrices,
  loadPrintings,
  markMissing,
  printingId,
  searchLine,
  searchLines,
} from "./search-fixtures";

const database = withTestDatabase(resetScryfall);

async function names(text: string): Promise<string[]> {
  const result = await search(database.db, { text: `${text} include:unstocked` });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result.cards.map((card) => card.name);
}

// The sets of the Lightning Bolt printings cheapest:usd finds.
async function cheapestSet(): Promise<string[]> {
  const result = await search(database.db, {
    text: '!"Lightning Bolt" cheapest:usd unique:prints include:unstocked',
  });
  if (!result.ok) throw new Error(result.message);
  return result.cards
    .filter((card) => card.name === "Lightning Bolt")
    .map((card) => card.printing.setCode);
}

describe("precomputed search facts and staleness fallback", () => {
  it("populates card and printing search facts on Scryfall import and falls back immediately on direct SQL mutations", async () => {
    await importSnapshot(database, {
      sets: digitalHistorySetLines,
      printings: [...historyLines, ...digitalHistoryLines],
      digitalPrintings: historyDigitalLines,
    });

    expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: true, prices: true });
    expect(await names("prints=17")).toEqual(["Shivan Dragon"]);
    expect(await names("paperprints=13")).toEqual(["Shivan Dragon"]);
    expect(await names("sets=14")).toEqual(["Shivan Dragon"]);
    expect(await names("papersets=11")).toEqual(["Shivan Dragon"]);
    expect(await names("illustrations=6")).toEqual(["Shivan Dragon"]);
    expect(await names("is:unique")).toEqual(["Brine Hag", "Mardu Hateblade"]);
    expect(await names("new:art -new:artist")).toEqual(["Shivan Dragon"]);
    expect(await names("sets>tou")).toEqual(["Shivan Dragon"]);

    // Direct mutation to card_printing invalidates both cards and prices via trigger.
    await markMissing(database, [historyId("sld", "7180")]);
    expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: false, prices: false });

    // Live SQL fallback immediately reflects the missing printing with zero staleness.
    expect(await names("prints=16")).toEqual(["Shivan Dragon"]);
    expect(await names("illustrations=5")).toEqual(["Shivan Dragon"]);
    expect(await names("new:art -new:artist")).toEqual([]);

    // Refreshing brings facts back to fresh and keeps exact parity.
    await refreshSearchFacts(database.db);
    expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: true, prices: true });
    expect(await names("prints=16")).toEqual(["Shivan Dragon"]);
    expect(await names("illustrations=5")).toEqual(["Shivan Dragon"]);
    expect(await names("new:art -new:artist")).toEqual([]);
  });

  it("refreshes cheapest_usd on price import and falls back immediately on direct card_price mutations", async () => {
    await importSnapshot(database, { printings: searchLines });
    const lea = printingId("Lightning Bolt", "lea");
    const m11 = printingId("Lightning Bolt", "m11");

    await loadPrices(database, [
      { scryfallId: lea, finish: "nonfoil", price: "630.00" },
      { scryfallId: m11, finish: "nonfoil", price: "1.04" },
    ]);
    expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: true, prices: true });

    expect(await cheapestSet()).toEqual(["m11"]);

    // Direct price update invalidates only prices, keeping cards fresh.
    await database.rows(
      sql`UPDATE card_price SET price = 0.50 WHERE scryfall_id = ${lea}::uuid AND finish = 'nonfoil'`,
    );
    expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: true, prices: false });
    expect(await cheapestSet()).toEqual(["lea"]);

    // Refreshing cheapest_usd restores prices freshness with the new cheapest printing.
    await refreshCheapestUsd(database.db);
    expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: true, prices: true });
    expect(await cheapestSet()).toEqual(["lea"]);
  });

  it("keeps prices stale when a price import runs after a direct printing mutation", async () => {
    await importSnapshot(database, { printings: searchLines });
    const lea = printingId("Lightning Bolt", "lea");
    const m11 = printingId("Lightning Bolt", "m11");

    await loadPrintings(database, [editedLine(searchLine("Shock"), 999, { set: "m21" })]);
    expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: false, prices: false });

    await loadPrices(database, [
      { scryfallId: lea, finish: "nonfoil", price: "0.25" },
      { scryfallId: m11, finish: "nonfoil", price: "1.04" },
    ]);
    expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: false, prices: false });

    expect(await cheapestSet()).toEqual(["lea"]);
  });
});

// Every word the side tables answer, and the two that compare a count with a stat.
const FACT_SEARCHES = [
  ...["new:art", "new:artist", "-new:artist", "new:flavor", "new:rarity", "new:frame"],
  ...["cheapest:usd", "prints>=2", "prints=1", "paperprints>=2", "sets>=2", "papersets=1"],
  ...["illustrations>=2", "illustrations=1", "is:unique", "-is:unique", "sets>tou", "prints<=pow"],
];

async function printingsFound(text: string): Promise<string[]> {
  const result = await search(database.db, {
    text: `${text} unique:prints include:unstocked`,
    pageSize: 1000,
  });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result.cards.map((card) => card.printing.scryfallId).sort();
}

async function answers(): Promise<Record<string, string[]>> {
  const found: Record<string, string[]> = {};
  for (const text of FACT_SEARCHES) found[text] = await printingsFound(text);
  return found;
}

const factTables = (db: Db = database.db) =>
  Promise.all([
    rows(db, sql`SELECT * FROM card_search_facts ORDER BY card_key`),
    rows(db, sql`SELECT * FROM printing_search_facts ORDER BY scryfall_id`),
  ]);

// What a full rebuild would store now, without keeping it.
async function rebuiltFactTables() {
  return rolledBack(database.db, async (tx) => {
    await refreshSearchFacts(tx);
    return factTables(tx);
  });
}

// The side tables are marked fresh, hold what a rebuild would, and every search that reads
// them finds the printings the live SQL finds once the flags are cleared.
async function expectFactsCurrent(): Promise<void> {
  expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: true, prices: true });
  const stored = await factTables();
  expect(stored).toEqual(await rebuiltFactTables());
  const fromFacts = await answers();
  await database.rows(sql`UPDATE search_facts_state SET fresh = false`);
  const live = await answers();
  await database.rows(sql`UPDATE search_facts_state SET fresh = true`);
  expect(fromFacts).toEqual(live);
  expect(stored[1].length).toBeGreaterThan(0);
}

describe.each([
  ["all search facts", refreshSearchFacts],
  ["the cheapest printings", refreshCheapestUsd],
])("a refresh of %s", (_, refresh) => {
  it("reports what stopped it, not the aborted transaction", async () => {
    const stopped = rolledBack(database.db, async (tx) => {
      await tx.execute(sql`ALTER TABLE printing_search_facts RENAME TO moved_facts`);
      await refresh(tx);
    });
    // undefined_table. Any later statement would fail with 25P02 instead.
    await expect(stopped).rejects.toMatchObject({ cause: { code: "42P01" } });
  });

  it("gives the rest of an import's transaction its nested loops back", async () => {
    const [setting] = await rolledBack(database.db, async (tx) => {
      await refresh(tx);
      return rows<{ enable_nestloop: string }>(tx, sql`SHOW enable_nestloop`);
    });
    expect(setting).toEqual({ enable_nestloop: "on" });
  });
});

describe("search facts through the Scryfall import's write paths", () => {
  const DRAGON_SLD = historyId("sld", "7180");
  const lines = [...historyLines, ...digitalHistoryLines, ...historyDigitalLines];
  const sets = digitalHistorySetLines.map((line) => JSON.parse(line) as Record<string, unknown>);

  const run = (fake: ReturnType<typeof fakeScryfall>, allowMissing = false) =>
    importScryfall({
      db: database.db,
      client: createHttpClient({ fetch: fake.fetch, sleep: async () => {} }),
      allowMissing,
    });

  const nextFile = (fake: ReturnType<typeof fakeScryfall>, next: string[]) =>
    Object.assign(fake.state, { lines: next, updatedAt: dayAfter(fake.state.updatedAt) });

  async function imported() {
    const fake = fakeScryfall({ lines, sets });
    expect(await run(fake)).toMatchObject({ status: "succeeded" });
    await loadPrices(database, [
      { scryfallId: DRAGON_SLD, finish: "foil", price: "12.00" },
      { scryfallId: historyId("fdn", "206"), finish: "nonfoil", price: "0.40" },
      { scryfallId: historyId("lea", "174"), finish: "nonfoil", price: "900.00" },
    ]);
    await expectFactsCurrent();
    return fake;
  }

  const printsOf = async (name: string) => {
    for (let n = 1; n < 40; n += 1) if ((await names(`prints=${n}`)).includes(name)) return n;
    throw new Error(`${name} has no print count`);
  };

  it("keeps them right when the same file, and the next day's identical file, change nothing", async () => {
    const fake = await imported();
    const before = await factTables();

    expect(await run(fake)).toMatchObject({ status: "unchanged" });
    await expectFactsCurrent();

    // Every line is skipped by its source hash, so no printing row is written.
    nextFile(fake, lines);
    const outcome = await run(fake);
    expect(outcome.status).not.toBe("failed");
    await expectFactsCurrent();
    expect(await factTables()).toEqual(before);
  });

  it("recomputes them when one line of the file changed", async () => {
    const fake = await imported();
    const before = await factTables();
    const changed = lines.map((line) => {
      const printing = JSON.parse(line) as Record<string, unknown>;
      return printing.id === DRAGON_SLD
        ? JSON.stringify({
            ...printing,
            artist: "Someone New",
            illustration_id: "11111111-2222-4333-8444-555555555555",
            released_at: "1993-01-01",
          })
        : line;
    });
    nextFile(fake, changed);
    expect(await run(fake)).toMatchObject({
      status: "succeeded",
      counts: { printings: { changed: 1 } },
    });
    await expectFactsCurrent();
    expect(await factTables()).not.toEqual(before);
    expect(await printingsFound("new:art")).toContain(DRAGON_SLD);
  });

  it("drops a printing the file no longer lists", async () => {
    const fake = await imported();
    const dragonPrints = await printsOf("Shivan Dragon");
    nextFile(
      fake,
      lines.filter((line) => (JSON.parse(line) as { id: string }).id !== DRAGON_SLD),
    );
    expect(await run(fake)).toMatchObject({
      status: "succeeded",
      counts: { printings: { markedMissing: 1 } },
    });
    await expectFactsCurrent();
    expect(await printsOf("Shivan Dragon")).toBe(dragonPrints - 1);
    expect(
      await database.rows(
        sql`SELECT 1 FROM printing_search_facts WHERE scryfall_id = ${DRAGON_SLD}::uuid`,
      ),
    ).toEqual([]);
  });

  it("leaves them as they were when an import stops after writing printings, and the next one recovers", async () => {
    const fake = await imported();
    const before = await factTables();
    const firstFile = fake.state.updatedAt;
    // The safety brake stops this file after the printings are marked missing, and the
    // whole save rolls back.
    nextFile(fake, lines.slice(8));
    expect(await run(fake)).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/^safety brake/) as string,
    });
    expect(await factTables()).toEqual(before);
    await expectFactsCurrent();

    Object.assign(fake.state, { lines, updatedAt: dayAfter(dayAfter(firstFile)) });
    expect((await run(fake)).status).not.toBe("failed");
    await expectFactsCurrent();
    expect(await factTables()).toEqual(before);
  });

  it("fills them on the first import after the migration, though no line of the file changed", async () => {
    const fake = await imported();
    const before = await factTables();
    const emptyAsMigrated = async () => {
      await database.rows(sql`TRUNCATE card_search_facts, printing_search_facts`);
      await database.rows(sql`UPDATE search_facts_state SET fresh = false`);
    };

    // The migration leaves the tables empty and marked stale. Searches read the live SQL.
    await emptyAsMigrated();
    expect(await names("is:unique")).toEqual(["Brine Hag", "Mardu Hateblade"]);
    expect(await run(fake)).toMatchObject({ status: "unchanged" });
    await expectFactsCurrent();
    expect(await factTables()).toEqual(before);

    // The same when the first run reads a new file whose every line is skipped by its hash.
    await emptyAsMigrated();
    nextFile(fake, lines);
    expect((await run(fake)).status).not.toBe("failed");
    await expectFactsCurrent();
    expect(await factTables()).toEqual(before);
  });

  // An import marks unchanged facts fresh again on the strength of what it read at its
  // start. A hand edit that commits just after that read would otherwise be marked fresh.
  it.runIf(hasRealPostgres)(
    "makes a hand edit wait for a running import, then leaves the facts marked stale",
    async () => {
      await imported();
      const other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      try {
        const { edit } = await database.db.transaction(async (tx) => {
          const fresh = await readSearchFactsFreshness(tx, { lock: true });
          expect(fresh).toEqual({ cards: true, prices: true });
          const edit = other`UPDATE card_printing SET missing_since = '2026-10-30'
            WHERE scryfall_id = ${DRAGON_SLD}::uuid`.then(() => "edited");
          const waiting = sql`SELECT pid FROM pg_locks WHERE NOT granted
            AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
          await expect.poll(() => rows(tx, waiting)).toHaveLength(1);
          await markSearchFactsFresh(tx, ["cards", "prices"]);
          return { edit };
        });
        expect(await edit).toBe("edited");
      } finally {
        await other.end();
      }
      expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: false, prices: false });
      const dragonPrints = await printsOf("Shivan Dragon");
      await refreshSearchFacts(database.db);
      expect(await printsOf("Shivan Dragon")).toBe(dragonPrints);
    },
  );
});
