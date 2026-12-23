import { sql } from "drizzle-orm";
import { countChanged, readsBefore, rows, writeBefore, type Db } from "@/db/query";
import { deckSubmission } from "@/db/schema";

// Postgres remembers which attempts under a submission ID have started, so a copy that
// reaches another site process, or arrives after a restart, starts nothing. It gets only
// the ID and the time. Drizzle's errors quote the ID, so none leaves this file.

const LIMIT_MS = 1_000;
const SWEEP_EVERY_MS = 10 * 60_000;
const SWEEP_ROWS = 1_000;

const { claimedAt, recoveredAt, id: submissionId } = deckSubmission;
const expired = sql`${claimedAt} <= now() - interval '24 hours'`;

/**
 * `claimed`: this request alone may start the attempt. `used`: it already started
 * somewhere. `uncertain`: Postgres didn't confirm either, so nothing may start.
 */
export type Claim = "claimed" | "used" | "uncertain";

export interface SubmissionAttempt {
  id: string;
  recovery: boolean;
  claim(): Promise<Claim>;
  // Gives back a claim under which nothing started. Does nothing without one.
  release(): Promise<void>;
}

export function submissionAttempt(
  db: () => Db,
  id: string,
  { recovery }: { recovery: boolean },
): SubmissionAttempt {
  let claim: Promise<Claim> | undefined;
  return {
    id,
    recovery,
    claim: () => (claim ??= takeClaim(db, id, recovery)),
    async release() {
      if (!claim || (await claim) !== "claimed") return;
      claim = undefined;
      // A lost release leaves the attempt used, which starts nothing. A recovery also
      // closed the original attempt, so an original never deletes a recovery's row.
      const freed = recovery
        ? sql`UPDATE ${deckSubmission} SET recovered_at = NULL WHERE ${submissionId} = ${id}`
        : sql`DELETE FROM ${deckSubmission} WHERE ${submissionId} = ${id} AND ${recoveredAt} IS NULL`;
      await confirmed((deadline) => writeBefore(db(), deadline, (tx) => tx.execute(freed)));
    },
  };
}

async function takeClaim(db: () => Db, id: string, recovery: boolean): Promise<Claim> {
  const claiming = sql`INSERT INTO ${deckSubmission} (id, recovered_at)
    VALUES (${id}, CASE WHEN ${recovery}::boolean THEN now() END)
    ON CONFLICT (id) DO UPDATE SET recovered_at = excluded.recovered_at,
      claimed_at = CASE WHEN ${expired} THEN now() ELSE ${claimedAt} END
    WHERE ${expired} OR (${recovery}::boolean AND ${recoveredAt} IS NULL)
    RETURNING 1`;
  // The work starts right after this commit, so the commit waits for the disk even where the
  // server's default doesn't.
  const setting = { name: "synchronous_commit", value: "on" };
  const claimed = await confirmed((deadline) =>
    readsBefore(db(), deadline)((tx) => rows(tx, claiming), { setting }),
  );
  // An unconfirmed claim can still have been saved, so it plans the sweep too.
  scheduleSweep(db);
  if (!claimed) return "uncertain";
  return claimed.length > 0 ? "claimed" : "used";
}

// The result, or undefined if Postgres didn't confirm it in time. statement_timeout doesn't
// cover a commit waiting for the disk, so the wait has a timer of its own.
async function confirmed<T>(write: (deadline: number) => Promise<T>): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("late")), LIMIT_MS);
  });
  try {
    return await Promise.race([write(performance.now() + LIMIT_MS), late]);
  } catch (error) {
    console.error(`Deck submissions can't be recorded (${codeOf(error) ?? "timed out"})`);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

function codeOf(error: unknown): string | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const { code } = cause as { code?: unknown };
    if (typeof code === "string") return code;
  }
  return undefined;
}

const KEY = Symbol.for("localcardboard.deckSubmissionSweep");
type WithSweep = typeof globalThis & { [KEY]?: NodeJS.Timeout };

// @internal Tests start each case with no sweep planned.
export function resetSubmissionSweep(): void {
  const holder = globalThis as WithSweep;
  clearTimeout(holder[KEY]);
  delete holder[KEY];
}

// One timer per process, set by a claim and set again until the table is empty. The next
// waits for this one to finish, so sweeps can't pile up.
function scheduleSweep(db: () => Db): void {
  const holder = globalThis as WithSweep;
  const sweep = async () => {
    const left = await sweepSubmissions(db).catch((error: unknown) => {
      console.error(`Expired deck submissions can't be deleted (${codeOf(error) ?? "failed"})`);
      return true;
    });
    delete holder[KEY];
    if (left) scheduleSweep(db);
  };
  holder[KEY] ??= setTimeout(() => void sweep(), SWEEP_EVERY_MS).unref();
}

// Deletes expired submissions and says whether any submission is left. Small batches leave
// the connection to waiting claims in between. A delete lost in a crash is made again.
export async function sweepSubmissions(db: () => Db, batch = SWEEP_ROWS): Promise<boolean> {
  const old = sql`DELETE FROM ${deckSubmission} WHERE id IN (
    SELECT id FROM ${deckSubmission} WHERE ${expired}
    ORDER BY ${claimedAt} LIMIT ${batch} FOR UPDATE SKIP LOCKED) RETURNING 1`;
  const deadline = () => performance.now() + LIMIT_MS;
  let deleted: number;
  do {
    deleted = await writeBefore(db(), deadline(), (tx) => countChanged(tx, old));
  } while (deleted === batch);
  const left = await readsBefore(
    db(),
    deadline(),
  )((tx) => rows(tx, sql`SELECT 1 FROM ${deckSubmission} LIMIT 1`));
  return left.length > 0;
}
