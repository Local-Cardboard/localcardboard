import { sql } from "drizzle-orm";
import { renameSync, utimesSync, writeFileSync } from "node:fs";
import fs, { chmod, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { loadShops } from "@/db/shops";
import type { ImportDb } from "@/db/staging";
import type { ShopStockLine } from "@/db/stock";
import { importStockFile, STOCK_FILE_SOURCE, stockImportSource } from "@/lib/stock-import";
import { resetScryfall, resetShops } from "./db";
import { expectPublication, withTestDatabase } from "./import-helpers";
import { loadPrintings, markMissing, printingId, searchLines, testShops } from "./search-fixtures";

const database = withTestDatabase(async (opened) => {
  await resetShops(opened);
  await resetScryfall(opened);
  await loadShops(opened.db, testShops);
  await loadPrintings(opened, searchLines);
});

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "stock-import-"));
});
afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

const SHOP = "test-downtown";
const SOURCE = stockImportSource(SHOP);

// Fixed modified times, a day apart. Two files written in the same millisecond would tie.
// utimes takes seconds as a binary fraction, so each part of a second here is one it holds
// exactly: .123 would be stored just under, and read back as .122.
const first = new Date("2026-11-03T08:00:00.125Z");
const second = new Date("2026-11-04T08:00:00.750Z");
const future = new Date("2100-01-01T00:00:00Z");

// One Near Mint English nonfoil copy of `name` at $1.00, unless changed.
const line = (name: string, changes: Partial<ShopStockLine> = {}): ShopStockLine =>
  ({
    scryfallId: printingId(name),
    finish: "nonfoil",
    condition: "near_mint",
    lang: "en",
    shopPrice: "1.00",
    quantity: 1,
    ...changes,
  }) as ShopStockLine;

const four = [
  line("Shock"),
  line("Shock", { finish: "foil" }),
  line("Firebolt"),
  line("Firebolt", { condition: "lightly_played" }),
];

// Writes an arrival file whose modified time is `modified`, and returns its path.
async function arrival(name: string, contents: unknown, modified: Date): Promise<string> {
  const path = join(folder, name);
  await writeFile(path, typeof contents === "string" ? contents : JSON.stringify(contents));
  await utimes(path, modified, modified);
  return path;
}

const load = (path: string, force = false) => importStockFile(database.db, SHOP, path, { force });

interface StoredLine {
  name: string;
  finish: string;
  condition: string;
  updated_at: string;
}

const iso = (column: string) =>
  sql.raw(`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);

const storedLines = () =>
  database.rows<StoredLine>(
    sql`SELECT card_printing.name, line.finish, line.condition,
        ${iso("line.updated_at")} AS updated_at
      FROM stock_line AS line
      JOIN card_printing USING (scryfall_id)
      ORDER BY card_printing.name, line.finish, line.condition`,
  );

const arrivals = () =>
  database.rows<{ shop: string; source: string; arrived_at: string }>(
    sql`SELECT shop.slug AS shop, arrival.source, ${iso("arrival.arrived_at")} AS arrived_at
      FROM stock_arrival AS arrival JOIN shop ON shop.id = arrival.shop_id`,
  );

interface LoggedRun {
  source: string;
  status: string;
  file_uri: string | null;
  file_updated_at: string | null;
  counts: Record<string, unknown>;
  error: string | null;
}

const runs = () =>
  database.rows<LoggedRun>(
    sql`SELECT source, status, file_uri, ${iso("file_updated_at")} AS file_updated_at, counts,
        error
      FROM import_run ORDER BY id`,
  );

const datedLines = (at: Date, ...names: [string, string, string][]) =>
  names.map(([name, finish, condition]) => ({
    name,
    finish,
    condition,
    updated_at: at.toISOString(),
  }));

const FOUR_STORED: [string, string, string][] = [
  ["Firebolt", "nonfoil", "lightly_played"],
  ["Firebolt", "nonfoil", "near_mint"],
  ["Shock", "foil", "near_mint"],
  ["Shock", "nonfoil", "near_mint"],
];

describe("a shop's arrival file", () => {
  it("stores its lines, dated by the file's modified time, in one succeeded run", async () => {
    const path = await arrival("first.json", four, first);
    // The file arrived just short of the next millisecond. Only whole milliseconds count.
    await utimes(path, first, first.getTime() / 1_000 + 1 / 1_024);
    const outcome = await load(path);
    expect(outcome).toMatchObject({
      status: "succeeded",
      fileUri: path,
      counts: { lines: 4, written: 4 },
    });
    expect(await storedLines()).toEqual(datedLines(first, ...FOUR_STORED));
    expect(await arrivals()).toEqual([
      { shop: SHOP, source: STOCK_FILE_SOURCE, arrived_at: first.toISOString() },
    ]);
    expect(await runs()).toEqual([
      {
        source: "stock:test-downtown",
        status: "succeeded",
        file_uri: path,
        file_updated_at: first.toISOString(),
        counts: { lines: 4, written: 4, notShown: 0, peakMemoryMb: expect.any(Number) },
        error: null,
      },
    ]);
    expect(SOURCE).toBe("stock:test-downtown");
  });

  it("keeps listings for missing printings and content warnings and reports how many it wrote", async () => {
    await markMissing(database, [printingId("Shock")]);
    const path = await arrival("mixed.json", [...four, line("Invoke Prejudice")], first);
    const counts = { lines: 5, written: 5, notShown: 3 };
    expect(await load(path)).toMatchObject({ status: "succeeded", counts });
    expect(await runs()).toMatchObject([{ status: "succeeded", counts }]);
    expect(await storedLines()).toHaveLength(5);
    expect(await load(path, true)).toMatchObject({ counts: { written: 0, notShown: 0 } });
  });

  it("when newer and leaving a line out, removes that line and re-dates the rest", async () => {
    await load(await arrival("first.json", four, first));
    const outcome = await load(await arrival("second.json", four.slice(1), second));
    expect(outcome).toMatchObject({ status: "succeeded", counts: { lines: 3, written: 3 } });
    expect(await storedLines()).toEqual(datedLines(second, ...FOUR_STORED.slice(0, 3)));
    expect(await arrivals()).toEqual([
      { shop: SHOP, source: STOCK_FILE_SOURCE, arrived_at: second.toISOString() },
    ]);
  });

  it("when no newer than the last one loaded, is logged unchanged, not read, and re-dates no line", async () => {
    await load(await arrival("first.json", four, first));
    // Not JSON at all: were the file read, the run would fail.
    const outcome = await load(await arrival("same-time.json", "not json", first));
    expect(outcome).toMatchObject({ status: "unchanged" });
    expect(await storedLines()).toEqual(datedLines(first, ...FOUR_STORED));
    expect((await runs()).map((run) => run.status)).toEqual(["succeeded", "unchanged"]);
  });

  it("with force, the same file again is a succeeded run with 0 lines written, and re-dates no line", async () => {
    const path = await arrival("first.json", four, first);
    await load(path);
    const outcome = await load(path, true);
    expect(outcome).toMatchObject({ status: "succeeded", counts: { lines: 4, written: 0 } });
    await expectPublication(database, 1n, 0n);
    expect(await storedLines()).toEqual(datedLines(first, ...FOUR_STORED));
    expect((await runs()).map((run) => [run.status, run.file_updated_at])).toEqual([
      ["succeeded", first.toISOString()],
      ["succeeded", first.toISOString()],
    ]);
  });

  it("requests a stock refresh for a withdrawal with zero lines written, once", async () => {
    await load(await arrival("first.json", four, first));
    await expectPublication(database, 1n, 0n);
    const empty = await arrival("empty.json", [], second);
    expect(await load(empty)).toMatchObject({ status: "succeeded", counts: { written: 0 } });
    expect(await storedLines()).toEqual([]);
    await expectPublication(database, 2n, 0n);
    expect(await load(empty)).toMatchObject({ status: "unchanged" });
    await expectPublication(database, 2n, 0n);
  });

  it("dates only the changes covered by a confirmed revision, once per arrival", async () => {
    const firstFile = await arrival("first.json", four, first);
    await load(firstFile);
    await load(firstFile, true);
    await load(await arrival("empty.json", [], second));
    const proof = () =>
      database.rows(sql`
      SELECT search_revision::text AS revision, published_at::text AS published
      FROM import_run ORDER BY id`);
    const pending = [
      { revision: "1", published: null },
      { revision: null, published: null },
      { revision: "2", published: null },
    ];
    expect(await proof()).toEqual(pending);
    await database.rows(sql`UPDATE search_publication SET published_revision = 1`);
    expect(await proof()).toEqual(pending);
    await database.rows(sql`UPDATE search_publication
      SET published_revision = 1, generation = repeat('a', 64)`);
    const partial = await proof();
    expect(partial).toEqual([
      { revision: "1", published: expect.any(String) },
      ...pending.slice(1),
    ]);
    await database.rows(sql`UPDATE search_publication SET published_revision = 2`);
    expect(await proof()).toEqual(partial);
    await database.rows(sql`UPDATE search_publication
      SET published_revision = 2, generation = repeat('b', 64)`);
    expect(await proof()).toEqual([
      ...partial.slice(0, 2),
      { revision: "2", published: expect.any(String) },
    ]);
  });

  it("modified in the future, changes no stock line and logs a failed run", async () => {
    await load(await arrival("first.json", four, first));
    const path = await arrival("future.json", four.slice(1), future);
    const outcome = await load(path);
    expect(outcome).toMatchObject({
      status: "failed",
      error: `${path} was modified at 2100-01-01T00:00:00.000Z, which is in the future; nothing was changed`,
    });
    expect(await storedLines()).toEqual(datedLines(first, ...FOUR_STORED));
    expect((await runs()).at(-1)).toMatchObject({
      status: "failed",
      file_updated_at: future.toISOString(),
    });
  });

  it("older than a later arrival, with force, changes nothing and fails naming the later time", async () => {
    const older = await arrival("first.json", four, first);
    await load(await arrival("second.json", four.slice(1), second));
    const outcome = await load(older, true);
    const error =
      `test-downtown's stock that arrived at ${second.toISOString()} is later than this ` +
      `file's ${first.toISOString()}; nothing was changed`;
    expect(outcome).toMatchObject({ status: "failed", error });
    expect(await storedLines()).toEqual(datedLines(second, ...FOUR_STORED.slice(0, 3)));
    expect(await arrivals()).toEqual([
      { shop: SHOP, source: STOCK_FILE_SOURCE, arrived_at: second.toISOString() },
    ]);
    expect((await runs()).at(-1)).toMatchObject({ status: "failed", error });
    await expectPublication(database, 1n, 0n);
  });

  describe("replaced by the shop's next one between the import's look at its time and its read", () => {
    // The import reads the file's time, asks for the newest file loaded, then reads the file.
    const replacedBy = (replace: () => void): ImportDb => ({
      withSession: (work) =>
        database.db.withSession((session, stage) => {
          const select = session.select.bind(session);
          const asked = vi.spyOn(session, "select").mockImplementationOnce(((fields: never) => {
            replace();
            return select(fields);
          }) as typeof session.select);
          onTestFinished(() => asked.mockRestore());
          return work(session, stage);
        }),
    });

    it("moved into its place, loads the first with its own time, then the next", async () => {
      const path = await arrival("replaced.json", four, first);
      const next = await arrival("next.json", [line("Shock")], second);
      const db = replacedBy(() => renameSync(next, path));
      expect(await importStockFile(db, SHOP, path)).toMatchObject({ status: "succeeded" });
      expect(await storedLines()).toEqual(datedLines(first, ...FOUR_STORED));

      expect(await load(path)).toMatchObject({ status: "succeeded" });
      expect(await storedLines()).toEqual(datedLines(second, ["Shock", "nonfoil", "near_mint"]));
    });

    it("copied over it, changes no stock line and fails, then loads the next", async () => {
      await load(await arrival("first.json", [line("Firebolt")], first));
      const path = await arrival("replaced.json", four, new Date("2026-11-03T20:00:00Z"));
      const db = replacedBy(() => {
        writeFileSync(path, "[]");
        utimesSync(path, second, second);
      });
      expect(await importStockFile(db, SHOP, path)).toMatchObject({
        status: "failed",
        error: `${path} was changed while it was being read; nothing was changed`,
      });
      expect(await storedLines()).toEqual(datedLines(first, ["Firebolt", "nonfoil", "near_mint"]));

      expect(await load(path)).toMatchObject({ status: "succeeded" });
      expect(await arrivals()).toMatchObject([{ arrived_at: second.toISOString() }]);
      expect(await storedLines()).toEqual([]);
    });
  });

  it("is closed again whether it loads, is unchanged or fails", async () => {
    const open = vi.spyOn(fs, "open");
    syncBuiltinESMExports();
    onTestFinished(() => {
      open.mockRestore();
      syncBuiltinESMExports();
    });
    const path = await arrival("first.json", four, first);
    const outcomes = [
      await load(path),
      await load(path),
      await load(await arrival("bad.json", "not json", second)),
      await load(await arrival("future.json", four, future)),
    ];
    expect(outcomes.map(({ status }) => status)).toEqual([
      "succeeded",
      "unchanged",
      "failed",
      "failed",
    ]);
    const files = await Promise.all(open.mock.results.map(({ value }) => value));
    // A closed file has no descriptor.
    expect(files.map(({ fd }) => fd)).toEqual([-1, -1, -1, -1]);
  });

  // The stock check reports a dated failure as a rejected delivery.
  it.skipIf(process.getuid?.() === 0)(
    "that can't be opened logs a failed run with its time",
    async () => {
      const path = await arrival("locked.json", four, first);
      await chmod(path, 0o000);
      expect(await load(path)).toMatchObject({ status: "failed" });
      expect(await runs()).toMatchObject([
        { status: "failed", file_updated_at: first.toISOString() },
      ]);
    },
  );

  it.each([
    [
      "a line with no count and no in-stock flag",
      [{ ...line("Shock"), quantity: undefined }],
      "the stock file is invalid:\nline 1: entry gives quantity or inStock, not both and not neither",
    ],
    [
      "a key the shape does not know, an arrival time",
      [{ ...line("Shock"), arrivedAt: "2026-11-04T08:00:00Z" }],
      'the stock file is invalid:\nline 1: entry Unrecognized key: "arrivedAt"',
    ],
    [
      "a finish no stock line has",
      [line("Shock", { finish: "shiny" as never })],
      "the stock file is invalid:\nline 1: finish",
    ],
  ])("with %s, changes no stock line and logs a failed run", async (_, contents, error) => {
    await load(await arrival("first.json", four, first));
    const outcome = await load(await arrival("bad.json", contents, second));
    expect(outcome.status).toBe("failed");
    expect(outcome.status === "failed" && outcome.error).toContain(error);
    expect(await storedLines()).toEqual(datedLines(first, ...FOUR_STORED));
    expect((await runs()).map((run) => run.status)).toEqual(["succeeded", "failed"]);
  });

  it("needs only table privileges, as an import role without sequence access has", async ({
    onTestFinished,
  }) => {
    // Roles belong to the whole server, so act as an existing role with grants on this
    // database's tables alone.
    const tables = sql`ALL TABLES IN SCHEMA public`;
    await database.rows(
      sql`GRANT SELECT, INSERT, UPDATE, DELETE ON ${tables} TO pg_database_owner`,
    );
    onTestFinished(async () => {
      await database.rows(sql`REVOKE ALL ON ${tables} FROM pg_database_owner`);
    });
    const restricted: ImportDb = {
      withSession: (work) =>
        database.db.withSession(async (db, stage) => {
          await db.execute(sql`SET ROLE pg_database_owner`);
          return work(db, stage);
        }),
    };
    const path = await arrival("first.json", four, first);
    expect(await importStockFile(restricted, SHOP, path)).toMatchObject({ status: "succeeded" });
    expect(await importStockFile(restricted, SHOP, path)).toMatchObject({ status: "unchanged" });
    const bad = await arrival("bad.json", "not json", second);
    expect(await importStockFile(restricted, SHOP, bad)).toMatchObject({ status: "failed" });
    expect((await runs()).map((run) => run.status)).toEqual(["succeeded", "unchanged", "failed"]);
  });

  it("for a slug that names no stored shop, changes no stock line and logs a failed run", async () => {
    const outcome = await importStockFile(
      database.db,
      "no-such-shop",
      await arrival("first.json", four, first),
    );
    expect(outcome).toMatchObject({
      status: "failed",
      error: "no shop with the slug no-such-shop",
    });
    expect(await storedLines()).toEqual([]);
    expect(await runs()).toMatchObject([
      { source: "stock:no-such-shop", status: "failed", counts: { lines: 4 } },
    ]);
  });
});

// Today's behaviour, which the stock brake, the unknown-printing check and the price check
// are planned to change.
describe("an arrival with no checks yet beyond its shape", () => {
  it("of 1 line after 4, is taken whole", async () => {
    await load(await arrival("first.json", four, first));
    const outcome = await load(await arrival("second.json", [four[0]], second));
    expect(outcome).toMatchObject({ status: "succeeded", counts: { lines: 1, written: 1 } });
    expect(await storedLines()).toEqual(datedLines(second, ["Shock", "nonfoil", "near_mint"]));
  });

  it("with one printing that isn't stored, is refused whole", async () => {
    await load(await arrival("first.json", four, first));
    const unknown = line("Shock", { scryfallId: "00000000-0000-4000-8000-000000000001" });
    const outcome = await load(await arrival("second.json", [...four.slice(1), unknown], second));
    expect(outcome.status).toBe("failed");
    expect(outcome.status === "failed" && outcome.error).toContain(
      "a stock line's printing isn't stored",
    );
    expect(await storedLines()).toEqual(datedLines(first, ...FOUR_STORED));
  });

  it("with a shop price 100 times the market price, is taken", async () => {
    await database.rows(
      sql`INSERT INTO card_price (scryfall_id, provider, finish, price, currency, price_date)
        VALUES (${printingId("Shock")}, 'tcgplayer', 'nonfoil', '1.00', 'USD', '2026-11-03')`,
    );
    const outcome = await load(
      await arrival("first.json", [line("Shock", { shopPrice: "100.00" })], first),
    );
    expect(outcome).toMatchObject({ status: "succeeded", counts: { lines: 1, written: 1 } });
    const [price] = await database.rows<{ shop_price: string }>(
      sql`SELECT shop_price::text FROM stock_line`,
    );
    expect(price).toEqual({ shop_price: "100.00" });
  });
});
