import { and, desc, eq, inArray, max } from "drizzle-orm";
import type { Db } from "./query";
import { importRun, importStatus } from "./schema";

// A run its safety brake stopped. Nothing was changed; a person checks the drop
// is real, then reruns with --allow-missing.
export class BrakeError extends Error {}

// The date of the file the last successful or unchanged run of `source` used, to
// skip a download when nothing changed.
export async function lastLoadedFileDate(db: Db, source: string): Promise<Date | null> {
  const [last] = await db
    .select({ fileUpdatedAt: importRun.fileUpdatedAt })
    .from(importRun)
    .where(and(eq(importRun.source, source), inArray(importRun.status, ["succeeded", "unchanged"])))
    .orderBy(desc(importRun.finishedAt), desc(importRun.id))
    .limit(1);
  return last?.fileUpdatedAt ?? null;
}

// The date of the newest file any successful run of `source` loaded. Unlike the
// last run's, it can't slip back when a stale or forced older file comes along.
export async function newestLoadedFileDate(db: Db, source: string): Promise<Date | null> {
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

export interface RunRecord {
  source: string;
  status: (typeof importStatus.enumValues)[number];
  startedAt: Date;
  fileUri?: string;
  fileUpdatedAt?: Date;
  counts: Record<string, unknown>;
  error?: string;
}

export async function logRun(db: Db, run: RunRecord): Promise<void> {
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
