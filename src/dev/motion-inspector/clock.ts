// Virtual clock: performance.now, Date.now, requestAnimationFrame timestamps,
// setTimeout and setInterval all run at `rate` × real time. Frozen = rate 0:
// time stops, timers and rAF callbacks are held until unfreeze.
//
// The class takes its real-time functions as an argument so it can be tested
// with a fake clock; install.ts wires it to `window`.

export interface RealTime {
  now(): number; // real performance.now
  dateNow(): number; // real Date.now
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
  requestAnimationFrame(fn: (ts: number) => void): number;
  cancelAnimationFrame(id: number): void;
}

type Handler = (...args: unknown[]) => void;

interface VirtualTimer {
  id: number;
  handler: Handler;
  args: unknown[];
  due: number; // virtual ms
  interval: number | null; // virtual ms, for setInterval
  realHandle: number | null;
}

// Our IDs start high so they never collide with real browser timer IDs; a
// clearTimeout with an ID we don't own is passed through to the real one.
const ID_BASE = 1_000_000_000;

export class VirtualClock {
  private rate = 1;
  private frozen = false;
  private anchorReal: number;
  private anchorVirtual: number;
  private dateOffset: number;
  private lastDate = -Infinity;
  private lastRafTs = -Infinity;

  private nextId = ID_BASE;
  private timers = new Map<number, VirtualTimer>();
  private rafCallbacks = new Map<number, (ts: number) => void>();
  /** The frame being run, so a callback in it can cancel a later one (dispatchFrame). */
  private dispatching: Map<number, (ts: number) => void> | null = null;
  private afterFrameHooks = new Set<() => void>();
  private rafRealHandle: number | null = null;

  constructor(private readonly real: RealTime) {
    this.anchorReal = real.now();
    this.anchorVirtual = this.anchorReal; // virtual starts equal to real
    this.dateOffset = real.dateNow() - this.anchorReal;
  }

  get speed(): number {
    return this.rate;
  }

  get isFrozen(): boolean {
    return this.frozen;
  }

  private get effectiveRate(): number {
    return this.frozen ? 0 : this.rate;
  }

  /** Virtual performance.now(). Monotonic. */
  now(): number {
    return this.toVirtual(this.real.now());
  }

  /** Map a real timestamp (performance.now domain) to virtual time. */
  toVirtual(realTs: number): number {
    return this.anchorVirtual + (realTs - this.anchorReal) * this.effectiveRate;
  }

  /**
   * Virtual Date.now(). Never goes backwards while running, and while frozen it
   * still increases by 1 per call, so IDs built from Date.now() (Agentation's
   * annotation IDs) stay unique. Unfreezing moves that lead into the offset: Date.now
   * goes on from the last value it gave, at the clock's pace, instead of standing still
   * until virtual time caught up (#272) or going back and giving a value out twice.
   */
  dateNow(): number {
    let v = Math.floor(this.now() + this.dateOffset);
    if (this.frozen) v = Math.max(v, this.lastDate + 1);
    else v = Math.max(v, this.lastDate);
    this.lastDate = v;
    return v;
  }

  setSpeed(rate: number): void {
    if (!(rate > 0)) throw new Error(`speed must be > 0, got ${rate}`);
    if (rate === this.rate) return;
    this.reanchor();
    this.rate = rate;
    this.rescheduleAll();
  }

  setFrozen(frozen: boolean): void {
    if (frozen === this.frozen) return;
    this.reanchor();
    this.frozen = frozen;
    if (!frozen) {
      const lead = this.lastDate - Math.floor(this.now() + this.dateOffset);
      if (lead > 0) this.dateOffset += lead;
    }
    this.rescheduleAll();
    if (!frozen && this.rafCallbacks.size > 0) this.requestRealFrame();
  }

  private reanchor(): void {
    const realNow = this.real.now();
    this.anchorVirtual = this.toVirtual(realNow);
    this.anchorReal = realNow;
  }

  // ---- timers ----

  setTimeout(handler: Handler, delay = 0, args: unknown[] = []): number {
    return this.addTimer(handler, delay, args, false);
  }

  setInterval(handler: Handler, delay = 0, args: unknown[] = []): number {
    return this.addTimer(handler, delay, args, true);
  }

  /** Returns false if the ID isn't one of ours (caller passes it to the real clear). */
  clearTimer(id: number): boolean {
    const t = this.timers.get(id);
    if (!t) return false;
    if (t.realHandle !== null) this.real.clearTimeout(t.realHandle);
    this.timers.delete(id);
    return true;
  }

  get pendingTimers(): number {
    return this.timers.size;
  }

  private addTimer(handler: Handler, delay: number, args: unknown[], repeat: boolean): number {
    // As in browsers: the delay is a 32-bit integer, so Infinity, NaN and 2³¹ are 0, a
    // negative one is 0, and 2³²+300 waits 300.
    const ms = Math.max(0, Number(delay) | 0);
    const id = this.nextId++;
    const timer: VirtualTimer = {
      id,
      handler,
      args,
      due: this.now() + ms,
      // Browsers clamp setInterval(fn, 0); 1ms keeps a slowed loop from spinning.
      interval: repeat ? Math.max(1, ms) : null,
      realHandle: null,
    };
    this.timers.set(id, timer);
    this.schedule(timer);
    return id;
  }

  private schedule(t: VirtualTimer): void {
    if (t.realHandle !== null) {
      this.real.clearTimeout(t.realHandle);
      t.realHandle = null;
    }
    const rate = this.effectiveRate;
    if (rate === 0) return; // held while frozen
    const realDelay = Math.max(0, (t.due - this.now()) / rate);
    t.realHandle = this.real.setTimeout(() => this.fire(t), realDelay);
  }

  private fire(t: VirtualTimer): void {
    t.realHandle = null;
    if (!this.timers.has(t.id)) return;
    if (this.effectiveRate === 0) return;
    // Real timers can fire a hair early; don't run before virtual time arrives.
    if (this.now() < t.due - 0.5) {
      this.schedule(t);
      return;
    }
    if (t.interval !== null) {
      t.due = Math.max(t.due + t.interval, this.now());
      this.schedule(t);
    } else {
      this.timers.delete(t.id);
    }
    t.handler.call(globalThis, ...t.args);
  }

  private rescheduleAll(): void {
    for (const t of this.timers.values()) this.schedule(t);
  }

  /**
   * While frozen: move time forward by `ms` and run what falls due — timers in
   * order, then one round of rAF callbacks — so a frozen page can be stepped
   * frame by frame. Time stays frozen afterwards.
   */
  stepFrozen(ms: number): void {
    if (!this.frozen || !(ms > 0)) return;
    const target = this.anchorVirtual + ms;
    // A timer added during the step waits for the next one: a callback that sets
    // itself again would otherwise run forever inside this step.
    const firstNewId = this.nextId;
    for (;;) {
      let next: VirtualTimer | null = null;
      for (const t of this.timers.values())
        if (t.id < firstNewId && t.due <= target && (!next || t.due < next.due)) next = t;
      if (!next) break;
      this.anchorVirtual = Math.max(this.anchorVirtual, next.due);
      if (next.interval !== null) next.due += next.interval;
      else this.timers.delete(next.id);
      try {
        next.handler.call(globalThis, ...next.args);
      } catch (err) {
        queueMicrotask(() => {
          throw err;
        });
      }
    }
    this.anchorVirtual = target;
    this.anchorReal = this.real.now();
    this.lastRafTs = Math.max(this.lastRafTs, target);
    this.dispatchFrame(target);
  }

  // ---- requestAnimationFrame ----

  requestAnimationFrame(cb: (ts: number) => void): number {
    const id = this.nextId++;
    this.rafCallbacks.set(id, cb);
    if (!this.frozen) this.requestRealFrame();
    return id;
  }

  /** Returns false if the ID isn't one of ours. */
  cancelAnimationFrame(id: number): boolean {
    // A callback may cancel one queued after it in the frame being run.
    const inFrame = this.dispatching?.delete(id) ?? false;
    return this.rafCallbacks.delete(id) || inFrame;
  }

  /** Runs this frame's rAF callbacks; one cancelled by an earlier one doesn't run. */
  private dispatchFrame(ts: number): void {
    const callbacks = this.rafCallbacks;
    this.rafCallbacks = new Map();
    this.dispatching = callbacks;
    // A Map's iteration skips entries deleted before they are reached.
    for (const cb of callbacks.values()) {
      try {
        cb(ts);
      } catch (err) {
        // Match the browser: one failing callback doesn't stop the others.
        queueMicrotask(() => {
          throw err;
        });
      }
    }
    this.dispatching = null;
  }

  /**
   * Run after the page's rAF callbacks each frame they run: JS-driven motion has
   * moved by then, so tool UI that tracks elements (the inspect box) measures this
   * frame's position, not the last one's.
   */
  onAfterFrame(fn: () => void): () => void {
    this.afterFrameHooks.add(fn);
    return () => this.afterFrameHooks.delete(fn);
  }

  private requestRealFrame(): void {
    if (this.rafRealHandle !== null) return;
    this.rafRealHandle = this.real.requestAnimationFrame((realTs) => this.runFrame(realTs));
  }

  private runFrame(realTs: number): void {
    this.rafRealHandle = null;
    if (this.frozen) return; // callbacks stay queued until unfreeze
    // rAF timestamps are the frame start, so they can trail now(); keep them monotonic.
    const ts = Math.max(this.toVirtual(Math.min(realTs, this.real.now())), this.lastRafTs);
    this.lastRafTs = ts;
    this.dispatchFrame(ts);
    for (const fn of this.afterFrameHooks) fn();
  }
}
