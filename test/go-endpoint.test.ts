import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { answerGo } from "@/db/go-endpoint";
import { rows, type Db } from "@/db/query";
import { loadShops } from "@/db/shops";
import { logged } from "@/lib/request-log";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { loadPrintings, printingId, searchLine, testShops } from "./search-fixtures";

const BROWSER = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const ELSEWHERE = "https://elsewhere.example/";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  const shops = testShops.map((entry) => ({ ...entry, website: `https://${entry.slug}.example/` }));
  await loadShops(database.db, shops);
  await loadPrintings(database, [searchLine("Shock")]);
});

beforeEach(async () => {
  await database.rows(sql`TRUNCATE shop_click`);
});

afterEach(() => {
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
  const { response, late } = await answerGo(db, request(search, asked), { timeLimitMs });
  return {
    status: response.status,
    location: response.headers.get("Location"),
    caching: response.headers.get("Cache-Control"),
    late,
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
    ["Purpose", "prefetch"],
    ["Next-Router-Prefetch", "1"],
  ])("forwards a prefetch with %s: %s, and counts nothing", async (name, value) => {
    expect(await go("?shop=test-downtown", { headers: { [name]: value } })).toEqual(
      forwarded("test-downtown"),
    );
    expect(await clicks()).toEqual([]);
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

  it("still forwards the player when the count write fails", async () => {
    await database.db.transaction(
      async (tx) => {
        expect(await go("?shop=test-downtown&from=search", {}, tx)).toEqual(
          forwarded("test-downtown"),
        );
        expect(await clicks(tx)).toEqual([]);
      },
      { accessMode: "read only" },
    );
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
