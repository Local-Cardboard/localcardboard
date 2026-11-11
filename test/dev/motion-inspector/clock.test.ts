import { describe, expect, it } from "vitest";
import { VirtualClock, type RealTime } from "@/dev/motion-inspector/clock";

/** Manual real clock: time only moves when the test says so. */
class FakeReal implements RealTime {
  t = 1000;
  private id = 0;
  timers = new Map<number, { at: number; fn: () => void }>();
  rafs = new Map<number, (ts: number) => void>();
  now = () => this.t;
  dateNow = () => 1_700_000_000_000 + this.t;
  setTimeout = (fn: () => void, ms: number) => {
    const id = ++this.id;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  };
  clearTimeout = (id: number) => void this.timers.delete(id);
  requestAnimationFrame = (fn: (ts: number) => void) => {
    const id = ++this.id;
    this.rafs.set(id, fn);
    return id;
  };
  cancelAnimationFrame = (id: number) => void this.rafs.delete(id);

  advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | null = null;
      for (const entry of this.timers)
        if (entry[1].at <= end && (!next || entry[1].at < next[1].at)) next = entry;
      if (!next) break;
      this.timers.delete(next[0]);
      this.t = next[1].at;
      next[1].fn();
    }
    this.t = end;
  }
  frame() {
    const rafs = this.rafs;
    this.rafs = new Map();
    for (const fn of rafs.values()) fn(this.t);
  }
}

const setup = () => {
  const real = new FakeReal();
  return { real, clock: new VirtualClock(real) };
};

describe("VirtualClock", () => {
  it("tracks real time at 1×", () => {
    const { real, clock } = setup();
    const start = clock.now();
    real.advance(250);
    expect(clock.now() - start).toBe(250);
  });

  it("fires timers in virtual time at 0.5×", () => {
    const { real, clock } = setup();
    clock.setSpeed(0.5);
    let fired = 0;
    clock.setTimeout(() => fired++, 100);
    real.advance(199);
    expect(fired).toBe(0);
    real.advance(1);
    expect(fired).toBe(1);
  });

  it("reschedules a pending timer when the speed changes", () => {
    const { real, clock } = setup();
    let firedAt = -1;
    clock.setTimeout(() => (firedAt = real.t), 100);
    real.advance(50); // 50 virtual ms left
    clock.setSpeed(0.25); // → 200 real ms
    real.advance(500);
    expect(firedAt).toBe(1000 + 50 + 200);
  });

  it("holds timers while frozen and resumes with the remaining time", () => {
    const { real, clock } = setup();
    let firedAt = -1;
    clock.setTimeout(() => (firedAt = real.t), 100);
    real.advance(40);
    clock.setFrozen(true);
    const frozenAt = clock.now();
    real.advance(5000);
    expect(firedAt).toBe(-1);
    expect(clock.now()).toBe(frozenAt);
    clock.setFrozen(false);
    real.advance(60);
    expect(firedAt).toBe(1000 + 40 + 5000 + 60);
  });

  it("repeats intervals at the virtual period", () => {
    const { real, clock } = setup();
    clock.setSpeed(0.5);
    const times: number[] = [];
    const id = clock.setInterval(() => times.push(real.t), 10);
    real.advance(65);
    expect(times).toEqual([1020, 1040, 1060]);
    expect(clock.clearTimer(id)).toBe(true);
    real.advance(100);
    expect(times.length).toBe(3);
  });

  it("passes timer arguments through", () => {
    const { real, clock } = setup();
    let got: unknown[] = [];
    clock.setTimeout((...args: unknown[]) => (got = args), 5, ["a", 2]);
    real.advance(5);
    expect(got).toEqual(["a", 2]);
  });

  it("doesn't own IDs it didn't create", () => {
    const { clock } = setup();
    expect(clock.clearTimer(42)).toBe(false);
    expect(clock.cancelAnimationFrame(42)).toBe(false);
  });

  it("keeps Date.now monotonic, and unique per call while frozen", () => {
    const { real, clock } = setup();
    const a = clock.dateNow();
    clock.setFrozen(true);
    const b = clock.dateNow();
    const c = clock.dateNow();
    expect(b).toBeGreaterThan(a - 1);
    expect(c).toBe(b + 1);
    clock.setFrozen(false);
    real.advance(100);
    // The 1ms-per-call lead is kept, not repeated: it moves on from c.
    expect(clock.dateNow()).toBe(c + 100);
  });

  it("never gives out a Date.now value twice across a freeze, a short run and a freeze (Greptile, #267)", () => {
    const { real, clock } = setup();
    clock.setSpeed(0.1);
    clock.setFrozen(true);
    const seen = new Set<number>();
    for (let i = 0; i < 50; i++) seen.add(clock.dateNow());
    clock.setFrozen(false);
    real.advance(20); // 2 virtual ms at 0.1×
    clock.setFrozen(true);
    for (let i = 0; i < 50; i++) {
      const v = clock.dateNow();
      expect(seen.has(v)).toBe(false);
      seen.add(v);
    }
  });

  it("gives rAF callbacks virtual timestamps and holds them while frozen", () => {
    const { real, clock } = setup();
    clock.setSpeed(0.5);
    const start = clock.now();
    const seen: number[] = [];
    clock.requestAnimationFrame((ts) => seen.push(ts));
    real.advance(100);
    real.frame();
    expect(seen).toEqual([start + 50]);

    clock.setFrozen(true);
    clock.requestAnimationFrame((ts) => seen.push(ts));
    real.advance(100);
    real.frame();
    expect(seen.length).toBe(1);
    clock.setFrozen(false);
    real.advance(16);
    real.frame();
    expect(seen.length).toBe(2);
  });

  it("cancels rAF callbacks", () => {
    const { real, clock } = setup();
    let ran = false;
    const id = clock.requestAnimationFrame(() => (ran = true));
    expect(clock.cancelAnimationFrame(id)).toBe(true);
    real.frame();
    expect(ran).toBe(false);
  });

  it("cancels a callback from an earlier one in the same frame, stepped or not", () => {
    const { real, clock } = setup();
    const ran: string[] = [];
    let b = 0;
    clock.requestAnimationFrame(() => {
      ran.push("a");
      expect(clock.cancelAnimationFrame(b)).toBe(true);
    });
    b = clock.requestAnimationFrame(() => ran.push("b"));
    real.frame();
    expect(ran).toEqual(["a"]);

    clock.setFrozen(true);
    clock.requestAnimationFrame(() => {
      ran.push("c");
      clock.cancelAnimationFrame(b);
    });
    b = clock.requestAnimationFrame(() => ran.push("d"));
    clock.stepFrozen(16);
    expect(ran).toEqual(["a", "c"]);
  });

  it("rejects non-positive speeds", () => {
    const { clock } = setup();
    expect(() => clock.setSpeed(0)).toThrow();
  });

  // ---- timers like the browser's (#272) ----

  it("gives a timer added during a frozen step to the next step, not the same one", () => {
    const { clock } = setup();
    clock.setFrozen(true);
    let runs = 0;
    const again = () => {
      runs++;
      if (runs < 1000) clock.setTimeout(again, 0);
    };
    clock.setTimeout(again, 0);
    clock.stepFrozen(16);
    expect(runs).toBe(1);
    clock.stepFrozen(16);
    expect(runs).toBe(2);
  });

  it("gives back Date.now's lead on unfreeze, so it moves with performance.now", () => {
    const { real, clock } = setup();
    clock.setFrozen(true);
    for (let i = 0; i < 3000; i++) clock.dateNow();
    clock.setFrozen(false);
    const d0 = clock.dateNow();
    const p0 = clock.now();
    real.advance(100);
    expect(clock.dateNow() - d0).toBe(clock.now() - p0);
  });

  it("calls a timer's callback with the global object as this", () => {
    const { real, clock } = setup();
    const seen: unknown[] = [];
    clock.setTimeout(function (this: unknown) {
      seen.push(this);
    }, 1);
    clock.setInterval(function (this: unknown) {
      seen.push(this);
    }, 1);
    real.advance(1);
    clock.setFrozen(true);
    clock.setTimeout(function (this: unknown) {
      seen.push(this);
    }, 1);
    clock.stepFrozen(16);
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(seen.every((t) => t === globalThis)).toBe(true);
  });

  it.each([Infinity, NaN, 2 ** 31, 2 ** 31 + 1, -5])("fires a delay of %s at once", (delay) => {
    const { real, clock } = setup();
    let fired = 0;
    clock.setTimeout(() => fired++, delay);
    real.advance(0);
    expect(fired).toBe(1);
  });

  it("still waits for a delay just under 2³¹ms", () => {
    const { real, clock } = setup();
    let fired = 0;
    clock.setTimeout(() => fired++, 2 ** 31 - 1);
    real.advance(1000);
    expect(fired).toBe(0);
  });

  it("wraps a delay past 2³² like the browser's 32-bit integer", () => {
    const { real, clock } = setup();
    let fired = 0;
    clock.setTimeout(() => fired++, 2 ** 32 + 300);
    real.advance(299);
    expect(fired).toBe(0);
    real.advance(1);
    expect(fired).toBe(1);
  });
});
