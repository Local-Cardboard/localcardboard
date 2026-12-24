import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { sql } from "drizzle-orm";
import fc from "fast-check";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDatabaseUrl } from "@/lib/env";
import { API_ROOT } from "@/tools/api-paths";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { loadPrintings } from "../search-fixtures";
import { runs } from "./runs";

// `npm run dev:assets` itself: the process, its signals and its connections to Postgres.

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "lcb-dev-assets-server-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

async function startServer(env: Record<string, string> = {}) {
  const port = await freePort();
  const child = spawn(
    process.execPath,
    // Without tsx's own process between, so a signal and a kill reach the server itself.
    ["--import", "tsx", "src/tools/dev-assets-server.ts", "--port", String(port)],
    {
      cwd: API_ROOT,
      env: {
        ...process.env,
        LCB_SEARCH_SOCKET: "",
        LCB_IMAGE_CACHE_DIR: folder,
        LCB_RULINGS_CACHE_DIR: folder,
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const ended = new Promise<number | null>((resolve) => child.once("exit", resolve));
  let said = "";
  child.stderr.on("data", (chunk) => (said += String(chunk)));
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (chunk) => {
      said += String(chunk);
      if (said.includes("listening on")) resolve();
    });
    void ended.then((code) => reject(new Error(`the server ended with ${code}: ${said}`)));
  });
  return { child, port, ended, stop: () => child.kill("SIGKILL") };
}

const isOpen = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => (socket.destroy(), resolve(true)));
    socket.once("error", () => resolve(false));
  });

// A connection whose request never ends, so the server can't close it as idle.
async function stalledConnection(port: number): Promise<Socket> {
  const socket = connect(port, "127.0.0.1");
  socket.on("error", () => {});
  await new Promise((resolve) => socket.once("connect", resolve));
  socket.write("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n");
  return socket;
}

describe("stopping the dev asset server", () => {
  const signal = fc.constantFrom<NodeJS.Signals>("SIGINT", "SIGTERM");
  const stop = (repeated: fc.Arbitrary<NodeJS.Signals | null>) =>
    fc.record({
      stalled: fc.integer({ min: 1, max: 5 }),
      first: signal,
      repeated,
      second: signal,
      gap: fc.integer({ min: 560, max: 800 }),
    });
  // Always one press that arrives twice and one that doesn't.
  const stops = fc.tuple(stop(signal), stop(fc.constant(null)), stop(fc.option(signal)));

  // #954: a second Ctrl-C was ignored, so one stalled connection kept it running.
  it("takes a second signal half a second after the first, however many connections stall, and none sent with the first (#954)", async () => {
    await fc.assert(
      fc.asyncProperty(stops, async (several) => {
        const ends = await Promise.all(
          several.map(async ({ stalled, first, repeated, second, gap }) => {
            const server = await startServer({ DATABASE_URL: "postgresql://127.0.0.1:1/nobody" });
            const sockets: Socket[] = [];
            try {
              for (let n = 0; n < stalled; n += 1)
                sockets.push(await stalledConnection(server.port));
              // Answered only once the server has read the stalled requests before it.
              await fetch(`http://127.0.0.1:${server.port}/nothing`);
              let running = true;
              void server.ended.then(() => (running = false));

              const signalled = performance.now();
              server.child.kill(first);
              await vi.waitFor(async () => expect(await isOpen(server.port)).toBe(false), {
                timeout: 5_000,
                interval: 5,
              });
              // npm passes a terminal's Ctrl-C on, so one press can arrive twice.
              if (repeated) server.child.kill(repeated);
              const together = performance.now() - signalled < 400;
              await delay(gap);
              // On a computer too busy to send both at once, the repeat can count as the second.
              const waited = running || (repeated !== null && !together);
              server.child.kill(second);
              const code = await Promise.race([
                server.ended,
                delay(5_000).then(() => "still running"),
              ]);
              return { waited, code };
            } finally {
              for (const socket of sockets) socket.destroy();
              server.stop();
            }
          }),
        );
        expect(ends).toEqual(several.map(() => ({ waited: true, code: 0 })));
      }),
      { ...runs(1), endOnFailure: true },
    );
  }, 60_000);
});

describe.runIf(hasRealPostgres)("a dev asset server whose searches wait", () => {
  const NAMES = ["Lightning Bolt", "Shock", "Giant Growth"];
  let database: TestDatabase;
  let server: Awaited<ReturnType<typeof startServer>>;

  beforeAll(async () => {
    database = await openTestDatabase();
    await resetScryfall(database);
    await loadPrintings(
      database,
      NAMES.map((name, n) =>
        syntheticPrinting(n, {
          name,
          oracle_id: syntheticId(100 + n),
          collector_number: String(n),
        }),
      ),
    );
    server = await startServer({ DATABASE_URL: getDatabaseUrl() });
  });
  afterAll(async () => {
    server?.stop();
    await server?.ended;
    await database.close();
  });

  const card = fc.nat(NAMES.length - 1);
  // Not a name of one or two letters: Postgres has no index for one, so it goes with the
  // searches.
  const lookup = fc.oneof(
    card.map((n) => ({ path: `/printings?id=${syntheticId(n)}`, status: 200 })),
    card.map((n) => ({ path: `/printings?set=m11&number=${n}`, status: 200 })),
    fc.tuple(card, fc.integer({ min: 3, max: 14 })).map(([n, length]) => ({
      path: `/printings?name=${encodeURIComponent(NAMES[n]!.slice(0, length).trim())}`,
      status: 200,
    })),
    // An image the browser holds already, so nothing is downloaded.
    card.map((n) => ({ path: `/images/${syntheticId(n)}/grid.webp`, status: 304 })),
    fc.constant({ path: "/health", status: 200 }),
  );

  // #964: two slow searches held the only connection, so every image and /health waited.
  it("still answers by ID, set and number, name and health, and images, before any of them ends (#964)", async () => {
    let search = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 10 }),
        fc.array(lookup, { minLength: 1, maxLength: 6 }),
        async (blocked, lookups) => {
          const locker = postgres(getDatabaseUrl(), { max: 1, onnotice: () => {} });
          const get = (path: string) =>
            fetch(`http://127.0.0.1:${server.port}${path}`, {
              headers: { "If-None-Match": "*" },
              signal: AbortSignal.timeout(10_000),
            });
          let searches: Promise<Response>[] = [];
          let ended = 0;
          try {
            await locker.begin(async (tx) => {
              await tx`LOCK TABLE stock_line IN ACCESS EXCLUSIVE MODE`;
              searches = Array.from({ length: blocked }, () =>
                get(`/printings?q=mv=${(search += 1)}`),
              );
              for (const each of searches)
                void each.then(
                  () => (ended += 1),
                  () => {},
                );
              await vi.waitFor(async () => {
                const [found] = await database.rows<{ n: number }>(
                  sql`SELECT count(*)::int AS n FROM pg_stat_activity
                    WHERE datname = current_database() AND wait_event_type = 'Lock'`,
                );
                expect(found!.n).toBe(Math.min(blocked, 2));
              }, 5_000);
              const answers = await Promise.all(
                lookups.map(({ path }) => get(path).then(({ status }) => status, String)),
              );
              expect(answers).toEqual(lookups.map(({ status }) => status));
              expect(ended).toBe(0);
            });
          } finally {
            await locker.end();
            await Promise.allSettled(searches);
          }
          expect((await Promise.all(searches)).map(({ status }) => status)).toEqual(
            Array(blocked).fill(200),
          );
        },
      ),
      {
        ...runs(5),
        examples: [
          [
            2,
            [
              { path: "/health", status: 200 },
              { path: "/printings?name=Shock", status: 200 },
            ],
          ],
        ],
      },
    );
  }, 60_000);
});
