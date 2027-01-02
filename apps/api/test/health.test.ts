import type { Socket } from "node:net";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/health/route";
import type { Db } from "@/db/query";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { MESSAGES, MIN_MESSAGES } from "@/db/search/daemon-connection";
import { answerSearch } from "@/db/search/search-endpoint";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { daemonCheck } from "@/lib/health/daemon";
import { answerHealth } from "@/lib/health/health-endpoint";
import { createHealth, type HealthCheck, type HealthReport, type Wait } from "@/lib/health/index";
import { postgresCheck } from "@/lib/health/postgres";
import { openTestDatabase, type TestDatabase } from "./db";
import { TABLES, TABLES_REPLY } from "./search-daemon-fixture";
import { withSocketServer } from "./socket-server";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await database.db.execute(sql`DELETE FROM search_publication`);
  await database.db.execute(
    sql`INSERT INTO search_publication VALUES (1, 1, 1, 1, ${"ab".repeat(32)})`,
  );
});

afterAll(async () => {
  await database.db.execute(sql`DELETE FROM search_publication`);
  await database.close();
});

afterEach(() => {
  closeSearchDaemons();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// A time limit that never comes, so a test never waits on a clock.
const never: Wait = () => new Promise(() => {});

// A time limit the test reaches by hand.
function heldLimit() {
  const { promise: reached, resolve: reach } = Promise.withResolvers<void>();
  const wait: Wait = () => reached;
  return { wait, reach };
}

async function read(health: Parameters<typeof answerHealth>[0]) {
  const { response, late } = await answerHealth(health);
  return {
    status: response.status,
    caching: response.headers.get("Cache-Control"),
    body: (await response.json()) as unknown,
    late,
  };
}

const PAGE = { areaShops: [], rows: [], images: [], total: 0, leftOut: 0 };
const WORKING: Record<string, object> = {
  stats: { pid: 4242, threads: 2, generation: TABLES_REPLY.generation },
  meta: TABLES_REPLY,
  search: PAGE,
};

// A stand-in daemon inside the test. It answers the operations in `replies` and takes
// others without answering. `taken` settles once it has taken a request. No binary is started.
async function withStandInDaemon(
  replies: Record<string, object>,
  work: (socket: string, taken: Promise<void>, received: string[]) => Promise<void>,
) {
  const received: string[] = [];
  let take!: () => void;
  const taken = new Promise<void>((resolve) => (take = resolve));
  const answer = (connection: Socket) => {
    let held = Buffer.alloc(0);
    connection.on("data", (chunk: Buffer) => {
      held = Buffer.concat([held, chunk]);
      while (held.length >= 4 && held.length >= 4 + held.readUInt32LE(0)) {
        const end = 4 + held.readUInt32LE(0);
        const { id, op } = JSON.parse(held.toString("utf8", 4, end)) as { id: number; op: string };
        held = held.subarray(end);
        received.push(op);
        take();
        if (!replies[op]) continue;
        const reply = Buffer.from(
          JSON.stringify({ id, ok: true, messages: MESSAGES, ...replies[op] }),
        );
        const head = Buffer.alloc(4);
        head.writeUInt32LE(reply.length, 0);
        connection.write(Buffer.concat([head, reply]));
      }
    });
  };
  await withSocketServer(answer, async (socket) => {
    vi.stubEnv("LCB_SEARCH_SOCKET", socket);
    try {
      await work(socket, taken, received);
    } finally {
      closeSearchDaemons();
    }
  });
}

// A pool that points at no server.
function withNowherePool() {
  const client = postgres("postgresql:///nowhere?host=/nonexistent", { max: 1 });
  return { db: drizzle({ client }) as unknown as Db, close: () => client.end() };
}

// A stand-in for a 1-connection pool that holds every read until released.
function heldPool() {
  const { promise: waiting, resolve: started } = Promise.withResolvers<void>();
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  const tx = { execute: () => Promise.resolve([]) };
  const db = {
    $client: { options: { max: 1 } },
    async transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> {
      started();
      await held;
      return work(tx);
    },
  };
  return { db: db as unknown as Db, waiting, release };
}

const postgresOk = {
  name: "postgres",
  unusedWhenPostgresDown: false,
  run: async () => [{ name: "postgres", status: "ok" }],
} satisfies HealthCheck;

describe("GET /api/health", () => {
  it("reports the broken primary even when the standby can serve the latest searches", async () => {
    await withStandInDaemon(WORKING, async (standby) => {
      vi.stubEnv("LCB_SEARCH_SOCKET", "/nonexistent/search.sock");
      vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", standby);
      vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
      const check = () =>
        read(
          createHealth({
            checks: [
              postgresOk,
              daemonCheck(() => database.db),
              daemonCheck(() => database.db, "standby"),
            ],
            wait: never,
          }),
        );
      expect(await check()).toMatchObject({
        status: 200,
        body: {
          ok: false,
          searches: "daemon",
          checks: [
            { name: "postgres", status: "ok" },
            { name: "daemon", status: "failed" },
            { name: "standby", status: "ok" },
          ],
        },
      });
      try {
        await database.db.execute(sql`UPDATE search_publication SET revision = 2`);
        expect(await check()).toMatchObject({
          body: {
            searches: "unavailable",
            checks: expect.arrayContaining([{ name: "standby", status: "stale" }]),
          },
        });
      } finally {
        await database.db.execute(sql`UPDATE search_publication SET revision = 1`);
      }
    });
  });

  it("answers 200, no-store and every check ok when Postgres and the daemon answer", async () => {
    await withStandInDaemon(WORKING, async () => {
      const health = createHealth({
        checks: [postgresCheck(() => database.db), daemonCheck(() => database.db)],
        wait: never,
      });
      expect(await read(health)).toEqual({
        status: 200,
        caching: "no-store",
        body: {
          ok: true,
          searches: "daemon",
          checks: [
            { name: "postgres", status: "ok" },
            { name: "daemon", status: "ok" },
          ],
        },
        late: false,
      });
    });
  });

  it("answers 200 and daemon ok while the daemon still speaks MIN_MESSAGES during a rolling upgrade", async () => {
    const legacy = Object.fromEntries(
      Object.entries(WORKING).map(([op, reply]) => [op, { ...reply, messages: MIN_MESSAGES }]),
    );
    await withStandInDaemon(legacy, async () => {
      const health = createHealth({
        checks: [postgresCheck(() => database.db), daemonCheck(() => database.db)],
        wait: never,
      });
      expect(await read(health)).toEqual({
        status: 200,
        caching: "no-store",
        body: {
          ok: true,
          searches: "daemon",
          checks: [
            { name: "postgres", status: "ok" },
            { name: "daemon", status: "ok" },
          ],
        },
        late: false,
      });
    });
  });

  const { images: _images, ...pageWithoutImages } = PAGE;
  const { arrived: _arrived, ...shopsWithoutFlags } = TABLES.shops;
  it.each([
    [
      "replies of another release",
      Object.fromEntries(
        Object.entries(WORKING).map(([op, reply]) => [
          op,
          { ...reply, messages: MIN_MESSAGES - 1 },
        ]),
      ),
    ],
    [
      "tables without stock arrival flags",
      { meta: { ...TABLES_REPLY, meta: { ...TABLES_REPLY.meta, shops: shopsWithoutFlags } } },
    ],
    [
      "tables from another generation",
      { meta: { ...TABLES_REPLY, meta: { ...TABLES, generation: "cd".repeat(32) } } },
    ],
    ["a page without images", { search: pageWithoutImages }],
    ["a search that times out", { search: { ok: false, timedOut: true } }],
  ])("fails each reader that sends %s until it recovers", async (_, broken) => {
    const primary = { ...WORKING, ...broken };
    const standby = { ...WORKING };
    const check = async () => {
      const checks = [
        postgresOk,
        daemonCheck(() => database.db),
        daemonCheck(() => database.db, "standby"),
      ];
      const { body } = await read(createHealth({ checks, wait: never }));
      const { ok, searches, checks: entries } = body as HealthReport;
      return [ok, searches, ...entries.slice(1).map(({ status }) => status)];
    };
    await withStandInDaemon(standby, async (standbySocket) => {
      await withStandInDaemon(primary, async () => {
        vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", standbySocket);
        expect(await check()).toEqual([false, "daemon", "failed", "ok"]);
        // Replacing a reader closes its connection, which clears its cached tables.
        closeSearchDaemons();
        Object.assign(standby, broken);
        expect(await check()).toEqual([false, "postgres", "failed", "failed"]);
        vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
        expect(await check()).toEqual([false, "unavailable", "failed", "failed"]);
        Object.assign(primary, WORKING);
        expect(await check()).toEqual([false, "daemon", "ok", "failed"]);
        Object.assign(standby, WORKING);
        expect(await check()).toEqual([true, "daemon", "ok", "ok"]);
      });
    });
  });

  it("fails a reader whose test search is still waiting at the limit", async () => {
    const { search: _search, ...silentSearch } = WORKING;
    await withStandInDaemon(silentSearch, async (_socket, _taken, received) => {
      const limit = heldLimit();
      const checks = [postgresOk, daemonCheck(() => database.db)];
      const answering = read(createHealth({ checks, wait: limit.wait }));
      await vi.waitFor(() => expect(received).toContain("search"));
      limit.reach();
      expect(await answering).toMatchObject({
        body: { ok: false, checks: [{}, { name: "daemon", status: "failed" }] },
        late: true,
      });
    });
  });

  it.each(["postgres", "off"])("reports stale data with fallback %s", async (fallback) => {
    vi.stubEnv("LCB_SEARCH_FALLBACK", fallback);
    await withStandInDaemon(WORKING, async () => {
      const health = () =>
        createHealth({
          checks: [postgresCheck(() => database.db), daemonCheck(() => database.db)],
          wait: never,
        });
      const expected = {
        status: 200,
        body: {
          ok: false,
          searches: fallback === "off" ? "unavailable" : "postgres",
          checks: [
            { name: "postgres", status: "ok" },
            { name: "daemon", status: "stale" },
          ],
        },
      };
      try {
        await database.db.execute(sql`UPDATE search_publication SET revision = 2`);
        expect(await read(health())).toMatchObject(expected);
        await database.db.execute(
          sql`UPDATE search_publication SET published_revision = 2, generation = ${"cd".repeat(32)}`,
        );
        expect(await read(health())).toMatchObject(expected);
      } finally {
        await database.db.execute(
          sql`UPDATE search_publication SET revision = 1, published_revision = 1, generation = ${"ab".repeat(32)}`,
        );
      }
    });
  });

  it.each(["of", "OFF", " postgres"])(
    "reports searches unavailable when search and suggestions fail on LCB_SEARCH_FALLBACK=%j",
    async (fallback) => {
      vi.stubEnv("LCB_SEARCH_FALLBACK", fallback);
      await withStandInDaemon(WORKING, async () => {
        const health = createHealth({
          checks: [postgresCheck(() => database.db), daemonCheck(() => database.db)],
          wait: never,
        });
        expect(await read(health)).toEqual({
          status: 200,
          caching: "no-store",
          body: {
            ok: false,
            searches: "unavailable",
            checks: [
              { name: "postgres", status: "ok" },
              { name: "daemon", status: "failed" },
            ],
          },
          late: false,
        });
        const invalid = "LCB_SEARCH_FALLBACK must be postgres or off";
        const search = new Request("http://127.0.0.1/api/search?q=sol");
        const suggest = new Request("http://127.0.0.1/api/suggest?q=sol");
        await expect(answerSearch(database.db, search)).rejects.toThrow(invalid);
        await expect(answerSuggest(database.db, suggest)).rejects.toThrow(invalid);
      });
    },
  );

  it.each([
    { socket: "", fallback: "", daemon: "unused" },
    { socket: "@lcb-invalid", fallback: "of", daemon: "failed" },
  ])(
    "reports searches unavailable when Postgres is down and the daemon is $daemon",
    async ({ socket, fallback, daemon }) => {
      vi.stubEnv("LCB_SEARCH_SOCKET", socket);
      vi.stubEnv("LCB_SEARCH_FALLBACK", fallback);
      const nowhere = withNowherePool();
      try {
        const health = createHealth({
          checks: [postgresCheck(() => nowhere.db), daemonCheck(() => nowhere.db)],
          wait: never,
        });
        expect(await read(health)).toEqual({
          status: 503,
          caching: "no-store",
          body: {
            ok: false,
            searches: "unavailable",
            checks: [
              { name: "postgres", status: "failed" },
              { name: "daemon", status: daemon },
            ],
          },
          late: false,
        });
      } finally {
        await nowhere.close();
      }
    },
  );

  it("reports a reachable daemon as stale while the publication read is blocked", async () => {
    await withStandInDaemon(WORKING, async () => {
      const pool = heldPool();
      const limit = heldLimit();
      const health = createHealth({
        checks: [postgresOk, daemonCheck(() => pool.db)],
        wait: limit.wait,
      });
      try {
        const answering = read(health);
        await pool.waiting;
        limit.reach();
        expect(await answering).toMatchObject({
          status: 200,
          body: {
            ok: false,
            searches: "postgres",
            checks: [
              { name: "postgres", status: "ok" },
              { name: "daemon", status: "stale" },
            ],
          },
          late: true,
        });
      } finally {
        pool.release();
      }
    });
  });

  it("answers 503 when a Postgres read is still waiting at the 2 s limit", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    const pool = heldPool();
    const limit = heldLimit();
    const health = createHealth({
      checks: [postgresCheck(() => pool.db), daemonCheck()],
      wait: limit.wait,
    });
    const answering = read(health);
    limit.reach();
    expect(await answering).toMatchObject({
      status: 503,
      body: {
        searches: "unavailable",
        checks: [{ name: "postgres", status: "failed" }, { name: "daemon" }],
      },
      late: true,
    });
    pool.release();
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
  ])("answers 503, not 500, when DATABASE_URL is %s", async (_, url) => {
    vi.stubEnv("DATABASE_URL", url);
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    const health = createHealth({
      checks: [postgresCheck(), daemonCheck()],
      wait: never,
    });
    expect(await read(health)).toMatchObject({
      status: 503,
      caching: "no-store",
      body: {
        ok: false,
        searches: "unavailable",
        checks: [{ name: "postgres", status: "failed" }, { name: "daemon" }],
      },
    });
  });

  it("shares one Postgres read and one test search between 50 requests at once", async () => {
    await withStandInDaemon(WORKING, async (_socket, _taken, received) => {
      let reads = 0;
      const counted = () => {
        reads++;
        return database.db;
      };
      const health = createHealth({
        checks: [postgresCheck(counted), daemonCheck(() => database.db)],
        wait: never,
      });
      const answers = await Promise.all(Array.from({ length: 50 }, () => read(health)));
      expect(answers.map((answer) => answer.status)).toEqual(Array(50).fill(200));
      expect(reads).toBe(1);
      expect(received).toEqual(["stats", "meta", "search"]);
    });
  });

  it("answers 200 with the daemon failed and searches on Postgres when the daemon is silent", async () => {
    await withStandInDaemon({}, async (_, taken) => {
      const limit = heldLimit();
      const health = createHealth({
        checks: [postgresOk, daemonCheck()],
        wait: limit.wait,
      });
      const answering = read(health);
      // Reach the limit only once the stand-in holds the request, so the check is
      // waiting on the daemon's reply, not on the connection.
      await taken;
      limit.reach();
      expect(await answering).toEqual({
        status: 200,
        caching: "no-store",
        body: {
          ok: false,
          searches: "postgres",
          checks: [
            { name: "postgres", status: "ok" },
            { name: "daemon", status: "failed" },
          ],
        },
        late: true,
      });
    });
  });

  it("counts a check that throws before it returns as failed, and still answers", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    const throws: HealthCheck = {
      name: "disk",
      unusedWhenPostgresDown: false,
      run: () => {
        throw new Error("LCB_HEALTH_DISKS is malformed");
      },
    };
    const health = createHealth({
      checks: [postgresOk, throws, daemonCheck()],
      wait: never,
    });
    expect(await read(health)).toMatchObject({
      status: 200,
      caching: "no-store",
      body: {
        ok: false,
        checks: [
          { name: "postgres", status: "ok" },
          { name: "disk", status: "failed" },
          { name: "daemon", status: "unused" },
        ],
      },
    });
  });

  it("says the daemon is unused when no socket is set", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    const health = createHealth({
      checks: [postgresOk, daemonCheck()],
      wait: never,
    });
    expect((await read(health)).body).toEqual({
      ok: true,
      searches: "postgres",
      checks: [
        { name: "postgres", status: "ok" },
        { name: "daemon", status: "unused" },
      ],
    });
  });

  it("holds no path, pid or error text in its body", async () => {
    const nowhere = withNowherePool();
    try {
      await withStandInDaemon(WORKING, async (socket) => {
        const health = createHealth({
          checks: [postgresCheck(() => nowhere.db), daemonCheck(() => nowhere.db)],
          wait: never,
        });
        const text = JSON.stringify((await read(health)).body);
        for (const kept of [socket, "nowhere", "nonexistent", "pid", "4242", "error", "ENOENT"]) {
          expect(text).not.toContain(kept);
        }
        expect(text).toBe(
          '{"ok":false,"searches":"unavailable","checks":[{"name":"postgres","status":"failed"},{"name":"daemon","status":"stale"}]}',
        );
      });
    } finally {
      await nowhere.close();
    }
  });

  it("answers through the log wrapper, with one log line and no query string in it", async () => {
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    const response = await GET(new Request("http://127.0.0.1/api/health?who=secret-caller"));
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const lines = written.join("").split("\n").filter(Boolean);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("secret-caller");
    expect(JSON.parse(lines[0]!)).toMatchObject({ route: "/api/health", status: 503 });
  });

  it.each([
    ["fails its own read", () => Promise.reject(new Error("relation does not exist"))],
    [
      "gives entries of its own",
      async () => [
        { name: "stock-age", subject: "test-downtown", status: "failed" as const, ageSeconds: 9 },
        { name: "stock-age", subject: "test-uptown", status: "ok" as const, ageSeconds: 1 },
      ],
    ],
  ])(
    "gives one unused entry for a check that reads Postgres while Postgres is down, when it %s",
    async (_, run) => {
      vi.stubEnv("LCB_SEARCH_SOCKET", "");
      const nowhere = withNowherePool();
      try {
        const stockAge: HealthCheck = { name: "stock-age", unusedWhenPostgresDown: true, run };
        const health = createHealth({
          checks: [postgresCheck(() => nowhere.db), stockAge, daemonCheck()],
          wait: never,
        });
        expect((await read(health)).body).toEqual({
          ok: false,
          searches: "unavailable",
          checks: [
            { name: "postgres", status: "failed" },
            { name: "stock-age", status: "unused" },
            { name: "daemon", status: "unused" },
          ],
        });
      } finally {
        await nowhere.close();
      }
    },
  );
});
