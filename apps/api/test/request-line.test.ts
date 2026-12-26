import { describe, expect, it } from "vitest";
import { RequestLine } from "@/db/request-line";

describe("RequestLine", () => {
  it("admits monotonic burst arrivals in exact FIFO order and rejects past maxWaiting", async () => {
    const line = new RequestLine(50);
    expect(line.take(1)).toBe(true);
    const ac = new AbortController();
    const base = performance.now();
    const until = base + 60_000;
    const admitted: number[] = [];
    const waits: Promise<boolean>[] = [];

    for (let i = 0; i < 50; i++) {
      const p = line.wait(ac.signal, until, base + i);
      expect(p).not.toBe(false);
      waits.push(
        (p as Promise<boolean>).then((ok) => {
          if (ok) admitted.push(i);
          return ok;
        }),
      );
    }
    // Line is full for a newer arrival.
    expect(line.wait(ac.signal, until, base + 50)).toBe(false);

    for (let i = 0; i < 50; i++) {
      line.release(1);
    }
    expect(await Promise.all(waits)).toEqual(Array(50).fill(true));
    expect(admitted).toEqual(Array.from({ length: 50 }, (_, i) => i));
    line.release(1);
    expect(line.idle).toBe(true);
  });

  it("re-queues an earlier waiter ahead of newer ones, even into a full line, preserving FIFO ties", async () => {
    const line = new RequestLine(3);
    expect(line.take(1)).toBe(true);
    const ac = new AbortController();
    const base = performance.now();
    const until = base + 60_000;
    const order: string[] = [];

    const enqueue = (label: string, since: number) => {
      const waited = line.wait(ac.signal, until, since);
      expect(waited, label).not.toBe(false);
      return (waited as Promise<boolean>).then((ok) => {
        if (ok) order.push(label);
        return ok;
      });
    };

    const waits = [
      enqueue("t10-a", base + 10),
      enqueue("t20", base + 20),
      enqueue("t30", base + 30),
    ];
    // Full for anyone behind the tail.
    expect(line.wait(ac.signal, until, base + 30)).toBe(false);
    expect(line.wait(ac.signal, until, base + 40)).toBe(false);

    // Re-queued waiters with earlier timestamps get in ahead of those behind them.
    waits.push(enqueue("t10-b", base + 10)); // tie with t10-a -> after t10-a, before t20
    waits.push(enqueue("t05", base + 5)); // ahead of everyone
    waits.push(enqueue("t25", base + 25)); // between t20 and t30

    for (let i = 0; i < waits.length; i++) line.release(1);
    expect(await Promise.all(waits)).toEqual(Array(waits.length).fill(true));
    expect(order).toEqual(["t05", "t10-a", "t10-b", "t20", "t25", "t30"]);
    line.release(1);
    expect(line.idle).toBe(true);
  });

  it("handles tail cancellation and full drain cleanly before new arrivals", async () => {
    const line = new RequestLine(2);
    expect(line.take(1)).toBe(true);
    const base = performance.now();
    const until = base + 60_000;
    const keep = new AbortController();
    const tailAbort = new AbortController();
    const order: string[] = [];

    const p1 = (line.wait(keep.signal, until, base + 10) as Promise<boolean>).then((ok) => {
      if (ok) order.push("t10");
      return ok;
    });
    const p2 = line.wait(tailAbort.signal, until, base + 30) as Promise<boolean>;
    // Abort the tail waiter so lastCame exceeds the remaining waiter's timestamp.
    tailAbort.abort();
    expect(await p2).toBe(false);

    // Arrival with since between t10 and aborted t30 appends cleanly behind t10.
    const p3 = (line.wait(keep.signal, until, base + 20) as Promise<boolean>).then((ok) => {
      if (ok) order.push("t20");
      return ok;
    });
    // Line is now full (t10, t20); arrival at t25 (< old aborted t30) has nobody behind it -> refused!
    expect(line.wait(keep.signal, until, base + 25)).toBe(false);

    line.release(1);
    line.release(1);
    expect(await Promise.all([p1, p3])).toEqual([true, true]);
    expect(order).toEqual(["t10", "t20"]);

    // Queue is now empty (drained); a waiter with an earlier timestamp than previous round works.
    const p4 = (line.wait(keep.signal, until, base + 1) as Promise<boolean>).then((ok) => {
      if (ok) order.push("t01");
      return ok;
    });
    line.release(1);
    expect(await p4).toBe(true);
    expect(order).toEqual(["t10", "t20", "t01"]);
    line.release(1);
    expect(line.idle).toBe(true);
  });
});
