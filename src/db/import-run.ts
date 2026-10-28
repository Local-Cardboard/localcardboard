import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "./query";
import { importRun, importStatus } from "./schema";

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

// The counts of the last run of `source` that loaded a file.
export async function lastSucceededCounts(
  db: Db,
  source: string,
): Promise<Record<string, unknown> | null> {
  const [last] = await db
    .select({ counts: importRun.counts })
    .from(importRun)
    .where(and(eq(importRun.source, source), eq(importRun.status, "succeeded")))
    .orderBy(desc(importRun.finishedAt), desc(importRun.id))
    .limit(1);
  return last?.counts ?? null;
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
