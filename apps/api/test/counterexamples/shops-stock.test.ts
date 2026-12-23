import { mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connectForImport } from "@/db/client";
import { answerGo } from "@/db/go-endpoint";
import type { Db } from "@/db/query";
import { listCountedShops, loadShops } from "@/db/shops";
import type { ImportDb } from "@/db/staging";
import type { ShopStockLine } from "@/db/stock";
import { openAt } from "@/lib/schedule";
import { parseShopFile } from "@/lib/shop-file";
import { importStockFile } from "@/lib/stock-import";
import { checkStock } from "@/tools/check-stock";
import { hasRealPostgres, resetScryfall, resetShops } from "../db";
import { testShop } from "../fixtures";
import { withTestDatabase } from "../import-helpers";
import { loadPrintings, printingId, searchLine, testShops } from "../search-fixtures";

// Laws of shops and their stock that don't hold today, each with an input the code accepts
// and what then goes wrong. A test here goes red once its law holds: make it a plain `it`
// then, and move it beside the tests of the code it covers.

const database = withTestDatabase(async (opened) => {
  await resetShops(opened);
  await opened.rows(sql`TRUNCATE import_run`);
  await loadShops(opened.db, testShops);
});
const [shock, firebolt] = ["Shock", "Firebolt"].map((name) => printingId(name)) as [string, string];
beforeAll(async () => {
  await resetScryfall(database);
  await loadPrintings(database, [searchLine("Shock"), searchLine("Firebolt")]);
});

const shop = "test-downtown";
const line = (scryfallId: string): ShopStockLine => ({
  scryfallId,
  finish: "nonfoil",
  condition: "near_mint",
  lang: "en",
  shopPrice: "1.00",
  quantity: 1,
});

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "shops-stock-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(folder, { recursive: true, force: true });
});

function stockFile(date: string, lines: ShopStockLine[], name = "stock.json"): string {
  const path = join(folder, name);
  writeFileSync(path, JSON.stringify(lines));
  utimesSync(path, new Date(date), new Date(date));
  return path;
}

describe("a shop's hours", () => {
  it.fails("end once on the night the clocks go back, when it closes at 1:30 am", () => {
    const hours = { mon: [], tue: [], wed: [], thu: [], fri: [], sun: [] };
    const schedule = {
      timeZone: "America/Chicago",
      hours: { ...hours, sat: [["12:00", "01:30"] as [string, string]] },
    };
    const at = (time: string) => openAt(schedule, new Date(`2026-11-01T${time}:00Z`));
    // 1:15 and 1:45 am in summer time, then both again in winter time.
    const night = [at("06:15"), at("06:45"), at("07:15"), at("07:45")];
    expect(night.join(" ").match(/open( open)*/g)).toHaveLength(1);
  });
});

describe("a shop file", () => {
  it.fails("changes nothing when loaded again, with a fee of -0 in it", async () => {
    const entry = testShop("test-fee", {
      weeklyEvents: [{ day: "fri", startsAt: "18:00", format: "draft", feeCents: 0 }],
      scheduleCheckedOn: "2026-11-01",
    });
    const written = JSON.stringify([entry]).replace('"feeCents":0', '"feeCents":-0');
    const shops = parseShopFile(JSON.parse(written));
    await loadShops(database.db, shops);
    expect(await loadShops(database.db, shops)).toMatchObject({ updated: [], eventsWritten: 0 });
  });
});

describe("a shop's name", () => {
  it.fails.each([
    ["a capital I with a dot", "İstanbul Games"],
    ["a word that ends in a capital sigma", "ΟΔΟΣ Games"],
  ])("is found as it is written, with %s", async (_, name) => {
    await loadShops(database.db, [testShop("test-letters", { name })]);
    expect(await listCountedShops(database.db, { name })).toMatchObject([{ slug: "test-letters" }]);
  });
});

describe("a stock file", () => {
  it.fails("dates no listing by a time its file didn't have", async () => {
    const path = stockFile("2026-11-01T10:00:00Z", [line(shock)]);
    const next = stockFile("2026-11-02T10:00:00Z", [line(firebolt)], "next.json");
    // The shop's next file takes the first one's place between the import's look at its
    // time and its read. Loading either file, or neither, would be right.
    let replaced = false;
    const db: ImportDb = {
      withSession: (work) =>
        database.db.withSession((session, copy) => {
          const watched = new Proxy(session, {
            get(target, key) {
              if (key === "select" && !replaced) {
                renameSync(next, path);
                replaced = true;
              }
              const value: unknown = Reflect.get(target, key, target);
              return typeof value === "function" ? (value.bind(target) as unknown) : value;
            },
          });
          return work(watched, copy);
        }),
    };
    await importStockFile(db, shop, path);
    expect(replaced).toBe(true);
    const held = await database.rows<{ id: string; day: number }>(
      sql`SELECT scryfall_id AS id, extract(day FROM updated_at)::int AS day FROM stock_line`,
    );
    expect(held.filter(({ id, day }) => day !== (id === shock ? 1 : 2))).toEqual([]);
  });
});

describe("the stock check", () => {
  // Another session has to save a delivery while the check's transaction is open.
  it.runIf(hasRealPostgres).fails(
    "doesn't call a delivery missed that was saved before it looked",
    async () => {
      await importStockFile(database.db, shop, stockFile("2026-11-01T10:00:00Z", []));
      const checked = await connectForImport().withSession((db) =>
        checkStock(db, {
          slug: shop,
          firstDay: "2026-11-01",
          directory: folder,
          now: new Date("2026-11-01T12:01:00.000Z"),
          service: async () => {
            const newer = stockFile("2026-11-01T12:01:00.300Z", [], "newer.json");
            await importStockFile(database.db, shop, newer);
            return "unavailable" as const;
          },
        }),
      );
      expect(checked.issue).not.toBe("missed");
    },
  );
});

describe("a shop link", () => {
  // Stands in for a connection that freezes once its transaction has begun: the lookup's,
  // which is the first, or the click's.
  const freezesIn = (frozen: number) => {
    let begun = 0;
    const found = [{ website: "https://example.com/" }];
    const transaction = (work: (tx: unknown) => Promise<unknown>) => {
      const answers = ++begun !== frozen;
      return work({
        execute: () => (answers ? Promise.resolve(found) : new Promise(() => {})),
      });
    };
    return { transaction } as unknown as Db;
  };

  it.fails.each([
    { reading: "looks the shop up", frozen: 1, status: 503 },
    { reading: "stores the click", frozen: 2, status: 302 },
  ])("is answered when Postgres freezes as it $reading", async ({ frozen, status }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const request = new Request(`http://localhost/api/go?shop=${shop}&from=search`, {
      headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0" },
    });
    let answered: number | undefined;
    void answerGo(freezesIn(frozen), request).then(({ response }) => (answered = response.status));
    // Ten times the second a link has.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(answered).toBe(status);
  });
});
