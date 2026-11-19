import { and, desc, eq, max, sql } from "drizzle-orm";
import { errorMessage } from "@/lib/error-message";
import { BrakeError } from "@/lib/safety-brake";
import { rows, type Db } from "./query";
import { importRun, importStatus } from "./schema";
import {
  createStaging,
  dropStaging,
  type ImportDb,
  type ImportSession,
  type Stager,
  type StagingTable,
} from "./staging";

// The date of the newest file any successful run of `source` loaded, so a file no
// newer is skipped. Unlike the last run's, it can't slip back when a stale or
// forced older file comes along.
async function newestLoadedFileDate(db: Db, source: string): Promise<Date | null> {
  const [newest] = await db
    .select({ fileUpdatedAt: max(importRun.fileUpdatedAt) })
    .from(importRun)
    .where(and(eq(importRun.source, source), eq(importRun.status, "succeeded")));
  return newest?.fileUpdatedAt ?? null;
}

// One count from the last run of `source` that loaded a file, if it recorded it.
export async function lastSucceededCount(
  db: Db,
  source: string,
  key: string,
): Promise<number | null> {
  const [last] = await db
    .select({ counts: importRun.counts })
    .from(importRun)
    .where(and(eq(importRun.source, source), eq(importRun.status, "succeeded")))
    .orderBy(desc(importRun.finishedAt), desc(importRun.id))
    .limit(1);
  const value = last?.counts[key];
  return typeof value === "number" ? value : null;
}

interface RunRecord {
  source: string;
  status: (typeof importStatus.enumValues)[number];
  startedAt: Date;
  fileUri?: string;
  fileUpdatedAt?: Date;
  counts: Record<string, unknown>;
  error?: string;
}

export interface ImportFlags {
  // Load even if the source's file isn't newer than the newest loaded.
  force?: boolean;
  // Let one run past the safety brake, after a person has checked the removals are real.
  allowMissing?: boolean;
}

// The file a source found to load. `updatedAt` is its date; a source with no file
// date (the shop file) leaves it out.
export interface SourceFile {
  uri?: string;
  updatedAt?: Date;
}

export interface ImportSource<
  File extends SourceFile,
  Counts extends Record<string, unknown>,
  UnchangedCounts extends object = object,
> {
  // The run log's name for it, e.g. "scryfall-function-tags".
  name: string;
  staging: Readonly<Record<string, StagingTable>>;
  // Finds today's file, before anything is downloaded. A source that looks up more
  // after learning the file notes it first, so a failure after that still logs it.
  find(note?: (file: SourceFile) => void): Promise<File>;
  // Reads the file, handing its rows to `stage`: the run's connection stages them before
  // its transaction opens; `--check` drains them. It never gets the connection.
  read(file: File, stage: Stager): Promise<void>;
  // Saves the staged snapshot in the run's transaction, returning its counts.
  save(tx: Db, file: File, flags: { allowMissing: boolean }): Promise<Counts>;
  // Saves what the source refreshes even when its file is unchanged and left unread
  // (Scryfall's sets, card symbols and types), in the run's transaction with the
  // unchanged row. A source without it changes nothing then.
  saveUnchanged?(tx: Db, file: File, flags: { allowMissing: boolean }): Promise<UnchangedCounts>;
  // What was read so far, for a failed run's row.
  readSoFar(): Record<string, unknown>;
}

// Every row also records the run's peak memory so far (architecture §10, risk 4).
type Logged<Counts> = Counts & { peakMemoryMb: number };

// How a run ended. A failed one carries its message and what its row logged.
export type RunOutcome<
  Counts extends Record<string, unknown>,
  UnchangedCounts extends object = object,
> =
  | { status: "succeeded"; fileUri?: string; counts: Logged<Counts> }
  | { status: "unchanged"; fileUri?: string; counts: Logged<UnchangedCounts> }
  | { status: "failed"; fileUri?: string; error: string; counts: Logged<Record<string, unknown>> };

// The process's peak memory so far. maxRSS is in kilobytes.
export function peakMemoryMb(): number {
  return Math.round(process.resourceUsage().maxRSS / 1024);
}

function withPeakMemory<Counts extends object>(counts: Counts): Logged<Counts> {
  return { ...counts, peakMemoryMb: peakMemoryMb() };
}

// Session locks are reentrant. Two callers sharing an import connection must take
// turns there too, including while they create and drop its temporary tables.
const busySessions = new WeakMap<ImportSession, Promise<void>>();

// Waits for earlier runs of the source before finding its file. A file no newer than
// the newest loaded is left unread and logged as unchanged, unless `force`. A source
// that refreshes something even then saves it in one transaction with the unchanged row.
// Otherwise the source reads its file into staging, then saves its snapshot in one
// transaction with the success row (decision 35): all of it or nothing. A failed run
// logs what was read so far and what a brake would have removed (decision 34). Every
// row records peak memory. Returns one outcome; a failure is returned, not thrown.
export async function runImport<
  File extends SourceFile,
  Counts extends Record<string, unknown>,
  UnchangedCounts extends object = object,
>(
  connection: ImportDb,
  source: ImportSource<File, Counts, UnchangedCounts>,
  flags: ImportFlags = {},
): Promise<RunOutcome<Counts, UnchangedCounts>> {
  const startedAt = new Date();
  let db = connection.getSession();
  while (busySessions.has(db)) {
    await busySessions.get(db);
    db = connection.getSession();
  }
  let release!: () => void;
  const idle = new Promise<void>((resolve) => {
    release = resolve;
  });
  busySessions.set(db, idle);
  // The file as far as it is known: noted by the source, then all of it once found.
  let file: SourceFile | undefined;
  const run = () => ({
    source: source.name,
    startedAt,
    fileUri: file?.uri,
    fileUpdatedAt: file?.updatedAt,
  });
  const saveFlags = { allowMissing: flags.allowMissing ?? false };
  const lockKey = sql`hashtextextended('import_run:' || ${source.name}, 0)`;
  const unlock = sql`pg_advisory_unlock(${lockKey})`;
  let sessionLockHeld = false;
  const saveWithRow = <Saved extends object>(
    status: "succeeded" | "unchanged",
    save: (tx: Db) => Promise<Saved>,
  ): Promise<Logged<Saved>> =>
    db.transaction(async (tx) => {
      // Take the transaction lock before releasing the session lock, so a waiter
      // can enter only after commit or rollback. A replacement connection has no
      // session lock to release, even if the source needs no staging tables.
      const [session] = await rows<{ unlocked: boolean }>(
        tx,
        sql`SELECT ${unlock} AS unlocked WHERE pg_try_advisory_xact_lock(${lockKey})`,
      );
      sessionLockHeld = false;
      if (!session?.unlocked)
        throw new Error(`lost the import lock for ${source.name} before saving`);
      const counts = withPeakMemory(await save(tx));
      await logRun(tx, { ...run(), status, counts });
      return counts;
    });

  try {
    // Scryfall finds its sets, symbols and types here, even for an unchanged file.
    await db.execute(sql`SELECT pg_advisory_lock(${lockKey})`);
    sessionLockHeld = true;
    const found = await source.find((noted) => {
      file = noted;
    });
    file = found;
    // Only a newer file is loaded: a stale listing of an older one is skipped (decision 34).
    const { updatedAt } = found;
    const newest = updatedAt && !flags.force && (await newestLoadedFileDate(db, source.name));
    if (updatedAt && newest && updatedAt.getTime() <= newest.getTime()) {
      const { saveUnchanged } = source;
      if (saveUnchanged) await createStaging(db, source.staging);
      const counts = await saveWithRow("unchanged", async (tx) =>
        saveUnchanged ? saveUnchanged(tx, found, saveFlags) : ({} as UnchangedCounts),
      );
      return { status: "unchanged", fileUri: found.uri, counts };
    }

    await createStaging(db, source.staging);
    await source.read(found, (table, rows) => db.stageRows(table, rows));
    const counts = await saveWithRow("succeeded", (tx) => source.save(tx, found, saveFlags));
    return { status: "succeeded", fileUri: found.uri, counts };
  } catch (error) {
    const counts = withPeakMemory({
      ...source.readSoFar(),
      ...(error instanceof BrakeError ? error.counts : {}),
    });
    await logRun(connection.getSession(), {
      ...run(),
      status: "failed",
      counts,
      error: errorMessage(error),
    });
    return { status: "failed", fileUri: file?.uri, error: errorMessage(error), counts };
  } finally {
    try {
      if (connection.getSession() === db) {
        await dropStaging(db, source.staging).catch(() => {});
        if (sessionLockHeld) await db.execute(sql`SELECT ${unlock}`);
      }
    } catch (error) {
      // A disconnect during cleanup released this session's remaining locks.
      if (connection.getSession() === db) throw error;
    } finally {
      busySessions.delete(db);
      release();
    }
  }
}

async function logRun(db: Db, run: RunRecord): Promise<void> {
  await db.insert(importRun).values({
    source: run.source,
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: new Date(),
    fileUri: run.fileUri ?? null,
    fileUpdatedAt: run.fileUpdatedAt ?? null,
    counts: run.counts,
    error: run.error ?? null,
  });
}
