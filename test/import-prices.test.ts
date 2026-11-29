import { asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/query";
import { cardPrice, cardPrinting, importRun } from "@/db/schema";
import type { ImportDb } from "@/db/staging";
import { createHttpClient, userAgent } from "@/lib/http-client";
import { MtgjsonTally } from "@/lib/mtgjson/csv";
import { checkPrices, importPrices, type PriceImportOptions } from "@/lib/mtgjson/import";
import { importScryfall } from "@/lib/scryfall/import";
import { runCommand, runDamagedImport, steadyOutput } from "./command";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import {
  cardIdentifierLines,
  EXPECTED_PRICES,
  expectedPrices,
  fakeMtgjson,
  FIXTURE_DATE,
  identifierRow,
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
    client: createHttpClient({
      fetch: fakeScryfall().fetch,
      sleep: async () => {},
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
  options: Partial<Pick<PriceImportOptions, "db" | "force" | "allowMissing">> = {},
) {
  return importPrices({
    db: database.db,
    client: createHttpClient({ fetch: fake.fetch, sleep: async () => {} }),
    ...options,
  });
}

async function load(...args: Parameters<typeof run>) {
  const result = await run(...args);
  if (result.status !== "succeeded") throw new Error(`expected a load, got ${result.status}`);
  return result;
}

async function fail(...args: Parameters<typeof run>) {
  const result = await run(...args);
  if (result.status !== "failed") throw new Error(`expected a failure, got ${result.status}`);
  return result.error;
}

// MTGJSON's next build, as the fake serves it: `date`'s file, with `prices` (the
// fixture's, re-dated, unless given).
function nextBuild(fake: ReturnType<typeof fakeMtgjson>, date: string, prices = pricesOn(date)) {
  Object.assign(fake.state, { date, version: `5.3.0+${date.replaceAll("-", "")}`, prices });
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

  it("skips a night MTGJSON hasn't rebuilt after reading only Meta.json and its checksum, naming the build", async () => {
    const fake = fakeMtgjson();
    await load(fake);
    fake.requests.length = 0;

    expect(await run(fake)).toEqual({
      status: "unchanged",
      date: "2026-10-28",
      fileUri: "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz",
      counts: { peakMemoryMb: peakMemory },
    });
    expect(fake.requests.map((r) => r.url)).toEqual([
      "https://mtgjson.com/api/v5/Meta.json.sha256",
      "https://mtgjson.com/api/v5/Meta.json",
    ]);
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
      const fake = fakeMtgjson({ badChecksumFor: "csv/cardPrices.csv.gz" });
      expect(await fail(fake)).toContain(
        "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz: gave up after 4 tries (SHA-256",
      );
      expect(await storedPrices()).toEqual([]);
    });

    it("fails when the next build's Meta.json never matches its published checksum", async () => {
      const { fake, before } = await loaded();
      nextBuild(fake, "2026-10-29");
      fake.state.badChecksumFor = "Meta.json";
      expect(await fail(fake)).toContain(
        "https://mtgjson.com/api/v5/Meta.json: gave up after 4 tries (SHA-256",
      );
      expect(await storedPrices()).toEqual(before);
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

const nothingLinked =
  "safety brake: the run found 37 of 37 TCGplayer prices linked to no printing (100.0%), " +
  "so nothing was changed. If that is real, rerun with --allow-missing.";

// The merge and the brake, through the run: each test's earlier night is a real run, so
// the brake compares with a real run's row.
describe("importPrices: the merge and the brake", () => {
  it("drops a finish the printing doesn't come in, and ignores printings not in the catalogue", async () => {
    const { counts } = await load(
      fakeMtgjson({
        prices: [
          ...priceLines,
          // Lightning Bolt's M11 printing doesn't come in etched.
          priceRow({ uuid: uuids.bolt, finish: "etched", price: "9.99" }),
          // Digital-only, so never loaded; and an ID in no list.
          priceRow({ uuid: uuids.digital, price: "0.50" }),
          priceRow({ uuid: uuids.unknown, price: "0.50" }),
        ],
      }),
    );
    expect(counts).toMatchObject({
      finishNotOnPrinting: 1,
      notInCatalogue: 2,
      added: EXPECTED_PRICES,
      oddRecords: [],
    });
    expect(await priceTable()).toEqual(expectedPrices);
  });

  it("lists faces that disagree on a price as odd, and leaves that price as it was", async () => {
    const fake = fakeMtgjson();
    await load(fake);
    const fireIce = "f98f4538-5b5b-475d-b98f-49d01dae6f04";
    nextBuild(
      fake,
      "2026-10-29",
      pricesOn("2026-10-29").map((line) =>
        line ===
        priceRow({ uuid: uuids.fireIce[1], finish: "foil", price: "60.0", date: "2026-10-29" })
          ? priceRow({ uuid: uuids.fireIce[1], finish: "foil", price: "65.0", date: "2026-10-29" })
          : line,
      ),
    );
    const { counts } = await load(fake);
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
    const fake = fakeMtgjson();
    await load(fake);
    // Oct 29: Lightning Bolt's only non-foil TCGplayer row has a broken price.
    nextBuild(
      fake,
      "2026-10-29",
      pricesOn("2026-10-29").map((line) =>
        line.includes(uuids.bolt) && line.startsWith("normal,") && line.includes("tcgplayer")
          ? priceRow({ uuid: uuids.bolt, price: "lots", date: "2026-10-29" })
          : line,
      ),
    );
    const { counts } = await load(fake);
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
    const fake = fakeMtgjson();
    nextBuild(fake, "2026-10-29");
    await load(fake);
    // An older build is left unread, so only a person's --force gets it to the merge.
    nextBuild(
      fake,
      FIXTURE_DATE,
      priceLines.map((line) =>
        line.includes(uuids.bolt) && line.startsWith("normal,") && line.includes("tcgplayer")
          ? priceRow({ uuid: uuids.bolt, price: "5.00" })
          : line,
      ),
    );
    expect(await run(fake)).toMatchObject({ status: "unchanged" });
    const { counts } = await load(fake, { force: true });
    expect(counts).toMatchObject({ added: 0, changed: 0, redated: 0 });
    const bolt = (await storedPrices()).find(
      (p) => p.scryfallId === "e768c957-3a1f-42f5-853a-96942f645df5" && p.finish === "nonfoil",
    );
    expect(bolt).toMatchObject({ price: "1.02", priceDate: "2026-10-29" });
  });

  it("on the next day, updates changed prices, re-dates the rest, and keeps ones that dropped out", async () => {
    const fake = fakeMtgjson();
    await load(fake);
    const before = await storedPrices();

    // Oct 29: Lightning Bolt's non-foil price moves, and Birds of Paradise's foil
    // price drops out of the file.
    const birds = "0003aa31-d42e-4972-9fb9-086aefe29a2c";
    const bolt = "e768c957-3a1f-42f5-853a-96942f645df5";
    nextBuild(
      fake,
      "2026-10-29",
      pricesOn("2026-10-29")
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
    );
    const { counts } = await load(fake);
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
    const { counts } = await load(
      fakeMtgjson({
        prices: [
          ...priceLines,
          ...Array.from({ length: 10 }, () => priceRow({ uuid: uuids.bolt, price: "lots" })),
        ],
      }),
    );
    expect(counts).toMatchObject({ added: EXPECTED_PRICES });
    expect(counts.oddRecords).toHaveLength(10);
    expect(await priceTable()).toEqual(expectedPrices);
  });

  // The brake compares with the last successful run's row, so these start with a run.
  describe("the safety brake", () => {
    it("stops when TCGplayer prices drop by more than 5%, changing nothing, unless a person allows it", async () => {
      const fake = fakeMtgjson();
      await load(fake);
      const before = await storedPrices();
      // Birds of Paradise's two prices leave: 35 of 37 rows, a 5.4% drop.
      nextBuild(
        fake,
        "2026-10-29",
        pricesOn("2026-10-29").filter(
          (line) =>
            !(line.endsWith("67e1f03c-37c4-5752-9ee2-ac5049cb0a8b") && line.includes("tcgplayer")),
        ),
      );
      expect(await fail(fake)).toBe(
        "safety brake: 2 of 37 TCGplayer prices (5.4%) would go, so nothing was changed. " +
          "If the drop is real, rerun with --allow-missing.",
      );
      expect(await storedPrices()).toEqual(before);

      const { counts } = await load(fake, { allowMissing: true });
      expect(counts).toMatchObject({
        brakeOverridden: [{ what: "TCGplayer prices", wouldGo: 2, outOf: 37 }],
        keptFromBefore: 2,
      });
    });

    it("has no earlier file to compare a first run's with", async () => {
      const { counts } = await load(
        fakeMtgjson({ prices: [priceLines[0]!, priceRow({ uuid: uuids.bolt, price: "1.02" })] }),
      );
      expect(counts).toMatchObject({ added: 1 });
    });

    it("lets a drop of 5% or less through", async () => {
      const fake = fakeMtgjson();
      await load(fake);
      // Birds of Paradise's foil price leaves: 36 of 37 rows, a 2.7% drop.
      nextBuild(
        fake,
        "2026-10-29",
        pricesOn("2026-10-29").filter(
          (line) =>
            line !==
            "foil,USD,2026-10-29,paper,14.37,tcgplayer,retail,67e1f03c-37c4-5752-9ee2-ac5049cb0a8b",
        ),
      );
      const { counts } = await load(fake);
      expect(counts).toMatchObject({ keptFromBefore: 1 });
      expect(counts).not.toHaveProperty("brakeOverridden");
    });

    const headerOnlyIdLists = {
      cardIdentifiers: [cardIdentifierLines[0]!],
      tokenIdentifiers: [tokenIdentifierLines[0]!],
    };

    it("stops a first run whose ID lists link none of its prices to a printing", async () => {
      expect(await fail(fakeMtgjson(headerOnlyIdLists))).toBe(nothingLinked);
      expect(await storedPrices()).toEqual([]);
      const [failed] = await runs();
      expect(failed?.counts).toMatchObject({
        brakeStopped: [{ what: "TCGplayer prices linked to no printing", wouldGo: 37, outOf: 37 }],
      });
    });

    it("stops a night whose ID lists link none of its prices, leaving every price as it was, and loads that build once its lists link", async () => {
      const fake = fakeMtgjson();
      await load(fake);
      const before = await storedPrices();
      nextBuild(fake, "2026-10-29");
      const lists = {
        cardIdentifiers: fake.state.cardIdentifiers,
        tokenIdentifiers: fake.state.tokenIdentifiers,
      };
      Object.assign(fake.state, headerOnlyIdLists);
      expect(await fail(fake)).toBe(nothingLinked);
      expect(await storedPrices()).toEqual(before);

      Object.assign(fake.state, lists);
      const { counts } = await load(fake);
      expect(counts).toMatchObject({ notInCatalogue: 0, redated: EXPECTED_PRICES });
    });

    it("lets ID lists that link none of the prices through when a person allows it, keeping every price", async () => {
      const fake = fakeMtgjson();
      await load(fake);
      nextBuild(fake, "2026-10-29");
      Object.assign(fake.state, headerOnlyIdLists);
      const { counts } = await load(fake, { allowMissing: true });
      expect(counts).toMatchObject({
        brakeOverridden: [
          { what: "TCGplayer prices linked to no printing", wouldGo: 37, outOf: 37 },
        ],
        notInCatalogue: TCGPLAYER_ROWS,
        keptFromBefore: EXPECTED_PRICES,
      });
    });

    it("names both limits, each with its share, when a night trips both, and logs both", async () => {
      const fake = fakeMtgjson();
      await load(fake);
      const before = await storedPrices();
      // Birds of Paradise's two prices leave, and the ID lists link none of the other 35.
      nextBuild(
        fake,
        "2026-10-29",
        pricesOn("2026-10-29").filter(
          (line) =>
            !(line.endsWith("67e1f03c-37c4-5752-9ee2-ac5049cb0a8b") && line.includes("tcgplayer")),
        ),
      );
      Object.assign(fake.state, headerOnlyIdLists);
      const both = [
        { what: "TCGplayer prices", wouldGo: 2, outOf: 37 },
        { what: "TCGplayer prices linked to no printing", wouldGo: 35, outOf: 35 },
      ];
      expect(await fail(fake)).toBe(
        "safety brake: 2 of 37 TCGplayer prices (5.4%) would go and the run found 35 of 35 " +
          "TCGplayer prices linked to no printing (100.0%), so nothing was changed. " +
          "If each is real, rerun with --allow-missing.",
      );
      expect(await storedPrices()).toEqual(before);
      const [, failed] = await runs();
      expect(failed?.counts).toMatchObject({ brakeStopped: both });

      const { counts } = await load(fake, { allowMissing: true });
      expect(counts).toMatchObject({ brakeOverridden: both });
    });
  });
});

// MTGJSON lists each of its IDs once, in its card or its token ID list (decision 144). The
// card list is staged before the token list, and each list in file order, so `first` and
// `second` below are the order the two listings of one ID are staged in.
describe("importPrices: an MTGJSON ID listed twice", () => {
  const bolt = "e768c957-3a1f-42f5-853a-96942f645df5";
  const birds = "0003aa31-d42e-4972-9fb9-086aefe29a2c";
  const asBolt = identifierRow({ uuid: uuids.bolt, scryfallId: bolt });
  const asBirds = identifierRow({ uuid: uuids.bolt, scryfallId: birds });
  // The fixture's ID lists without Lightning Bolt's own listing.
  const cards = cardIdentifierLines.filter((line) => !line.startsWith(`${uuids.bolt},`));
  const tokens = tokenIdentifierLines;

  // Lightning Bolt's MTGJSON ID listed twice, as `first` then `second`.
  function listedTwice(first: string, second: string) {
    return [
      {
        lists: "card list, then token list",
        cardIdentifiers: [...cards, first],
        tokenIdentifiers: [...tokens, second],
      },
      {
        lists: "twice in the card list",
        cardIdentifiers: [...cards, first, second],
        tokenIdentifiers: tokens,
      },
      {
        lists: "twice in the token list",
        cardIdentifiers: cards,
        tokenIdentifiers: [...tokens, first, second],
      },
    ];
  }
  const withoutBolt = Object.fromEntries(
    Object.entries(expectedPrices).filter(([id]) => id !== bolt),
  );
  const conflict = (line: number) => ({
    file: "cardPrices.csv",
    line,
    problem: `different printings for one MTGJSON ID (${uuids.bolt}): ${birds}, ${bolt}`,
  });

  it.each(listedTwice(asBolt, asBolt))(
    "links an ID listed twice with one Scryfall ID once: $lists",
    async (lists) => {
      const { counts } = await load(fakeMtgjson(lists));
      expect(await priceTable()).toEqual(expectedPrices);
      expect(counts).toMatchObject({
        identifierRows: IDENTIFIER_ROWS + 1,
        notInCatalogue: 0,
        finishNotOnPrinting: 0,
        added: EXPECTED_PRICES,
        oddRecords: [],
      });
    },
  );

  it.each([...listedTwice(asBolt, asBirds), ...listedTwice(asBirds, asBolt)])(
    "withholds the prices of an ID listed with two Scryfall IDs, in either order, and loads the rest: $lists",
    async (lists) => {
      const { counts } = await load(fakeMtgjson(lists));
      // Birds of Paradise's own prices, under its own MTGJSON ID, still load.
      expect(await priceTable()).toEqual(withoutBolt);
      expect(counts).toMatchObject({
        identifierRows: IDENTIFIER_ROWS + 1,
        tcgplayerRows: TCGPLAYER_ROWS,
        notInCatalogue: 0,
        finishNotOnPrinting: 0,
        added: EXPECTED_PRICES - 2,
        keptFromBefore: 0,
      });
      expect(counts.oddRecords).toEqual([conflict(10), conflict(11)]);
    },
  );

  it("leaves a withheld price as it was, re-dating every other, and counts it odd, not kept from before", async () => {
    const fake = fakeMtgjson();
    await load(fake);
    const before = await storedPrices();
    nextBuild(fake, "2026-10-29");
    Object.assign(fake.state, {
      cardIdentifiers: [...cards, asBirds],
      tokenIdentifiers: [...tokens, asBolt],
    });
    const { counts } = await load(fake);
    expect(counts).toMatchObject({
      added: 0,
      changed: 0,
      redated: EXPECTED_PRICES - 2,
      keptFromBefore: 0,
      notInCatalogue: 0,
    });
    expect(counts.oddRecords).toEqual([conflict(10), conflict(11)]);
    const after = await storedPrices();
    expect(after.filter((p) => p.scryfallId === bolt)).toEqual(
      before.filter((p) => p.scryfallId === bolt),
    );
    expect(after.filter((p) => p.scryfallId !== bolt).map((p) => p.priceDate)).toEqual(
      Array.from({ length: EXPECTED_PRICES - 2 }, () => "2026-10-29"),
    );
  });

  it("counts withheld prices toward the limit of 10 odd records, and rolls back past it", async () => {
    const fake = fakeMtgjson();
    await load(fake);
    const before = await storedPrices();
    nextBuild(fake, "2026-10-29", [
      ...pricesOn("2026-10-29"),
      ...Array.from({ length: 9 }, () =>
        priceRow({ uuid: uuids.bolt, price: "lots", date: "2026-10-29" }),
      ),
    ]);
    Object.assign(fake.state, { cardIdentifiers: [...cards, asBolt, asBirds] });
    expect(await fail(fake)).toContain("more than 10 odd records, so the format may have changed");
    expect(await storedPrices()).toEqual(before);
    const [, failed] = await runs();
    const logged = (failed?.counts as { oddRecords: { problem: string }[] }).oddRecords;
    expect(logged).toHaveLength(11);
    expect(logged.filter((odd) => odd.problem.startsWith("different printings"))).toHaveLength(2);
  });

  it("leaves withheld prices out of the share linked to no printing, which still stops the run", async () => {
    // The ID lists hold only Lightning Bolt's two listings: its 2 prices are withheld and
    // the other 35 link to nothing.
    const lists = {
      cardIdentifiers: [cardIdentifierLines[0]!, asBolt],
      tokenIdentifiers: [tokenIdentifierLines[0]!, asBirds],
    };
    expect(await fail(fakeMtgjson(lists))).toBe(
      "safety brake: the run found 35 of 37 TCGplayer prices linked to no printing (94.6%), " +
        "so nothing was changed. If that is real, rerun with --allow-missing.",
    );
    expect(await storedPrices()).toEqual([]);
  });

  it("reads to the same counts as --check, which can't see what the save withholds", async () => {
    const fake = fakeMtgjson({
      cardIdentifiers: [...cards, asBolt],
      tokenIdentifiers: [...tokens, asBirds],
    });
    const report = await checkPrices(
      createHttpClient({ fetch: fake.fetch, sleep: async () => {} }),
    );
    const { counts } = await load(fake);
    expect(report).toMatchObject({
      identifierRows: counts.identifierRows,
      priceRows: counts.priceRows,
      tcgplayerRows: counts.tcgplayerRows,
      tcgplayerByFinish: counts.tcgplayerByFinish,
      oddRecords: [],
    });
    expect(counts.oddRecords).toEqual([conflict(10), conflict(11)]);
  });
});

// Printings that commit during a run, on a second connection, so real Postgres only.
// They commit just before the run's transaction sends one statement, at each statement in
// turn, then after the run. Each time the run links every price for them or none, from
// one view of the catalogue: it stores them, or counts each price row as not in the
// catalogue and has the brake judge that count, never neither.
describe.runIf(hasRealPostgres)("importPrices: printings that commit during the run", () => {
  type Outcome =
    | { status: "succeeded"; added: number; notInCatalogue: number; stored: number }
    | { status: "failed"; error: string; stored: number };

  // A run that succeeded, with every price it added stored.
  const succeeded = (added: number, notInCatalogue: number): Outcome => ({
    status: "succeeded",
    added,
    notInCatalogue,
    stored: added,
  });

  const tcgplayerNonfoil = (uuid: string) =>
    priceLines.find(
      (line) => line.startsWith("normal,") && line.endsWith(`,tcgplayer,retail,${uuid}`),
    )!;

  // The run's outcome with `printings` out of the catalogue until just before its
  // transaction sends statement `at`, counting from 1, or until it ends if it sends fewer.
  async function commitBefore(
    at: number,
    printings: string[],
    fake: ReturnType<typeof fakeMtgjson>,
  ): Promise<{ duringRun: boolean; outcome: Outcome }> {
    await database.rows(sql`TRUNCATE card_price`);
    await database.rows(sql`DELETE FROM import_run WHERE source = 'mtgjson'`);
    const withheld = await database.rows<{ data: string }>(
      sql`DELETE FROM card_printing WHERE ${inArray(cardPrinting.scryfallId, printings)}
          RETURNING data::text AS data`,
    );
    let committed = false;
    const commit = async () => {
      await database.db.transaction(async (tx) => {
        for (const { data } of withheld) {
          await tx.execute(sql`INSERT INTO card_printing (data) VALUES (${data}::text::jsonb)`);
        }
      });
      committed = true;
    };
    let sent = 0;
    const gated = (tx: Db): Db =>
      new Proxy(tx, {
        get(target, key) {
          if (key !== "execute") return Reflect.get(target, key);
          return async (query: SQL) => {
            if (++sent === at) await commit();
            return target.execute(query);
          };
        },
      });
    const db: ImportDb = {
      withSession: (work) =>
        database.db.withSession((session, stage) => {
          const gatedSession = new Proxy(session, {
            get(target, key) {
              if (key !== "transaction") return Reflect.get(target, key);
              return (save: (tx: Db) => Promise<unknown>) =>
                target.transaction((tx) => save(gated(tx)));
            },
          });
          return work(gatedSession, stage);
        }),
    };
    try {
      expect(withheld).toHaveLength(printings.length);
      const result = await run(fake, { db });
      const stored = (await storedPrices()).length;
      const duringRun = committed;
      if (result.status === "failed") {
        return { duringRun, outcome: { status: result.status, error: result.error, stored } };
      }
      if (result.status !== "succeeded") throw new Error(`expected a run, got ${result.status}`);
      const { added, notInCatalogue } = result.counts;
      return { duringRun, outcome: { status: result.status, added, notInCatalogue, stored } };
    } finally {
      if (!committed) await commit();
    }
  }

  // Every outcome is one of the two: `linked` when the printings come back before the
  // run's first statement, `unlinked` when they come back after the run.
  async function expectOneAnswer(
    printings: string[],
    fake: ReturnType<typeof fakeMtgjson>,
    linked: Outcome,
    unlinked: Outcome,
  ) {
    const outcomes: Outcome[] = [];
    for (let at = 1; ; at++) {
      const { duringRun, outcome } = await commitBefore(at, printings, fake);
      outcomes.push(outcome);
      if (!duringRun) break;
    }
    expect(outcomes[0]).toEqual(linked);
    expect(outcomes.at(-1)).toEqual(unlinked);
    for (const outcome of outcomes) expect([linked, unlinked]).toContainEqual(outcome);
  }

  const bolt = "e768c957-3a1f-42f5-853a-96942f645df5";
  const fireIce = "f98f4538-5b5b-475d-b98f-49d01dae6f04";

  it(
    "stores a printing's one price, or counts it as not in the catalogue",
    { timeout: 30_000 },
    async () => {
      const fake = fakeMtgjson({ prices: [priceLines[0]!, tcgplayerNonfoil(uuids.bolt)] });
      await expectOneAnswer([bolt], fake, succeeded(1, 0), succeeded(0, 1));
    },
  );

  // Its two faces give two price rows for one stored price.
  it(
    "stores the one price both faces of a printing give, or counts both rows as not in the catalogue",
    { timeout: 30_000 },
    async () => {
      const faces = uuids.fireIce.map(tcgplayerNonfoil);
      const fake = fakeMtgjson({ prices: [priceLines[0]!, ...faces] });
      await expectOneAnswer([fireIce], fake, succeeded(1, 0), succeeded(0, 2));
    },
  );

  it(
    "stores every price, or has the brake stop a run that links none of them",
    { timeout: 30_000 },
    async () => {
      const stopped: Outcome = { status: "failed", error: nothingLinked, stored: 0 };
      const all = Object.keys(expectedPrices);
      await expectOneAnswer(all, fakeMtgjson(), succeeded(EXPECTED_PRICES, 0), stopped);
    },
  );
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
      "Meta.json.sha256",
      "Meta.json",
      "csv/cardIdentifiers.csv.gz.sha256",
      "csv/cardIdentifiers.csv.gz",
      "csv/tokenIdentifiers.csv.gz.sha256",
      "csv/tokenIdentifiers.csv.gz",
      "csv/cardPrices.csv.gz.sha256",
      "csv/cardPrices.csv.gz",
    ]);
    expect(fake.requests.every((r) => r.userAgent === userAgent)).toBe(true);
    expect(fake.requests.map((r) => r.accept)).toEqual(Array.from({ length: 8 }, () => "*/*"));
  });
});

// The command itself, its downloads answered by the fake MTGJSON (test/fake-downloads.ts)
// and its run on the worker's database: what it prints and its exit code.
// Each command takes 1 to 3 seconds to start and run, more on a loaded machine.
describe.runIf(hasRealPostgres)("npm run import:prices", { timeout: 30_000 }, () => {
  const importPricesCommand = async (args: string[], mtgjson = {}) => {
    const ran = await runCommand("src/imports/prices.ts", args, { downloads: { mtgjson } });
    return { ...ran, stdout: steadyOutput(ran.stdout) };
  };
  const prices = () => database.db.select().from(cardPrice);

  it("with --check, reports what it read with every value in one column, and writes nothing", async () => {
    expect(await importPricesCommand(["--check"])).toEqual({
      status: 0,
      stdout: [
        "import:prices --check (nothing written)",
        `  MTGJSON build    ${FIXTURE_DATE} (5.3.0+20261028)`,
        `  ID rows          ${IDENTIFIER_ROWS} (0 without a Scryfall ID)`,
        `  price rows       ${PRICE_ROWS}`,
        `  TCGplayer rows   ${TCGPLAYER_ROWS}: 21 nonfoil, 15 foil, 1 etched`,
        "  odd records      0",
        "  peak memory      N MB",
        "",
      ].join("\n"),
      stderr: "",
    });
    expect(await prices()).toEqual([]);
  });

  // Lightning Bolt's only non-foil TCGplayer row has a broken price: one odd record, which
  // the check's reader and a run's both find.
  const oddPrices = priceLines.map((line) =>
    line.includes(uuids.bolt) && line.startsWith("normal,") && line.includes("tcgplayer")
      ? priceRow({ uuid: uuids.bolt, price: "lots" })
      : line,
  );
  const boltOdd = "cardPrices.csv line 10: price 'lots' isn't a number";

  it("with --check, prints each odd record on stdout under its count, as import:scryfall does", async () => {
    expect(oddPrices).not.toEqual(priceLines);
    const checked = await importPricesCommand(["--check"], { prices: oddPrices });
    expect(checked).toMatchObject({ status: 0, stderr: "" });
    expect(checked.stdout).toContain(`  odd records      1\n    ${boltOdd}\n  peak memory`);
  });

  it("prints each odd record of a run as a warning on stderr, as import:scryfall does", async () => {
    const ran = await importPricesCommand([], { prices: oddPrices });
    expect(ran).toMatchObject({ status: 0, stderr: `  warning: ${boltOdd}\n` });
    expect(ran.stdout).toContain("\n  odd         1\n  peak memory N MB\n");
  });

  it("prints what a run loaded with every value in one column, then a night MTGJSON hasn't rebuilt, then that night with --force", async () => {
    const loaded = (counts: string) => ({
      status: 0,
      stdout: [
        `import:prices: succeeded, MTGJSON build ${FIXTURE_DATE}`,
        `  prices      ${counts}`,
        "  skipped     0 not in our catalogue, 0 for a finish the printing doesn't have",
        "  odd         0",
        "  peak memory N MB",
        "",
      ].join("\n"),
      stderr: "",
    });
    expect(await importPricesCommand([])).toEqual(
      loaded(`${EXPECTED_PRICES} added, 0 changed, 0 re-dated, 0 kept from before`),
    );
    expect(await importPricesCommand([])).toEqual({
      status: 0,
      stdout: `import:prices: unchanged, MTGJSON build ${FIXTURE_DATE}\n  peak memory N MB\n`,
      stderr: "",
    });
    expect(await importPricesCommand(["--force"])).toEqual(
      loaded("0 added, 0 changed, 0 re-dated, 0 kept from before"),
    );
  });

  it("exits with 1 in one line when the run fails, and changes nothing", async () => {
    expect(await importPricesCommand([], { prices: [priceLines[0]!] })).toEqual({
      status: 1,
      stdout: "",
      stderr:
        "import:prices: MTGJSON's price file has no TCGplayer prices, so nothing was changed\n",
    });
    expect(await prices()).toEqual([]);
  });
});

// MTGJSON's files deleted or cut short after they were downloaded, before they are read,
// in a process of their own: a stream error nothing listens for stops the process, where
// the run must fail and be logged (test/damaged-download.ts).
describe.runIf(hasRealPostgres)("price files that can't be read", { timeout: 30_000 }, () => {
  const date = "2026-10-29";
  const next = { date, version: `5.3.0+${date.replaceAll("-", "")}`, prices: pricesOn(date) };

  it.each([
    ["deleted", "missing", /^ENOENT: no such file or directory, open '.*\.csv\.gz'$/],
    ["cut short", "truncated", /^unexpected end of file$/],
  ] as const)(
    "%s, fail the run and log it, changing nothing and leaving no download behind; a retry loads them",
    async (_, damage, error) => {
      await load(fakeMtgjson());
      const before = await storedPrices();

      const failed = await runDamagedImport("prices", damage, { mtgjson: next });
      expect(failed.outcome).toMatchObject({
        status: "failed",
        error: expect.stringMatching(error),
      });
      expect(failed.leftovers).toEqual([]);
      expect(await storedPrices()).toEqual(before);
      expect((await runs()).map((run) => run.status)).toEqual(["succeeded", "failed"]);

      const retried = await runDamagedImport("prices", undefined, { mtgjson: next });
      expect(retried.outcome.status).toBe("succeeded");
      expect(new Set((await storedPrices()).map((row) => row.priceDate))).toEqual(new Set([date]));
    },
  );
});
