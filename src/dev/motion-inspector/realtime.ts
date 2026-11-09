// Real (unpatched) time functions, saved before the virtual clock patches the
// globals. Our own UI and bookkeeping use these so they ignore speed and freeze.
// Stored on window so an HMR re-run can't save already-patched functions.

import type { RealTime } from "./clock";

export interface RealHandles extends RealTime {
  setInterval(fn: () => void, ms: number): number;
  clearInterval(id: number): void;
  /** Raw setTimeout, for string handlers we pass straight through. */
  rawSetTimeout: typeof window.setTimeout;
  rawSetInterval: typeof window.setInterval;
}

const KEY = "__motionInspectorReal";

function capture(): RealHandles {
  const perf = performance.now.bind(performance);
  const dateNow = Date.now.bind(Date);
  const st = window.setTimeout.bind(window);
  const ct = window.clearTimeout.bind(window);
  const si = window.setInterval.bind(window);
  const ci = window.clearInterval.bind(window);
  const raf = window.requestAnimationFrame.bind(window);
  const caf = window.cancelAnimationFrame.bind(window);
  return {
    now: perf,
    dateNow,
    setTimeout: (fn, ms) => st(fn, ms),
    clearTimeout: (id) => ct(id),
    setInterval: (fn, ms) => si(fn, ms),
    clearInterval: (id) => ci(id),
    requestAnimationFrame: (fn) => raf(fn),
    cancelAnimationFrame: (id) => caf(id),
    rawSetTimeout: st,
    rawSetInterval: si,
  };
}

const w = window as unknown as Record<string, RealHandles | undefined>;
export const realTime: RealHandles = w[KEY] ?? (w[KEY] = capture());
