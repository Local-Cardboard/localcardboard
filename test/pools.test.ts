import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/deck/route";
import { GET } from "@/app/api/go/route";
import { closeDbs, getDb } from "@/db/client";
import { readsBefore } from "@/db/query";
import { loadShops } from "@/db/shops";
import { getDatabaseUrl } from "@/lib/env";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "./db";
import { loadPrintings, searchLines, testShops } from "./search-fixtures";

// ADR 0164: the deck check and the shop link read through pools of their own, so a full
// deck line never takes the shop link's connections.

const BROWSER = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
// The deck route lets in this many checks at once (SLOTS in src/lib/deck/deck-endpoint.ts).
const LINE = 16;

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  const shops = testShops.map((entry) => ({ ...entry, website: `https://${entry.slug}.example/` }));
  await loadShops(database.db, shops);
  await loadPrintings(database, searchLines);
});

beforeEach(async () => {
  await database.rows(sql`TRUNCATE shop_click`);
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await closeDbs();
  await database.close();
});

const deckPost = () =>
  POST(
    new Request("http://127.0.0.1/api/deck", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ list: "4 Shock\n2 Lightning Bolt" }),
    }),
  );

const shopLink = () =>
  GET(
    new Request("http://127.0.0.1/api/go?shop=test-downtown&from=deck", {
      headers: { "User-Agent": BROWSER },
    }),
  );

async function waiting(on: "Lock" | "Timeout"): Promise<number> {
  const [found] = await database.rows<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = ${on}`,
  );
  return found!.n;
}

async function expectForwardedAndCounted(): Promise<void> {
  const started = performance.now();
  const forwarded = await shopLink();
  expect(performance.now() - started).toBeLessThan(1_000);
  expect(forwarded.status).toBe(302);
  expect(forwarded.headers.get("Location")).toBe("https://test-downtown.example/");
  expect(await database.rows(sql`SELECT count(*)::int AS n FROM shop_click`)).toEqual([{ n: 1 }]);
}

describe.runIf(hasRealPostgres)("a full deck line", () => {
  it("leaves the shop link its connections: 302 within its 1 s limit and one counted click", async () => {
    // Every deck check reads card_set, so a lock on it holds each check that reaches
    // Postgres, as a slow check would. Nothing the shop link reads waits on it.
    const locker = postgres(getDatabaseUrl(), { max: 1, onnotice: () => {} });
    let release!: () => void;
    const unlocked = new Promise<void>((resolve) => (release = resolve));
    const locked = new Promise<void>((resolve, reject) => {
      locker
        .begin(async (tx) => {
          await tx`LOCK TABLE card_set IN ACCESS EXCLUSIVE MODE`;
          resolve();
          await unlocked;
        })
        .catch(reject);
    });
    try {
      await locked;
      const checks = Array.from({ length: LINE }, deckPost);
      await vi.waitFor(async () => expect(await waiting("Lock")).toBeGreaterThan(0), {
        timeout: 4_000,
      });
      const busy = await deckPost();
      expect(busy.status).toBe(503);
      expect(await busy.json()).toMatchObject({ refusal: "busy" });

      await expectForwardedAndCounted();

      release();
      const answers = await Promise.all(checks);
      expect(answers.map(({ status }) => status)).toEqual(Array(LINE).fill(200));
    } finally {
      release();
      await locker.end();
    }
  });

  it("forwards and counts the shop link while slow deck reads fill the deck pool's gate", async () => {
    const deadline = performance.now() + 1_500;
    const sleeps = Array.from({ length: LINE }, () =>
      readsBefore(getDb("deck"), deadline)((tx) => tx.execute(sql`SELECT pg_sleep(1.2)`)),
    );
    await vi.waitFor(async () => expect(await waiting("Timeout")).toBeGreaterThan(0), {
      timeout: 1_000,
    });

    await expectForwardedAndCounted();

    const ended = await Promise.allSettled(sleeps);
    expect(ended.filter(({ status }) => status === "fulfilled").length).toBeGreaterThan(0);
  });
});
