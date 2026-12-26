import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DeadlineExceeded, isAborted, type Db } from "@/db/query";
import { publishedGeneration } from "@/db/search/daemon-client";
import { getDatabaseUrl } from "@/lib/env";
import { hasRealPostgres, openTestDatabase, type TestDatabase } from "./db";

const GEN_A = "a".repeat(64);
const GEN_B = "b".repeat(64);
const GEN_C = "c".repeat(64);

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface PendingQuery {
  generationAtStart: string;
  finish: (generation?: string) => void;
  fail: (error: unknown) => void;
}

// Controlled stand-in for `search_publication` reads. Each SELECT snapshots `currentGeneration`
// at the instant the query starts so tests can prove linearizability across commits.
function controlledPublicationDb(initialGeneration: string, max?: number) {
  let currentGeneration = initialGeneration;
  const queries: PendingQuery[] = [];

  const db = {
    ...(max !== undefined && { $client: { options: { max } } }),
    transaction: async <T>(work: (tx: unknown) => Promise<T>): Promise<T> => {
      const tx = {
        execute: async () => [],
        select: () => ({
          from: () => {
            const gate = deferred<string>();
            const generationAtStart = currentGeneration;
            queries.push({
              generationAtStart,
              finish: (gen = generationAtStart) => gate.resolve(gen),
              fail: (err) => gate.reject(err),
            });
            return gate.promise.then((generation) => [
              { id: 1, revision: 1n, fullRevision: 1n, publishedRevision: 1n, generation },
            ]);
          },
        }),
      };
      return work(tx);
    },
  } as unknown as Db;

  return {
    db,
    queries,
    commit(generation: string) {
      currentGeneration = generation;
    },
  };
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

describe("publishedGeneration next-batch coalescing", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("never gives a caller a generation from a SELECT that started before the caller arrived", async () => {
    const store = controlledPublicationDb(GEN_A, 1);

    const first = publishedGeneration(store.db, performance.now() + 5_000);
    await flushMicrotasks();
    expect(store.queries).toHaveLength(1);

    // A new generation commits while the first SELECT is still in flight.
    store.commit(GEN_B);

    // Callers arriving after the commit must join the next batch, never reuse SELECT #1.
    const secondA = publishedGeneration(store.db, performance.now() + 5_000);
    const secondB = publishedGeneration(store.db, performance.now() + 5_000);
    await flushMicrotasks();
    expect(store.queries).toHaveLength(1);

    // Completing SELECT #1 delivers GEN_A to `first` and launches ONE fresh SELECT #2 for secondA/B.
    store.queries[0]!.finish();
    expect(await first).toBe(GEN_A);
    await flushMicrotasks();
    expect(store.queries).toHaveLength(2);
    expect(store.queries[1]!.generationAtStart).toBe(GEN_B);

    // Another commit after SELECT #2 begins must be seen by a third caller arriving now.
    store.commit(GEN_C);
    const third = publishedGeneration(store.db, performance.now() + 5_000);
    await flushMicrotasks();
    expect(store.queries).toHaveLength(2);

    store.queries[1]!.finish();
    expect(await Promise.all([secondA, secondB])).toEqual([GEN_B, GEN_B]);
    await flushMicrotasks();
    expect(store.queries).toHaveLength(3);
    expect(store.queries[2]!.generationAtStart).toBe(GEN_C);

    store.queries[2]!.finish();
    expect(await third).toBe(GEN_C);
  });

  it("coalesces a 128-caller burst on a 2-connection pool into 3 SELECTs while staying linearizable", async () => {
    const store = controlledPublicationDb(GEN_A, 2);
    const deadline = performance.now() + 5_000;

    // First two callers take the two connection slots (preserving resilience to a silent socket).
    const first = publishedGeneration(store.db, deadline);
    const second = publishedGeneration(store.db, deadline);
    await flushMicrotasks();
    expect(store.queries).toHaveLength(2);

    // A new generation commits before the remaining 126 callers arrive.
    store.commit(GEN_B);
    const burst = Array.from({ length: 126 }, () => publishedGeneration(store.db, deadline));
    await flushMicrotasks();
    expect(store.queries).toHaveLength(2);

    // Finishing the first slot launches ONE single SELECT for all 126 waiters.
    store.queries[0]!.finish();
    expect(await first).toBe(GEN_A);
    await flushMicrotasks();
    expect(store.queries).toHaveLength(3);
    expect(store.queries[2]!.generationAtStart).toBe(GEN_B);

    store.queries[1]!.finish();
    store.queries[2]!.finish();
    expect(await second).toBe(GEN_A);
    expect(await Promise.all(burst)).toEqual(Array(126).fill(GEN_B));
  });

  it("expires an impatient caller at its own deadline without breaking other batch members", async () => {
    const store = controlledPublicationDb(GEN_A, 1);

    // Hold the single slot open.
    const holder = publishedGeneration(store.db, performance.now() + 5_000);
    await flushMicrotasks();
    expect(store.queries).toHaveLength(1);

    // Three waiters join the next batch with different deadlines:
    // - expiresBeforeStart (10 ms): expires before SELECT #2 even starts
    // - expiresMidBatch (50 ms): expires after SELECT #2 starts at 20 ms, before it finishes at 80 ms
    // - patient (5,000 ms): survives and gets the shared batch result
    const expiresBeforeStart = publishedGeneration(store.db, performance.now() + 10);
    const expiresMidBatch = publishedGeneration(store.db, performance.now() + 50);
    const patient = publishedGeneration(store.db, performance.now() + 5_000);
    const beforeStartOutcome = expiresBeforeStart.then(
      () => "resolved",
      (error: unknown) => error,
    );
    const midBatchOutcome = expiresMidBatch.then(
      () => "resolved",
      (error: unknown) => error,
    );

    // At 15 ms, the 10 ms waiter has already timed out without touching the batch.
    await vi.advanceTimersByTimeAsync(15);
    expect(await beforeStartOutcome).toBeInstanceOf(DeadlineExceeded);
    expect(store.queries).toHaveLength(1);

    // At 20 ms, the holder finishes and starts SELECT #2 with the patient waiter's 5,000 ms deadline.
    await vi.advanceTimersByTimeAsync(5);
    store.commit(GEN_B);
    store.queries[0]!.finish();
    expect(await holder).toBe(GEN_A);
    await flushMicrotasks();
    expect(store.queries).toHaveLength(2);

    // At 60 ms, the 50 ms waiter times out at its own deadline while SELECT #2 keeps running.
    await vi.advanceTimersByTimeAsync(40);
    expect(await midBatchOutcome).toBeInstanceOf(DeadlineExceeded);

    // At 80 ms, SELECT #2 finishes and resolves the patient waiter cleanly.
    await vi.advanceTimersByTimeAsync(20);
    store.queries[1]!.finish();
    expect(await patient).toBe(GEN_B);
  });

  it("propagates a failed batch SELECT to its waiters and recovers cleanly on the next call", async () => {
    const store = controlledPublicationDb(GEN_A, 1);
    const holder = publishedGeneration(store.db, performance.now() + 5_000);
    await flushMicrotasks();

    const waiterA = publishedGeneration(store.db, performance.now() + 5_000);
    const waiterB = publishedGeneration(store.db, performance.now() + 5_000);
    const outcomes = Promise.allSettled([waiterA, waiterB]);

    store.queries[0]!.finish();
    expect(await holder).toBe(GEN_A);
    await flushMicrotasks();
    expect(store.queries).toHaveLength(2);

    const lost = Object.assign(new Error("connection lost"), { code: "CONNECTION_CLOSED" });
    store.queries[1]!.fail(lost);
    const settled = await outcomes;
    expect(settled).toEqual([
      { status: "rejected", reason: lost },
      { status: "rejected", reason: lost },
    ]);

    // The next caller starts a fresh SELECT with no lingering poisoned state.
    store.commit(GEN_B);
    const recovered = publishedGeneration(store.db, performance.now() + 5_000);
    await flushMicrotasks();
    expect(store.queries).toHaveLength(3);
    store.queries[2]!.finish();
    expect(await recovered).toBe(GEN_B);
  });
});

describe.runIf(hasRealPostgres)("publishedGeneration when callers leave", () => {
  let database: TestDatabase;
  let other: ReturnType<typeof postgres>;

  beforeAll(async () => {
    database = await openTestDatabase();
    other = postgres(getDatabaseUrl(), { max: 2, onnotice: () => {} });
  });

  afterAll(async () => {
    await other.end();
    await database.close();
  });

  const waitingOnLock = () => other`SELECT 1 FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'`;
  const lockWaits = (count: number) =>
    vi.waitFor(async () => expect(await waitingOnLock()).toHaveLength(count), {
      timeout: 4_000,
      interval: 10,
    });
  // One caller whose read holds the only connection, then two who share the next read.
  const threeCallers = async () => {
    const callers = [1, 2, 3].map(() => {
      const leaving = new AbortController();
      const reading = publishedGeneration(
        database.db,
        performance.now() + 5_000,
        false,
        leaving.signal,
      );
      const outcome = reading.then(
        (generation) => ({ generation }),
        (error: unknown) => (isAborted(error) ? "left" : error),
      );
      return { leave: () => leaving.abort(), outcome };
    });
    await lockWaits(1);
    return callers;
  };

  it("stops a lone caller's read, and keeps a shared read while one caller still waits for it", async () => {
    let callers!: Awaited<ReturnType<typeof threeCallers>>;
    await other.begin(async (tx) => {
      await tx`LOCK TABLE search_publication IN ACCESS EXCLUSIVE MODE`;
      callers = await threeCallers();
      callers[0]!.leave();
      expect(await callers[0]!.outcome).toBe("left");
      // The first read is gone, so the one now waiting is the read the other two share.
      await lockWaits(1);
      callers[1]!.leave();
      expect(await callers[1]!.outcome).toBe("left");
      // Give a wrong cancel time to reach Postgres. The last caller's read must still be there.
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(await waitingOnLock()).toHaveLength(1);
    });
    expect(await callers[2]!.outcome).toHaveProperty("generation");
  });

  it("stops a shared read in Postgres once all its callers left, and reads again afterwards", async () => {
    await other.begin(async (tx) => {
      await tx`LOCK TABLE search_publication IN ACCESS EXCLUSIVE MODE`;
      const callers = await threeCallers();
      callers[0]!.leave();
      expect(await callers[0]!.outcome).toBe("left");
      await lockWaits(1);
      callers[1]!.leave();
      callers[2]!.leave();
      expect(await Promise.all([callers[1]!.outcome, callers[2]!.outcome])).toEqual([
        "left",
        "left",
      ]);
      // The lock is still held, so a read left running would still wait on it.
      await lockWaits(0);
    });
    const [stored] = await other`SELECT count(*)::int AS n FROM search_publication`;
    const again = await publishedGeneration(database.db, performance.now() + 5_000);
    expect(again === undefined || stored!.n === 1).toBe(true);
  });
});
