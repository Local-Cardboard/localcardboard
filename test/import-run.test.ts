import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runImport, type ImportSource } from "@/db/import-run";
import { rows, type Db } from "@/db/query";
import { importRun } from "@/db/schema";
import { BrakeError } from "@/lib/safety-brake";
import { hasRealPostgres, openTestDatabase, type TestDatabase } from "./db";

const SOURCE = "stand-in";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  // Where the stand-in source saves its snapshot. Temporary, as the run's one connection
  // sees it, and gone when the test database closes.
  await database.rows(sql`CREATE TEMPORARY TABLE stand_in_saved (line text NOT NULL)`);
});
beforeEach(async () => {
  await database.rows(sql`TRUNCATE stand_in_saved`);
  await database.rows(sql`DELETE FROM import_run WHERE source = ${SOURCE}`);
});
afterAll(async () => {
  await database.close();
});

const STAGING = {
  lines: { name: "stand_in_staging", columns: { line: "text" } },
} as const;

// A made-up source: its file is a list of lines with a date. Reading stages each line;
// saving copies the staged lines into stand_in_saved and counts them. `failReading`
// fails after that many lines; `failSaving` fails after the lines are saved.
interface StandInFile {
  uri: string;
  updatedAt: Date;
  lines: string[];
  failReading?: number;
  failSaving?: Error;
}

function standIn(file: StandInFile) {
  const calls = { read: 0, readWith: [] as unknown[][] };
  let read = 0;
  const source: ImportSource<StandInFile, { lines: number; saved: number }> = {
    name: SOURCE,
    staging: STAGING,
    find: async () => file,
    read: async (...args) => {
      const [found, stage] = args;
      calls.read += 1;
      calls.readWith.push(args);
      await stage(
        STAGING.lines,
        (function* () {
          for (const line of found.lines) {
            if (read === found.failReading) throw new Error(`line ${read + 1} is broken`);
            read += 1;
            yield [line];
          }
        })(),
      );
    },
    save: async (tx, found) => {
      await tx.execute(sql`INSERT INTO stand_in_saved SELECT line FROM stand_in_staging`);
      if (found.failSaving) throw found.failSaving;
      return { lines: read, saved: found.lines.length };
    },
    readSoFar: () => (read > 0 ? { lines: read } : {}),
  };
  return { source, calls };
}

const oct28 = new Date("2026-10-28T21:00:39Z");
const file = (overrides: Partial<StandInFile> = {}): StandInFile => ({
  uri: "https://example.com/stand-in-20261028.txt",
  updatedAt: oct28,
  lines: ["a", "b", "c"],
  ...overrides,
});

const saved = async () =>
  (
    await rows<{ line: string }>(database.db, sql`SELECT line FROM stand_in_saved ORDER BY line`)
  ).map((row) => row.line);
const runs = () =>
  database.db
    .select()
    .from(importRun)
    .where(eq(importRun.source, SOURCE))
    .orderBy(asc(importRun.id));
const peakMemory = expect.any(Number);

describe("runImport", () => {
  it("loads a file, saving its snapshot and its success row together, and returns the counts", async () => {
    const outcome = await runImport(database.db, standIn(file()).source);

    const counts = { lines: 3, saved: 3, peakMemoryMb: peakMemory };
    expect(outcome).toEqual({
      status: "succeeded",
      fileUri: "https://example.com/stand-in-20261028.txt",
      counts,
    });
    expect(await saved()).toEqual(["a", "b", "c"]);
    expect(await runs()).toMatchObject([
      {
        status: "succeeded",
        fileUri: "https://example.com/stand-in-20261028.txt",
        fileUpdatedAt: oct28,
        counts,
        error: null,
      },
    ]);
    const [run] = await runs();
    expect(run!.startedAt.getTime()).toBeLessThanOrEqual(run!.finishedAt.getTime());
    expect((run!.counts as { peakMemoryMb: number }).peakMemoryMb).toBeGreaterThan(0);
  });

  it("hands the source's read the file it found and a stager to put its rows in, not the connection", async () => {
    const found = file();
    const { source, calls } = standIn(found);
    await runImport(database.db, source);

    expect(calls.readWith).toHaveLength(1);
    const [args] = calls.readWith;
    expect(args).toHaveLength(2);
    expect(args![0]).toBe(found);
    expect(args![1]).toBeTypeOf("function");
    expect(args).not.toContain(database.db);
    expect(await saved()).toEqual(["a", "b", "c"]);
  });

  it("skips a file as old as or older than the newest loaded, without reading it, and logs it as unchanged; --force loads it", async () => {
    await runImport(database.db, standIn(file()).source);

    const same = standIn(file({ lines: ["d"] }));
    expect(await runImport(database.db, same.source)).toEqual({
      status: "unchanged",
      fileUri: "https://example.com/stand-in-20261028.txt",
      counts: { peakMemoryMb: peakMemory },
    });
    const oct27 = new Date("2026-10-27T21:00:41Z");
    const older = standIn(
      file({ uri: "https://example.com/stand-in-20261027.txt", updatedAt: oct27 }),
    );
    expect(await runImport(database.db, older.source)).toMatchObject({ status: "unchanged" });
    expect(same.calls.read + older.calls.read).toBe(0);
    expect(await saved()).toEqual(["a", "b", "c"]);
    expect(await runs()).toMatchObject([
      { status: "succeeded" },
      {
        status: "unchanged",
        fileUri: "https://example.com/stand-in-20261028.txt",
        fileUpdatedAt: oct28,
        counts: { peakMemoryMb: peakMemory },
        error: null,
      },
      { status: "unchanged", fileUpdatedAt: oct27 },
    ]);

    const forced = standIn(file({ updatedAt: oct27, lines: ["d"] }));
    expect(await runImport(database.db, forced.source, { force: true })).toMatchObject({
      status: "succeeded",
      counts: { saved: 1 },
    });
    expect(await saved()).toEqual(["a", "b", "c", "d"]);

    // And the newest file loaded stays the bar: the Oct 28 file is still skipped.
    expect(await runImport(database.db, standIn(file()).source)).toMatchObject({
      status: "unchanged",
    });
  });

  it.runIf(hasRealPostgres).for([
    { first: "newer", force: false, snapshot: "newer", status: "unchanged" },
    { first: "older", force: false, snapshot: "newer", status: "succeeded" },
    { first: "newer", force: true, snapshot: "older", status: "succeeded" },
  ])(
    "waits for an overlapping run of the same source with the $first file first (force=$force), then logs $status",
    { timeout: 15_000 },
    async ({ first, force, snapshot, status }, { onTestFinished }) => {
      const other = await openTestDatabase();
      onTestFinished(() => other.close());
      await database.rows(sql`CREATE TABLE stand_in_snapshot AS SELECT 'initial'::text AS line`);
      onTestFinished(async () => {
        await database.rows(sql`DROP TABLE stand_in_snapshot`);
      });

      const newerFile = file({ lines: ["newer"] });
      const olderFile = file({
        uri: "https://example.com/stand-in-20261027.txt",
        updatedAt: new Date("2026-10-27T21:00:41Z"),
        lines: ["older"],
      });
      async function saveSnapshot(tx: Db) {
        await tx.execute(
          sql`UPDATE stand_in_snapshot SET line = (SELECT line FROM stand_in_staging)`,
        );
        return { saved: 1 };
      }
      const [firstFile, waitingFile] =
        first === "newer" ? [newerFile, olderFile] : [olderFile, newerFile];
      const waiting = standIn(waitingFile);
      const [backend] = await other.rows<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      const blockedByFirst = sql`SELECT 1 WHERE pg_backend_pid() = ANY(pg_blocking_pids(${backend!.pid}))`;

      let waitingRun: ReturnType<typeof runImport> | undefined;
      let readsBeforeCommit: number | undefined;
      const firstOutcome = await runImport(database.db, {
        ...standIn(firstFile).source,
        async save(tx) {
          const counts = await saveSnapshot(tx);
          waitingRun = runImport(other.db, { ...waiting.source, save: saveSnapshot }, { force });
          // Hold the first commit until PostgreSQL sees the second run waiting on this connection.
          // Without source locking, it gets as far as updating the same snapshot row.
          await expect.poll(() => rows(tx, blockedByFirst), { timeout: 10_000 }).toHaveLength(1);
          readsBeforeCommit = waiting.calls.read;
          return counts;
        },
      });
      const waitingOutcome = await waitingRun;

      expect(firstOutcome).toMatchObject({ status: "succeeded" });
      expect
        .soft(await database.rows(sql`SELECT line FROM stand_in_snapshot`))
        .toEqual([{ line: snapshot }]);
      expect.soft(waitingOutcome).toMatchObject({ status, fileUri: waitingFile.uri });
      expect.soft(readsBeforeCommit).toBe(0);
      expect.soft(waiting.calls.read).toBe(status === "succeeded" ? 1 : 0);
      expect(await runs()).toMatchObject([
        { status: "succeeded", fileUpdatedAt: firstFile.updatedAt, fileUri: firstFile.uri },
        { status, fileUpdatedAt: waitingFile.updatedAt, fileUri: waitingFile.uri },
      ]);
    },
  );

  it("saves what a source refreshes from an unchanged file, without reading it, in one transaction with the unchanged row", async () => {
    await runImport(database.db, standIn(file()).source);
    const refreshing = (failSaving?: Error) => {
      const { source, calls } = standIn(file({ lines: ["d"] }));
      const refresh: typeof source = {
        ...source,
        saveUnchanged: async (tx) => {
          await tx.execute(sql`INSERT INTO stand_in_saved VALUES ('refreshed')`);
          if (failSaving) throw failSaving;
          return { refreshed: 1 };
        },
      };
      return { source: refresh, calls };
    };

    const unchanged = refreshing();
    expect(await runImport(database.db, unchanged.source)).toEqual({
      status: "unchanged",
      fileUri: "https://example.com/stand-in-20261028.txt",
      counts: { refreshed: 1, peakMemoryMb: peakMemory },
    });
    expect(unchanged.calls.read).toBe(0);
    expect(await saved()).toEqual(["a", "b", "c", "refreshed"]);

    const failing = refreshing(new Error("the refresh broke"));
    expect(await runImport(database.db, failing.source)).toMatchObject({
      status: "failed",
      error: "the refresh broke",
    });
    expect(await saved()).toEqual(["a", "b", "c", "refreshed"]);
    expect(await runs()).toMatchObject([
      { status: "succeeded" },
      { status: "unchanged", counts: { refreshed: 1, peakMemoryMb: peakMemory } },
      { status: "failed", error: "the refresh broke" },
    ]);
  });

  it("loads a newer file", async () => {
    await runImport(database.db, standIn(file()).source);
    const newer = standIn(file({ updatedAt: new Date("2026-10-29T21:00:39Z"), lines: ["d"] }));
    expect(await runImport(database.db, newer.source)).toMatchObject({ status: "succeeded" });
  });

  it("always loads a file with no date", async () => {
    await runImport(database.db, standIn(file()).source);
    const undated = standIn({ lines: ["d"] } as StandInFile);
    expect(await runImport(database.db, undated.source)).toMatchObject({ status: "succeeded" });
    expect(await runs()).toMatchObject([
      { status: "succeeded" },
      { status: "succeeded", fileUri: null, fileUpdatedAt: null },
    ]);
  });

  describe("a failed run changes nothing, logs a failed row and returns a failed outcome", () => {
    const staged = async () =>
      (
        await rows<{ table: string | null }>(
          database.db,
          sql`SELECT to_regclass('stand_in_staging')::text AS table`,
        )
      )[0]!.table;

    it("when saving fails, rolling back the saved snapshot with its success row", async () => {
      const failing = standIn(file({ failSaving: new Error("the merge broke") }));
      const outcome = await runImport(database.db, failing.source);

      const counts = { lines: 3, peakMemoryMb: peakMemory };
      expect(outcome).toEqual({
        status: "failed",
        fileUri: "https://example.com/stand-in-20261028.txt",
        error: "the merge broke",
        counts,
      });
      expect(await saved()).toEqual([]);
      expect(await runs()).toMatchObject([
        {
          status: "failed",
          fileUri: "https://example.com/stand-in-20261028.txt",
          fileUpdatedAt: oct28,
          counts,
          error: "the merge broke",
        },
      ]);
      expect(await staged()).toBeNull();
    });

    it("when reading fails part way, keeping what was read so far", async () => {
      const outcome = await runImport(database.db, standIn(file({ failReading: 2 })).source);
      expect(outcome).toMatchObject({ status: "failed", error: "line 3 is broken" });
      expect(await saved()).toEqual([]);
      expect(await runs()).toMatchObject([
        { status: "failed", counts: { lines: 2, peakMemoryMb: peakMemory } },
      ]);
      expect(await staged()).toBeNull();
    });

    it.runIf(hasRealPostgres)(
      "when the connection holding the source lock is lost before a save that needs no staging",
      async ({ onTestFinished }) => {
        const other = await openTestDatabase();
        onTestFinished(() => other.close());
        const [backend] = await other.rows<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
        const save = vi.fn(async () => ({ saved: 1 }));
        const outcome = await runImport(other.db, {
          ...standIn(file()).source,
          staging: {},
          read: async () => {
            await database.rows(sql`SELECT pg_terminate_backend(${backend!.pid}, 3000)`);
          },
          save,
        });

        expect(outcome).toMatchObject({ status: "failed", error: expect.any(String) });
        expect(save).not.toHaveBeenCalled();
        expect(await runs()).toMatchObject([{ status: "failed", fileUpdatedAt: oct28 }]);
      },
    );

    it("when a safety brake stops it, logging what the brake would have removed", async () => {
      const share = { what: "lines", wouldGo: 2, outOf: 3 };
      const brake = new BrakeError("safety brake: 2 of 3 lines (66.7%) would go", {
        brakeStopped: [share],
      });
      const outcome = await runImport(database.db, standIn(file({ failSaving: brake })).source);
      expect(outcome).toMatchObject({
        status: "failed",
        error: "safety brake: 2 of 3 lines (66.7%) would go",
      });
      expect(await saved()).toEqual([]);
      expect(await runs()).toMatchObject([
        { status: "failed", counts: { lines: 3, brakeStopped: [share], peakMemoryMb: peakMemory } },
      ]);
    });

    it("when its file can't be found, with nothing read", async () => {
      const { source } = standIn(file());
      const lost = {
        ...source,
        find: async () => {
          throw new Error("the listing is gone");
        },
      };
      expect(await runImport(database.db, lost)).toEqual({
        status: "failed",
        error: "the listing is gone",
        counts: { peakMemoryMb: peakMemory },
      });
      expect(await runs()).toMatchObject([
        {
          status: "failed",
          fileUri: null,
          fileUpdatedAt: null,
          counts: { peakMemoryMb: peakMemory },
          error: "the listing is gone",
        },
      ]);
    });

    it("when finding fails after the file is known, logging the file it found (Greptile on #188)", async () => {
      const { source } = standIn(file());
      const halfFound: typeof source = {
        ...source,
        find: async (note) => {
          note?.({ uri: "https://example.com/stand-in-20261028.txt", updatedAt: oct28 });
          throw new Error("the set list is gone");
        },
      };
      expect(await runImport(database.db, halfFound)).toEqual({
        status: "failed",
        fileUri: "https://example.com/stand-in-20261028.txt",
        error: "the set list is gone",
        counts: { peakMemoryMb: peakMemory },
      });
      expect(await runs()).toMatchObject([
        {
          status: "failed",
          fileUri: "https://example.com/stand-in-20261028.txt",
          fileUpdatedAt: oct28,
          error: "the set list is gone",
        },
      ]);
    });
  });
});
