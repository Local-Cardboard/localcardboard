import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeDbs, getDb } from "@/db/client";
import { isAborted, isTimedOut, readsBefore, rows, writeBefore, type Db } from "@/db/query";
import { hasRealPostgres } from "./db";

// A stand-in for a postgres.js pool of two connections. It counts the transactions it
// is asked to start and how many run at once, and holds each one until released.
function fakePool() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const seen = { started: 0, running: 0, mostAtOnce: 0 };
  const tx = { execute: () => Promise.resolve([]) };
  const db = {
    $client: { options: { max: 2 } },
    async transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> {
      seen.started++;
      seen.mostAtOnce = Math.max(seen.mostAtOnce, ++seen.running);
      try {
        await held;
        return await work(tx);
      } finally {
        seen.running--;
      }
    },
  };
  return { db: db as unknown as Db, seen, release };
}

afterEach(() => void vi.useRealTimers());

const settled = (read: Promise<unknown>) =>
  read.then(
    (value) => ({ value }),
    (error: unknown) => ({ timedOut: isTimedOut(error) }),
  );

describe("readsBefore on a pool", () => {
  it("runs no more reads at once than the pool has connections", async () => {
    const { db, seen, release } = fakePool();
    const read = readsBefore(db, performance.now() + 10_000);
    const reads = [1, 2, 3, 4].map((n) => settled(read(async () => n)));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen.started).toBe(2);
    release();
    expect(await Promise.all(reads)).toEqual([
      { value: 1 },
      { value: 2 },
      { value: 3 },
      { value: 4 },
    ]);
    expect(seen.mostAtOnce).toBe(2);
    expect(seen.started).toBe(4);
  });

  it("stops a waiting read at its deadline without starting a transaction", async () => {
    const { db, seen, release } = fakePool();
    const read = readsBefore(db, performance.now() + 10_000);
    const first = settled(read(async () => 1));
    const second = settled(read(async () => 2));
    const late = settled(read(async () => 3, { maxMs: 30, setting: { name: "x.y", value: "1" } }));
    expect(await late).toEqual({ timedOut: true });
    release();
    expect(await Promise.all([first, second])).toEqual([{ value: 1 }, { value: 2 }]);
    expect(seen.started).toBe(2);
  });

  it("skips a waiting read whose deadline passed before its timer ran", async () => {
    const { db, seen, release } = fakePool();
    const read = readsBefore(db, performance.now() + 10_000);
    const first = settled(read(async () => 1));
    const second = settled(read(async () => 2));
    const late = settled(read(async () => 3, { maxMs: 30, setting: { name: "x.y", value: "1" } }));
    const next = settled(read(async () => 4));
    // Hold the event loop past the late read's deadline, so its timer can't run before
    // the slots free up.
    const busyUntil = performance.now() + 50;
    while (performance.now() < busyUntil);
    release();
    expect(await Promise.all([first, second, late, next])).toEqual([
      { value: 1 },
      { value: 2 },
      { timedOut: true },
      { value: 4 },
    ]);
    expect(seen.started).toBe(3);
  });
});

describe("a read of a database that stops answering", () => {
  it("ends soon after its deadline, and gives its place back once the database answers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    let answer!: () => void;
    const silent = new Promise<void>((resolve) => (answer = resolve));
    const { db, seen, release } = fakePool();
    release();
    const reading = Array.from({ length: 2 }, () =>
      settled(readsBefore(db, performance.now() + 1_000)(() => silent)),
    );
    const ask = () => settled(readsBefore(db, performance.now() + 1_000)(async () => "read"));
    const waiting = ask();
    await vi.advanceTimersByTimeAsync(1_250);
    expect(await Promise.all([...reading, waiting])).toEqual(Array(3).fill({ timedOut: true }));
    expect(seen).toMatchObject({ started: 2, running: 2 });
    answer();
    expect(await ask()).toEqual({ value: "read" });
    expect(seen).toMatchObject({ started: 3, running: 0 });
  });

  it("still takes a write's answer just after its deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { db, release } = fakePool();
    release();
    const write = async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      return "stored";
    };
    const stored = settled(writeBefore(db, performance.now() + 1_000, write));
    await vi.advanceTimersByTimeAsync(1_100);
    expect(await stored).toEqual({ value: "stored" });
  });
});

describe("writeBefore on a pool", () => {
  it("opens no transaction once its deadline has passed", async () => {
    const { db, seen, release } = fakePool();
    release();
    expect(await settled(writeBefore(db, performance.now(), async () => 1))).toEqual({
      timedOut: true,
    });
    expect(seen.started).toBe(0);
  });
});

describe("abort propagation on a pool", () => {
  it("evicts an aborted waiter from the pool gate before it acquires a connection", async () => {
    const { db, seen, release } = fakePool();
    const first = settled(readsBefore(db, performance.now() + 10_000)(async () => 1));
    const second = settled(readsBefore(db, performance.now() + 10_000)(async () => 2));
    const cancel = new AbortController();
    const aborted = readsBefore(
      db,
      performance.now() + 10_000,
      undefined,
      cancel.signal,
    )(async () => 3);
    const live = settled(readsBefore(db, performance.now() + 10_000)(async () => 4));
    cancel.abort();
    await expect(aborted.catch((error: unknown) => isAborted(error))).resolves.toBe(true);
    release();
    expect(await Promise.all([first, second, live])).toEqual([
      { value: 1 },
      { value: 2 },
      { value: 4 },
    ]);
    expect(seen.started).toBe(3);
  });

  it.runIf(hasRealPostgres)(
    "runs managed single-statement reads in 1 RTT without BEGIN/COMMIT and cancels in-flight queries on abort",
    async () => {
      const db = getDb("shops");
      try {
        const beginSpy = vi.spyOn(db, "transaction");
        const [settings] = await readsBefore(
          db,
          performance.now() + 5_000,
        )((tx) => rows<{ jit: string }>(tx, sql`SELECT current_setting('jit') AS jit`));
        expect(settings).toEqual({ jit: "off" });
        expect(beginSpy).not.toHaveBeenCalled();

        // Cancel a slow query mid-flight via AbortSignal; Postgres must cancel promptly and free the slot.
        const cancel = new AbortController();
        const started = performance.now();
        const slow = readsBefore(
          db,
          performance.now() + 10_000,
          undefined,
          cancel.signal,
        )((tx) => tx.execute(sql`SELECT pg_sleep(5)`));
        setTimeout(() => cancel.abort(), 50);
        await expect(slow.catch((error: unknown) => isAborted(error))).resolves.toBe(true);
        expect(performance.now() - started).toBeLessThan(1_000);

        // Next live read acquires the freed connection right away.
        const after = performance.now();
        const [ok] = await readsBefore(
          db,
          performance.now() + 5_000,
        )((tx) => rows<{ n: number }>(tx, sql`SELECT 1::int AS n`));
        expect(ok).toEqual({ n: 1 });
        expect(performance.now() - after).toBeLessThan(500);
      } finally {
        await closeDbs();
      }
    },
  );
});
