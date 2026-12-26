import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { answerGo } from "@/db/go-endpoint";
import { rows, type Db } from "@/db/query";
import { loadShops } from "@/db/shops";
import { writeShopStock } from "@/db/stock";
import { getDatabaseUrl } from "@/lib/env";
import { logged } from "@/lib/request-log";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "./db";
import { testShop } from "./fixtures";
import { loadPrintings, printingId, searchLine, testShops } from "./search-fixtures";

const BROWSER = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const ELSEWHERE = "https://elsewhere.example/";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  const shops = testShops.map((entry) => ({ ...entry, website: `https://${entry.slug}.example/` }));
  const outsideAscii = testShop("test-outside-ascii", { website: "https://bücher.example/大会" });
  await loadShops(database.db, [...shops, outsideAscii]);
  await loadPrintings(database, [searchLine("Shock")]);
});

beforeEach(async () => {
  await database.rows(sql`TRUNCATE shop_click`);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await database.close();
});

interface Asked {
  method?: string;
  headers?: Record<string, string>;
}

const request = (search: string, { method = "GET", headers = {} }: Asked = {}) =>
  new Request(`http://127.0.0.1/api/go${search}`, {
    method,
    headers: { "User-Agent": BROWSER, ...headers },
  });

async function go(search: string, asked: Asked = {}, db: Db = database.db, timeLimitMs?: number) {
  const { response, late, clickLost } = await answerGo(db, request(search, asked), { timeLimitMs });
  return {
    status: response.status,
    location: response.headers.get("Location"),
    caching: response.headers.get("Cache-Control"),
    late,
    clickLost,
  };
}

const forwarded = (slug: string) => ({
  status: 302,
  location: `https://${slug}.example/`,
  caching: "no-store",
  late: false,
});

const clicks = (db: Db = database.db) =>
  rows<{ slug: string; page: string | null; scryfall_id: string | null }>(
    db,
    sql`SELECT shop.slug, shop_click.page, shop_click.scryfall_id
      FROM shop_click JOIN shop ON shop.id = shop_click.shop_id ORDER BY shop_click.clicked_at`,
  );

describe("GET /api/go", () => {
  it("forwards a player to a listed shop's stored website, never kept, and counts one click", async () => {
    expect(await go("?shop=test-downtown&from=search")).toEqual(forwarded("test-downtown"));
    expect(await clicks()).toEqual([{ slug: "test-downtown", page: "search", scryfall_id: null }]);

    const shock = printingId("Shock");
    expect(await go(`?shop=test-midtown&from=card&printing=${shock}`)).toEqual(
      forwarded("test-midtown"),
    );
    expect(await clicks()).toEqual([
      { slug: "test-downtown", page: "search", scryfall_id: null },
      { slug: "test-midtown", page: "card", scryfall_id: shock },
    ]);
  });

  it.each([
    ["an unknown shop", "?shop=nope&from=search"],
    ["an unlisted shop", "?shop=test-unlisted&from=search"],
    ["no shop", "?from=search"],
    ["a shop with a NUL byte", "?shop=test-downtown%00&from=search"],
  ])("answers %s with 404, never kept, and counts nothing", async (_, search) => {
    expect(await go(search)).toEqual({
      status: 404,
      location: null,
      caching: "no-store",
      late: false,
    });
    expect(await clicks()).toEqual([]);
  });

  it("never forwards to an address the request gives", async () => {
    const search = `?shop=test-downtown&to=${ELSEWHERE}&url=${ELSEWHERE}&website=${ELSEWHERE}`;
    const asked = { headers: { Referer: ELSEWHERE, Host: "elsewhere.example" } };
    expect(await go(search, asked)).toEqual(forwarded("test-downtown"));
  });

  it("forwards to a stored website with letters outside ASCII, encoded, and counts the click", async () => {
    expect(await go("?shop=test-outside-ascii&from=shop")).toEqual({
      ...forwarded("test-outside-ascii"),
      location: "https://xn--bcher-kva.example/%E5%A4%A7%E4%BC%9A",
    });
    expect(await clicks()).toEqual([
      { slug: "test-outside-ascii", page: "shop", scryfall_id: null },
    ]);
  });

  it("stores a page outside the fixed list as none", async () => {
    expect(await go("?shop=test-downtown&from=nonsense")).toEqual(forwarded("test-downtown"));
    expect(await clicks()).toEqual([{ slug: "test-downtown", page: null, scryfall_id: null }]);
  });

  it("drops a printing that is not a stored Scryfall ID, and still counts the click", async () => {
    for (const printing of ["00000000-0000-4000-8000-000000000001", "nope"]) {
      expect(await go(`?shop=test-downtown&from=deck&printing=${printing}`)).toEqual(
        forwarded("test-downtown"),
      );
    }
    expect(await clicks()).toEqual([
      { slug: "test-downtown", page: "deck", scryfall_id: null },
      { slug: "test-downtown", page: "deck", scryfall_id: null },
    ]);
  });

  it.each([
    ["Sec-Purpose", "prefetch"],
    ["Sec-Purpose", "prefetch;prerender"],
    ["Sec-Purpose", "PreFetch;Prerender"],
    ["Purpose", "prefetch"],
    ["Purpose", "PREFETCH"],
    ["Next-Router-Prefetch", "1"],
  ])("forwards a prefetch with %s: %s, and counts nothing", async (name, value) => {
    expect(await go("?shop=test-downtown", { headers: { [name]: value } })).toEqual(
      forwarded("test-downtown"),
    );
    expect(await clicks()).toEqual([]);
  });

  it("forwards the Next.js router's fetch of a link, and counts only the full load after it", async () => {
    const routerFetch = {
      headers: { RSC: "1", "Next-Router-State-Tree": "%5B%22%22%5D", "Next-Url": "/search" },
    };
    expect(await go("?shop=test-downtown&from=search", routerFetch)).toEqual(
      forwarded("test-downtown"),
    );
    expect(await clicks()).toEqual([]);

    expect(await go("?shop=test-downtown&from=search")).toEqual(forwarded("test-downtown"));
    expect(await clicks()).toEqual([{ slug: "test-downtown", page: "search", scryfall_id: null }]);
  });

  it("answers a shop with a NUL byte with 404, never kept, before it reads the database", async () => {
    const unread = {} as Db;
    expect(await go("?shop=test-downtown%00&from=search", {}, unread)).toEqual({
      status: 404,
      location: null,
      caching: "no-store",
      late: false,
    });
  });

  it.each([
    ["a crawler", "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"],
    ["a link preview", "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)"],
    ["no User-Agent", ""],
  ])("forwards %s, and counts nothing", async (_, userAgent) => {
    expect(await go("?shop=test-downtown", { headers: { "User-Agent": userAgent } })).toEqual(
      forwarded("test-downtown"),
    );
    expect(await clicks()).toEqual([]);
  });

  it("forwards HEAD, and counts nothing", async () => {
    expect(await go("?shop=test-downtown&from=search", { method: "HEAD" })).toEqual(
      forwarded("test-downtown"),
    );
    expect(await clicks()).toEqual([]);
  });

  it("answers 503, never kept, and counts nothing when finding the shop passes its time limit", async () => {
    expect(await go("?shop=test-downtown&from=search", {}, database.db, 0)).toEqual({
      status: 503,
      location: null,
      caching: "no-store",
      late: true,
    });
    expect(await clicks()).toEqual([]);
  });

  it("still forwards the player when the count write fails, and says the click was lost", async () => {
    await database.db.transaction(
      async (tx) => {
        expect(await go("?shop=test-downtown&from=search", {}, tx)).toEqual({
          ...forwarded("test-downtown"),
          clickLost: true,
        });
        expect(await clicks(tx)).toEqual([]);
      },
      { accessMode: "read only" },
    );
  });

  it("forwards the player, says the click was lost and frees its connection when the count write runs out of time", async () => {
    await database.rows(sql`CREATE FUNCTION cancel_click() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'canceling statement due to statement timeout'
        USING ERRCODE = 'query_canceled'; END $$`);
    await database.rows(sql`CREATE TRIGGER cancel_click BEFORE INSERT ON shop_click
      FOR EACH ROW EXECUTE FUNCTION cancel_click()`);
    try {
      expect(await go("?shop=test-downtown&from=search")).toEqual({
        ...forwarded("test-downtown"),
        clickLost: true,
      });
    } finally {
      await database.rows(sql`DROP FUNCTION cancel_click() CASCADE`);
    }
    expect(await clicks()).toEqual([]);
    expect(await go("?shop=test-downtown&from=search")).toEqual(forwarded("test-downtown"));
    expect(await clicks()).toHaveLength(1);
  });

  it("doesn't wait for the disk to save the click, and leaves a caller's transaction to wait as it did", async () => {
    await database.rows(sql`CREATE TABLE click_commit (synchronous_commit text)`);
    await database.rows(sql`CREATE FUNCTION note_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN INSERT INTO click_commit VALUES (current_setting('synchronous_commit')); RETURN NEW; END $$`);
    await database.rows(sql`CREATE TRIGGER note_commit BEFORE INSERT ON shop_click
      FOR EACH ROW EXECUTE FUNCTION note_commit()`);
    try {
      expect(await go("?shop=test-downtown&from=search")).toEqual(forwarded("test-downtown"));
      // The connection goes back to waiting for its next write.
      expect(await database.rows(sql`SHOW synchronous_commit`)).toEqual([
        { synchronous_commit: "on" },
      ]);
      await database.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL synchronous_commit = local`);
        expect(await go("?shop=test-downtown&from=search", {}, tx)).toEqual(
          forwarded("test-downtown"),
        );
        expect(await rows(tx, sql`SHOW synchronous_commit`)).toEqual([
          { synchronous_commit: "local" },
        ]);
      });
      expect(await database.rows(sql`SELECT * FROM click_commit`)).toEqual([
        { synchronous_commit: "off" },
        { synchronous_commit: "local" },
      ]);
    } finally {
      await database.rows(sql`DROP FUNCTION note_commit() CASCADE`);
      await database.rows(sql`DROP TABLE click_commit`);
    }
    expect(await clicks()).toHaveLength(2);
  });

  it.runIf(hasRealPostgres)(
    "answers 404 and counts nothing if the shop leaves the list while waiting to store the click",
    async () => {
      const other = postgres(getDatabaseUrl(), { max: 2, onnotice: () => {} });
      let answer: ReturnType<typeof go> | undefined;
      try {
        await other.begin(async (tx) => {
          // Lookup and click share one statement, so once the unlist commits no redirect is sent.
          await tx`LOCK TABLE shop_click IN ACCESS EXCLUSIVE MODE`;
          await tx`UPDATE shop SET listed = false WHERE slug = 'test-downtown'`;
          answer = go("?shop=test-downtown&from=search", {}, database.db, 5_000);
          await vi.waitFor(
            async () => {
              const [waiting] = await other`SELECT 1 FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'`;
              expect(waiting).toBeDefined();
            },
            { timeout: 4_000 },
          );
        });
        expect(await answer).toEqual({
          status: 404,
          location: null,
          caching: "no-store",
          late: false,
        });
        expect(await clicks()).toEqual([]);
      } finally {
        await other.end();
        await database.rows(sql`UPDATE shop SET listed = true WHERE slug = 'test-downtown'`);
      }
    },
  );

  it.runIf(hasRealPostgres)(
    "still forwards the player with clickLost when shop_click is locked",
    async () => {
      const other = postgres(getDatabaseUrl(), { max: 1, onnotice: () => {} });
      try {
        await other.begin(async (tx) => {
          await tx`LOCK TABLE shop_click IN ACCESS EXCLUSIVE MODE`;
          expect(await go("?shop=test-downtown&from=search", {}, database.db, 400)).toEqual({
            ...forwarded("test-downtown"),
            clickLost: true,
          });
        });
        expect(await clicks()).toEqual([]);
      } finally {
        await other.end();
      }
    },
  );

  it.runIf(hasRealPostgres)(
    "counts a click on a shop whose stock delivery is still being saved",
    async () => {
      const importer = postgres(getDatabaseUrl(), { max: 1, onnotice: () => {} });
      const undo = new Error("rolls back the delivery");
      let reply, saved;
      try {
        const delivery = drizzle({ client: importer }).transaction(async (tx) => {
          await writeShopStock(tx, {
            shop: "test-downtown",
            source: "import-stock",
            arrivedAt: new Date("2026-11-03T08:00:00Z"),
            lines: [
              {
                scryfallId: printingId("Shock"),
                finish: "nonfoil",
                condition: "near_mint",
                lang: "en",
                quantity: 1,
                shopPrice: "1.00",
              },
            ],
          });
          reply = await go("?shop=test-downtown&from=search");
          saved = await clicks();
          throw undo;
        });
        await expect(delivery).rejects.toBe(undo);
      } finally {
        await importer.end();
      }
      expect(reply).toEqual(forwarded("test-downtown"));
      expect(saved).toHaveLength(1);
    },
  );

  it("keeps the click in the caller's transaction, held to the time limit, and puts the caller's timeout back", async () => {
    const rollBack = new Error("rolls back the caller's transaction");
    const caller = database.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '9s'`);
      await tx.execute(sql`CREATE TEMP TABLE write_timeouts (timeout text)`);
      await tx.execute(sql`CREATE FUNCTION note_write_timeout() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN INSERT INTO write_timeouts VALUES (current_setting('statement_timeout')); RETURN NEW; END $$`);
      await tx.execute(sql`CREATE TRIGGER note_write_timeout BEFORE INSERT ON shop_click
        FOR EACH ROW EXECUTE FUNCTION note_write_timeout()`);

      expect(await go("?shop=test-downtown&from=search", {}, tx)).toEqual(
        forwarded("test-downtown"),
      );

      expect(await clicks(tx)).toEqual([
        { slug: "test-downtown", page: "search", scryfall_id: null },
      ]);
      const [noted] = await rows<{ timeout: string }>(tx, sql`SELECT timeout FROM write_timeouts`);
      expect(noted!.timeout).toMatch(/^\d+ms$/);
      expect(Number.parseInt(noted!.timeout)).toBeLessThanOrEqual(1_000);
      expect(await rows(tx, sql`SELECT current_setting('statement_timeout') AS timeout`)).toEqual([
        { timeout: "9s" },
      ]);
      throw rollBack;
    });
    await expect(caller).rejects.toBe(rollBack);
  });

  it("writes one log line per request through the log wrapper, with no query string in it", async () => {
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    const handle = logged("/api/go", (asked) => answerGo(database.db, asked));
    const shock = printingId("Shock");

    const statuses: number[] = [];
    for (const asked of [
      request(`?shop=test-downtown&from=search&printing=${shock}`),
      request("?shop=test-downtown&from=search", { method: "HEAD" }),
      request("?shop=nope&from=search"),
    ]) {
      statuses.push((await handle(asked)).status);
    }

    expect(statuses).toEqual([302, 302, 404]);
    const lines = written
      .join("")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { route: string; status: number; late: boolean });
    expect(lines.map(({ route, status, late }) => ({ route, status, late }))).toEqual([
      { route: "/api/go", status: 302, late: false },
      { route: "/api/go", status: 302, late: false },
      { route: "/api/go", status: 404, late: false },
    ]);
    for (const part of ["?", "shop", "test-downtown", "nope", "from", "printing", shock])
      expect(written.join("")).not.toContain(part);
  });
});

describe("a shop link when Postgres freezes", () => {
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

  it.each([
    { reading: "looks the shop up", frozen: 1, status: 503 },
    { reading: "stores the click", frozen: 2, status: 302 },
  ])("is answered soon after its second, as it $reading", async ({ frozen, status }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    let answered: number | undefined;
    void go("?shop=test-downtown&from=search", {}, freezesIn(frozen)).then(
      (answer) => (answered = answer.status),
    );
    await vi.advanceTimersByTimeAsync(1_250);
    expect(answered).toBe(status);
  });
});
