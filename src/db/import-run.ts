import { and, desc, eq, max } from "drizzle-orm";
import type { Db } from "./query";
import { importRun, importStatus } from "./schema";

// A run its safety brake stopped. Nothing was changed; a person checks the drop
// is real, then reruns with --allow-missing. `counts` holds what the run would have
// removed, for its failed run's log.
export class BrakeError extends Error {
  constructor(
    message: string,
    readonly counts: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

// A part of what is stored that a run would take away, e.g. 12 of 200 function tags.
export interface BrakeShare {
  part: number;
  stored: number;
  // What is counted, as the message names it: "sets", "function tags".
  what: string;
}

// The message of a Scryfall run its brake stopped, each share with its percentage:
// "safety brake: 12 of 200 function tags (6.0%) would be removed, so nothing was
// changed. If Scryfall really removed them, rerun with --allow-missing."
export function brakeMessage(shares: readonly BrakeShare[], wouldBe: string): string {
  const each = shares.map(({ part, stored, what }) => {
    const percent = ((part / stored) * 100).toFixed(1);
    return `${part} of ${stored} ${what} (${percent}%)`;
  });
  return (
    `safety brake: ${each.join(" and ")} would be ${wouldBe}, so nothing was changed. ` +
    `If Scryfall really removed them, rerun with --allow-missing.`
  );
}

// The date of the newest file any successful run of `source` loaded, so a file no
// newer is skipped. Unlike the last run's, it can't slip back when a stale or
// forced older file comes along.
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

// A thrown value's message, for the run log and the command's output.
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Logs a run that failed with `error`, before its caller throws it on (decision 34).
export async function logFailedRun(
  db: Db,
  run: Omit<RunRecord, "status" | "error">,
  error: unknown,
): Promise<void> {
  await logRun(db, { ...run, status: "failed", error: errorMessage(error) });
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
