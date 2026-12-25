// How test runs share this machine's Postgres: one at a time, and with no more workers than
// it has connections free. Each run here is the real global setup on a pretend server.
import { AsyncLocalStorage } from "node:async_hooks";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as os from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import fc from "fast-check";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestProject } from "vitest/node";
import type * as LocalPostgresLock from "../local-postgres-lock";
import { workersFor } from "../local-postgres-workers";
import type * as LocalPostgresWorkers from "../local-postgres-workers";
import * as testDatabase from "../test-database";
import type { TestDatabaseChoice } from "../test-database";
import type * as WorkerDatabases from "../worker-databases";
import { loadCopy } from "./collected-tests";
import { runs } from "./runs";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "lcb-runs-")));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

afterEach(() => {
  vi.unstubAllEnvs();
});

const LOCAL: TestDatabaseChoice = {
  kind: "local",
  url: "postgresql:///mine?host=/var/run/postgresql",
};

// A run started its full 8 workers however few connections were free, and ran out of them
// partway (LOC-48, LOC-104).
describe("the workers a run starts", () => {
  // Counts up, as a second way to the same number: two connections a worker, five left free.
  const mostWorkers = (free: number, cap: number) => {
    let workers = 1;
    while (workers < cap && 2 * (workers + 1) + 5 <= free) workers++;
    return workers;
  };

  it("are the most that leave five connections free, at least one and never over the cap", () => {
    for (let free = -50; free <= 200; free++) {
      for (let cap = 1; cap <= 64; cap++) {
        expect(workersFor(free, cap), `${free} free, cap ${cap}`).toBe(mostWorkers(free, cap));
      }
    }
  });

  // At its cap a run printed nothing about the connections (LOC-146).
  it("follow from the sessions others hold, which the run names whether or not it starts fewer", async () => {
    let slots = 0;
    let holders: { database: string; application: string; sessions: number }[] = [];
    let cpus = 1;
    const pretend = () =>
      Object.assign(
        async ([text]: TemplateStringsArray) =>
          text!.includes("max_connections") ? [{ slots }] : holders,
        { end: async () => {} },
      );
    const { workerBudgetFor } = await loadCopy<typeof LocalPostgresWorkers>(
      "../local-postgres-workers.ts",
      { postgres: { default: pretend }, "node:os": { ...os, availableParallelism: () => cpus } },
    );
    const holder = fc.record({
      database: fc.constantFrom("localcardboard", "lcb_verify_demo", "postgres"),
      application: fc.constantFrom("", "next dev", "psql"),
      sessions: fc.integer({ min: 1, max: 30 }),
    });
    const some = { capped: 0, fewer: 0 };
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 32 }),
        fc.array(holder, { maxLength: 4 }),
        fc.integer({ min: 0, max: 30 }),
        async (processors, held, free) => {
          cpus = processors;
          holders = held;
          const sessions = held.reduce((sum, one) => sum + one.sessions, 0);
          slots = sessions + free;
          const cap = Math.min(processors, 8);
          const { limit, capacity } = await workerBudgetFor(LOCAL, { VITEST: "true" });
          expect(limit).toBe(mostWorkers(free, cap));
          expect(capacity?.cap).toBe(cap);
          expect(capacity?.summary).toContain(
            `Other sessions hold ${sessions} of the ${slots} Postgres connections`,
          );
          if (limit < cap)
            for (const one of held) expect(capacity?.summary).toContain(one.database);
          some[limit === cap ? "capped" : "fewer"]++;
        },
      ),
      {
        ...runs(200),
        examples: [
          [4, [], 13],
          [8, [{ database: "localcardboard", application: "", sessions: 4 }], 21],
        ],
      },
    );
    expect(Math.min(some.capped, some.fewer)).toBeGreaterThan(5);
  }, 120_000);
});

// The real global setup on a pretend server. Each database it opens is one event in `events`,
// and `failing` is the number of the call that fails.
async function pretendSetup(events: string[]) {
  const running = new AsyncLocalStorage<string>();
  const note = (event: string) => events.push(`${running.getStore()} ${event}`);
  let calls = 0;
  let failing = -1;
  const step = async (event: string) => {
    const fails = calls++ === failing;
    note(fails ? "fails" : event);
    if (fails) throw new Error("the server refused");
  };
  // One lock for every run that names its path, taken in turn, as flock gives it.
  const held = new Map<string, Promise<void>>();
  const acquireMachineLock = async ({ lockPath }: { lockPath: string }) => {
    const before = held.get(lockPath);
    let free!: () => void;
    held.set(lockPath, new Promise((resolve) => (free = resolve)));
    await before;
    note("locks");
    return {
      held: true,
      release: async () => {
        note("releases");
        free();
      },
    };
  };
  const locks = await loadCopy<typeof LocalPostgresLock>("../local-postgres-lock.ts", {
    "./machine-lock.js": { acquireMachineLock },
  });
  const pretend = (url: string) => {
    const query = async (text: TemplateStringsArray | string) => {
      if (typeof text === "string") return text;
      await step(new URL(url).pathname);
      return [];
    };
    return Object.assign(query, { identifier: (name: string) => name, end: async () => {} });
  };
  const { default: setup } = await loadCopy<typeof WorkerDatabases>("../worker-databases.ts", {
    postgres: { default: pretend },
    "drizzle-orm/postgres-js": { drizzle: () => ({}) },
    "drizzle-orm/postgres-js/migrator": { migrate: () => step("migrates") },
    "./local-postgres-lock.js": {
      ...locks,
      needsLocalPostgresLock: (choice: TestDatabaseChoice) =>
        choice.kind === "local" || (choice.kind === "given" && choice.url.includes("host=")),
    },
  });
  return {
    setup,
    as: <T>(name: string, work: () => Promise<T>) => running.run(name, work),
    failAt(call: number) {
      calls = 0;
      failing = call;
    },
  };
}

const project = (
  testDatabaseChoice: TestDatabaseChoice,
  maxWorkers: number,
  allowedLocalWorkers: number,
  localWorkerCapacity?: { cap: number; summary: string },
) =>
  ({
    getProvidedContext: () => ({
      testDatabase: testDatabaseChoice,
      allowedLocalWorkers,
      localWorkerCapacity,
    }),
    config: { maxWorkers, root: folder },
  }) as unknown as TestProject;

const CHOICES: TestDatabaseChoice[] = [
  LOCAL,
  { kind: "given", url: "postgresql:///mine?host=/var/run/postgresql" },
  { kind: "given", url: "postgresql://localhost/mine" },
  { kind: "pglite" },
];

describe("a run's setup", () => {
  let events: string[];
  let pretended: Awaited<ReturnType<typeof pretendSetup>>;

  beforeAll(async () => {
    events = [];
    pretended = await pretendSetup(events);
  });

  beforeEach(() => pretended.failAt(-1));

  // --maxWorkers=8 replaced the number there were connections for, and the run failed
  // partway (#781). The line it printed named another number than Vitest used (#867).
  it("refuses more workers than there are connections for before it waits or connects, and otherwise names the number it starts", async () => {
    const said: string[] = [];
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation((text) => {
      said.push(String(text));
      return true;
    });
    try {
      const count = fc.integer({ min: 1, max: 64 });
      const cap = 64;
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom(...CHOICES),
          fc.oneof(
            fc.tuple(count, count),
            fc
              .tuple(count, fc.constantFrom(-1, 0, 1))
              .map(([n, by]) => [Math.max(1, n + by), n] as const),
          ),
          async (choice, [requested, allowed]) => {
            events.length = said.length = 0;
            const local =
              choice.kind === "local" || (choice.kind === "given" && choice.url.includes("host="));
            const ready = pretended.setup(
              project(choice, requested, allowed, { cap, summary: "Others hold 3" }),
            );
            if (local && requested > allowed) {
              // A run that starts after all gives the lock back, or the next would wait for it.
              const error = await ready.then(async (end) => {
                await end?.();
                return "it started";
              }, String);
              expect(error).toMatch(
                new RegExp(`--maxWorkers=${requested} .*\\(${allowed} workers`),
              );
              expect(events).toEqual([]);
              expect(said).toEqual([]);
              return;
            }
            await (
              await ready
            )?.();
            const line = `This run can start up to ${requested} of ${cap} workers. Others hold 3\n`;
            // The setup may add that git lists no checkouts in the made-up folder.
            expect(said.filter((text) => /\d+ of \d+ workers/.test(text))).toEqual(
              local ? [line] : [],
            );
          },
        ),
        runs(200),
      );
    } finally {
      stderr.mockRestore();
    }
  }, 120_000);

  // Two runs at once used up the server's connections, and either failed at random (#667).
  it("has the server to itself from its first connection to its last, in every order runs start and wherever one fails", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.constantFrom(CHOICES[0]!, CHOICES[1]!), { minLength: 1, maxLength: 4 }),
          fc.integer({ min: -1, max: 60 }),
          async (choices, failing) => {
            events.length = 0;
            pretended.failAt(failing);
            await Promise.all(
              choices.map((choice, i) =>
                pretended.as(`run${i}`, async () => {
                  const teardown = await pretended
                    .setup(project(choice, 1, 1))
                    .catch(() => undefined);
                  await teardown?.().catch(() => undefined);
                }),
              ),
            );
            // Each run's events come together, starting with the lock and ending with its release.
            const turns = new Map<string, string[]>();
            for (const event of events) {
              const name = event.split(" ")[0]!;
              turns.set(name, [...(turns.get(name) ?? []), event]);
            }
            expect([...turns.values()].flat()).toEqual(events);
            expect(turns.size).toBe(choices.length);
            for (const [name, turn] of turns) {
              expect(turn.at(0)).toBe(`${name} locks`);
              expect(turn.at(-1)).toBe(`${name} releases`);
              expect(turn.filter((event) => / (locks|releases)$/.test(event))).toHaveLength(2);
            }
          },
        ),
        runs(50),
      );
    } finally {
      stderr.mockRestore();
    }
  }, 120_000);

  // A run on PGlite takes about 8 GB, and nothing stopped several at once.
  it("on PGlite waits for another on PGlite, but not for one on Postgres", async () => {
    // A setup of its own, so a failure here leaves no lock held for the other tests.
    const events: string[] = [];
    const pretended = await pretendSetup(events);
    const start = (name: string, choice: TestDatabaseChoice) =>
      pretended.as(name, () => pretended.setup(project(choice, 1, 1)));
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      const endPostgres = await start("postgres", LOCAL);
      const endFirst = await start("first", { kind: "pglite" });
      const second = start("second", { kind: "pglite" });
      await delay(20);
      expect(events.filter((event) => event.endsWith(" locks"))).toEqual([
        "postgres locks",
        "first locks",
      ]);
      await pretended.as("first", async () => endFirst?.());
      const endSecond = await second;
      expect(events.slice(-2)).toEqual(["first releases", "second locks"]);
      await pretended.as("second", async () => endSecond?.());
      await pretended.as("postgres", async () => endPostgres?.());
    } finally {
      stderr.mockRestore();
    }
  });

  it("knows this machine's Postgres however the socket folder is written", async () => {
    const socketFolder = join(folder, "run/postgresql");
    const linked = join(folder, "var");
    mkdirSync(socketFolder, { recursive: true });
    symlinkSync(join(folder, "run"), linked);
    const { needsLocalPostgresLock } = await loadCopy<typeof LocalPostgresLock>(
      "../local-postgres-lock.ts",
      {
        "./test-database.js": {
          ...testDatabase,
          LOCAL_SOCKET_DIRECTORY: join(linked, "postgresql"),
        },
      },
    );
    const local = fc
      .tuple(
        fc.constantFrom(socketFolder, join(linked, "postgresql")),
        fc.constantFrom("", "/", "///"),
      )
      .map((parts) => ({ host: parts.join(""), here: true }));
    const remote = fc
      .constantFrom("localhost", "db.example", folder, `${socketFolder}-other`)
      .map((host) => ({ host, here: false }));
    const hosts = fc.array(fc.oneof(local, remote), { maxLength: 3 });
    const written = (list: { host: string }[]) =>
      list.map(({ host }) => encodeURIComponent(host)).join(",");
    const some = { here: 0, elsewhere: 0 };
    fc.assert(
      fc.property(hosts, hosts, hosts, (inUrl, inQuery, inEnv) => {
        const query = inQuery.length > 0 ? `?host=${written(inQuery)}` : "";
        const url = `postgresql://${written(inUrl)}/mine${query}`;
        const PGHOST = inEnv.map(({ host }) => host).join(",");
        // Whichever of the three postgres.js uses.
        const used = [inQuery, inUrl, inEnv].find((list) => list.length > 0) ?? [];
        vi.stubEnv("PGHOST", PGHOST);
        if (used.length > 0) {
          expect(postgres(url).options.host).toEqual(used.map(({ host }) => host));
        }
        const here = used.some((one) => one.here);
        expect(needsLocalPostgresLock({ kind: "given", url }, { PGHOST }), url).toBe(here);
        some[here ? "here" : "elsewhere"]++;
      }),
      runs(150),
    );
    expect(Math.min(some.here, some.elsewhere)).toBeGreaterThan(5);
  }, 120_000);
});

const hasFlock = spawnSync("flock", ["--version"]).status === 0;

describe.runIf(hasFlock)("the machine lock", () => {
  const lockModule = pathToFileURL(join(import.meta.dirname, "../machine-lock.ts")).href;
  // Takes the lock, and notes in a file when it has it and when it no longer needs it.
  const OWNER = `
    import { appendFileSync } from "node:fs";
    import { setTimeout as delay } from "node:timers/promises";
    import { acquireMachineLock } from ${JSON.stringify(lockModule)};
    const [lockPath, log, name, holdMs, cleanMs, ending] = process.argv.slice(1);
    const note = (what) => appendFileSync(log, name + " " + what + "\\n");
    let stopping = false;
    const lock = await acquireMachineLock({ lockPath, onWait() {} });
    const end = async () => {
      if (stopping) return;
      stopping = true;
      await delay(Number(cleanMs));
      note("done");
      if (ending === "release") await lock.release();
      process.exit(0);
    };
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"]) process.on(signal, end);
    note("has it");
    await delay(Number(holdMs));
    await end();
  `;
  const owners: ChildProcess[] = [];
  let tries = 0;

  afterAll(() => {
    for (const { pid, exitCode, signalCode } of owners) {
      if (exitCode === null && signalCode === null) process.kill(-pid!, "SIGKILL");
    }
  });

  const owner = fc.record({
    holdMs: fc.integer({ min: 0, max: 30 }),
    cleanMs: fc.integer({ min: 0, max: 60 }),
    ending: fc.constantFrom("release", "exit"),
    signals: fc.array(fc.constantFrom("SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"), { maxLength: 2 }),
    killed: fc.boolean(),
  });

  // Ctrl+C goes to the run's whole process group. It ended flock at once, so another run
  // started while the first was still dropping its databases (LOC-176).
  it("has one owner at a time, until the owner is done or dead, whatever signals reach its group", async () => {
    const check = async (list: (typeof owner extends fc.Arbitrary<infer O> ? O : never)[]) => {
      const lockPath = join(folder, `${++tries}.lock`);
      const log = join(folder, `${tries}.log`);
      writeFileSync(log, "");
      const notes = () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
      await Promise.all(
        list.map(async ({ holdMs, cleanMs, ending, signals, killed }, i) => {
          const args = [lockPath, log, `owner${i}`, String(holdMs), String(cleanMs), ending];
          const child = spawn(process.execPath, ["--input-type=module", "-e", OWNER, ...args], {
            detached: true,
            stdio: ["ignore", "ignore", "inherit"],
            env: { ...process.env, NODE_OPTIONS: "" },
          });
          owners.push(child);
          const ended = new Promise((resolve) => child.once("exit", resolve));
          while (child.exitCode === null && !notes().includes(`owner${i} has it`)) await delay(2);
          for (const signal of signals) {
            if (child.exitCode === null) process.kill(-child.pid!, signal as NodeJS.Signals);
          }
          // Its own process alone. Noted first, as the next owner has the lock at once.
          if (killed && child.exitCode === null) {
            writeFileSync(log, `owner${i} done\n`, { flag: "a" });
            child.kill("SIGKILL");
          }
          await ended;
        }),
      );
      // Everyone had it, and nobody while another did.
      const seen = notes().filter((note, i, all) => all.indexOf(note) === i);
      const order = seen
        .filter((note) => note.endsWith("has it"))
        .map((note) => note.split(" ")[0]);
      expect(order.toSorted()).toEqual(list.map((_, i) => `owner${i}`));
      expect(seen).toEqual(order.flatMap((name) => [`${name} has it`, `${name} done`]));
    };
    await fc.assert(fc.asyncProperty(fc.array(owner, { minLength: 2, maxLength: 4 }), check), {
      ...runs(2),
      examples: [
        [
          [
            { holdMs: 30, cleanMs: 60, ending: "release", signals: ["SIGINT"], killed: false },
            { holdMs: 0, cleanMs: 0, ending: "exit", signals: [], killed: false },
          ],
        ],
      ],
    });
  }, 120_000);
});
