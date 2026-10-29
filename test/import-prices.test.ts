import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cardPrice, importRun } from "@/db/schema";
import { copyCards, insertCards } from "@/db/scryfall";
import { copyRows, insertRows, type RowStager } from "@/db/prices";
import { createHttpClient } from "@/lib/http-client";
import { checkPrices, importPrices, type PriceImportOptions } from "@/lib/mtgjson/import";
import { createScryfallClient } from "@/lib/scryfall/client";
import { importScryfall } from "@/lib/scryfall/import";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import {
  EXPECTED_PRICES,
  expectedPrices,
  fakeMtgjson,
  IDENTIFIER_ROWS,
  PRICE_ROWS,
  priceLines,
  priceRow,
  pricesOn,
  TCGPLAYER_ROWS,
  uuids,
} from "./mtgjson-fixtures";
import { fakeScryfall } from "./scryfall-fixtures";

let database: TestDatabase;

// The Scryfall fixture cards are the catalogue every price test runs against.
beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  await importScryfall({
    db: database.db,
    client: createScryfallClient({
      fetch: fakeScryfall().fetch,
      sleep: async () => {},
      minApiIntervalMs: 0,
    }),
    stageCards: hasRealPostgres ? copyCards(database.client!) : insertCards,
  });
});

beforeEach(async () => {
  await database.rows(sql`TRUNCATE card_price`);
  await database.rows(sql`DELETE FROM import_run WHERE source = 'mtgjson'`);
});

afterAll(async () => {
  await database.close();
});

function run(
  fake: ReturnType<typeof fakeMtgjson>,
  options: Partial<Pick<PriceImportOptions, "force" | "allowMissing">> = {},
) {
  return importPrices({
    db: database.db,
    client: createHttpClient({ fetch: fake.fetch, sleep: async () => {} }),
    stageRows: stageRows(),
    ...options,
  });
}

// Real Postgres (CI) stages rows with COPY, as the job does; PGlite uses inserts.
function stageRows(): RowStager {
  if (!hasRealPostgres) return insertRows;
  if (!database.client) throw new Error("real Postgres, but no postgres.js client for COPY");
  return copyRows(database.client);
}

const storedPrices = () =>
  database.db.select().from(cardPrice).orderBy(asc(cardPrice.scryfallId), asc(cardPrice.finish));

// Scryfall ID → finish → price, like `expectedPrices`.
async function priceTable() {
  const table: Record<string, Record<string, string>> = {};
  for (const row of await storedPrices()) (table[row.scryfallId] ??= {})[row.finish] = row.price;
  return table;
}

const runs = () =>
  database.db
    .select()
    .from(importRun)
    .where(eq(importRun.source, "mtgjson"))
    .orderBy(asc(importRun.id));

describe("importPrices", () => {
  it("stores TCGplayer's price for each fixture printing and finish, and logs the run", async () => {
    const result = await run(fakeMtgjson());
    expect(result.status).toBe("succeeded");
    expect(await priceTable()).toEqual(expectedPrices);

    const rows = await storedPrices();
    expect(rows).toHaveLength(EXPECTED_PRICES);
    for (const row of rows) {
      expect(row).toMatchObject({
        provider: "tcgplayer",
        currency: "USD",
        priceDate: "2026-10-28",
      });
    }

    expect(result.counts).toMatchObject({
      identifierRows: IDENTIFIER_ROWS,
      withoutScryfallId: 0,
      priceRows: PRICE_ROWS,
      tcgplayerRows: TCGPLAYER_ROWS,
      tcgplayerByFinish: { nonfoil: 21, foil: 15, etched: 1 },
      oddRecords: [],
      notInCatalogue: 0,
      finishNotOnPrinting: 0,
      added: EXPECTED_PRICES,
      changed: 0,
      redated: 0,
      keptFromBefore: 0,
      mtgjsonVersion: "5.3.0+20261028",
    });
    const [logged] = await runs();
    expect(logged).toMatchObject({
      status: "succeeded",
      fileUri: "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz",
      fileUpdatedAt: new Date("2026-10-28T00:00:00Z"),
      error: null,
    });
    expect(logged?.counts).toEqual(JSON.parse(JSON.stringify(result.counts)));
  });

  it("drops a finish the printing doesn't come in, and ignores cards not in the catalogue", async () => {
    const result = await run(
      fakeMtgjson({
        prices: [
          ...priceLines,
          // Lightning Bolt (M11) has no etched printing.
          priceRow({ uuid: uuids.bolt, finish: "etched", price: "9.99" }),
          // Digital-only, so never loaded; and an ID in no list.
          priceRow({ uuid: uuids.digital, price: "0.50" }),
          priceRow({ uuid: uuids.unknown, price: "0.50" }),
        ],
      }),
    );
    expect(result.counts).toMatchObject({
      finishNotOnPrinting: 1,
      notInCatalogue: 2,
      added: EXPECTED_PRICES,
      oddRecords: [],
    });
    expect(await priceTable()).toEqual(expectedPrices);
  });

  it("lists faces that disagree on a price as odd, and leaves that price as it was", async () => {
    const fake = fakeMtgjson();
    await run(fake);
    const fireIce = "f98f4538-5b5b-475d-b98f-49d01dae6f04";
    fake.state.date = "2026-10-29";
    fake.state.prices = pricesOn("2026-10-29").map((line) =>
      line ===
      priceRow({ uuid: uuids.fireIce[1], finish: "foil", price: "60.0", date: "2026-10-29" })
        ? priceRow({ uuid: uuids.fireIce[1], finish: "foil", price: "65.0", date: "2026-10-29" })
        : line,
    );

    const result = await run(fake);
    expect(result.status).toBe("succeeded");
    expect(result.counts).toMatchObject({ keptFromBefore: 0 });
    expect(result.status === "succeeded" && result.counts.oddRecords).toEqual([
      {
        file: "cardPrices.csv",
        line: 2,
        problem: `different foil prices for one printing (${fireIce}): 60.00, 65.00`,
      },
    ]);
    const stored = await storedPrices();
    expect(stored.find((p) => p.scryfallId === fireIce && p.finish === "foil")).toMatchObject({
      price: "60.00",
      priceDate: "2026-10-28",
    });
    expect(stored.find((p) => p.scryfallId === fireIce && p.finish === "nonfoil")).toMatchObject({
      price: "3.46",
      priceDate: "2026-10-29",
    });
  });

  it("lists a price skipped as odd once, not also as kept from before, and leaves it as it was", async () => {
    const fake = fakeMtgjson();
    await run(fake);
    // Oct 29: Lightning Bolt's only non-foil TCGplayer row has a broken price.
    fake.state.date = "2026-10-29";
    fake.state.prices = pricesOn("2026-10-29").map((line) =>
      line.includes(uuids.bolt) && line.startsWith("normal,") && line.includes("tcgplayer")
        ? priceRow({ uuid: uuids.bolt, price: "lots", date: "2026-10-29" })
        : line,
    );

    const result = await run(fake);
    expect(result.counts).toMatchObject({ keptFromBefore: 0, redated: EXPECTED_PRICES - 1 });
    expect(result.status === "succeeded" && result.counts.oddRecords).toMatchObject([
      { file: "cardPrices.csv", problem: "price 'lots' isn't a number" },
    ]);
    const bolt = (await storedPrices()).find(
      (p) => p.scryfallId === "e768c957-3a1f-42f5-853a-96942f645df5" && p.finish === "nonfoil",
    );
    expect(bolt).toMatchObject({ price: "1.02", priceDate: "2026-10-28" });
  });

  it("skips the downloads when MTGJSON's date isn't newer, and logs the run as unchanged", async () => {
    const fake = fakeMtgjson();
    await run(fake);
    fake.requests.length = 0;

    const same = await run(fake);
    expect(same).toEqual({
      status: "unchanged",
      date: "2026-10-28",
      counts: { mtgjsonVersion: "5.3.0+20261028" },
    });
    // A stale copy of yesterday's build, as a cache might serve.
    fake.state.date = "2026-10-27";
    expect((await run(fake)).status).toBe("unchanged");

    expect(fake.requests.map((r) => r.url)).toEqual([
      "https://mtgjson.com/api/v5/Meta.json",
      "https://mtgjson.com/api/v5/Meta.json",
    ]);
    expect((await runs()).map((r) => r.status)).toEqual(["succeeded", "unchanged", "unchanged"]);
  });

  it("loads anyway with --force, but never replaces a price with an older one", async () => {
    const fake = fakeMtgjson({ date: "2026-10-29", prices: pricesOn("2026-10-29") });
    await run(fake);
    fake.state.date = "2026-10-28";
    fake.state.prices = priceLines.map((line) =>
      line.includes(uuids.bolt) && line.startsWith("normal,") && line.includes("tcgplayer")
        ? priceRow({ uuid: uuids.bolt, price: "5.00" })
        : line,
    );
    const result = await run(fake, { force: true });
    expect(result.status).toBe("succeeded");
    expect(result.counts).toMatchObject({ added: 0, changed: 0, redated: 0 });
    const bolt = (await storedPrices()).find(
      (p) => p.scryfallId === "e768c957-3a1f-42f5-853a-96942f645df5" && p.finish === "nonfoil",
    );
    expect(bolt).toMatchObject({ price: "1.02", priceDate: "2026-10-29" });
  });

  it("compares MTGJSON's date with the newest file loaded, so an older one can't bring on a reload", async () => {
    const fake = fakeMtgjson({ date: "2026-10-29", prices: pricesOn("2026-10-29") });
    await run(fake);
    const skipsOct29 = async () => {
      fake.state.date = "2026-10-29";
      fake.state.prices = pricesOn("2026-10-29");
      fake.requests.length = 0;
      expect((await run(fake)).status).toBe("unchanged");
      expect(fake.requests.map((r) => r.url)).toEqual(["https://mtgjson.com/api/v5/Meta.json"]);
    };

    // A stale Meta.json from the day before, as a cache might serve.
    fake.state.date = "2026-10-28";
    expect((await run(fake)).status).toBe("unchanged");
    await skipsOct29();

    // A forced load of the day before's file.
    fake.state.date = "2026-10-28";
    fake.state.prices = priceLines;
    expect((await run(fake, { force: true })).status).toBe("succeeded");
    await skipsOct29();

    expect((await runs()).map((r) => r.status)).toEqual([
      "succeeded",
      "unchanged",
      "unchanged",
      "succeeded",
      "unchanged",
    ]);
  });

  it("on the next day, updates changed prices, re-dates the rest, and keeps ones that dropped out", async () => {
    const fake = fakeMtgjson();
    await run(fake);
    const before = await storedPrices();

    // Oct 29: Lightning Bolt's non-foil price moves, and Birds of Paradise's foil
    // price drops out of the file.
    const birds = "0003aa31-d42e-4972-9fb9-086aefe29a2c";
    const bolt = "e768c957-3a1f-42f5-853a-96942f645df5";
    fake.state.date = "2026-10-29";
    fake.state.prices = pricesOn("2026-10-29")
      .filter(
        (line) =>
          line !==
          "foil,USD,2026-10-29,paper,14.37,tcgplayer,retail,67e1f03c-37c4-5752-9ee2-ac5049cb0a8b",
      )
      .map((line) =>
        line ===
        "normal,USD,2026-10-29,paper,1.02,tcgplayer,retail,6ca7af0b-4b6a-59ba-90be-6da4f62bcff1"
          ? "normal,USD,2026-10-29,paper,1.10,tcgplayer,retail,6ca7af0b-4b6a-59ba-90be-6da4f62bcff1"
          : line,
      );

    const result = await run(fake);
    expect(result.counts).toMatchObject({
      added: 0,
      changed: 1,
      redated: EXPECTED_PRICES - 2,
      keptFromBefore: 1,
    });
    const after = await storedPrices();
    const find = (rows: typeof after, id: string, finish: string) =>
      rows.find((p) => p.scryfallId === id && p.finish === finish);
    expect(find(after, bolt, "nonfoil")).toMatchObject({ price: "1.10", priceDate: "2026-10-29" });
    expect(find(after, bolt, "nonfoil")?.updatedAt.getTime()).toBeGreaterThanOrEqual(
      find(before, bolt, "nonfoil")!.updatedAt.getTime(),
    );
    expect(find(after, bolt, "foil")).toMatchObject({ price: "6.89", priceDate: "2026-10-29" });
    expect(find(after, bolt, "foil")?.updatedAt).toEqual(find(before, bolt, "foil")?.updatedAt);
    expect(find(after, birds, "foil")).toMatchObject({ price: "14.37", priceDate: "2026-10-28" });
    expect(after).toHaveLength(EXPECTED_PRICES);
  });

  describe("failures change nothing and are logged", () => {
    // Loads Oct 28, then returns the fake and the stored prices to compare against.
    async function loaded() {
      const fake = fakeMtgjson();
      await run(fake);
      return { fake, before: await storedPrices() };
    }

    it("loads the rest when there are 10 odd records", async () => {
      const fake = fakeMtgjson({
        prices: [
          ...priceLines,
          ...Array.from({ length: 10 }, () => priceRow({ uuid: uuids.bolt, price: "lots" })),
        ],
      });
      const result = await run(fake);
      expect(result.status).toBe("succeeded");
      expect(result.counts).toMatchObject({ added: EXPECTED_PRICES });
      expect(result.status === "succeeded" && result.counts.oddRecords).toHaveLength(10);
      expect(await priceTable()).toEqual(expectedPrices);
    });

    it("counts faces that disagree toward the limit of 10 odd records, and rolls back past it", async () => {
      const { fake, before } = await loaded();
      fake.state.date = "2026-10-29";
      const tenOdd = Array.from({ length: 10 }, () =>
        priceRow({ uuid: uuids.bolt, price: "lots", date: "2026-10-29" }),
      );
      fake.state.prices = [
        ...pricesOn("2026-10-29").map((line) =>
          line.startsWith("foil,") && line.endsWith(uuids.fireIce[1]) && line.includes("tcgplayer")
            ? line.replace(",60.0,", ",65.0,")
            : line,
        ),
        ...tenOdd,
      ];
      await expect(run(fake)).rejects.toThrow("more than 10 odd records in MTGJSON's files");
      expect(await storedPrices()).toEqual(before);
      const [, failed] = await runs();
      expect(failed).toMatchObject({
        status: "failed",
        fileUpdatedAt: new Date("2026-10-29T00:00:00Z"),
        counts: { mtgjsonVersion: "5.3.0+20261028", tcgplayerRows: TCGPLAYER_ROWS + 10 },
      });
      expect(failed?.error).toContain("more than 10 odd records");
    });

    it("stops when TCGplayer prices drop by more than 5%, unless a person allows it", async () => {
      const { fake, before } = await loaded();
      // Birds of Paradise's two prices leave: 35 of 37 rows, a 5.4% drop.
      fake.state.date = "2026-10-29";
      fake.state.prices = pricesOn("2026-10-29").filter(
        (line) =>
          !(line.endsWith("67e1f03c-37c4-5752-9ee2-ac5049cb0a8b") && line.includes("tcgplayer")),
      );
      await expect(run(fake)).rejects.toThrow(
        "safety brake: MTGJSON's file has 35 TCGplayer prices, 5.4% fewer than the 37 last time, " +
          "so nothing was changed. If the drop is real, rerun with --allow-missing.",
      );
      expect(await storedPrices()).toEqual(before);

      const allowed = await run(fake, { allowMissing: true });
      expect(allowed.counts).toMatchObject({
        brakeOverridden: { tcgplayerRows: 35, before: 37 },
        keptFromBefore: 2,
      });
      expect((await runs()).map((r) => r.status)).toEqual(["succeeded", "failed", "succeeded"]);
    });

    it("has no brake on the first run", async () => {
      const fake = fakeMtgjson({
        prices: [priceLines[0]!, priceRow({ uuid: uuids.bolt, price: "1.02" })],
      });
      const result = await run(fake);
      expect(result).toMatchObject({ status: "succeeded", counts: { added: 1 } });
    });

    it("lets a drop of 5% or less through", async () => {
      const { fake } = await loaded();
      fake.state.date = "2026-10-29";
      fake.state.prices = pricesOn("2026-10-29").filter(
        (line) =>
          line !==
          "foil,USD,2026-10-29,paper,14.37,tcgplayer,retail,67e1f03c-37c4-5752-9ee2-ac5049cb0a8b",
      );
      expect((await run(fake)).status).toBe("succeeded");
    });

    it("fails when the price file is from a different day than Meta.json", async () => {
      const { fake, before } = await loaded();
      fake.state.date = "2026-10-29";
      await expect(run(fake)).rejects.toThrow(
        "but Meta.json says 2026-10-29. MTGJSON may be partway through publishing",
      );
      expect(await storedPrices()).toEqual(before);
      expect((await runs()).map((r) => r.status)).toEqual(["succeeded", "failed"]);
    });

    it("fails when a download never matches its published checksum", async () => {
      const fake = fakeMtgjson({ badPriceChecksum: true });
      await expect(run(fake)).rejects.toThrow(
        "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz: gave up after 4 tries (SHA-256",
      );
      expect(await storedPrices()).toEqual([]);
      expect((await runs()).map((r) => r.status)).toEqual(["failed"]);
    });

    it("fails when the file has no TCGplayer prices at all, even on the first run", async () => {
      const fake = fakeMtgjson({
        prices: priceLines.filter((line) => !line.includes("tcgplayer")),
      });
      await expect(run(fake)).rejects.toThrow("MTGJSON's price file has no TCGplayer prices");
      expect(await storedPrices()).toEqual([]);
    });
  });
});

describe("checkPrices (--check)", () => {
  it("downloads and reads the real files' worth of steps without touching the database", async () => {
    const fake = fakeMtgjson();
    const report = await checkPrices(
      createHttpClient({ fetch: fake.fetch, sleep: async () => {} }),
    );
    expect(report).toMatchObject({
      date: "2026-10-28",
      version: "5.3.0+20261028",
      identifierRows: IDENTIFIER_ROWS,
      withoutScryfallId: 0,
      priceRows: PRICE_ROWS,
      tcgplayerRows: TCGPLAYER_ROWS,
      tcgplayerByFinish: { nonfoil: 21, foil: 15, etched: 1 },
      oddRecords: [],
    });
    expect(report.peakMemoryMb).toBeGreaterThan(0);
    expect(fake.requests.map((r) => r.url.replace("https://mtgjson.com/api/v5/", ""))).toEqual([
      "Meta.json",
      "csv/cardIdentifiers.csv.gz.sha256",
      "csv/cardIdentifiers.csv.gz",
      "csv/tokenIdentifiers.csv.gz.sha256",
      "csv/tokenIdentifiers.csv.gz",
      "csv/cardPrices.csv.gz.sha256",
      "csv/cardPrices.csv.gz",
    ]);
    expect(fake.requests.every((r) => r.userAgent?.startsWith("LocalCardboard/0.3.0 "))).toBe(true);
    expect(fake.requests.map((r) => r.accept)).toEqual([
      "application/json",
      ...Array.from({ length: 6 }, () => "*/*"),
    ]);
  });
});
