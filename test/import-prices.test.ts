import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PRICE_STAGING } from "@/db/prices";
import { cardPrice, importRun } from "@/db/schema";
import { createStaging, dropStaging } from "@/db/staging";
import { createHttpClient, userAgent } from "@/lib/http-client";
import { MtgjsonTally } from "@/lib/mtgjson/csv";
import { FILES } from "@/lib/mtgjson/files";
import {
  checkPrices,
  importPrices,
  savePrices,
  stagePriceFiles,
  type PriceImportOptions,
} from "@/lib/mtgjson/import";
import { createScryfallClient } from "@/lib/scryfall/client";
import { importScryfall } from "@/lib/scryfall/import";
import { openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import {
  cardIdentifierLines,
  EXPECTED_PRICES,
  expectedPrices,
  fakeMtgjson,
  FIXTURE_DATE,
  gzFile,
  IDENTIFIER_ROWS,
  PRICE_ROWS,
  priceLines,
  priceRow,
  pricesOn,
  TCGPLAYER_ROWS,
  tokenIdentifierLines,
  uuids,
} from "./mtgjson-fixtures";
import { fakeScryfall } from "./scryfall-fixtures";

let database: TestDatabase;

// The Scryfall fixture printings are the catalogue every price test runs against.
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
    ...options,
  });
}

// A run that loads, typed as one.
async function load(...args: Parameters<typeof run>) {
  const result = await run(...args);
  if (result.status !== "succeeded") throw new Error(`expected a load, got ${result.status}`);
  return result;
}

// A run that fails, with its message.
async function fail(...args: Parameters<typeof run>) {
  const result = await run(...args);
  if (result.status !== "failed") throw new Error(`expected a failure, got ${result.status}`);
  return result.error;
}

// Hands the save a snapshot directly, as a run does once it has read MTGJSON's files,
// with no freshness check and no run row: the fixture's ID lists, and `prices` (the
// fixture's, dated `date`, unless given) staged through the tally.
async function save(
  given: { date?: string; prices?: string[] } = {},
  flags = { allowMissing: false },
) {
  const { date = FIXTURE_DATE, prices = pricesOn(date) } = given;
  const files = {
    prices: await gzFile("cardPrices.csv", prices),
    cardIdentifiers: await gzFile("cardIdentifiers.csv", cardIdentifierLines),
    tokenIdentifiers: await gzFile("tokenIdentifiers.csv", tokenIdentifierLines),
  };
  const paths = {
    prices: files.prices.path,
    cardIdentifiers: files.cardIdentifiers.path,
    tokenIdentifiers: files.tokenIdentifiers.path,
  };
  const meta = { date, version: `5.3.0+${date.replaceAll("-", "")}` };
  const tally = new MtgjsonTally();
  const db = database.db;
  await createStaging(db, PRICE_STAGING);
  try {
    await stagePriceFiles(db.stageRows, paths, meta, tally);
    const snapshot = { meta, fileUri: FILES.prices, tally };
    return await db.transaction((tx) => savePrices(tx, snapshot, flags));
  } finally {
    await dropStaging(db, PRICE_STAGING);
    for (const file of Object.values(files)) await file.cleanup();
  }
}

const peakMemory = expect.any(Number);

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
    const result = await load(fakeMtgjson());
    expect(result).toMatchObject({
      status: "succeeded",
      date: "2026-10-28",
      fileUri: "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz",
    });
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
      peakMemoryMb: peakMemory,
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

  it("skips a night MTGJSON hasn't rebuilt after reading only Meta.json, naming the build", async () => {
    const fake = fakeMtgjson();
    await load(fake);
    fake.requests.length = 0;

    expect(await run(fake)).toEqual({
      status: "unchanged",
      date: "2026-10-28",
      fileUri: "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz",
      counts: { peakMemoryMb: peakMemory },
    });
    expect(fake.requests.map((r) => r.url)).toEqual(["https://mtgjson.com/api/v5/Meta.json"]);
  });

  describe("failures change nothing", () => {
    // Loads Oct 28, then returns the fake and the stored prices to compare against.
    async function loaded() {
      const fake = fakeMtgjson();
      await load(fake);
      return { fake, before: await storedPrices() };
    }

    it("counts faces that disagree toward the limit of 10 odd records, and rolls back past it, logging the build and what was read", async () => {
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
      expect(await fail(fake)).toContain(
        "more than 10 odd records, so the format may have changed",
      );
      expect(await storedPrices()).toEqual(before);
      const [, failed] = await runs();
      expect(failed).toMatchObject({
        status: "failed",
        fileUpdatedAt: new Date("2026-10-29T00:00:00Z"),
        counts: {
          mtgjsonVersion: "5.3.0+20261028",
          tcgplayerRows: TCGPLAYER_ROWS + 10,
          peakMemoryMb: peakMemory,
        },
      });
    });

    it("stops at 8 odd rows and 3 printings whose faces disagree, logging all 11", async () => {
      const { fake, before } = await loaded();
      fake.state.date = "2026-10-29";
      // Fire // Ice's second face disagrees on both its prices, Delver's on its non-foil.
      const disagreeing = [
        `foil,USD,2026-10-29,paper,60.0,tcgplayer,retail,${uuids.fireIce[1]}`,
        `normal,USD,2026-10-29,paper,3.46,tcgplayer,retail,${uuids.fireIce[1]}`,
        `normal,USD,2026-10-29,paper,0.31,tcgplayer,retail,${uuids.delver[1]}`,
      ];
      const prices = pricesOn("2026-10-29").map((line) =>
        disagreeing.includes(line) ? line.replace(/,paper,[\d.]+,/, ",paper,99.0,") : line,
      );
      const eightOdd = Array.from({ length: 8 }, () =>
        priceRow({ uuid: uuids.bolt, price: "lots", date: "2026-10-29" }),
      );
      fake.state.prices = [...prices, ...eightOdd];
      const first = prices.length + 1;
      expect(await fail(fake)).toBe(
        "more than 10 odd records, so the format may have changed; nothing was changed. " +
          `First problems: cardPrices.csv line ${first}: price 'lots' isn't a number; ` +
          `cardPrices.csv line ${first + 1}: price 'lots' isn't a number; ` +
          `cardPrices.csv line ${first + 2}: price 'lots' isn't a number`,
      );
      expect(await storedPrices()).toEqual(before);
      const [, failed] = await runs();
      const logged = (failed?.counts as { oddRecords: { problem: string }[] }).oddRecords;
      expect(logged).toHaveLength(11);
      expect(logged.filter((odd) => odd.problem.startsWith("different "))).toHaveLength(3);
    });

    it("fails when the price file is from a different day than Meta.json", async () => {
      const { fake, before } = await loaded();
      fake.state.date = "2026-10-29";
      expect(await fail(fake)).toContain(
        "but Meta.json says 2026-10-29. MTGJSON may be partway through publishing",
      );
      expect(await storedPrices()).toEqual(before);
    });

    it("fails when a download never matches its published checksum", async () => {
      const fake = fakeMtgjson({ badPriceChecksum: true });
      expect(await fail(fake)).toContain(
        "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz: gave up after 4 tries (SHA-256",
      );
      expect(await storedPrices()).toEqual([]);
    });

    it("fails when the file has no TCGplayer prices at all, even on the first run", async () => {
      const fake = fakeMtgjson({
        prices: priceLines.filter((line) => !line.includes("tcgplayer")),
      });
      expect(await fail(fake)).toContain("MTGJSON's price file has no TCGplayer prices");
      expect(await storedPrices()).toEqual([]);
    });
  });
});

// The merge and the brake, a snapshot handed to the save directly.
describe("savePrices", () => {
  it("drops a finish the printing doesn't come in, and ignores printings not in the catalogue", async () => {
    const counts = await save({
      prices: [
        ...priceLines,
        // Lightning Bolt's M11 printing doesn't come in etched.
        priceRow({ uuid: uuids.bolt, finish: "etched", price: "9.99" }),
        // Digital-only, so never loaded; and an ID in no list.
        priceRow({ uuid: uuids.digital, price: "0.50" }),
        priceRow({ uuid: uuids.unknown, price: "0.50" }),
      ],
    });
    expect(counts).toMatchObject({
      finishNotOnPrinting: 1,
      notInCatalogue: 2,
      added: EXPECTED_PRICES,
      oddRecords: [],
    });
    expect(await priceTable()).toEqual(expectedPrices);
  });

  it("lists faces that disagree on a price as odd, and leaves that price as it was", async () => {
    await save();
    const fireIce = "f98f4538-5b5b-475d-b98f-49d01dae6f04";
    const counts = await save({
      date: "2026-10-29",
      prices: pricesOn("2026-10-29").map((line) =>
        line ===
        priceRow({ uuid: uuids.fireIce[1], finish: "foil", price: "60.0", date: "2026-10-29" })
          ? priceRow({ uuid: uuids.fireIce[1], finish: "foil", price: "65.0", date: "2026-10-29" })
          : line,
      ),
    });
    expect(counts).toMatchObject({ keptFromBefore: 0 });
    expect(counts.oddRecords).toEqual([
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
    await save();
    // Oct 29: Lightning Bolt's only non-foil TCGplayer row has a broken price.
    const counts = await save({
      date: "2026-10-29",
      prices: pricesOn("2026-10-29").map((line) =>
        line.includes(uuids.bolt) && line.startsWith("normal,") && line.includes("tcgplayer")
          ? priceRow({ uuid: uuids.bolt, price: "lots", date: "2026-10-29" })
          : line,
      ),
    });
    expect(counts).toMatchObject({ keptFromBefore: 0, redated: EXPECTED_PRICES - 1 });
    expect(counts.oddRecords).toMatchObject([
      { file: "cardPrices.csv", problem: "price 'lots' isn't a number" },
    ]);
    const bolt = (await storedPrices()).find(
      (p) => p.scryfallId === "e768c957-3a1f-42f5-853a-96942f645df5" && p.finish === "nonfoil",
    );
    expect(bolt).toMatchObject({ price: "1.02", priceDate: "2026-10-28" });
  });

  it("never replaces a price with an older one", async () => {
    await save({ date: "2026-10-29" });
    const counts = await save({
      prices: priceLines.map((line) =>
        line.includes(uuids.bolt) && line.startsWith("normal,") && line.includes("tcgplayer")
          ? priceRow({ uuid: uuids.bolt, price: "5.00" })
          : line,
      ),
    });
    expect(counts).toMatchObject({ added: 0, changed: 0, redated: 0 });
    const bolt = (await storedPrices()).find(
      (p) => p.scryfallId === "e768c957-3a1f-42f5-853a-96942f645df5" && p.finish === "nonfoil",
    );
    expect(bolt).toMatchObject({ price: "1.02", priceDate: "2026-10-29" });
  });

  it("on the next day, updates changed prices, re-dates the rest, and keeps ones that dropped out", async () => {
    await save();
    const before = await storedPrices();

    // Oct 29: Lightning Bolt's non-foil price moves, and Birds of Paradise's foil
    // price drops out of the file.
    const birds = "0003aa31-d42e-4972-9fb9-086aefe29a2c";
    const bolt = "e768c957-3a1f-42f5-853a-96942f645df5";
    const counts = await save({
      date: "2026-10-29",
      prices: pricesOn("2026-10-29")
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
        ),
    });
    expect(counts).toMatchObject({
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

  it("loads the rest when there are 10 odd records", async () => {
    const counts = await save({
      prices: [
        ...priceLines,
        ...Array.from({ length: 10 }, () => priceRow({ uuid: uuids.bolt, price: "lots" })),
      ],
    });
    expect(counts).toMatchObject({ added: EXPECTED_PRICES });
    expect(counts.oddRecords).toHaveLength(10);
    expect(await priceTable()).toEqual(expectedPrices);
  });

  // The brake compares with the last successful run's count, so these start with a run.
  describe("the safety brake", () => {
    it("stops when TCGplayer prices drop by more than 5%, changing nothing, unless a person allows it", async () => {
      await load(fakeMtgjson());
      const before = await storedPrices();
      // Birds of Paradise's two prices leave: 35 of 37 rows, a 5.4% drop.
      const fewer = {
        date: "2026-10-29",
        prices: pricesOn("2026-10-29").filter(
          (line) =>
            !(line.endsWith("67e1f03c-37c4-5752-9ee2-ac5049cb0a8b") && line.includes("tcgplayer")),
        ),
      };
      await expect(save(fewer)).rejects.toThrow(
        "safety brake: 2 of 37 TCGplayer prices (5.4%) would go, so nothing was changed. " +
          "If the drop is real, rerun with --allow-missing.",
      );
      expect(await storedPrices()).toEqual(before);

      const allowed = await save(fewer, { allowMissing: true });
      expect(allowed).toMatchObject({
        brakeOverridden: [{ what: "TCGplayer prices", wouldGo: 2, outOf: 37 }],
        keptFromBefore: 2,
      });
    });

    it("has no brake on the first run", async () => {
      const counts = await save({
        prices: [priceLines[0]!, priceRow({ uuid: uuids.bolt, price: "1.02" })],
      });
      expect(counts).toMatchObject({ added: 1 });
    });

    it("lets a drop of 5% or less through", async () => {
      await load(fakeMtgjson());
      // Birds of Paradise's foil price leaves: 36 of 37 rows, a 2.7% drop.
      const counts = await save({
        date: "2026-10-29",
        prices: pricesOn("2026-10-29").filter(
          (line) =>
            line !==
            "foil,USD,2026-10-29,paper,14.37,tcgplayer,retail,67e1f03c-37c4-5752-9ee2-ac5049cb0a8b",
        ),
      });
      expect(counts).toMatchObject({ keptFromBefore: 1 });
      expect(counts).not.toHaveProperty("brakeOverridden");
    });
  });
});

describe("checkPrices (--check)", () => {
  // What reading MTGJSON's files found, as a run logs it and --check reports it.
  const reading = (counts: ReturnType<MtgjsonTally["summary"]>) => ({
    identifierRows: counts.identifierRows,
    withoutScryfallId: counts.withoutScryfallId,
    priceRows: counts.priceRows,
    tcgplayerRows: counts.tcgplayerRows,
    tcgplayerByFinish: counts.tcgplayerByFinish,
    oddRecords: counts.oddRecords,
  });

  it("reads the same files as a run does, to the same counts and odd records", async () => {
    const twoOdd = Array.from({ length: 2 }, () =>
      priceRow({ uuid: uuids.bolt, price: "lots", date: FIXTURE_DATE }),
    );
    const fake = fakeMtgjson({ prices: [...priceLines, ...twoOdd] });
    const { counts } = await load(fake);
    const report = await checkPrices(
      createHttpClient({ fetch: fake.fetch, sleep: async () => {} }),
    );

    expect(reading(report)).toEqual(reading(counts));
    // An odd row still counts as read, as a TCGplayer row.
    expect(report).toMatchObject({ priceRows: PRICE_ROWS + 2, tcgplayerRows: TCGPLAYER_ROWS + 2 });
    expect(report.oddRecords).toEqual([
      { file: "cardPrices.csv", line: PRICE_ROWS + 2, problem: "price 'lots' isn't a number" },
      { file: "cardPrices.csv", line: PRICE_ROWS + 3, problem: "price 'lots' isn't a number" },
    ]);
  });

  it("reports a file with no TCGplayer prices as zero rows, where a run stops (decision 53)", async () => {
    const fake = fakeMtgjson({
      prices: priceLines.filter((line) => !line.includes("tcgplayer")),
    });
    const report = await checkPrices(
      createHttpClient({ fetch: fake.fetch, sleep: async () => {} }),
    );
    expect(report).toMatchObject({
      tcgplayerRows: 0,
      tcgplayerByFinish: { nonfoil: 0, foil: 0, etched: 0 },
      oddRecords: [],
    });
    expect(await fail(fake)).toContain("MTGJSON's price file has no TCGplayer prices");
  });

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
    expect(fake.requests.every((r) => r.userAgent === userAgent)).toBe(true);
    expect(fake.requests.map((r) => r.accept)).toEqual([
      "application/json",
      ...Array.from({ length: 6 }, () => "*/*"),
    ]);
  });
});
