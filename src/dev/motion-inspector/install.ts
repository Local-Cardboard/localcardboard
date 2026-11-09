// Side-effect import: create the shared engine, which installs the virtual
// clock. src/instrumentation-client.ts imports this before the app (see there).
import { getSharedEngine } from "./engine";

// Agentation's own toolbar has to keep real time, or annotating a frozen page
// never finishes. It takes the timers it finds when its module loads, and in
// this Next app that is after the clock is patched (its module loads with the
// bar, in the app's bundle). It looks for this state on `window` first, so hand
// it the real timers here, in the shape its getState() builds (agentation 3.1.2,
// dist/index.mjs; `npm run motion:check` covers it).
const w = window as unknown as { __agentation_freeze?: object };
w.__agentation_freeze ??= {
  frozen: false,
  installed: false,
  origSetTimeout: window.setTimeout.bind(window),
  origSetInterval: window.setInterval.bind(window),
  origRAF: window.requestAnimationFrame.bind(window),
  pausedAnimations: [],
  frozenTimeoutQueue: [],
  frozenRAFQueue: [],
};

getSharedEngine();
