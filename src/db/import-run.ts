import { and, desc, eq, max, sql } from "drizzle-orm";
import { errorMessage } from "@/lib/error-message";
import { BrakeError } from "@/lib/safety-brake";
import type { Db } from "./query";
import { importRun, importStatus } from "./schema";
import { createStaging, type ImportDb, type Stager, type StagingTable } from "./staging";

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
  // Finds today's file, which `read` then downloads or opens. A source that looks up
  // more after learning the file notes it first, so a failure after that still logs it.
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

const lastRunFinishedByHandle = new WeakMap<ImportDb, Promise<void>>();

// Waits for earlier runs of the source before finding its file. A file no newer than
// the newest loaded is left unread and logged as unchanged, unless `force`. A source
// that refreshes something even then saves it in one transaction with the unchanged row.
// Otherwise the source reads its file into staging, then saves its snapshot in one
// transaction with the success row (decision 35): all of it or nothing. A failed run
// logs what was read so far and what a brake would have removed (decision 34). Every
// row records peak memory. A failed outcome is returned once its row is recorded.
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
  const saveWithRow = <Saved extends object>(
    db: Db,
    status: "succeeded" | "unchanged",
    save: (tx: Db) => Promise<Saved>,
  ): Promise<Logged<Saved>> =>
    db.transaction(async (tx) => {
      const counts = withPeakMemory(await save(tx));
      await logRun(tx, { ...run(), status, counts });
      return counts;
    });

  async function load(db: Db, stage: Stager): Promise<RunOutcome<Counts, UnchangedCounts>> {
    await db.execute(sql`SELECT pg_advisory_lock(${lockKey})`);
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
      const counts = await saveWithRow(db, "unchanged", async (tx) =>
        saveUnchanged ? saveUnchanged(tx, found, saveFlags) : ({} as UnchangedCounts),
      );
      return { status: "unchanged", fileUri: found.uri, counts };
    }

    await createStaging(db, source.staging);
    await source.read(found, stage);
    const counts = await saveWithRow(db, "succeeded", (tx) => source.save(tx, found, saveFlags));
    return { status: "succeeded", fileUri: found.uri, counts };
  }

  const previous = lastRunFinishedByHandle.get(connection);
  let release!: () => void;
  lastRunFinishedByHandle.set(
    connection,
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  try {
    await previous;
    return await connection.withSession(load);
  } catch (error) {
    const counts = withPeakMemory({
      ...source.readSoFar(),
      ...(error instanceof BrakeError ? error.counts : {}),
    });
    // A parser can quote source text that PostgreSQL cannot store in the run log.
    const message = errorMessage(error).replace(/[\0\p{Surrogate}]/gu, (char) =>
      JSON.stringify(char).slice(1, -1),
    );
    await connection.withSession((db) =>
      logRun(db, { ...run(), status: "failed", counts, error: message }),
    );
    return { status: "failed", fileUri: file?.uri, error: message, counts };
  } finally {
    release();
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
