import { connect, createServer, type Socket } from "node:net";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeDbs, getDb, type PoolName } from "@/db/client";
import {
  canReadAgain,
  DeadlineExceeded,
  isAborted,
  isTimedOut,
  lostConnection,
  markPoolSettings,
  readsBefore,
  rows,
  writeBefore,
  type Db,
} from "@/db/query";
import { getDatabaseUrl } from "@/lib/env";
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

it("times out a read that another's cancel stops as its time ends", async () => {
  const until = performance.now() + 20;
  const transaction = vi.fn(async () => {
    while (performance.now() < until);
    const message = "canceling statement due to user request";
    throw Object.assign(new Error(message), { code: "57014" });
  });
  const db = { $client: { options: { max: 1 } }, transaction } as unknown as Db;
  expect(await settled(readsBefore(db, until)(async () => 1))).toEqual({ timedOut: true });
  expect(transaction).toHaveBeenCalledOnce();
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

describe("a pool whose connections end", () => {
  const closed = () => Object.assign(new Error("closed"), { code: "CONNECTION_CLOSED" });
  // Loses the first transactions at BEGIN, or once their work is done.
  // A promise loses its BEGIN once it settles.
  function endingPool(...losses: ("begin" | "commit" | Promise<void>)[]) {
    let begun = 0;
    const db = {
      $client: { options: { max: 1 } },
      async transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> {
        const loss = losses[begun++];
        if (loss instanceof Promise) await loss;
        if (loss && loss !== "commit") throw closed();
        const done = await work({ execute: () => Promise.resolve([]) });
        if (loss === "commit") throw closed();
        return done;
      },
    } as unknown as Db;
    const renew = vi.fn(async () => true);
    markPoolSettings(db, {}, false, renew);
    return { db, renew, begun: () => begun };
  }
  const soon = () => performance.now() + 1_000;
  // The same pool, where something happens just before each transaction begins.
  const losing = (db: Db, first: () => void) =>
    Object.assign(Object.create(db) as Db, {
      transaction: (...args: Parameters<Db["transaction"]>) => (first(), db.transaction(...args)),
    });

  it("sends a write again only if it was lost before it was sent", async () => {
    const work = vi.fn(async () => "stored");
    const idle = endingPool("begin");
    expect(await writeBefore(idle.db, soon(), work)).toBe("stored");
    expect(work).toHaveBeenCalledOnce();
    expect(idle.renew).toHaveBeenCalledOnce();

    work.mockClear();
    const late = endingPool("commit");
    await expect(writeBefore(late.db, soon(), work)).rejects.toThrow("closed");
    expect(work).toHaveBeenCalledOnce();
    expect(late.begun()).toBe(1);
  });

  it("gives up after the second loss, and gives its place back", async () => {
    const { db, begun } = endingPool("begin", "begin");
    const lost = await writeBefore(db, soon(), async () => 1).catch((e: unknown) => e);
    expect([lostConnection(lost), canReadAgain(lost), begun()]).toEqual([true, false, 2]);
    expect(await writeBefore(db, soon(), async () => 1)).toBe(1);
  });

  it("repeats a request's work once, however many reads it sends later", async () => {
    const { db, begun } = endingPool("commit", "begin");
    const { signal } = new AbortController();
    const read = () => readsBefore(db, soon(), "repeatable read", signal)(async () => 1);
    expect(canReadAgain(await read().catch((e: unknown) => e))).toBe(true);
    expect(canReadAgain(await read().catch((e: unknown) => e))).toBe(false);
    expect(begun()).toBe(2);
  });

  it("repeats every read a request had sent when its connections ended", async () => {
    const { db, renew } = endingPool("begin", "begin");
    (db as { $client?: { options: { max: number } } }).$client = { options: { max: 2 } };
    const { signal } = new AbortController();
    const read = readsBefore(db, soon(), "repeatable read", signal);
    expect(await Promise.all([read(async () => 1), read(async () => 2)])).toEqual([1, 2]);
    expect(renew).toHaveBeenCalledOnce();
  });

  // One write is lost once the other has asked for new connections and gone on.
  it.each([
    { got: "came", renewed: true, times: 1 },
    { got: "didn't come", renewed: false, times: 2 },
  ])("asks for new connections $times time(s) if they $got", async ({ renewed, times }) => {
    let loseLate!: () => void;
    const late = new Promise<void>((resolve) => (loseLate = resolve));
    const { db, renew } = endingPool("begin", late);
    Object.assign(db, { $client: { options: { max: 2 } } });
    renew.mockResolvedValue(renewed);
    const [first, second] = [1, 2].map((n) => writeBefore(db, soon(), async () => n));
    expect(await first).toBe(1);
    loseLate();
    expect(await second).toBe(2);
    expect(renew).toHaveBeenCalledTimes(times);
  });

  it("waits for new connections no longer than its time, and gives its place back", async () => {
    const { db, renew } = endingPool("begin");
    renew.mockReturnValue(new Promise(() => {}));
    const lost = await writeBefore(db, performance.now() + 50, async () => 1).catch(
      (error: unknown) => error,
    );
    expect(isTimedOut(lost)).toBe(true);
    expect(await writeBefore(db, soon(), async () => 2)).toBe(2);
  });

  it("repeats nothing for a request that has left, or whose time is up", async () => {
    const visit = new AbortController();
    const left = endingPool("begin");
    const lostAsItLeft = losing(left.db, () => visit.abort());
    await expect(writeBefore(lostAsItLeft, soon(), async () => 1, visit.signal)).rejects.toThrow();
    expect(left.begun()).toBe(1);

    // The time ran out while Node was busy, so no timer has said so yet.
    const until = performance.now() + 20;
    const late = endingPool("begin");
    const lostTooLate = losing(late.db, () => {
      while (performance.now() < until);
    });
    await expect(writeBefore(lostTooLate, until, async () => 1)).rejects.toThrow();
    expect(late.begun()).toBe(1);
  });
});

describe("abort propagation on a pool", () => {
  it("drops a write that is aborted while every connection is busy, without starting it", async () => {
    const { db, seen, release } = fakePool();
    const busy = [1, 2].map((n) =>
      settled(readsBefore(db, performance.now() + 10_000)(async () => n)),
    );
    const cancel = new AbortController();
    let wrote = false;
    const write = writeBefore(
      db,
      performance.now() + 10_000,
      async () => (wrote = true),
      cancel.signal,
    );
    cancel.abort();
    await expect(write.catch((error: unknown) => isAborted(error))).resolves.toBe(true);
    release();
    expect(await Promise.all(busy)).toEqual([{ value: 1 }, { value: 2 }]);
    expect({ started: seen.started, wrote }).toEqual({ started: 2, wrote: false });
    // The place it waited for is free again.
    expect(await writeBefore(db, performance.now() + 10_000, async () => 3)).toBe(3);
  });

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

describe.runIf(hasRealPostgres)("server-side statement_timeout safety net and wrapClient", () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    await closeDbs();
  });

  it("sets jit=off and per-pool server-side statement_timeout ceilings, even if DATABASE_URL overrides them", async () => {
    const url = getDatabaseUrl();
    const join = url.includes("?") ? "&" : "?";
    vi.stubEnv("DATABASE_URL", `${url}${join}statement_timeout=0&jit=on`);

    const expected: Record<PoolName, string> = {
      main: "30s",
      cards: "1s",
      deck: "5s",
      search: "5s",
      longSearch: "5s",
      suggest: "200ms",
      health: "2s",
      shops: "1s",
      moxfield: "5s",
      publication: "5s",
      claims: "1s",
    };

    for (const [name, timeout] of Object.entries(expected) as [PoolName, string][]) {
      const [found] = await getDb(name).$client`SELECT
        current_setting('jit') AS jit,
        current_setting('statement_timeout') AS timeout`;
      expect(found, name).toEqual({ jit: "off", timeout });
    }
  });

  it("enforces Postgres's server-side statement_timeout on direct 1-RTT reads even if the client deadline is looser", async () => {
    const db = getDb("suggest"); // 200ms server-side statement_timeout ceiling
    const beginSpy = vi.spyOn(db, "transaction");
    const started = performance.now();
    // Caller asks for 5s, so Node's cancelTimer won't fire for 5s; Postgres itself must cancel at 200ms.
    const error = await readsBefore(
      db,
      performance.now() + 5_000,
    )((tx) => tx.execute(sql`SELECT pg_sleep(2)`)).catch((e: unknown) => e);
    const elapsed = performance.now() - started;

    expect(beginSpy).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(DeadlineExceeded);
    expect(isTimedOut(error)).toBe(true);
    expect(elapsed).toBeGreaterThanOrEqual(150);
    expect(elapsed).toBeLessThan(1_000);
  });

  it("keeps moxfield and claims pools inside transactions rather than direct 1-RTT mode", async () => {
    for (const name of ["moxfield", "claims"] as const) {
      const db = getDb(name);
      const beginSpy = vi.spyOn(db, "transaction");
      const [row] = await readsBefore(
        db,
        performance.now() + 2_000,
      )((tx) => rows<{ n: number }>(tx, sql`SELECT 1::int AS n`));
      expect(row).toEqual({ n: 1 });
      expect(beginSpy, name).toHaveBeenCalledTimes(1);
    }
  });

  it("cancels a prepared statement blocked on a lock with zero silent retries and reuses the same connection cleanly", async () => {
    const db = getDb("shops"); // One read at a time opens one connection.
    const [before] = await readsBefore(
      db,
      performance.now() + 2_000,
    )((tx) =>
      rows<{ pid: number; n: string }>(
        tx,
        sql`SELECT pg_backend_pid()::int AS pid, count(*) AS n FROM shop WHERE id >= ${0}`,
      ),
    );
    const backendPid = before!.pid;

    const locker = postgres(getDatabaseUrl(), { max: 2, onnotice: () => {} });
    try {
      await locker.begin(async (tx) => {
        await tx`LOCK TABLE shop IN ACCESS EXCLUSIVE MODE`;
        const cancel = new AbortController();
        const started = performance.now();
        // Same parameterized prepared query blocked during Bind on the lock.
        const blocked = readsBefore(
          db,
          performance.now() + 1_000,
          undefined,
          cancel.signal,
        )((readTx) =>
          rows<{ pid: number; n: string }>(
            readTx,
            sql`SELECT pg_backend_pid()::int AS pid, count(*) AS n FROM shop WHERE id >= ${0}`,
          ),
        );
        const settled = blocked.catch((e: unknown) => e);
        await vi.waitFor(async () => {
          const [row] = await locker`SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE pid = ${backendPid} AND wait_event_type = 'Lock'`;
          expect(row?.n).toBe(1);
        });
        cancel.abort();
        const err = await settled;
        expect(isAborted(err)).toBe(true);
        expect(performance.now() - started).toBeLessThan(500);
        // Zero silent retry: backend is immediately idle, not waiting on Lock again.
        const [active] = await locker`SELECT state, wait_event_type FROM pg_stat_activity
          WHERE pid = ${backendPid}`;
        expect(active).toEqual({ state: "idle", wait_event_type: "Client" });
      });
    } finally {
      await locker.end();
    }

    // Immediate next prepared query runs on the exact same pooled connection with clean protocol state.
    const [after] = await readsBefore(
      db,
      performance.now() + 2_000,
    )((tx) =>
      rows<{ pid: number; n: string }>(
        tx,
        sql`SELECT pg_backend_pid()::int AS pid, count(*) AS n FROM shop WHERE id >= ${0}`,
      ),
    );
    expect(after!.pid).toBe(backendPid);
    expect(after!.n).toBe(before!.n);
  });

  it("repeats a live read lost to 57P01 or ECONNRESET once, without leaking the pool slot", async () => {
    // 1. 57P01 via pg_terminate_backend on a live query vs an aborted query.
    const db = getDb("shops");
    const admin = postgres(getDatabaseUrl(), { max: 1, onnotice: () => {} });
    try {
      const [first] = await readsBefore(
        db,
        performance.now() + 2_000,
      )((tx) => rows<{ pid: number }>(tx, sql`SELECT pg_backend_pid()::int AS pid`));
      // A session that was told to end can still look active, so each is ended only once.
      const told: number[] = [];
      const endReader = () =>
        vi.waitFor(async () => {
          const ended = await admin`SELECT pid, pg_terminate_backend(pid) FROM pg_stat_activity
            WHERE datname = current_database() AND state = 'active' AND query LIKE '%lost read%'
              AND pid <> pg_backend_pid() AND pid <> ALL(${told}::int[])`;
          expect(ended).toHaveLength(1);
          told.push(ended[0]!.pid as number);
        });
      const sleep = () =>
        readsBefore(
          db,
          performance.now() + 2_000,
        )((tx) =>
          rows<{ pid: number }>(
            tx,
            sql`SELECT pg_backend_pid()::int AS pid, pg_sleep(0.3) AS "lost read"`,
          ),
        );
      const liveSleep = sleep();
      await endReader();
      expect((await liveSleep)[0]!.pid).not.toBe(first!.pid);

      // A read lost twice reports it, never as aborted.
      const lostSleep = sleep().catch((e: unknown) => e);
      await endReader();
      await endReader();
      const liveErr = await lostSleep;
      expect(lostConnection(liveErr)).toBe(true);
      expect(canReadAgain(liveErr)).toBe(false);
      expect(isAborted(liveErr)).toBe(false);

      // Pool reconnects cleanly on the next read.
      const [second] = await readsBefore(
        db,
        performance.now() + 2_000,
      )((tx) => rows<{ pid: number }>(tx, sql`SELECT pg_backend_pid()::int AS pid`));
      expect(second!.pid).not.toBe(first!.pid);

      // Terminated backend while caller also aborts settles cleanly without hanging or leaking slot.
      const cancel = new AbortController();
      const abortedSleep = readsBefore(
        db,
        performance.now() + 2_000,
        undefined,
        cancel.signal,
      )((tx) => tx.execute(sql`SELECT pg_sleep(0.8)`)).catch((e: unknown) => e);
      await vi.waitFor(async () => {
        const [row] = await admin`SELECT state FROM pg_stat_activity WHERE pid = ${second!.pid}`;
        expect(row?.state).toBe("active");
      });
      cancel.abort();
      await admin`SELECT pg_terminate_backend(${second!.pid})`;
      const abortedErr = await abortedSleep;
      expect(isAborted(abortedErr) || lostConnection(abortedErr)).toBe(true);

      // The cancel and the terminate race. When the cancel wins, the read settles as aborted
      // and its connection is idle in the pool before Postgres closes it. A read sent in that
      // gap dies with it and is repeated.
      const [recovered] = await readsBefore(
        db,
        performance.now() + 2_000,
      )((tx) =>
        rows<{ n: number; pid: number }>(tx, sql`SELECT 1::int AS n, pg_backend_pid()::int AS pid`),
      );
      expect(recovered!.n).toBe(1);
      expect(recovered!.pid).not.toBe(second!.pid);
      expect(db.$client.stats).toMatchObject({ connections: 1, leased: 0, waiting: 0 });
    } finally {
      await admin.end();
    }

    // 2. Real TCP reset (ECONNRESET / CONNECTION_CLOSED) through a loopback proxy.
    await closeDbs();
    const baseUrl = getDatabaseUrl();
    const { path, host, port } = getDb().$client.options;
    await closeDbs();
    const clientSockets = new Set<Socket>();
    const serverSockets = new Set<Socket>();
    const proxy = createServer((clientSocket) => {
      const serverSocket = path ? connect(path) : connect(port[0]!, host[0]!);
      clientSockets.add(clientSocket);
      serverSockets.add(serverSocket);
      clientSocket.pipe(serverSocket);
      serverSocket.pipe(clientSocket);
      const drop = () => {
        clientSockets.delete(clientSocket);
        serverSockets.delete(serverSocket);
        clientSocket.destroy();
        serverSocket.destroy();
      };
      clientSocket.on("error", drop).on("close", drop);
      serverSocket.on("error", drop).on("close", drop);
    });
    const resetClients = () => {
      for (const s of clientSockets) s.resetAndDestroy();
      for (const s of serverSockets) s.destroy();
    };
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const proxyPort = (proxy.address() as { port: number }).port;
    const parsed = new URL(baseUrl);
    const auth = parsed.username
      ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ""}@`
      : "";
    vi.stubEnv("DATABASE_URL", `postgresql://${auth}127.0.0.1:${proxyPort}${parsed.pathname}`);

    try {
      const proxied = getDb("shops");
      const [ok] = await readsBefore(
        proxied,
        performance.now() + 2_000,
      )((tx) => rows<{ n: number }>(tx, sql`SELECT 1::int AS n`));
      expect(ok).toEqual({ n: 1 });

      // A live query hit by a TCP RST is repeated over a new connection.
      let sent = 0;
      const sleeping = readsBefore(
        proxied,
        performance.now() + 2_000,
      )((tx) => {
        sent++;
        return rows<{ n: number }>(tx, sql`SELECT 1::int AS n FROM pg_sleep(0.3)`);
      });
      setTimeout(resetClients, 40);
      expect(await sleeping).toEqual([{ n: 1 }]);
      expect(sent).toBe(2);

      // Next read reconnects cleanly over the proxy.
      const [afterReset] = await readsBefore(
        proxied,
        performance.now() + 2_000,
      )((tx) => rows<{ n: number }>(tx, sql`SELECT 1::int AS n`));
      expect(afterReset).toEqual({ n: 1 });

      // TCP RST simultaneous with abort settles cleanly and does not leak the pool slot.
      const cancel = new AbortController();
      const abortedReset = readsBefore(
        proxied,
        performance.now() + 2_000,
        undefined,
        cancel.signal,
      )((tx) => tx.execute(sql`SELECT pg_sleep(0.8)`));
      setTimeout(() => {
        resetClients();
        cancel.abort();
      }, 40);
      const abortedResetErr = await abortedReset.catch((e: unknown) => e);
      expect(lostConnection(abortedResetErr) || isAborted(abortedResetErr)).toBe(true);

      const [afterAbortedReset] = await readsBefore(
        proxied,
        performance.now() + 2_000,
      )((tx) => rows<{ n: number }>(tx, sql`SELECT 1::int AS n`));
      expect(afterAbortedReset).toEqual({ n: 1 });
    } finally {
      await closeDbs();
      for (const s of clientSockets) s.destroy();
      for (const s of serverSockets) s.destroy();
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
    }
  });

  it("handles concurrent cancel + timeout race at the exact deadline boundary cleanly", async () => {
    const db = getDb("shops");
    // Run several boundary races where abort fires right at the deadline.
    for (let i = 0; i < 6; i++) {
      const cancel = new AbortController();
      const budgetMs = 40;
      const run = readsBefore(
        db,
        performance.now() + budgetMs,
        undefined,
        cancel.signal,
      )((tx) => tx.execute(sql`SELECT pg_sleep(0.5)`));
      setTimeout(() => cancel.abort(), budgetMs + (i % 3) - 1);
      const err = await run.catch((e: unknown) => e);
      expect(isAborted(err) || isTimedOut(err)).toBe(true);
    }
    // Pool gate is healthy after all boundary races.
    const [ok] = await readsBefore(
      db,
      performance.now() + 2_000,
    )((tx) => rows<{ n: number }>(tx, sql`SELECT 1::int AS n`));
    expect(ok).toEqual({ n: 1 });
  });

  it("produces zero unhandled rejections when signal aborts synchronously before or during execute", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const db = getDb("shops");
      // 1. Pre-aborted signal on direct read.
      const pre = new AbortController();
      pre.abort();
      const err1 = await readsBefore(
        db,
        performance.now() + 2_000,
        undefined,
        pre.signal,
      )((tx) => tx.execute(sql`SELECT 1`)).catch((e: unknown) => e);
      expect(isAborted(err1)).toBe(true);

      // 2. Abort synchronously inside callback BEFORE execute() runs.
      const beforeExec = new AbortController();
      const err2 = await readsBefore(
        db,
        performance.now() + 2_000,
        undefined,
        beforeExec.signal,
      )((tx) => {
        beforeExec.abort();
        return tx.execute(sql`SELECT 1`);
      }).catch((e: unknown) => e);
      expect(isAborted(err2)).toBe(true);

      // 3. Abort synchronously IMMEDIATELY AFTER execute() starts (before awaiting).
      const duringExec = new AbortController();
      const err3 = await readsBefore(
        db,
        performance.now() + 2_000,
        undefined,
        duringExec.signal,
      )((tx) => {
        const pending = tx.execute(sql`SELECT pg_sleep(0.5)`);
        duringExec.abort();
        return pending;
      }).catch((e: unknown) => e);
      expect(isAborted(err3)).toBe(true);

      // 4. Synchronous throw inside direct callback.
      const boom = new Error("sync boom");
      const err4 = await readsBefore(
        db,
        performance.now() + 2_000,
      )(() => {
        throw boom;
      }).catch((e: unknown) => e);
      expect(err4).toBe(boom);

      // Give microtasks/timers a chance to surface any unhandled rejection.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(unhandled).toEqual([]);

      // Pool gate still works cleanly.
      const [ok] = await readsBefore(
        db,
        performance.now() + 2_000,
      )((tx) => rows<{ n: number }>(tx, sql`SELECT 1::int AS n`));
      expect(ok).toEqual({ n: 1 });
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
