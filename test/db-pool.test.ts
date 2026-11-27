import { sql } from "drizzle-orm";
import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { rows } from "@/db/query";
import { hasRealPostgres } from "./db";

// A player's pause between searches keeps the connection warm; a quiet site gives it
// back to the other sessions sharing Postgres (decision 137).
const KEPT_AT_LEAST_MS = 10_000;
const GIVEN_BACK_WITHIN_MS = 30_000;

describe.runIf(hasRealPostgres)("the app's database pool", () => {
  let observer: Sql;

  beforeAll(() => {
    observer = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  });

  afterAll(async () => {
    // close, not end: the pool stays usable for a later file in this worker.
    await getDb().$client.close();
    await observer.end();
  });

  it(
    "closes a connection once it has been idle a while, not during a pause",
    async () => {
      const [backend] = await rows<{ pid: number }>(getDb(), sql`SELECT pg_backend_pid() AS pid`);
      const idleSince = performance.now();
      let idleMs = 0;
      while (idleMs < GIVEN_BACK_WITHIN_MS) {
        const [open] = await observer`SELECT 1 FROM pg_stat_activity WHERE pid = ${backend!.pid}`;
        idleMs = performance.now() - idleSince;
        if (!open) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      expect(idleMs).toBeGreaterThanOrEqual(KEPT_AT_LEAST_MS);
      expect(idleMs).toBeLessThan(GIVEN_BACK_WITHIN_MS);
    },
    GIVEN_BACK_WITHIN_MS + 5_000,
  );
});
