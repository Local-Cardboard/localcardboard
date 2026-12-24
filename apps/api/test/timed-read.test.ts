import { afterEach, describe, expect, it, vi } from "vitest";
import { isTimedOut, readsBefore, writeBefore, type Db } from "@/db/query";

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
