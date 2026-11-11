// Global patches: route page time through the virtual clock, and hook
// Element.prototype.animate so new Web Animations get the current speed
// before their first frame.

import type { VirtualClock } from "./clock";
import { realTime } from "./realtime";

type AnyFn = (...args: never[]) => unknown;

interface PatchSet {
  performanceNow: () => number;
  dateNow: () => number;
  setTimeout: AnyFn;
  setInterval: AnyFn;
  clearTimeout: AnyFn;
  clearInterval: AnyFn;
  requestAnimationFrame: AnyFn;
  cancelAnimationFrame: AnyFn;
}

export interface TimePatches {
  /** Re-apply any patch that something else replaced. Returns names re-applied. */
  ensure(): string[];
}

export function installTimePatches(clock: VirtualClock): TimePatches {
  const clear = (id: number | undefined) => {
    if (id === undefined || id === null) return;
    if (!clock.clearTimer(Number(id))) realTime.clearTimeout(id as number);
  };
  const patches: PatchSet = {
    performanceNow: () => clock.now(),
    dateNow: () => clock.dateNow(),
    setTimeout: ((handler: TimerHandler, ms?: number, ...args: unknown[]) =>
      typeof handler === "string"
        ? realTime.rawSetTimeout(handler, ms)
        : clock.setTimeout(handler as (...a: unknown[]) => void, ms, args)) as AnyFn,
    setInterval: ((handler: TimerHandler, ms?: number, ...args: unknown[]) =>
      typeof handler === "string"
        ? realTime.rawSetInterval(handler, ms)
        : clock.setInterval(handler as (...a: unknown[]) => void, ms, args)) as AnyFn,
    clearTimeout: clear as AnyFn,
    clearInterval: clear as AnyFn,
    requestAnimationFrame: ((cb: FrameRequestCallback) => clock.requestAnimationFrame(cb)) as AnyFn,
    cancelAnimationFrame: ((id: number) => {
      if (!clock.cancelAnimationFrame(id)) realTime.cancelAnimationFrame(id);
    }) as AnyFn,
  };

  const w = window as unknown as Record<string, unknown>;
  const apply = (): string[] => {
    const fixed: string[] = [];
    if (performance.now !== patches.performanceNow) {
      performance.now = patches.performanceNow;
      fixed.push("performance.now");
    }
    if (Date.now !== patches.dateNow) {
      Date.now = patches.dateNow;
      fixed.push("Date.now");
    }
    for (const name of [
      "setTimeout",
      "setInterval",
      "clearTimeout",
      "clearInterval",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ] as const) {
      if (w[name] !== patches[name]) {
        w[name] = patches[name];
        fixed.push(name);
      }
    }
    return fixed;
  };
  apply();
  return { ensure: apply };
}

/**
 * Libraries that start Web Animations from their own clock (Motion sets
 * `animation.startTime = performance.now()`-based time) must see the
 * document timeline in virtual time too, or after any slow-motion their
 * animations start in the past and finish instantly. So for page animations
 * on the document timeline, `document.timeline.currentTime` and
 * `Animation.startTime` read and write virtual time.
 */
export function patchAnimationTimeline(
  clock: VirtualClock,
  isPageAnimation: (anim: Animation) => boolean,
): void {
  const proto = Animation.prototype as Animation & { __motionInspectorTimeline?: boolean };
  if (proto.__motionInspectorTimeline) return;
  const startDesc = Object.getOwnPropertyDescriptor(Animation.prototype, "startTime");
  let tlProto: object | null = Object.getPrototypeOf(document.timeline);
  let tlDesc: PropertyDescriptor | undefined;
  while (tlProto && !(tlDesc = Object.getOwnPropertyDescriptor(tlProto, "currentTime")))
    tlProto = Object.getPrototypeOf(tlProto);
  if (!startDesc?.get || !startDesc.set || !tlDesc?.get || !tlProto) return;
  const startGet = startDesc.get;
  const startSet = startDesc.set;
  const tlGet = tlDesc.get;
  const realTimelineNow = () => tlGet.call(document.timeline) as number | null;
  const applies = (anim: Animation) => anim.timeline === document.timeline && isPageAnimation(anim);

  Object.defineProperty(tlProto, "currentTime", {
    ...tlDesc,
    get(this: AnimationTimeline) {
      const real = tlGet.call(this) as number | null;
      return this === document.timeline && typeof real === "number" ? clock.toVirtual(real) : real;
    },
  });

  Object.defineProperty(Animation.prototype, "startTime", {
    ...startDesc,
    get(this: Animation) {
      const s = startGet.call(this) as number | null;
      const tr = realTimelineNow();
      if (typeof s !== "number" || typeof tr !== "number" || !applies(this)) return s;
      // Real elapsed since start × speed = virtual elapsed.
      return clock.toVirtual(tr) - (tr - s) * clock.speed;
    },
    set(this: Animation, value: number | null) {
      const tr = realTimelineNow();
      if (typeof value !== "number" || typeof tr !== "number" || !applies(this)) {
        startSet.call(this, value);
        return;
      }
      startSet.call(this, tr - (clock.toVirtual(tr) - value) / clock.speed);
    },
  });
  proto.__motionInspectorTimeline = true;
}

export function hookElementAnimate(onCreate: (anim: Animation) => void): void {
  const proto = Element.prototype as Element & { __motionInspectorAnimate?: boolean };
  if (proto.__motionInspectorAnimate) return;
  const original = proto.animate;
  proto.animate = function animate(this: Element, ...args: Parameters<Element["animate"]>) {
    const anim = original.apply(this, args);
    try {
      onCreate(anim);
    } catch (err) {
      console.warn("[motion-inspector] animate hook failed", err);
    }
    return anim;
  };
  proto.__motionInspectorAnimate = true;
}

// ---- An animation's playbackRate: the page's value, and the browser's (#271) ----
//
// The browser runs a page animation at (the page's rate) × (our speed), so the
// engine writes that product to `playbackRate`. A page that sets `playbackRate` or
// calls `updatePlaybackRate` itself means its own rate, so these patches keep what
// the page wrote as the base (the engine's `baseRate`) and hand the browser
// base × speed; a page that reads `playbackRate` gets its own value back.
// `applied` is the speed the browser's rate was last made for, so the page's
// value is `rate / applied` even when the browser changed it itself (`reverse()`).

interface RateConfig {
  speed(): number;
  isPageAnimation(anim: Animation): boolean;
  base: WeakMap<Animation, number>;
  applied: WeakMap<Animation, number>;
  /** Animations with an `updatePlaybackRate` the browser hasn't applied yet. */
  unsettled: WeakSet<Animation>;
}

interface RateOriginals {
  get: () => number;
  set: (value: unknown) => void;
  update: (value: number) => void;
  config: RateConfig | null;
}

type RateProto = Animation & { __motionInspectorRate?: RateOriginals };

const RATE_EPSILON = 1e-9;

/** The rate the browser runs the animation at (the page's rate × our speed). */
export function rawPlaybackRate(anim: Animation): number {
  const o = (Animation.prototype as RateProto).__motionInspectorRate;
  return o ? o.get.call(anim) : anim.playbackRate;
}

export interface PlaybackRatePatch {
  /** The browser's rate for the animation, not the page's. */
  raw(anim: Animation): number;
  /** Set the browser's rate (what the page reads is unchanged). */
  setRaw(anim: Animation, rate: number): void;
  /** False while an `updatePlaybackRate` the page made waits for the browser to apply it. */
  settled(anim: Animation): boolean;
}

export function patchPlaybackRate(config: Omit<RateConfig, "unsettled">): PlaybackRatePatch | null {
  const proto = Animation.prototype as RateProto;
  const full: RateConfig = { ...config, unsettled: new WeakSet() };
  let o = proto.__motionInspectorRate;
  if (!o) {
    const desc = Object.getOwnPropertyDescriptor(Animation.prototype, "playbackRate");
    const update = Animation.prototype.updatePlaybackRate;
    if (!desc?.get || !desc.set || !update) return null;
    const orig: RateOriginals = {
      get: desc.get as () => number,
      set: desc.set as (value: unknown) => void,
      update: update as (value: number) => void,
      config: null,
    };
    o = orig;
    // The page's rate for an animation we scale, or null for anything else.
    // Only animations the engine scaled have a base, so this needs no page-animation test.
    const pageValue = (anim: Animation, c: RateConfig, raw: number): number | null => {
      const base = c.base.get(anim);
      const applied = c.applied.get(anim);
      if (base === undefined || applied === undefined) return null;
      return Math.abs(raw - base * applied) <= RATE_EPSILON ? base : raw / applied;
    };
    // A page's value as a finite number, or null to let the browser handle (or reject) it.
    const finite = (anim: Animation, c: RateConfig | null, value: unknown): number | null => {
      if (!c || !c.isPageAnimation(anim)) return null;
      const n = Number(value);
      return Number.isFinite(n) && Number.isFinite(n * c.speed()) ? n : null;
    };
    Object.defineProperty(Animation.prototype, "playbackRate", {
      ...desc,
      get(this: Animation) {
        const raw = orig.get.call(this);
        const c = orig.config;
        return (c && pageValue(this, c, raw)) ?? raw;
      },
      set(this: Animation, value: unknown) {
        const c = orig.config;
        const n = finite(this, c, value);
        if (!c || n === null) {
          orig.set.call(this, value);
          return;
        }
        const speed = c.speed();
        orig.set.call(this, n * speed);
        c.unsettled.delete(this);
        c.base.set(this, n);
        c.applied.set(this, speed);
      },
    });
    Object.defineProperty(Animation.prototype, "updatePlaybackRate", {
      configurable: true,
      writable: true,
      value: function updatePlaybackRate(this: Animation, value: number) {
        const c = orig.config;
        const n = finite(this, c, value);
        if (!c || n === null) {
          orig.update.call(this, value);
          return;
        }
        const speed = c.speed();
        orig.update.call(this, n * speed);
        c.base.set(this, n);
        c.applied.set(this, speed);
        c.unsettled.add(this);
      },
    });
    proto.__motionInspectorRate = orig;
  }
  o.config = full;
  const read = o;
  return {
    raw: (anim) => read.get.call(anim),
    setRaw: (anim, rate) => {
      full.unsettled.delete(anim);
      const finishedAt = anim.playState === "finished" ? anim.currentTime : null;
      read.set.call(anim, rate);
      // Setting the rate should keep the time. For a finished animation Chromium 156
      // sometimes works the time out again from the start time at the new rate, and a
      // transition that ended long ago runs once more (a font-size transition did, in
      // about one speed change in three after a take). Putting it back at its end and
      // reading its state, which makes the browser settle it as finished now, stopped
      // that in 28 runs; the write alone did not.
      if (finishedAt !== null) {
        anim.currentTime = finishedAt;
        void anim.playState;
      }
    },
    settled: (anim) => {
      if (!full.unsettled.has(anim)) return true;
      // Nothing pending: the browser applied the rate, or dropped it (cancel()).
      if (!anim.pending) {
        full.unsettled.delete(anim);
        return true;
      }
      const base = full.base.get(anim);
      const applied = full.applied.get(anim);
      if (
        base !== undefined &&
        applied !== undefined &&
        Math.abs(read.get.call(anim) - base * applied) <= RATE_EPSILON
      ) {
        full.unsettled.delete(anim);
        return true;
      }
      return false;
    },
  };
}

/**
 * Tell the engine when the page itself calls `pause()` or `play()`, so a freeze
 * doesn't undo it on unfreeze. The engine's own calls come through here too; it
 * records an animation it paused only after pausing it.
 */
export function hookPageControl(onCall: (anim: Animation) => void): void {
  const proto = Animation.prototype as Animation & {
    __motionInspectorControl?: { onCall: (anim: Animation) => void };
  };
  if (proto.__motionInspectorControl) {
    proto.__motionInspectorControl.onCall = onCall; // a new engine after a hot reload
    return;
  }
  const hook = { onCall };
  proto.__motionInspectorControl = hook;
  for (const name of ["pause", "play"] as const) {
    const original = Animation.prototype[name];
    Animation.prototype[name] = function (this: Animation) {
      original.call(this);
      try {
        hook.onCall(this);
      } catch (err) {
        console.warn("[motion-inspector] page control hook failed", err);
      }
    };
  }
}
