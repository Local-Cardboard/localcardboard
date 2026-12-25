import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import fc from "fast-check";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { snapshotPlan } from "@/db/search/closed-sql";
import { loadShops } from "@/db/shops";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { closeDaemonDatabase, daemonTestGate, type Session } from "../search-daemon-fixture";
import { importSnapshot, suggestCardLines, suggestSetLines, testShops } from "../search-fixtures";
import { runs } from "./runs";

const daemonAvailability = daemonTestGate("test/properties/snapshot-times.test.ts");

const FINISHES = ["nonfoil", "foil", "etched"];
const LANGUAGES = ["en", "es", "fr", "de", "it", "pt", "ja", "ko", "ru", "zhs", "zht", "he"];

type Command = "build" | "update-stock";

interface Read {
  command: Command;
  jobs: number;
  // Listings committed before the read, while it waits for a lock, and once it goes on.
  before: number;
  during: number;
  after: number;
  locked: string;
  heldMs: number;
}

const TABLES_READ: Record<Command, string[]> = {
  "update-stock": ["stock_line", "shop"],
  build: ["stock_line", "shop", "card_printing", "card_set"],
};

// A listing arrives after the read began and before the file is written.
const arrival = (command: Command): Read => ({
  command,
  jobs: 1,
  before: 1,
  during: 1,
  after: 0,
  locked: "stock_line",
  heldMs: 5,
});

const reads = (command: Command) =>
  fc.record<Read>({
    command: fc.constant(command),
    jobs: fc.integer({ min: 1, max: 3 }),
    before: fc.nat(2),
    during: fc.integer({ min: 1, max: 2 }),
    after: fc.nat(2),
    locked: fc.constantFrom(...TABLES_READ[command]),
    heldMs: fc.nat(10),
  });

let database: TestDatabase;
let writer: postgres.Sql;
let folder: string;
let shopId: number;
let printing: string;

async function clock(session: Session): Promise<number> {
  const [row] = await session.unsafe<{ ms: string }[]>(
    "SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::int8 AS ms",
  );
  return Number(row!.ms);
}

// Waits, from the session that holds the lock, until the read waits for it.
async function waitingForLock(
  session: Session,
  table: string,
  reading: Promise<unknown>,
): Promise<void> {
  let ended = false;
  void reading.then(
    () => (ended = true),
    () => (ended = true),
  );
  for (;;) {
    const [lock] = await session.unsafe<{ waiting: boolean }[]>(
      `SELECT EXISTS (
        SELECT FROM pg_locks
        WHERE locktype = 'relation' AND NOT granted
          AND relation = $1::regclass
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
      ) AS waiting`,
      [table],
    );
    if (lock!.waiting) return;
    if (ended) throw new Error(`the read ended before it waited: ${await reading}`);
    await delay(2);
  }
}

// What a snapshot file says about itself, read from its directory and its meta section.
function readFile(path: string) {
  const bytes = readFileSync(path);
  const directory = JSON.parse(bytes.toString("utf8", 16, 16 + bytes.readUInt32LE(8))) as {
    generation: string;
    counts: { lines: number };
    sections: Record<string, { offset: number; len: number }>;
  };
  const { offset, len } = directory.sections.meta_json!;
  const meta = JSON.parse(bytes.toString("utf8", offset, offset + len)) as {
    builtAtMs: number;
    stockAtMs: number;
  };
  return { ...meta, generation: directory.generation, lines: directory.counts.lines };
}

function run(command: Command, jobs: number): Promise<number | null> {
  const [plan, snapshot] = [join(folder, "plan.json"), join(folder, "search.lcb-snap.bin")];
  const args =
    command === "build"
      ? ["build", "--closed-sql", plan, "--out", snapshot, "--jobs", `${jobs}`]
      : ["update-stock", "--snapshot", snapshot];
  const child = spawn(daemonAvailability.requireBinary(), args, {
    stdio: ["ignore", "ignore", "inherit"],
  });
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", resolve);
  });
}

describe.skipIf(daemonAvailability.skip)("a snapshot's read times", () => {
  beforeAll(async () => {
    database = await openTestDatabase();
    await resetScryfall(database);
    await resetShops(database);
    await loadShops(database.db, testShops);
    await importSnapshot(database, {
      sets: suggestSetLines,
      printings: suggestCardLines.slice(0, 5),
    });
    writer = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    folder = mkdtempSync(join(tmpdir(), "lcb-snapshot-times-"));
    writeFileSync(join(folder, "plan.json"), JSON.stringify(snapshotPlan()));
    [{ id: shopId }] = (await writer`SELECT min(id) AS id FROM shop`) as [{ id: number }];
    [{ id: printing }] = (await writer`SELECT scryfall_id AS id FROM card_printing LIMIT 1`) as [
      { id: string },
    ];
    expect(await run("build", 1)).toBe(0);
  });

  afterAll(async () => {
    await writer?.end();
    if (folder) rmSync(folder, { recursive: true, force: true });
    await closeDaemonDatabase(database);
  });

  it("are never later than a listing the file lacks, and only a build moves the build time", async () => {
    const snapshot = join(folder, "search.lcb-snap.bin");
    const names = new Set([readFile(snapshot).generation]);
    let listed = 0;
    const list = async (session: Session) => {
      const finish = FINISHES[listed % FINISHES.length]!;
      const language = LANGUAGES[Math.floor(listed / FINISHES.length)]!;
      listed += 1;
      await session.unsafe(
        `INSERT INTO stock_line (shop_id, scryfall_id, finish, condition, lang, in_stock, source)
         VALUES ($1, $2, $3, 'near_mint', $4, true, 'test')`,
        [shopId, printing, finish, language],
      );
    };

    const check = async (read: Read) => {
      const old = readFile(snapshot);
      for (let n = 0; n < read.before; n += 1) await list(writer);
      const held = listed;
      const started = await clock(writer);
      // Times when each listing the read misses was not committed yet or only just was.
      const missed: number[] = [];
      let reading: Promise<number | null> | undefined;
      try {
        await writer.begin(async (tx) => {
          await tx.unsafe(`LOCK TABLE ${read.locked} IN ACCESS EXCLUSIVE MODE`);
          reading = run(read.command, read.jobs);
          await waitingForLock(tx, read.locked, reading);
          missed.push(await clock(tx));
          for (let n = 0; n < read.during; n += 1) await list(tx);
          await delay(read.heldMs);
        });
        for (let n = 0; n < read.after; n += 1) {
          await list(writer);
          missed.push(await clock(writer));
        }
      } finally {
        await reading;
      }
      expect(await reading).toBe(0);

      const file = readFile(snapshot);
      expect(file.lines).toBe(held);
      expect(file.stockAtMs).toBeLessThanOrEqual(Math.min(...missed));
      expect(file.stockAtMs).toBeGreaterThanOrEqual(started);
      expect(file.builtAtMs).toBe(read.command === "build" ? file.stockAtMs : old.builtAtMs);
      // The daemon and the site tell snapshots apart by this name (LCB-302).
      expect(file.generation).toMatch(/^[0-9a-f]{64}$/);
      expect(names).not.toContain(file.generation);
      names.add(file.generation);
    };

    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.oneof({ arbitrary: reads("update-stock"), weight: 3 }, reads("build")), {
          minLength: 1,
          maxLength: 3,
        }),
        async (sequence) => {
          await writer`TRUNCATE stock_line`;
          listed = 0;
          for (const read of sequence) await check(read);
        },
      ),
      { ...runs(8), examples: [[[arrival("update-stock"), arrival("build")]]] },
    );
  }, 120_000);
});
