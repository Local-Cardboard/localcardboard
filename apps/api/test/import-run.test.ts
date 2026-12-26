import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { connectForImport } from "@/db/import-client";
import { runImport, type ImportSource } from "@/db/import-run";
import { rows, type Db } from "@/db/query";
import { importRun } from "@/db/schema";
import { BrakeError } from "@/lib/safety-brake";
import { hasRealPostgres } from "./db";
import { expectPublication, withTestDatabase } from "./import-helpers";

const SOURCE = "stand-in";
const URI = "https://example.com/stand-in-20261028.txt";

const database = withTestDatabase(async (opened) => {
  await opened.rows(sql`TRUNCATE stand_in_saved`);
  await opened.rows(sql`DELETE FROM import_run WHERE source = ${SOURCE}`);
});
beforeAll(() => database.rows(sql`CREATE TABLE stand_in_saved (line text NOT NULL)`));
afterAll(() => database.rows(sql`DROP TABLE stand_in_saved`));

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

function standIn(file: StandInFile, refresh: "full" | "stock" = "full") {
  const calls = { find: 0, read: 0, readWith: [] as unknown[][] };
  let read = 0;
  const source: ImportSource<StandInFile, { lines: number; saved: number }> = {
    name: SOURCE,
    staging: STAGING,
    find: async () => {
      calls.find++;
      return file;
    },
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
      return { counts: { lines: read, saved: found.lines.length }, refresh };
    },
    readSoFar: () => (read > 0 ? { lines: read } : {}),
  };
  return { source, calls };
}

const oct28 = new Date("2026-10-28T21:00:39Z");
const file = (overrides: Partial<StandInFile> = {}): StandInFile => ({
  uri: URI,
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
      fileUri: URI,
      counts,
    });
    expect(await saved()).toEqual(["a", "b", "c"]);
    expect(await runs()).toMatchObject([
      {
        status: "succeeded",
        fileUri: URI,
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
      fileUri: URI,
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
        fileUri: URI,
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
      const other = connectForImport();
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
        return { counts: { saved: 1 }, refresh: "full" as const };
      }
      const [firstFile, waitingFile] =
        first === "newer" ? [newerFile, olderFile] : [olderFile, newerFile];
      const waiting = standIn(waitingFile);
      const waitingSave = vi.fn(saveSnapshot);
      const blockedByFirst = sql`SELECT pid FROM pg_locks
        WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`;

      let waitingRun: ReturnType<typeof runImport> | undefined;
      let findsBeforeCommit: number | undefined;
      const firstOutcome = await runImport(database.db, {
        ...standIn(firstFile).source,
        async save(tx) {
          const counts = await saveSnapshot(tx);
          waitingRun = runImport(other, { ...waiting.source, save: waitingSave }, { force });
          await expect.poll(() => rows(tx, blockedByFirst), { timeout: 10_000 }).toHaveLength(1);
          findsBeforeCommit = waiting.calls.find;
          return counts;
        },
      });
      const waitingOutcome = await waitingRun;

      expect(firstOutcome).toMatchObject({ status: "succeeded" });
      expect
        .soft(await database.rows(sql`SELECT line FROM stand_in_snapshot`))
        .toEqual([{ line: snapshot }]);
      expect.soft(waitingOutcome).toMatchObject({ status, fileUri: waitingFile.uri });
      expect.soft(findsBeforeCommit).toBe(0);
      expect.soft(waiting.calls.read).toBe(status === "succeeded" ? 1 : 0);
      expect.soft(waitingSave).toHaveBeenCalledTimes(status === "succeeded" ? 1 : 0);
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
          return { counts: { refreshed: 1 }, refresh: "full" };
        },
      };
      return { source: refresh, calls };
    };

    const unchanged = refreshing();
    expect(await runImport(database.db, unchanged.source)).toEqual({
      status: "unchanged",
      fileUri: URI,
      counts: { refreshed: 1, peakMemoryMb: peakMemory },
    });
    expect(unchanged.calls.read).toBe(0);
    await expectPublication(database, 2n, 2n);
    expect(await saved()).toEqual(["a", "b", "c", "refreshed"]);

    const failing = refreshing(new Error("the refresh broke"));
    expect(await runImport(database.db, failing.source)).toMatchObject({
      status: "failed",
      error: "the refresh broke",
    });
    await expectPublication(database, 2n, 2n);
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

  it("reads the newest file again when its source asks to, and never an older one", async () => {
    const asks: Date[] = [];
    const asking = (overrides: Partial<StandInFile>, answer: () => boolean) => {
      const { source, calls } = standIn(file(overrides));
      const readAgain = async (_: Db, date: Date) => {
        asks.push(date);
        return answer();
      };
      return { calls, run: () => runImport(database.db, { ...source, readAgain }) };
    };
    expect(await asking({}, () => true).run()).toMatchObject({ status: "succeeded" });
    const oct27 = asking({ updatedAt: new Date("2026-10-27T21:00:41Z") }, () => true);
    expect(await oct27.run()).toMatchObject({ status: "unchanged" });
    expect(asks).toEqual([]);

    const same = asking({ lines: ["d"] }, () => asks.length > 1);
    expect(await same.run()).toMatchObject({ status: "unchanged" });
    expect(same.calls.read).toBe(0);
    expect(await same.run()).toMatchObject({ status: "succeeded" });
    expect(asks).toEqual([oct28, oct28]);
    expect(await saved()).toEqual(["a", "b", "c", "d"]);
  });

  it("refuses a file dated over a day ahead, even with --force, so it can't keep the next real one out", async () => {
    vi.useFakeTimers({ now: oct28, toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const later = (hours: number) => new Date(oct28.getTime() + hours * 60 * 60 * 1000);
    const ahead = standIn(file({ updatedAt: later(24.5) }));
    for (const flags of [{}, { force: true }]) {
      expect(await runImport(database.db, ahead.source, flags)).toMatchObject({
        status: "failed",
        error:
          "the file is dated 2026-10-29T21:30:39.000Z, over a day in the future; nothing was changed",
      });
    }
    expect(ahead.calls.read).toBe(0);
    expect(await saved()).toEqual([]);

    // A build's date has no time, and this machine's clock can be slow.
    const tomorrow = standIn(file({ updatedAt: later(23) })).source;
    expect(await runImport(database.db, tomorrow)).toMatchObject({ status: "succeeded" });
    expect(await runImport(database.db, standIn(file()).source)).toMatchObject({
      status: "unchanged",
    });
  });

  it("loads the next real file though a run once logged a date still to come", async () => {
    await database.db.insert(importRun).values({
      ...{ source: SOURCE, status: "succeeded", counts: {}, fileUri: URI },
      ...{ startedAt: oct28, finishedAt: oct28, fileUpdatedAt: new Date("2999-01-01T00:00:00Z") },
    });
    expect(await runImport(database.db, standIn(file()).source)).toMatchObject({
      status: "succeeded",
    });
    expect(await runImport(database.db, standIn(file()).source)).toMatchObject({
      status: "unchanged",
    });
  });

  it.runIf(hasRealPostgres)(
    "keeps a pending full build when two other sources commit stock",
    async () => {
      await runImport(database.db, standIn(file()).source);
      await expectPublication(database, 1n, 1n);
      const { arrivals } = await database.db.transaction(async (tx) => {
        await tx.execute(sql`LOCK TABLE search_publication IN SHARE MODE`);
        const arrivals = Promise.all(
          ["east", "west"].map((shop) =>
            runImport(connectForImport(), {
              ...standIn(file({ lines: [shop] }), "stock").source,
              name: `stock:${shop}`,
            }),
          ),
        );
        const writers = sql`SELECT pid FROM pg_locks WHERE NOT granted
          AND relation = 'search_publication'::regclass AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
        await expect.poll(() => rows(tx, writers)).toHaveLength(2);
        return { arrivals };
      });
      expect(await arrivals).toMatchObject([{ status: "succeeded" }, { status: "succeeded" }]);
      await expectPublication(database, 3n, 1n);
    },
  );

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
    const stagingTables = () =>
      database.rows(
        sql`SELECT relname FROM pg_class WHERE relname = 'stand_in_staging' AND relpersistence = 't'`,
      );

    it("rolls back the saved lines and revision if the success row can't be written", async ({
      onTestFinished,
    }) => {
      await database.rows(sql`ALTER TABLE import_run ADD CONSTRAINT refuse_success
        CHECK (status <> 'succeeded') NOT VALID`);
      onTestFinished(async () => {
        await database.rows(sql`ALTER TABLE import_run DROP CONSTRAINT refuse_success`);
      });
      expect(await runImport(database.db, standIn(file()).source)).toMatchObject({
        status: "failed",
        error: expect.stringContaining("refuse_success"),
      });
      expect(await saved()).toEqual([]);
      expect(await database.rows(sql`SELECT * FROM search_publication`)).toEqual([]);
      expect(await runs()).toMatchObject([{ status: "failed" }]);
    });

    it("rolls back the revision and the data when commit fails after saving", async ({
      onTestFinished,
    }) => {
      await database.rows(sql`ALTER TABLE stand_in_saved ADD CONSTRAINT unique_line
        UNIQUE (line) DEFERRABLE INITIALLY DEFERRED`);
      onTestFinished(async () => {
        await database.rows(sql`ALTER TABLE stand_in_saved DROP CONSTRAINT unique_line`);
      });
      const duplicate = standIn(file({ lines: ["a", "a"] }));
      expect(await runImport(database.db, duplicate.source)).toMatchObject({
        status: "failed",
        error: expect.stringContaining("unique_line"),
      });
      expect(await saved()).toEqual([]);
      expect(await runs()).toMatchObject([{ status: "failed" }]);
      expect(await database.rows(sql`SELECT * FROM search_publication`)).toEqual([]);
    });

    it("when saving fails, rolling back the saved snapshot with its success row", async () => {
      const failing = standIn(file({ failSaving: new Error("the merge broke") }));
      const outcome = await runImport(database.db, failing.source);

      const counts = { lines: 3, peakMemoryMb: peakMemory };
      expect(outcome).toEqual({
        status: "failed",
        fileUri: URI,
        error: "the merge broke",
        counts,
      });
      expect(await saved()).toEqual([]);
      expect(await runs()).toMatchObject([
        {
          status: "failed",
          fileUri: URI,
          fileUpdatedAt: oct28,
          counts,
          error: "the merge broke",
        },
      ]);
      expect(await stagingTables()).toEqual([]);
    });

    it("when a query fails, logging Postgres's reason with the failed query", async () => {
      const { source } = standIn(file());
      const id = "zzz";
      const failing: typeof source = {
        ...source,
        save: async (tx) => {
          await tx.execute(sql`SELECT ${id}::uuid AS id`);
          return { counts: { lines: 3, saved: 3 }, refresh: "full" };
        },
      };
      const error =
        'invalid input syntax for type uuid: "zzz" (code 22P02)\n' +
        "Failed query: SELECT $1::uuid AS id";
      expect(await runImport(database.db, failing)).toMatchObject({ status: "failed", error });
      expect(await runs()).toMatchObject([{ status: "failed", error }]);
    });

    it("when reading fails part way, keeping what was read so far", async () => {
      const outcome = await runImport(database.db, standIn(file({ failReading: 2 })).source);
      expect(outcome).toMatchObject({ status: "failed", error: "line 3 is broken" });
      expect(await saved()).toEqual([]);
      expect(await runs()).toMatchObject([
        { status: "failed", counts: { lines: 2, peakMemoryMb: peakMemory } },
      ]);
      expect(await stagingTables()).toEqual([]);
    });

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
          note?.({ uri: URI, updatedAt: oct28 });
          throw new Error("the set list is gone");
        },
      };
      expect(await runImport(database.db, halfFound)).toEqual({
        status: "failed",
        fileUri: URI,
        error: "the set list is gone",
        counts: { peakMemoryMb: peakMemory },
      });
      expect(await runs()).toMatchObject([
        {
          status: "failed",
          fileUri: URI,
          fileUpdatedAt: oct28,
          error: "the set list is gone",
        },
      ]);
    });
  });
});
