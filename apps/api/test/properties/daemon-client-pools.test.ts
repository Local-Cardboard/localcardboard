import { setTimeout as delay } from "node:timers/promises";
import { sql } from "drizzle-orm";
import fc from "fast-check";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as card } from "@/app/api/cards/[cardKey]/route";
import { POST as deck } from "@/app/api/deck/route";
import { GET as go } from "@/app/api/go/route";
import { GET as printing } from "@/app/api/printings/[printingId]/route";
import { GET as search } from "@/app/api/search/route";
import { GET as setSymbol } from "@/app/api/set-symbols/[file]/route";
import { GET as shops } from "@/app/api/shops/route";
import { GET as suggest } from "@/app/api/suggest/route";
import { answerCard } from "@/db/card-endpoint";
import { refreshCardNames } from "@/db/card-names";
import { closeDbs, getDb, type PoolName } from "@/db/client";
import { answerGo } from "@/db/go-endpoint";
import { isTimedOut, readsBefore, readSnapshot, rows, writeBefore, type Db } from "@/db/query";
import { answerSearch } from "@/db/search/search-endpoint";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { answerSetSymbol } from "@/db/set-symbol-endpoint";
import { loadShops } from "@/db/shops";
import { answerShops } from "@/db/shops-endpoint";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import { getDatabaseUrl, InvalidSetting } from "@/lib/env";
import type { Answer } from "@/lib/request-log";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "../db";
import {
  loadPrintings,
  loadStock,
  printingId,
  searchLine,
  searchLines,
  testShops,
} from "../search-fixtures";
import { finish } from "./daemon-client-readers";
import { runs } from "./runs";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// The type makes a new pool join this list.
const POOLS = Object.keys({
  ...{ main: 0, cards: 0, deck: 0, search: 0, suggest: 0, health: 0, shops: 0, moxfield: 0 },
  ...{ publication: 0, claims: 0, longSearch: 0 },
} satisfies Record<PoolName, 0>) as PoolName[];

describe("every database pool", () => {
  beforeEach(closeDbs);
  afterEach(closeDbs);

  it("closes idle connections after 20 s unless told to keep them, gives a new one 5 s and a statement 10 s, and tries a lost Postgres again within 0.25 s (#733, #895, #1131)", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://user:pass@127.0.0.1:5432/localcardboard");
    const settings: [string | undefined, 20 | null | "refused"][] = [
      ...[undefined, "", "close"].map((setting): [string | undefined, 20] => [setting, 20]),
      ["keep", null],
      ...["Keep", " keep", "keep ", "kee", "0", "true", "null"].map(
        (setting): [string, "refused"] => [setting, "refused"],
      ),
    ];
    for (const nodeEnv of ["production", "development", "test", undefined]) {
      vi.stubEnv("NODE_ENV", nodeEnv);
      for (const [setting, idle] of settings) {
        vi.stubEnv("LCB_DB_IDLE_CONNECTIONS", setting);
        for (const name of POOLS) {
          const pool = JSON.stringify({ name, nodeEnv, setting });
          if (idle === "refused") {
            expect(() => getDb(name), pool).toThrow(InvalidSetting);
            continue;
          }
          const { options } = getDb(name).$client;
          expect(options.idle_timeout, pool).toBe(idle);
          expect(options.connect_timeout, pool).toBe(5);
          expect(options.query_timeout, pool).toBe(name === "main" ? 30 : 10);
          expect(options.cancel_timeout, pool).toBe(5);
        }
        await closeDbs();
      }
    }
    vi.stubEnv("LCB_DB_IDLE_CONNECTIONS", undefined);
    for (const name of POOLS) {
      const backoff = getDb(name).$client.options.backoff as (tries: number) => number;
      const waits = Array.from({ length: 10_001 }, (_, tries) => backoff(tries));
      expect(Math.min(...waits), name).toBeGreaterThan(0);
      expect(Math.max(...waits), name).toBeLessThanOrEqual(0.25);
    }
  });
});

describe("reads and writes on one pool", () => {
  const work = fc.record({
    at: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 200 })),
    holdMs: fc.oneof(fc.constantFrom(0, 50), fc.integer({ min: 0, max: 100 })),
    limitMs: fc.oneof(fc.constantFrom(-1, 0, 50, 100), fc.integer({ min: 1, max: 300 })),
    fails: fc.integer({ min: 0, max: 4 }).map((n) => n === 0),
    writes: fc.boolean(),
  });
  const plan = fc.record({
    connections: fc.integer({ min: 1, max: 5 }),
    work: fc.array(work, { maxLength: 30 }),
  });

  it("start in turn as connections come free, and never start once their time is up (#895)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    let late = 0;
    await fc.assert(
      fc.asyncProperty(plan, async ({ connections, work: jobs }) => {
        const start = performance.now();
        const now = () => performance.now() - start;
        const started: { id: number; at: number }[] = [];
        let begun = 0;
        let running = 0;
        let most = 0;
        const db = {
          $client: { options: { max: connections } },
          async transaction(run: (tx: unknown) => Promise<unknown>) {
            begun++;
            most = Math.max(most, ++running);
            try {
              return await run({ execute: async () => [] });
            } finally {
              running--;
            }
          },
        } as unknown as Db;
        const broken = new Error("this one fails");
        const hold = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
        const inOrder = jobs.map((job, id) => ({ ...job, id })).sort((a, b) => a.at - b.at);
        const ended = await finish(
          Promise.all(
            inOrder.map(async ({ id, at, holdMs, limitMs, fails, writes }) => {
              await hold(at);
              const query = async () => {
                started.push({ id, at: now() });
                await hold(holdMs);
                if (fails) throw broken;
                return id;
              };
              const deadline = performance.now() + limitMs;
              const answer = writes
                ? writeBefore(db, deadline, query)
                : readsBefore(db, deadline)(query);
              return answer.then(
                (value) => ({ result: value as unknown, at: now() }),
                (error: unknown) => ({
                  result: error === broken ? "failed" : isTimedOut(error) ? "late" : error,
                  at: now(),
                }),
              );
            }),
          ),
        );

        // A queue served in turn by `connections`, where a job out of time takes no turn.
        const free = Array.from({ length: connections }, () => 0);
        const expected: typeof started = [];
        const results = inOrder.map(({ id, at, holdMs, limitMs, fails, writes }) => {
          const next = free.indexOf(Math.min(...free));
          const from = Math.max(at, free[next]!);
          const until = at + limitMs;
          if (from >= until) {
            if (from > at) late++;
            return { result: "late", at: Math.max(at, until) };
          }
          expected.push({ id, at: from });
          const end = from + holdMs;
          free[next] = end;
          // Postgres stops a real statement at the limit. This stand-in runs on.
          const result = fails ? "failed" : !writes && end >= until ? "late" : id;
          return { result, at: end };
        });
        expect(started).toEqual(expected);
        expect(begun).toBe(expected.length);
        expect(ended).toEqual(results);
        expect(most).toBeLessThanOrEqual(connections);

        // Whatever happened, every connection is free again.
        most = 0;
        const again = Array.from({ length: connections }, () =>
          readsBefore(db, performance.now() + 10)(() => hold(5)),
        );
        await finish(Promise.all(again));
        expect(most).toBe(connections);
      }),
      {
        ...runs(300),
        examples: [
          [
            {
              connections: 2,
              work: [100, 100, 0].map((holdMs, k) => ({
                ...{ at: 0, holdMs, fails: false, writes: false },
                limitMs: k === 2 ? 30 : 300,
              })),
            },
          ],
        ],
      },
    );
    expect(late).toBeGreaterThan(10);
  });
});

describe.runIf(hasRealPostgres)("a request that reads Postgres", () => {
  let database: TestDatabase;
  const BOLT = printingId("Lightning Bolt", "lea");
  const { oracle_id: CARD } = JSON.parse(searchLine("Lightning Bolt", "lea")) as {
    oracle_id: string;
  };
  const AREA = "place=36.154,-95.9928&miles=30";
  const BROWSER = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";

  beforeAll(async () => {
    database = await openTestDatabase();
    await resetShops(database);
    await resetScryfall(database);
    const listed = testShops.map((entry) => ({
      ...entry,
      website: `https://${entry.slug}.example/`,
    }));
    await loadShops(database.db, listed);
    await loadPrintings(database, searchLines);
    await refreshCardNames(database.db);
    await loadStock(database, [{ shop: "test-downtown", scryfallId: BOLT }]);
  });

  beforeEach(() => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  });

  afterEach(async () => {
    resetDeckSubmissions();
    await closeDbs();
    await database.rows(sql`TRUNCATE shop_click`);
  });

  afterAll(async () => {
    await database.close();
  });

  const at = (path: string, init?: RequestInit) => new Request(`http://127.0.0.1${path}`, init);
  let decks = 0;
  const requests = {
    search: () => at(`/api/search?q=bolt&${AREA}`),
    "pattern search": () => at(`/api/search?q=o:/damage/&${AREA}`),
    suggest: () => at("/api/suggest?q=bolt"),
    card: () => at(`/api/cards/${CARD}?${AREA}`),
    printing: () => at(`/api/printings/${BOLT}?${AREA}`),
    shops: () => at(`/api/shops?${AREA}`),
    "set symbol": () => at("/api/set-symbols/lea.svg"),
    go: () =>
      at(`/api/go?shop=test-downtown&from=search&printing=${BOLT}`, {
        headers: { "User-Agent": BROWSER },
      }),
    // Each deck differs, as a second one like the first gets the first one's answer.
    deck: () =>
      at("/api/deck", {
        method: "POST",
        body: JSON.stringify({ list: `2 Lightning Bolt\n${++decks} Shock` }),
      }),
  };
  type Asked = keyof typeof requests;
  const names = Object.keys(requests) as Asked[];
  const routes: Record<Asked, () => Promise<Response>> = {
    search: () => search(requests.search()),
    "pattern search": () => search(requests["pattern search"]()),
    suggest: () => suggest(requests.suggest()),
    card: () => card(requests.card(), { params: Promise.resolve({ cardKey: CARD }) }),
    printing: () =>
      printing(requests.printing(), { params: Promise.resolve({ printingId: BOLT }) }),
    shops: () => shops(requests.shops()),
    "set symbol": () =>
      setSymbol(requests["set symbol"](), { params: Promise.resolve({ file: "lea.svg" }) }),
    go: () => go(requests.go()),
    deck: () => deck(requests.deck()),
  };

  // The only pool each route needs. Cards share one with printings, and shops with symbols.
  const NEEDS: Record<Asked, PoolName> = {
    search: "search",
    "pattern search": "longSearch",
    suggest: "suggest",
    card: "cards",
    printing: "cards",
    shops: "shops",
    "set symbol": "shops",
    go: "main",
    deck: "deck",
  };

  // Takes every connection of these pools until released, with as many more reads waiting.
  async function fill(pools: PoolName[]) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const free = new Map(pools.map((name) => [getDb(name), getDb(name).$client.options.max]));
    const holds = [...free].flatMap(([db, size]) =>
      Array.from({ length: 2 * size }, () =>
        db.transaction(async (tx) => {
          await tx.execute(sql`SELECT 1`);
          free.set(db, free.get(db)! - 1);
          await held;
        }),
      ),
    );
    await vi.waitFor(() => expect(Math.max(...free.values())).toBe(0), { interval: 1 });
    return () => {
      release();
      return Promise.all(holds);
    };
  }

  it("gets a connection while every pool it doesn't need is full (LCB-307, #895)", async () => {
    const known: Record<Asked, unknown> = {
      search: { status: 200, body: { ok: true, total: 1 } },
      "pattern search": { status: 200, body: { ok: true, total: 1 } },
      suggest: {
        status: 200,
        body: {
          ok: true,
          names: expect.arrayContaining([
            expect.objectContaining({ name: "Lightning Bolt" }),
          ]) as unknown,
        },
      },
      card: { status: 200, body: { ok: true } },
      printing: { status: 200, body: { ok: true } },
      shops: { status: 200, body: { ok: true } },
      "set symbol": { status: 404 },
      go: { status: 302 },
      deck: { status: 200, body: { ok: true } },
    };
    for (const asked of names) {
      const release = await fill(POOLS.filter((name) => name !== NEEDS[asked]));
      try {
        // A slow machine can miss a route's own time limit, so ask again for a while.
        await vi.waitFor(
          async () => {
            const response = await routes[asked]();
            const body: unknown = response.status === 200 ? await response.json() : undefined;
            expect({ asked, status: response.status, body }).toMatchObject({
              ...(known[asked] as object),
              asked,
            });
          },
          { timeout: 3_000, interval: 1 },
        );
      } finally {
        await release();
      }
    }
    const clicks = await database.rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM shop_click`,
    );
    expect(clicks[0]!.n).toBeGreaterThan(0);
  });

  it("is answered within its time limit whichever table another session locks, and as usual once it is free (#1134)", async () => {
    const LIMIT_MS = 60;
    const NOW = new Date("2026-12-23T18:00:00Z");
    const limited = (timeLimitMs?: number): Record<Asked, () => Promise<Answer>> => ({
      search: () => answerSearch(getDb("search"), requests.search(), timeLimitMs),
      "pattern search": () =>
        answerSearch(getDb("search"), requests["pattern search"](), timeLimitMs),
      suggest: () => answerSuggest(getDb("suggest"), requests.suggest()),
      card: () => answerCard(getDb("cards"), requests.card(), { cardKey: CARD }, timeLimitMs),
      printing: () =>
        answerCard(getDb("cards"), requests.printing(), { printingId: BOLT }, timeLimitMs),
      shops: () => answerShops(getDb("shops"), requests.shops(), NOW, { timeLimitMs }),
      "set symbol": () => answerSetSymbol(getDb("shops"), requests["set symbol"](), "lea.svg"),
      go: () => answerGo(getDb(), requests.go(), { timeLimitMs }),
      deck: () => answerDeck(getDb, requests.deck(), { timeLimitMs }),
    });
    // Only the tables this role may lock. PostGIS's spatial_ref_sys is a superuser's, as CI's
    // role is, and any other role failed whenever a run drew it.
    const found = await database.rows<{ name: string }>(
      sql`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'
        AND has_table_privilege(format('%I.%I', schemaname, tablename), 'UPDATE') ORDER BY 1`,
    );
    const tables = found.map(({ name }) => name);
    const locker = postgres(getDatabaseUrl(), { max: 1, onnotice: () => {} });
    const stopped = new Set<string>();
    try {
      await fc.assert(
        fc.asyncProperty(fc.constantFrom(...tables), async (table) => {
          let answers: Promise<Answer[]> | undefined;
          await locker.begin(async (tx) => {
            await tx`LOCK TABLE ${tx(table)} IN ACCESS EXCLUSIVE MODE`;
            const asked = limited(LIMIT_MS);
            answers = Promise.all(names.map((name) => asked[name]()));
            // Not a speed check: without a limit no answer comes while the table is locked.
            const all = await Promise.race([answers, delay(4_000, undefined, { ref: false })]);
            expect(all, `answers while ${table} is locked`).toBeDefined();
            for (const [k, { late }] of all!.entries()) {
              if (late) stopped.add(`${names[k]} by ${table}`);
            }
          });
          await answers;
          const again = limited();
          for (const name of names) {
            // A slow machine can miss a route's own time limit, so ask again for a while.
            await vi.waitFor(
              async () => {
                const { response, late } = await again[name]();
                expect({ name, late, status: response.status < 500 }).toEqual({
                  name,
                  late: false,
                  status: true,
                });
              },
              { timeout: 3_000, interval: 1 },
            );
          }
        }),
        { ...runs(5), examples: [["shop"], ["card_printing"], ["stock_line"]] },
      );
    } finally {
      await locker.end();
    }
    // The locks do reach the reads.
    for (const reached of ["shops by shop", "go by shop", "card by card_printing"]) {
      expect(stopped).toContain(reached);
    }
  });

  const step = fc.record({
    how: fc.constantFrom("alone", "in the caller's transaction", "in one snapshot"),
    maxMs: fc.option(fc.integer({ min: 1_000, max: 5_000 }), { nil: undefined }),
    threshold: fc.option(fc.constantFrom("0.3", "0.45"), { nil: undefined }),
    fails: fc.integer({ min: 0, max: 3 }).map((n) => n === 0),
  });

  it("reads without LLVM compiling its statements, and gives the caller its own setting back (#917)", async () => {
    const jit = async (db: Db) =>
      (await rows<{ jit: string }>(db, sql`SELECT current_setting('jit') AS jit`))[0]!.jit;
    const { db } = database;
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom("on", "off"),
          fc.array(step, { minLength: 1, maxLength: 3 }),
          async (session, steps) => {
            await db.execute(sql`SELECT set_config('jit', ${session}, false)`);
            const broken = new Error("this read fails");
            for (const { how, maxMs, threshold, fails } of steps) {
              const options = {
                ...(maxMs !== undefined && { maxMs }),
                ...(threshold !== undefined && {
                  setting: { name: "pg_trgm.word_similarity_threshold", value: threshold },
                }),
              };
              let ran = 0;
              const query = async (tx: Db) => {
                expect(await jit(tx)).toBe("off");
                ran++;
                if (fails) throw broken;
              };
              const deadline = performance.now() + 30_000;
              const settled = async (read: Promise<unknown>) => {
                await (fails ? expect(read).rejects.toBe(broken) : read);
              };
              if (how === "alone") await settled(readsBefore(db, deadline)(query, options));
              else if (how === "in one snapshot") {
                await settled(
                  readSnapshot(db, deadline, async (read) => {
                    await read(async (tx) => expect(await jit(tx)).toBe("off"));
                    await read(query, options);
                  }),
                );
              } else {
                await db.transaction(async (tx) => {
                  await settled(readsBefore(tx, deadline)(query, options));
                  expect(await jit(tx)).toBe(session);
                });
              }
              expect(ran).toBe(1);
              expect(await jit(db)).toBe(session);
            }
          },
        ),
        {
          ...runs(60),
          examples: [
            ["on", [{ how: "alone", maxMs: undefined, threshold: undefined, fails: false }]],
          ],
        },
      );
    } finally {
      await db.execute(sql`RESET jit`);
    }
  });
});
