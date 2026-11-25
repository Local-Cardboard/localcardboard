import { eq, sql, type SQLWrapper } from "drizzle-orm";
import type { Db } from "@/db/query";
import { moxfieldPace } from "@/db/schema";

// The moxfield_pace row, taken and released in two short transactions around each call,
// so no connection is held while the call is out (decision 125). Times come from
// clock_timestamp(), the database's clock as each statement runs: one clock for every
// process, and a wait for the row lock doesn't make it stale as now() would be.

// Longer than a call can take: the transport gives up at 5 seconds.
const LEASE_MS = 8_000;

const theRow = eq(moxfieldPace.id, 1);

const msUntil = (time: SQLWrapper) =>
  sql<number>`greatest(0, ceil(extract(epoch FROM ${time} - clock_timestamp()) * 1000))`.mapWith(
    Number,
  );

const msFromNow = (ms: number) => sql`clock_timestamp() + ${ms}::float8 * interval '1 millisecond'`;

type SlotClaim =
  | { ok: true; lease: string }
  | { ok: false; why: "paused" | "in-flight" | "too-soon"; waitMs: number };

export function claimMoxfieldSlot(db: Db): Promise<SlotClaim> {
  return db.transaction(async (tx) => {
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
    // The lease's own time, to the microsecond, is what finishing it matches on.
    const [claimed] = await tx
      .update(moxfieldPace)
      .set({ inFlightUntil: msFromNow(LEASE_MS), updatedAt: sql`clock_timestamp()` })
      .where(theRow)
      .returning({ lease: sql<string>`${moxfieldPace.inFlightUntil}::text` });
    return { ok: true, lease: claimed!.lease };
  });
}

// Clears the lease unless another process took the row after it ran out, and pushes the
// next start and any pause later, never earlier.
export async function finishMoxfieldSlot(
  db: Db,
  lease: string,
  call: { gapMs: number; pauseMs: number; reason: string },
): Promise<void> {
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
