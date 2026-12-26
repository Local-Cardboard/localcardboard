import { once } from "node:events";
import {
  type AddressInfo,
  connect,
  createServer,
  type NetConnectOpts,
  type Socket,
} from "node:net";
import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as listShops } from "@/app/api/shops/route";
import { closeDbs, getDb } from "@/db/client";
import { answerGo, goPath } from "@/db/go-endpoint";
import { rows, writeBefore, type Db } from "@/db/query";
import { clickPages } from "@/db/schema";
import { loadShops } from "@/db/shops";
import { logged } from "@/lib/request-log";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "../db";
import { testShop } from "../fixtures";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { loadPrintings } from "../search-fixtures";
import { runs } from "./runs";

const PLAYER = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const CRAWLER = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
const LISTED = ["a", "test-downtown", "0-9-z", `test${"-long".repeat(40)}`];
const UNLISTED = "test-unlisted";
const website = (slug: string) => `https://${slug.slice(0, 40)}.example/`;
const PRINTINGS = [syntheticId(1), syntheticId(2)];

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(
    database.db,
    [...LISTED, UNLISTED].map((slug) =>
      testShop(slug, { website: website(slug), listed: slug !== UNLISTED }),
    ),
  );
  await loadPrintings(
    database,
    PRINTINGS.map((_, n) => syntheticPrinting(n + 1)),
  );
});

let logLines: string[];
beforeEach(() => {
  logLines = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    logLines.push(String(chunk));
    return true;
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await database.rows(sql`DELETE FROM shop_click`);
});

afterAll(async () => {
  await resetShops(database);
  await database.close();
});

interface Click {
  slug: string;
  page: string | null;
  printing: string | null;
}

const takeClicks = () =>
  database.rows<Click>(sql`WITH taken AS (DELETE FROM shop_click RETURNING *)
    SELECT slug, page, scryfall_id::text AS printing
    FROM taken JOIN shop ON shop.id = taken.shop_id`);

// Longer than the site's own limit, so a busy machine can't fail these.
const AMPLE = { timeLimitMs: 20_000 };
const go = (
  path: string,
  headers: Record<string, string> = {},
  method = "GET",
  db: Db = database.db,
) =>
  answerGo(
    db,
    new Request(`http://127.0.0.1${path}`, {
      method,
      headers: { "User-Agent": PLAYER, ...headers },
    }),
    AMPLE,
  );

const slug = fc.constantFrom(...LISTED);

describe("a shop link", () => {
  // (#945, #1017)
  it("counts one click with the shop, page and printing it was made for", async () => {
    await fc.assert(
      fc.asyncProperty(
        slug,
        fc.constantFrom(...clickPages),
        fc.option(fc.constantFrom(...PRINTINGS), { nil: undefined }),
        async (shop, page, printing) => {
          const path = goPath(shop, page, printing);
          const { response, clickLost } = await go(path);
          expect([response.status, response.headers.get("Location")]).toEqual([302, website(shop)]);
          expect(clickLost).toBeUndefined();
          expect(await takeClicks()).toEqual([{ slug: shop, page, printing: printing ?? null }]);
        },
      ),
      runs(40),
    );
  });

  // (#945) A Next.js <Link> fetches the link with "RSC: 1" before the browser loads it.
  it("is followed for every request, and counts only a player's own load of it", async () => {
    const inCapitals = (text: string) =>
      fc.constantFrom(text, text.toLowerCase(), text.toUpperCase());
    const header = (name: string, ...values: string[]) =>
      fc.tuple(inCapitals(name), fc.constantFrom(...values).chain(inCapitals));
    const asides = fc.record(
      {
        rsc: header("RSC", "1"),
        router: header("Next-Router-Prefetch", "1", "2"),
        purpose: header("Purpose", "prefetch"),
        secPurpose: header("Sec-Purpose", "prefetch", "prefetch;prerender"),
      },
      { requiredKeys: [] },
    );
    // Sent by a browser on a real click too.
    const harmless = fc.record(
      { "Sec-Fetch-Mode": fc.constant("navigate"), "Next-Url": fc.constant("/search") },
      { requiredKeys: [] },
    );
    await fc.assert(
      fc.asyncProperty(
        slug,
        fc.constantFrom("GET", "GET", "GET", "HEAD"),
        fc.oneof(
          fc.constant({}),
          header("RSC", "1").map((rsc) => ({ rsc })),
          asides,
        ),
        harmless,
        fc.constantFrom(PLAYER, PLAYER, PLAYER, CRAWLER, ""),
        async (shop, method, asides, harmless, userAgent) => {
          const headers = {
            ...harmless,
            ...(Object.fromEntries(Object.values(asides)) as Record<string, string>),
            "User-Agent": userAgent,
          };
          const { response } = await go(goPath(shop, "search"), headers, method);
          expect([response.status, response.headers.get("Location")]).toEqual([302, website(shop)]);
          const counted = method === "GET" && !Object.keys(asides).length && userAgent === PLAYER;
          expect(await takeClicks()).toEqual(
            counted ? [{ slug: shop, page: "search", printing: null }] : [],
          );
        },
      ),
      runs(120),
    );
  });

  // (#945) A NUL byte made Postgres refuse the lookup.
  it("answers 302 for a listed shop and 404 for any other text, and never fails", async () => {
    const odd = fc.constantFrom(
      "\0",
      "\0",
      "%",
      "%00",
      "\ud83c",
      "\u{1F0CF}",
      "é",
      " ",
      "+",
      "&",
      "#",
    );
    const text = fc.oneof(
      slug,
      fc.constant(UNLISTED),
      fc.string({ unit: "binary", maxLength: 8 }),
      fc.tuple(slug, odd, fc.nat()).map(([shop, odd, at]) => {
        const place = at % (shop.length + 1);
        return shop.slice(0, place) + odd + shop.slice(place);
      }),
    );
    // Any byte can be sent escaped, as it is or not at all.
    const escaped = (text: string, every: boolean) =>
      Array.from(Buffer.from(text, "utf8"), (byte) => {
        const letter = String.fromCharCode(byte);
        return !every && /[\w-]/.test(letter) ? letter : `%${byte.toString(16).padStart(2, "0")}`;
      }).join("");
    await fc.assert(
      fc.asyncProperty(
        fc.array(text, { maxLength: 2 }),
        fc.boolean(),
        fc.constantFrom("", "&from=search", "&%", "&%ff=%fe", "&shop"),
        async (shops, every, rest) => {
          const query = shops.map((shop) => `shop=${escaped(shop, every)}`).join("&");
          // The first shop named is the one asked for.
          const asked = shops[0];
          const listed = asked !== undefined && LISTED.includes(asked);
          const { response } = await go(`/api/go?${query}${rest}`);
          expect(response.status).toBe(listed ? 302 : 404);
          expect(response.headers.get("Cache-Control")).toBe("no-store");
          expect(await takeClicks()).toHaveLength(listed ? 1 : 0);
        },
      ),
      { ...runs(120), examples: [[["test-downtown\0"], false, ""]] },
    );
  });

  // (LCB-307)
  it("forwards the player whatever happens to the click, and logs each one that isn't stored", async () => {
    // "disconnected" loses the connection before the click is sent, "cut off" after.
    type Fault =
      | ("none" | "unlisted" | "refused" | "cancelled" | "undone")
      | ("disconnected" | "cut off");
    const isClickWrite = (n: number) => n === 1;
    // Fails the first transaction, the combined lookup + click write, so the read-only fallback runs.
    const faulty = (fault: Fault): Db => {
      let transactions = 0;
      return new Proxy(database.db as Db, {
        get(on, key, receiver) {
          if (key !== "transaction") return Reflect.get(on, key, receiver) as unknown;
          return async (work: (tx: Db) => Promise<unknown>) => {
            if (!isClickWrite(++transactions)) return on.transaction(work);
            const closed = Object.assign(new Error("closed"), { code: "CONNECTION_CLOSED" });
            if (fault === "disconnected") throw closed;
            if (fault === "unlisted") await on.execute(sql`UPDATE shop SET listed = false`);
            return on.transaction(async (tx) => {
              if (fault === "refused") await tx.execute(sql`SET TRANSACTION READ ONLY`);
              const result = await work(tx);
              if (fault === "cancelled")
                await tx.execute(
                  sql`DO $$ BEGIN RAISE EXCEPTION USING ERRCODE = 'query_canceled'; END $$`,
                );
              if (fault === "undone") throw new Error("the commit failed");
              if (fault === "cut off") throw closed;
              return result;
            });
          };
        },
      });
    };
    await fc.assert(
      fc.asyncProperty(
        slug,
        fc.constantFrom<Fault>(
          ...(["none", "none", "unlisted", "unlisted", "refused", "cancelled"] as const),
          ...(["undone", "disconnected", "cut off"] as const),
        ),
        async (shop, fault) => {
          logLines = [];
          const answer = logged("/api/go", (request) => answerGo(faulty(fault), request, AMPLE));
          try {
            const response = await answer(
              new Request(`http://127.0.0.1${goPath(shop, "card")}`, {
                headers: { "User-Agent": PLAYER },
              }),
            );
            expect(response.status).toBe(fault === "unlisted" ? 404 : 302);
          } finally {
            if (fault === "unlisted")
              await database.rows(sql`UPDATE shop SET listed = slug <> ${UNLISTED}`);
          }
          const stored = (await takeClicks()).length;
          const line = JSON.parse(logLines.join("")) as { status: number; clickLost?: true };
          // A click that never reached Postgres is sent again. Any other failure loses it.
          const sent = fault === "none" || fault === "disconnected";
          expect({ stored, status: line.status, lost: line.clickLost ?? false }).toEqual({
            stored: sent ? 1 : 0,
            status: fault === "unlisted" ? 404 : 302,
            lost: !sent && fault !== "unlisted",
          });
        },
      ),
      runs(40),
    );
  });
});

describe("a write with a time limit", () => {
  const SETTINGS = ["on", "off", "local", "remote_write"] as const;
  // PGlite can't stop a statement that is running.
  const ENDS = ["written", "refused", ...(hasRealPostgres ? (["out of time"] as const) : [])];
  const depths = [0, 1, 2];

  const settingsOf = async (db: Db) => {
    const [found] = await rows<{ commit: string; timeout: string }>(
      db,
      sql`SELECT current_setting('synchronous_commit') AS commit,
        current_setting('statement_timeout') AS timeout`,
    );
    return found!;
  };

  // (#1135) Every setting, depth and end there is.
  it("leaves the caller's settings as they were, and waits for the disk only in the caller's own transaction", async () => {
    for (const commit of SETTINGS)
      for (const depth of depths)
        for (const end of ENDS) {
          const what = `${commit}, ${depth} deep, ${end}`;
          let during: string | undefined;
          const write = async (db: Db) => {
            const deadline = performance.now() + (end === "out of time" ? 15 : 5_000);
            const written = await writeBefore(db, deadline, async (tx) => {
              during = (await settingsOf(tx)).commit;
              if (end === "refused") await tx.execute(sql`SELECT 1 / 0`);
              if (end === "out of time") await tx.execute(sql`SELECT pg_sleep(5)`);
              return "written";
            }).catch(() => "failed");
            expect(written, what).toBe(end === "written" ? "written" : "failed");
          };
          const checked = async (db: Db) => {
            await db.execute(sql`SELECT set_config('synchronous_commit', ${commit}, ${depth > 0}),
              set_config('statement_timeout', '9s', ${depth > 0})`);
            await write(db);
            expect(await settingsOf(db), what).toEqual({ commit, timeout: "9s" });
          };
          const nested = async (db: Db, left: number): Promise<void> =>
            left === 0 ? checked(db) : db.transaction((tx) => nested(tx, left - 1));
          try {
            await nested(database.db, depth);
          } finally {
            await database.rows(sql`RESET synchronous_commit`);
            await database.rows(sql`RESET statement_timeout`);
          }
          // On a busy machine the time can be up before the write begins.
          if (during !== undefined || end !== "out of time")
            expect(during, what).toBe(depth === 0 ? "off" : commit);
        }
  });
});

// Stands between the site and Postgres, passes everything on, and notes the most statements a
// connection ever had without their answer.
async function countingProxy(upstreamAt: NetConnectOpts) {
  const open = new Set<Socket>();
  const seen = { most: 0 };
  const server = createServer((client) => {
    const upstream = connect(upstreamAt);
    let waiting = 0;
    const pass = (from: Socket, to: Socket, untyped: boolean, take: (type: string) => void) => {
      let held = Buffer.alloc(0);
      // A message is a type, then its length, which leaves out the type. The first one from a
      // client has no type.
      let typed = untyped ? 0 : 1;
      from.on("data", (chunk: Buffer) => {
        to.write(chunk);
        held = Buffer.concat([held, chunk]);
        while (held.length >= typed + 4 && held.length >= typed + held.readUInt32BE(typed)) {
          if (typed) take(String.fromCharCode(held[0]!));
          held = held.subarray(typed + held.readUInt32BE(typed));
          typed = 1;
        }
      });
      from.on("error", () => {});
      from.on("close", () => to.destroy());
      open.add(from);
    };
    // Sync or a simple Query asks for an answer, and ReadyForQuery ends it.
    pass(client, upstream, true, (type) => {
      if (type === "S" || type === "Q") seen.most = Math.max(seen.most, ++waiting);
    });
    pass(upstream, client, false, (type) => {
      if (type === "Z") waiting = Math.max(0, waiting - 1);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    seen,
    port: (server.address() as AddressInfo).port,
    async close() {
      for (const socket of open) socket.destroy();
      server.close();
      await once(server, "close");
    },
  };
}

describe.runIf(hasRealPostgres)("a burst of shop lists", () => {
  // (LCB-307) Sent together, their answers came back together, and Node formatted every one
  // before it could answer a shop link.
  it("has one statement at a time with Postgres, and leaves a shop link its answer and click", async () => {
    const { path, host, port } = getDb("shops").$client.options;
    const proxy = await countingProxy(path ? { path } : { host: host[0]!, port: port[0]! });
    const { username, password, pathname } = new URL(process.env.DATABASE_URL!);
    const user = username && `${username}:${password}@`;
    vi.stubEnv("DATABASE_URL", `postgresql://${user}127.0.0.1:${proxy.port}${pathname}`);
    await closeDbs();
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 25 }),
          fc.integer({ min: 0, max: 25 }),
          slug,
          async (lists, reads, shop) => {
            proxy.seen.most = 0;
            const pending = [
              ...Array.from({ length: lists }, () =>
                listShops(new Request("http://127.0.0.1/api/shops")).then(({ status }) => status),
              ),
              // Any other read this pool is given.
              ...Array.from({ length: reads }, () =>
                rows(getDb("shops"), sql`SELECT count(*) FROM shop`).then(() => 200),
              ),
            ];
            const { response } = await go(goPath(shop, "shop"), {}, "GET", getDb());
            expect(response.status).toBe(302);
            expect(await takeClicks()).toHaveLength(1);
            expect(new Set(await Promise.all(pending))).toEqual(new Set([200]));
            expect(proxy.seen.most).toBe(1);
          },
        ),
        { ...runs(8), examples: [[3, 3, "a"]] },
      );
    } finally {
      await closeDbs();
      await proxy.close();
    }
  });
});
