import { eq, sql, type SQLWrapper } from "drizzle-orm";
import { DeadlineExceeded, readsBefore, type Db } from "@/db/query";
import { moxfieldPace } from "@/db/schema";

// Times come from clock_timestamp(), the database's clock as each statement runs: one
// clock for every process, and a wait for the row lock doesn't make it stale as now()
// would be.

export const LEASE_MS = 8_000;

const theRow = eq(moxfieldPace.id, 1);

const msUntil = (time: SQLWrapper) =>
  sql<number>`greatest(0, ceil(extract(epoch FROM ${time} - clock_timestamp()) * 1000))`.mapWith(
    Number,
  );

const msFromNow = (ms: number) => sql`clock_timestamp() + ${ms}::float8 * interval '1 millisecond'`;

export type SlotClaim =
  | { ok: true; lease: string }
  | { ok: false; why: "paused" | "in-flight" | "too-soon"; waitMs: number };

/**
 * Reserves the next request, or says how long to wait. Rejects as timed out at `until`. A
 * reservation confirmed after that is returned all the same, so the caller can give it back.
 */
export async function claimMoxfieldSlot(db: Db, until: number): Promise<SlotClaim> {
  let lease: string | undefined;
  const claim = async (tx: Db): Promise<SlotClaim> => {
    await tx.insert(moxfieldPace).values({ id: 1 }).onConflictDoNothing();
    const [row] = await tx
      .select({
        paused: msUntil(moxfieldPace.blockedUntil),
        inFlight: msUntil(moxfieldPace.inFlightUntil),
        tooSoon: msUntil(moxfieldPace.nextAllowedAt),
      })
      .from(moxfieldPace)
      .where(theRow)
      .for("update");
    const { paused, inFlight, tooSoon } = row!;
    if (paused > 0) return { ok: false, why: "paused", waitMs: paused };
    if (inFlight > 0) return { ok: false, why: "in-flight", waitMs: inFlight };
    if (tooSoon > 0) return { ok: false, why: "too-soon", waitMs: tooSoon };
    const [claimed] = await tx
      .update(moxfieldPace)
      .set({ inFlightUntil: msFromNow(LEASE_MS), updatedAt: sql`clock_timestamp()` })
      .where(theRow)
      .returning({ lease: sql<string>`${moxfieldPace.inFlightUntil}::text` });
    // The caller may have stopped waiting, and could no longer give it back. This undoes it.
    if (performance.now() >= until) throw new DeadlineExceeded();
    lease = claimed!.lease;
    return { ok: true, lease };
  };
  try {
    return await readsBefore(db, until)(claim);
  } catch (error) {
    // Our own time limit can pass during the commit, which may still reserve. A commit that
    // Postgres cancels reserves nothing.
    if (lease !== undefined && error instanceof DeadlineExceeded) return { ok: true, lease };
    throw error;
  }
}

export interface SlotEnd {
  gapMs: number;
  pauseMs: number;
  reason: string;
}

/**
 * Frees this reservation and stores the wait after it. It can come late or twice: it never
 * frees another's reservation and never shortens a wait or a pause.
 */
export async function finishMoxfieldSlot(db: Db, lease: string, call: SlotEnd): Promise<void> {
  const { inFlightUntil, nextAllowedAt, blockedUntil } = moxfieldPace;
  await db
    .update(moxfieldPace)
    .set({
      inFlightUntil: sql`CASE WHEN ${inFlightUntil} = ${lease}::timestamptz THEN NULL ELSE ${inFlightUntil} END`,
      nextAllowedAt: sql`greatest(${nextAllowedAt}, ${msFromNow(call.gapMs)})`,
      ...(call.pauseMs > 0 && {
        blockedUntil: sql`greatest(${blockedUntil}, ${msFromNow(call.pauseMs)})`,
      }),
      lastReason: call.reason,
      updatedAt: sql`clock_timestamp()`,
    })
    .where(theRow);
}
