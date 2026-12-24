import { and, desc, eq, lte, max, sql, type SQL } from "drizzle-orm";
import { errorMessage } from "@/lib/error-message";
import { BrakeError } from "@/lib/safety-brake";
import { count, rows, type Db } from "./query";
import { importRun, importStatus, searchPublication } from "./schema";
import { createStaging, type ImportDb, type Stager, type StagingTable } from "./staging";

// How far ahead of the clock a file may be dated. MTGJSON's build date has no time, and a
// machine's clock can run slow.
const MOST_AHEAD_MS = 24 * 60 * 60 * 1000;
const latestDate = () => new Date(Date.now() + MOST_AHEAD_MS);

// A file from further ahead would keep every real one out until its date, so a run that
// loaded one is passed over.
async function newestLoadedFileDate(db: Db, source: string): Promise<Date | null> {
  const [newest] = await db
    .select({ fileUpdatedAt: max(importRun.fileUpdatedAt) })
    .from(importRun)
    .where(
      and(
        eq(importRun.source, source),
        eq(importRun.status, "succeeded"),
        lte(importRun.fileUpdatedAt, latestDate()),
      ),
    );
  return newest?.fileUpdatedAt ?? null;
}

async function isLoaded(
  db: Db,
  source: Pick<ImportSource<SourceFile, never>, "name" | "readAgain">,
  date: Date,
): Promise<boolean> {
  const newest = await newestLoadedFileDate(db, source.name);
  if (!newest || date > newest) return false;
  return date < newest || !(await source.readAgain?.(db, date));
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

/**
 * The ID of a source's newest success whose counts match a JSON path, or 0. A source saves one
 * run at a time, so a later success has a higher ID.
 */
export function newestSuccessWith(db: Db, source: string, path: string): Promise<number> {
  return count(
    db,
    sql`SELECT max(${importRun.id}) AS n FROM ${importRun}
        WHERE ${importRun.source} = ${source} AND ${importRun.status} = 'succeeded'
          AND ${importRun.counts} @? ${path}::text::jsonpath`,
  );
}

/**
 * The newest run ID that a source's loads of a file of this date logged under a count, or 0. A
 * load by an older version logged none and stands in with its own ID.
 */
export function newestRunSeen(db: Db, source: string, date: Date, key: string): Promise<number> {
  const loads = and(
    eq(importRun.source, source),
    eq(importRun.status, "succeeded"),
    eq(importRun.fileUpdatedAt, date),
  );
  return count(
    db,
    sql`SELECT max(coalesce((${importRun.counts}->>${key}::text)::int, ${importRun.id})) AS n
        FROM ${importRun} WHERE ${loads}`,
  );
}

/** The last run of a source to log a problem with each symbol, by the name it was logged under. */
export async function lastProblemRuns(db: Db, source: string): Promise<Map<string, number>> {
  const logged = await rows<{ symbol: string; run: number }>(
    db,
    sql`SELECT problem->>'symbol' AS symbol, max(${importRun.id}) AS run
        FROM ${importRun}, jsonb_array_elements(${importRun.counts}->'problems') AS problem
        WHERE ${importRun.source} = ${source} GROUP BY 1`,
  );
  return new Map(logged.map(({ symbol, run }) => [symbol, run]));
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
  find(note: (file: SourceFile) => void, db: Db): Promise<File>;
  read(file: File, stage: Stager): Promise<void>;
  save(tx: Db, file: File, flags: { allowMissing: boolean }): Promise<ImportSave<Counts>>;
  saveUnchanged?(
    tx: Db,
    file: File,
    flags: { allowMissing: boolean },
  ): Promise<ImportSave<UnchangedCounts>>;
  /** Whether to load the file again though the newest load's had the same date. */
  readAgain?(db: Db, date: Date): Promise<boolean>;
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
  type Outcome = RunOutcome<Counts, UnchangedCounts>;
  let pending: { id: number; outcome: Outcome } | undefined;
  const saveWithRow = <Saved extends object>(
    db: Db,
    save: (tx: Db) => Promise<ImportSave<Saved>>,
    report: (counts: Logged<Saved>) => Outcome,
  ): Promise<Outcome> =>
    db.transaction(async (tx) => {
      const { counts: saved, refresh } = await save(tx);
      const counts = withPeakMemory(saved);
      const outcome = report(counts);
      const searchRevision = refresh ? await recordSearchChange(tx, refresh) : undefined;
      const id = await logRun(tx, { ...run(), status: outcome.status, counts, searchRevision });
      // From here on the connection can fail after Postgres has committed.
      pending = { id, outcome };
      return outcome;
    });

  async function load(db: Db, stage: Stager): Promise<RunOutcome<Counts, UnchangedCounts>> {
    const [locked] = await rows<{ at: string }>(
      db,
      sql`SELECT to_json(clock_timestamp()) AS at FROM pg_advisory_lock(${lockKey})`,
    );
    lockedAt = locked!.at;
    const found = await source.find((noted) => {
      file = noted;
    }, db);
    file = found;
    const { updatedAt } = found;
    if (updatedAt && updatedAt > latestDate()) {
      throw new Error(
        `the file is dated ${updatedAt.toISOString()}, over a day in the future; nothing was changed`,
      );
    }
    if (updatedAt && !flags.force && (await isLoaded(db, source, updatedAt))) {
      const { saveUnchanged } = source;
      if (saveUnchanged) await createStaging(db, source.staging);
      return saveWithRow(
        db,
        async (tx) =>
          saveUnchanged
            ? saveUnchanged(tx, found, saveFlags)
            : { counts: {} as UnchangedCounts, refresh: null },
        (counts) => ({ status: "unchanged", fileUri: found.uri, counts }),
      );
    }

    await createStaging(db, source.staging);
    await source.read(found, stage);
    return saveWithRow(
      db,
      (tx) => source.save(tx, found, saveFlags),
      (counts) => ({ status: "succeeded", fileUri: found.uri, counts }),
    );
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
    const failure = { status: "failed" as const, fileUri: file?.uri, error: message, counts };
    try {
      return await connection.withSession(async (db) => {
        if (pending) {
          // A later import can already hold the lock. A visible row proves the commit.
          await db.execute(sql`SET lock_timeout = '5s'`);
          const saved = sql`SELECT FROM ${importRun} WHERE id = ${pending.id}`;
          if ((await rows(db, saved)).length) return pending.outcome;
          // A missing row proves nothing until the original session has finished.
          await db.execute(sql`SELECT pg_advisory_lock(${lockKey})`);
          if ((await rows(db, saved)).length) return pending.outcome;
          pending = undefined;
        }
        await logRun(db, { ...run(), ...failure });
        return failure;
      });
    } catch (logError) {
      const reason = pending
        ? "The file may have been saved. Check the run log before retrying."
        : "Could not record the failure.";
      return { ...failure, error: `${message}\n${reason} ${errorMessage(logError)}` };
    }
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

// The row lock lasts through commit, so each revision includes the changes before it.
export async function recordSearchChange(tx: Db, refresh: SearchRefresh): Promise<bigint> {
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

async function logRun(db: Db, run: RunRecord): Promise<number> {
  const [logged] = await db
    .insert(importRun)
    .values({
      source: run.source,
      status: run.status,
      startedAt: sql`${run.startedAt}::timestamptz`,
      finishedAt: sql`clock_timestamp()`,
      fileUri: run.fileUri ?? null,
      fileUpdatedAt: run.fileUpdatedAt ?? null,
      searchRevision: run.searchRevision,
      counts: run.counts,
      error: run.error ?? null,
    })
    .returning({ id: importRun.id });
  return logged!.id;
}
