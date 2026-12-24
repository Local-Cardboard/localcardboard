// Tests that must give one result on any machine and in any order. Each law runs the real
// tests of a file, on a slow machine it makes up or in an order it picks.
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { DaemonConnection, MESSAGES } from "@/db/search/daemon-connection";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { API_ROOT } from "@/tools/api-paths";
import { hasRealPostgres, type TestDatabase } from "../db";
import * as fixture from "../search-daemon-fixture";
import * as searchFixtures from "../search-fixtures";
import { collectTests } from "./collected-tests";
import { runs } from "./runs";

type Collected = Awaited<ReturnType<typeof collectTests>>;

// Runs `work` as on a machine this many times slower: the clock and every timer go that much
// faster than the work does. A test that holds the clock itself still holds it.
async function slower<T>(times: number, work: () => Promise<T>): Promise<T> {
  const { now } = performance;
  const { setTimeout } = globalThis;
  const began = now.call(performance);
  performance.now = () => began + (now.call(performance) - began) * times;
  globalThis.setTimeout = ((body: () => void, ms = 0, ...rest: []) =>
    setTimeout(body, ms / times, ...rest)) as typeof globalThis.setTimeout;
  try {
    return await work();
  } finally {
    performance.now = now;
    globalThis.setTimeout = setTimeout;
  }
}

describe.runIf(hasRealPostgres)("on a slow machine", () => {
  let suggestions: Collected;
  let pools: Collected;
  beforeAll(async () => {
    suggestions = await collectTests("../suggest-endpoint.test.ts");
    pools = await collectTests("../pools.test.ts");
  });
  afterAll(async () => {
    await suggestions?.close();
    await pools?.close();
  });

  // They used the endpoint's real 200 ms, which a busy machine used up first (#1166).
  it("the suggestion endpoint's tests pass as they do on a fast one, all but the time limit's own", async () => {
    const tests = suggestions.tests.filter(
      ({ name, skipped }) => !skipped && !name.includes("time limit"),
    );
    expect(tests.length).toBeGreaterThan(10);
    await fc.assert(
      fc.asyncProperty(
        fc.shuffledSubarray(tests, { minLength: 6, maxLength: 8 }),
        fc.integer({ min: 50, max: 100 }),
        (some, times) =>
          slower(times, async () => {
            for (const test of some) await test.run();
          }),
      ),
      runs(2),
    );
  }, 120_000);

  // Slow deck reads were 1.2 s sleeps under a 1.5 s limit, so losing 300 ms failed the test
  // (#1167). A queued card request had 200 real ms for its place to open (#1166).
  it("the tests of a full connection pool pass as they do on a fast one", async () => {
    // Not "lets a deck burst through after a short pause", which fails on one: it still has
    // 200 real ms.
    const gate = pools.named("answers searches while slow deck reads fill the deck pool's gate");
    const burst = pools.named(
      "lets a card burst through after a short pause and frees abandoned places",
    );
    await fc.assert(
      fc.asyncProperty(
        // The first also wants a player forwarded within a second, so it stands less.
        fc.integer({ min: 2, max: 4 }),
        fc.integer({ min: 10, max: 20 }),
        async (somewhat, far) => {
          await slower(somewhat, () => gate.run());
          await slower(far, () => burst.run());
        },
      ),
      runs(2),
    );
  }, 120_000);
});

// A database whose one row is the publication the tests write, with each step in `step`.
function pretendDatabase(step: () => Promise<void>) {
  const { generation } = fixture.TABLES_REPLY;
  const published = { revision: 7, fullRevision: 7, publishedRevision: 7, generation };
  const answer = async (rows: unknown[]) => {
    await step();
    return rows;
  };
  const tx = {
    execute: () => answer([]),
    select: () => ({ from: () => answer([published]) }),
  };
  const db = { ...tx, transaction: (work: (one: typeof tx) => Promise<unknown>) => work(tx) };
  return {
    backend: "postgres",
    db,
    rows: () => answer([]),
    close: async () => {},
  } as unknown as TestDatabase;
}

describe("the search daemon's hang test", () => {
  // Its 100 ms went on loading the daemon's tables when they weren't cached, so it saw a
  // search out of time instead of a daemon that didn't answer (#903).
  it("passes however long the daemon takes to send its tables", async () => {
    let loadMs = 0;
    const database = pretendDatabase(async () => {});
    const { named, close } = await collectTests("../search-daemon.test.ts", {
      "./search-daemon-fixture": {
        ...fixture,
        openDaemonDatabase: async () => database,
        closeDaemonDatabase: async () => {},
        async withSilentDaemon(
          tables: object | undefined,
          work: (received: string[]) => Promise<void>,
        ) {
          vi.stubEnv("LCB_SEARCH_SOCKET", "/pretend.sock");
          const opened = pretendConnection(() => loadMs, tables);
          try {
            await work([]);
          } finally {
            opened.mockRestore();
            closeSearchDaemons();
          }
        },
      },
    });
    const test = named("doesn't fall back when LCB_SEARCH_FALLBACK is off");
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    try {
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 0, max: 4_900 }), async (ms) => {
          loadMs = ms;
          await passTime(test.run());
        }),
        { ...runs(20), examples: [[0], [150]] },
      );
    } finally {
      vi.useRealTimers();
      await close();
    }
  }, 120_000);

  // The real connection, on a socket that sends the tables `loadMs` after they are asked for,
  // and nothing else.
  function pretendConnection(loadMs: () => number, tables: object | undefined) {
    type Inside = { socket: unknown; take(socket: unknown, chunk: Buffer): void };
    return vi
      .spyOn(DaemonConnection.prototype as unknown as { open(): Promise<unknown> }, "open")
      .mockImplementation(async function (this: unknown) {
        const connection = this as Inside;
        const socket = Object.assign(new EventEmitter(), {
          ref() {},
          unref() {},
          destroy() {},
          write(frame: Buffer) {
            const { id, op } = JSON.parse(frame.toString("utf8", 4)) as { id: number; op: string };
            if (op !== "meta" || !tables) return;
            const reply = Buffer.from(
              JSON.stringify({ id, ok: true, messages: MESSAGES, ...tables }),
            );
            const head = Buffer.alloc(4);
            head.writeUInt32LE(reply.length, 0);
            setTimeout(() => connection.take(socket, Buffer.concat([head, reply])), loadMs());
          },
        });
        connection.socket = socket;
        return socket;
      });
  }

  // Moves the fake clock on until `work` ends. Nothing here waits for a real one.
  async function passTime(work: Promise<void>) {
    let ended = false;
    const end = () => void (ended = true);
    work.then(end, end);
    while (!ended) {
      await vi.advanceTimersByTimeAsync(10);
      await new Promise((resolve) => setImmediate(resolve));
    }
    return work;
  }
});

describe.runIf(hasRealPostgres)("the search daemon's tests", () => {
  let collected: Collected;
  beforeAll(async () => {
    collected = await collectTests("../search-daemon.test.ts");
  });
  afterAll(() => collected?.close());

  // The warning comes once a minute, so a test that expects one failed after a test that had
  // used it up (LCB-462).
  it("each find the once-a-minute warning unused, in every order", async () => {
    const tests = [
      collected.named("answers from Postgres by default, warning once a minute"),
      collected.named("answers from Postgres and says once a minute why the second reader failed"),
      collected.named("gives Postgres the rest and says so once a minute"),
      collected.named("fails with the daemon's error when LCB_SEARCH_FALLBACK is off"),
      collected.named("leaves a search in a caller's transaction to Postgres"),
    ];
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(...tests), { minLength: 2, maxLength: 3 }),
        async (order) => {
          for (const test of order) await test.run();
        },
      ),
      { ...runs(2), examples: [[[tests[0]!, tests[1]!]]] },
    );
  }, 120_000);
});

describe("a search daemon test that runs out of time", () => {
  // Vitest can't stop it, so what was left of it changed the cards under later tests
  // (LCB-455).
  it("holds back the next test until it has ended, if it changes what they share", async () => {
    const held: (() => void)[] = [];
    let holding = false;
    const step = async () => {
      if (!holding) return;
      await new Promise<void>((resolve) => held.push(resolve));
      throw new Error("the held step failed");
    };
    const folder = mkdtempSync(join(tmpdir(), "lcb-held-"));
    const running = {
      ...{ binary: "/nonexistent/lcb-search", socket: "/pretend.sock", folder },
      ...{
        snapshot: join(folder, "a.bin"),
        checkedGeneration: () => fixture.TABLES_REPLY.generation,
      },
      ask: async () => (await step(), {}),
      stop: async () => {},
    };
    const database = pretendDatabase(step);
    // The connection some tests open for themselves. The file also makes one that can't connect.
    const session = {
      unsafe: async () => (await step(), [{ ms: "0" }]),
      begin: async (work: (tx: object) => Promise<unknown>) => (await step(), work(session)),
      end: async () => {},
    };
    const { tests, close } = await collectTests("../search-daemon.test.ts", {
      postgres: {
        // PGlite sets no DATABASE_URL.
        default: (url: string | undefined, options: object) =>
          url?.includes("unreachable") ? postgres(url, options) : session,
      },
      "./search-daemon-fixture": {
        ...fixture,
        daemonTestGate: () => ({ skip: false, requireBinary: () => running.binary }),
        openDaemonDatabase: async () => database,
        closeDaemonDatabase: async () => {},
        startSearchDaemon: async () => running,
        importDaemonCards: step,
        verified: step,
        waitingOnStockLine: async () => {},
      },
      "./search-fixtures": { ...searchFixtures, loadStock: step, loadPrices: step },
      "@/tools/searchd-snapshot": { runSnapshot: () => 0 },
    });
    // What the tests share: the cards and stock, the daemon's snapshot, and its publication.
    // Vite writes a call to an import as (0, module.loadStock)(...).
    const write =
      /\b(?:loadStock|loadPrices|listFinishes|importDaemonCards|rebuild|runSnapshot|updateStock|verified)\)?\(|\b(?:UPDATE|INSERT|DELETE) /g;
    // Held at its first step, a test has yet to make each change that comes in a later one.
    const changing = tests.filter(({ name, source }) => {
      const last = [...source.matchAll(write)].at(-1)?.index ?? 0;
      const earlier = source.slice(0, source.lastIndexOf(";", last) + 1);
      return name.startsWith("with a daemon serving a snapshot") && earlier.includes("await ");
    });
    expect(changing.length).toBeGreaterThan(12);
    try {
      for (const test of changing) {
        await test.before();
        holding = true;
        let ended = false;
        let next = false;
        const end = () => void (ended = true);
        const body = test.body().then(end, end);
        const after = test.after().then(() => void (next = true));
        for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
        expect({ ended, next }, test.name).toEqual({ ended: false, next: false });
        holding = false;
        for (const release of held.splice(0)) release();
        await after;
        expect(ended, test.name).toBe(true);
        await body;
      }
    } finally {
      holding = false;
      for (const release of held.splice(0)) release();
      await close();
      rmSync(folder, { recursive: true, force: true });
    }
  }, 60_000);
});

describe.runIf(hasRealPostgres)("a test file that mocks a module test/db.ts imports", () => {
  const given = inject("testDatabase");
  let folder: string;
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "lcb-mocks-"));
  });
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  const helper = JSON.stringify(join(API_ROOT, "test/db.ts"));
  const FILES = {
    "mocks the client": `
      import { expect, it, vi } from "vitest";
      import * as client from "@/db/client";
      vi.mock("@/db/client", () => ({ connectForImport: vi.fn(), getDb: vi.fn(), closeDbs: vi.fn() }));
      it("has its mock", () => expect(vi.isMockFunction(client.connectForImport)).toBe(true));`,
    "mocks the staging tables": `
      import { expect, it, vi } from "vitest";
      import * as staging from "@/db/staging";
      vi.mock("@/db/staging", () => ({ insertRows: vi.fn() }));
      it("has its mock", () => expect(vi.isMockFunction(staging.insertRows)).toBe(true));`,
    "uses the database": `
      import { expect, it } from "vitest";
      import { openTestDatabase } from ${helper};
      it("has the real helper", async () => {
        const database = await openTestDatabase();
        try {
          expect(database.db.withSession).toBeTypeOf("function");
        } finally {
          await database.close();
        }
      });`,
    "touches neither": `
      import { expect, it } from "vitest";
      it("passes", () => expect(1).toBe(1));`,
  };
  type Kind = keyof typeof FILES;

  // It could be the first in its worker to load test/db.ts, and every later file then got a
  // helper built on the mock (LCB-299).
  it("leaves later files the real helper, in every order", () => {
    symlinkSync(join(API_ROOT, "../../node_modules"), join(folder, "node_modules"));
    // One worker of its own for each order, on the database this worker has already.
    writeFileSync(
      join(folder, "worker.ts"),
      `process.env.VITEST_POOL_ID = ${JSON.stringify(process.env.VITEST_POOL_ID)};`,
    );
    const config = (orders: number) => `
      import { defineConfig } from "vitest/config";
      import { BaseSequencer } from "vitest/node";
      class ByName extends BaseSequencer {
        sort = async (files) => files.toSorted((a, b) => a.moduleId.localeCompare(b.moduleId));
      }
      const test = {
        isolate: false,
        pool: "forks",
        setupFiles: ["./worker.ts", ${JSON.stringify(join(API_ROOT, "test/worker-database-setup.ts"))}],
        provide: { testDatabase: ${JSON.stringify(given)} },
      };
      export default defineConfig({
        resolve: { alias: { "@": ${JSON.stringify(join(API_ROOT, "src"))} } },
        // Its caches would otherwise be this repository's, through the linked node_modules.
        cacheDir: "./cache/vite",
        test: {
          fsModuleCachePath: "./cache/modules",
          sequence: { sequencer: ByName },
          projects: Array.from({ length: ${orders} }, (_, i) => ({
            extends: true,
            test: { ...test, name: "order" + i, include: ["order" + i + "/*.test.ts"], maxWorkers: 1, sequence: { groupOrder: i } },
          })),
        },
      });`;
    const kinds = Object.keys(FILES) as Kind[];
    const order = fc
      .shuffledSubarray(kinds, { minLength: 2 })
      .filter((files) => files.includes("uses the database"));
    fc.assert(
      fc.property(order, (some) => {
        const orders: Kind[][] = [["mocks the client", "uses the database"], some];
        for (const [i, files] of orders.entries()) {
          rmSync(join(folder, `order${i}`), { recursive: true, force: true });
          mkdirSync(join(folder, `order${i}`));
          for (const [n, kind] of files.entries()) {
            writeFileSync(join(folder, `order${i}/${n}.test.ts`), FILES[kind]);
          }
        }
        writeFileSync(join(folder, "vitest.config.mts"), config(orders.length));
        const run = spawnSync(
          process.execPath,
          [join(API_ROOT, "../../node_modules/vitest/vitest.mjs"), "run", "--root", folder],
          // CI colours the output, which would put codes between the words matched below.
          {
            cwd: API_ROOT,
            encoding: "utf8",
            env: { ...process.env, NO_COLOR: "1" },
            timeout: 50_000,
          },
        );
        expect(run.status, run.stdout + run.stderr).toBe(0);
        const files = orders.flat().length;
        expect(run.stdout).toMatch(new RegExp(`Tests .*\\b${files} passed`));
      }),
      { ...runs(1), endOnFailure: true },
    );
  }, 120_000);
});
