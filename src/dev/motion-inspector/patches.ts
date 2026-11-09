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
