import { and, desc, eq, max, sql, type SQL } from "drizzle-orm";
import { errorMessage } from "@/lib/error-message";
import { BrakeError } from "@/lib/safety-brake";
import { rows, type Db } from "./query";
import { importRun, importStatus, searchPublication } from "./schema";
import { createStaging, type ImportDb, type Stager, type StagingTable } from "./staging";

async function newestLoadedFileDate(db: Db, source: string): Promise<Date | null> {
  const [newest] = await db
    .select({ fileUpdatedAt: max(importRun.fileUpdatedAt) })
    .from(importRun)
    .where(and(eq(importRun.source, source), eq(importRun.status, "succeeded")));
  return newest?.fileUpdatedAt ?? null;
}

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
  // ISO 8601 text, so PostgreSQL's microseconds reach the row.
  startedAt: string;
  fileUri?: string;
  fileUpdatedAt?: Date;
  searchRevision?: bigint;
  counts: Record<string, unknown>;
  error?: string;
}

export interface ImportFlags {
  force?: boolean;
  allowMissing?: boolean;
}

export interface SourceFile {
  uri?: string;
  updatedAt?: Date;
}

type SearchRefresh = "stock" | "full";

export interface ImportSave<Counts> {
  counts: Counts;
  refresh: SearchRefresh | null;
}

export interface ImportSource<
  File extends SourceFile,
  Counts extends Record<string, unknown>,
  UnchangedCounts extends object = object,
> {
  name: string;
  staging: Readonly<Record<string, StagingTable>>;
  find(note?: (file: SourceFile) => void): Promise<File>;
  read(file: File, stage: Stager): Promise<void>;
  save(tx: Db, file: File, flags: { allowMissing: boolean }): Promise<ImportSave<Counts>>;
  saveUnchanged?(
    tx: Db,
    file: File,
    flags: { allowMissing: boolean },
  ): Promise<ImportSave<UnchangedCounts>>;
  readSoFar(): Record<string, unknown>;
}

type Logged<Counts> = Counts & { peakMemoryMb: number };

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

export function importRunLock(source: string): SQL {
  return sql`hashtextextended('import_run:' || ${source}, 0)`;
}

export async function runImport<
  File extends SourceFile,
  Counts extends Record<string, unknown>,
  UnchangedCounts extends object = object,
>(
  connection: ImportDb,
  source: ImportSource<File, Counts, UnchangedCounts>,
  flags: ImportFlags = {},
): Promise<RunOutcome<Counts, UnchangedCounts>> {
  const requestedAt = new Date().toISOString();
  let lockedAt: string | undefined;
  let file: SourceFile | undefined;
  const run = () => ({
    source: source.name,
    startedAt: lockedAt ?? requestedAt,
    fileUri: file?.uri,
    fileUpdatedAt: file?.updatedAt,
  });
  const saveFlags = { allowMissing: flags.allowMissing ?? false };
  const lockKey = importRunLock(source.name);
  const saveWithRow = <Saved extends object>(
    db: Db,
    status: "succeeded" | "unchanged",
    save: (tx: Db) => Promise<ImportSave<Saved>>,
  ): Promise<Logged<Saved>> =>
    db.transaction(async (tx) => {
      const { counts: saved, refresh } = await save(tx);
      const counts = withPeakMemory(saved);
      const searchRevision = refresh ? await recordSearchChange(tx, refresh) : undefined;
      await logRun(tx, { ...run(), status, counts, searchRevision });
      return counts;
    });

  async function load(db: Db, stage: Stager): Promise<RunOutcome<Counts, UnchangedCounts>> {
    const [locked] = await rows<{ at: string }>(
      db,
      sql`SELECT to_json(clock_timestamp()) AS at FROM pg_advisory_lock(${lockKey})`,
    );
    lockedAt = locked!.at;
    const found = await source.find((noted) => {
      file = noted;
    });
    file = found;
    const { updatedAt } = found;
    const newest = updatedAt && !flags.force && (await newestLoadedFileDate(db, source.name));
    if (updatedAt && newest && updatedAt.getTime() <= newest.getTime()) {
      const { saveUnchanged } = source;
      if (saveUnchanged) await createStaging(db, source.staging);
      const counts = await saveWithRow(db, "unchanged", async (tx) =>
        saveUnchanged
          ? saveUnchanged(tx, found, saveFlags)
          : { counts: {} as UnchangedCounts, refresh: null },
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

export async function searchPublicationStatus(db: Db) {
  const [status] = await rows<{
    revision: string | null;
    published: string | null;
    confirmed: boolean;
    pending: number;
  }>(
    db,
    sql`
    SELECT revision::text, published_revision::text AS published,
      coalesce(generation ~ '^[0-9a-f]{64}$', false) AS confirmed, pending
    FROM (
      SELECT count(*)::int AS pending FROM ${importRun}
      WHERE search_revision IS NOT NULL AND published_at IS NULL
    ) imports LEFT JOIN ${searchPublication} ON true`,
  );
  return status!;
}

// The row lock lasts through commit, so each revision includes the changes before it (decision 165).
async function recordSearchChange(tx: Db, refresh: SearchRefresh): Promise<bigint> {
  const next = sql`${searchPublication.revision} + 1`;
  const [change] = await rows<{ revision: string }>(
    tx,
    sql`
    INSERT INTO ${searchPublication} (id, revision, full_revision)
    VALUES (1, 1, ${refresh === "full" ? 1 : 0})
    ON CONFLICT (id) DO UPDATE SET
      revision = ${next},
      full_revision = ${refresh === "full" ? next : searchPublication.fullRevision}
    RETURNING revision::text`,
  );
  return BigInt(change!.revision);
}

async function logRun(db: Db, run: RunRecord): Promise<void> {
  await db.insert(importRun).values({
    source: run.source,
    status: run.status,
    startedAt: sql`${run.startedAt}::timestamptz`,
    finishedAt: sql`clock_timestamp()`,
    fileUri: run.fileUri ?? null,
    fileUpdatedAt: run.fileUpdatedAt ?? null,
    searchRevision: run.searchRevision,
    counts: run.counts,
    error: run.error ?? null,
  });
}
