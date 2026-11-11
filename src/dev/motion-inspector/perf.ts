// Performance facts for the export: long frames (LoAF), refresh rate, dropped
// frames, and what each animated property costs the browser. Pure helpers.

export type PropertyCost = "composite" | "paint" | "layout" | "custom" | "unknown";

const COMPOSITE = new Set([
  "transform",
  "opacity",
  "translate",
  "rotate",
  "scale",
  "filter",
  "backdrop-filter",
]);
const PAINT =
  /^(color|background(-color|-image|-position|-size)?|border(-(top|right|bottom|left))?-color|box-shadow|text-shadow|outline(-color|-offset|-width)?|border(-(top|bottom)-(left|right))?-radius|clip-path|mask(-.+)?|visibility|fill|stroke(-.+)?|text-decoration-color|caret-color|stop-color)$/;
const LAYOUT =
  /^(width|height|(min|max)-(width|height)|top|right|bottom|left|inset(-.+)?|margin(-.+)?|padding(-.+)?|border(-(top|right|bottom|left))?-width|font-size|font-weight|line-height|letter-spacing|word-spacing|gap|row-gap|column-gap|grid(-.+)?|flex(-.+)?|order|aspect-ratio|display|position|transform-origin)$/;

/** What animating a CSS property costs per frame in Chromium. */
export function propertyCost(property: string): PropertyCost {
  if (property.startsWith("--")) return "custom";
  if (COMPOSITE.has(property)) return "composite";
  if (PAINT.test(property)) return "paint";
  if (LAYOUT.test(property)) return "layout";
  return "unknown";
}

export function costLabel(property: string, jsDriven: boolean): string {
  const cost = propertyCost(property);
  const base =
    cost === "custom"
      ? "custom property: cost depends on where it's used"
      : cost === "unknown"
        ? "cost unknown"
        : cost;
  // JS-driven motion writes styles on the main thread every frame, whatever the property.
  return jsDriven ? `${base}, JS-driven on the main thread` : base;
}

export interface LongFrame {
  /** Frame-relative ms (recording time, or ms from the frame origin). */
  at: number;
  duration: number;
  blocking: number;
  script: string | null;
}

export interface DroppedCluster {
  at: number;
  frames: number;
  span: number;
}

export interface PerfSummary {
  tier: "LoAF" | "long-task" | "no long-frame API";
  /** Speed now (live), or at the end of a take. */
  speed: number;
  /** A take: every speed it was recorded at, in the order it first used them. */
  speeds?: number[];
  live: boolean;
  refreshHz: number | null;
  longFrames: LongFrame[];
  /** Null when frames weren't measured (live frames). */
  dropped: DroppedCluster[] | null;
  /** Largest gap between recorded frames (recording ms), for the brief sampling note. */
  maxFrameGap: number | null;
}

/** A stretch of real time (performance timeline) in which the page was frozen. */
export interface FrozenSpan {
  from: number;
  to: number;
}

/**
 * Real time with the frozen spans taken out: how much unfrozen time came before
 * `real`. The recorder keeps no frames while the page is frozen, so a frozen
 * span would read as one long gap between two frames.
 */
function unfrozen(real: number, spans: readonly FrozenSpan[]): number {
  let out = real;
  for (const s of spans) out -= Math.max(0, Math.min(real, s.to) - s.from);
  return out;
}

/**
 * Keeps the stretches a take's page was frozen, from what the recorder sees at each
 * of its real frames. Stepping a frozen page (→) pushes a frame, and each one ends a
 * span and starts the next, so the span a stepped frame follows is left out and the
 * frame itself stays where the step put it.
 */
export class FrozenSpans {
  readonly spans: FrozenSpan[] = [];
  private since: number | null = null;

  /** At a real frame (real time `real`); `pushed`: this frame was kept in the take. */
  note(frozen: boolean, real: number, pushed: boolean): void {
    if (!frozen) this.end(real);
    else if (this.since === null) this.since = real;
    else if (pushed) {
      this.end(real);
      this.since = real;
    }
  }

  /** The page is no longer frozen, or the take stopped. */
  end(real: number): void {
    if (this.since === null) return;
    this.spans.push({ from: this.since, to: real });
    this.since = null;
  }
}

const COMMON_HZ = [30, 48, 50, 60, 75, 90, 100, 120, 144, 165, 180, 240];

/** Display refresh rate from real frame timestamps: the median interval, snapped to a common rate. */
export function estimateRefreshHz(realFrames: number[]): number | null {
  const gaps: number[] = [];
  for (let i = 1; i < realFrames.length; i++) {
    const g = realFrames[i]! - realFrames[i - 1]!;
    if (g > 2 && g < 50) gaps.push(g);
  }
  if (gaps.length < 5) return null;
  gaps.sort((a, b) => a - b);
  const hz = 1000 / gaps[Math.floor(gaps.length / 2)]!;
  return COMMON_HZ.reduce(
    (best, h) => (Math.abs(h - hz) < Math.abs(best - hz) ? h : best),
    COMMON_HZ[0]!,
  );
}

const CLUSTER_GAP_MS = 250; // drops closer than this (real ms) belong to one cluster
const MIN_CLUSTER_DROPS = 3;
const PAUSE_MS = 1000; // longer gaps are a hidden tab or a freeze, not dropped frames

/**
 * Dropped-frame clusters from real frame timestamps. `toFrameTime` maps a real
 * timestamp to the time printed in the export. Frozen spans are left out: a freeze
 * is the user's pause, not frames the page failed to draw.
 */
export function droppedClusters(
  realFrames: number[],
  hz: number,
  toFrameTime: (real: number) => number,
  frozen: readonly FrozenSpan[] = [],
): DroppedCluster[] {
  const interval = 1000 / hz;
  const out: DroppedCluster[] = [];
  // Real time with the freezes taken out, for the gaps; the printed times stay real.
  const live = frozen.length ? realFrames.map((r) => unfrozen(r, frozen)) : realFrames;
  let cur: { start: number; end: number; frames: number; at: number } | null = null;
  const push = (c: NonNullable<typeof cur>) =>
    out.push({ at: toFrameTime(c.at), frames: c.frames, span: c.end - c.start });
  for (let i = 1; i < realFrames.length; i++) {
    const g = live[i]! - live[i - 1]!;
    // A freeze ends a cluster as a long pause does: the jank on either side is not one incident.
    const a = realFrames[i - 1]!;
    const b = realFrames[i]!;
    const afterFreeze = frozen.some((f) => f.from < b && f.to > a);
    if (afterFreeze && cur) {
      if (cur.frames >= MIN_CLUSTER_DROPS) push(cur);
      cur = null;
    }
    if (g > PAUSE_MS) {
      // A pause ends the current cluster (keep it if it counts).
      if (cur && cur.frames >= MIN_CLUSTER_DROPS) push(cur);
      cur = null;
      continue;
    }
    const dropped = Math.round(g / interval) - 1;
    if (dropped <= 0) continue;
    const start = live[i - 1]!;
    if (cur && start - cur.end <= CLUSTER_GAP_MS) {
      cur.frames += dropped;
      cur.end = live[i]!;
    } else {
      if (cur && cur.frames >= MIN_CLUSTER_DROPS) push(cur);
      cur = { start, end: live[i]!, frames: dropped, at: realFrames[i - 1]! };
    }
  }
  if (cur && cur.frames >= MIN_CLUSTER_DROPS) push(cur);
  return out.map((c) => ({ ...c, at: Math.round(c.at), span: Math.round(c.span) }));
}

/**
 * Linear map from real timestamps to recording time, through paired frame samples.
 * A frozen span moved the recording by next to nothing, so it is taken out of the
 * real time first: every moment in it maps to the moment it began, and each step
 * of a frozen page keeps its own frame.
 */
export function realToRecording(
  realFrames: number[],
  frames: number[],
  realIn: number,
  frozen: readonly FrozenSpan[] = [],
): number {
  const at = frozen.length
    ? (i: number) => unfrozen(realFrames[i]!, frozen)
    : (i: number) => realFrames[i]!;
  const n = Math.min(realFrames.length, frames.length);
  // A moment in a frozen span is the moment the span began. A step of a frozen page
  // ends one span and begins the next at a frame of its own, and taking the spans
  // out gives those frames one real time between them, so a moment that is a frame's
  // own takes that frame's place in the recording.
  const span = frozen.findLast((f) => f.from <= realIn && realIn < f.to);
  const moment = span ? span.from : realIn;
  const own = realFrames.lastIndexOf(moment);
  if (frozen.length && own >= 0 && own < n) return frames[own]!;
  const real = frozen.length ? unfrozen(moment, frozen) : moment;
  if (n === 0) return real;
  if (n === 1 || real <= at(0)) return frames[0]! + (real - at(0));
  for (let i = 1; i < n; i++) {
    if (real <= at(i)) {
      const f = (real - at(i - 1)) / Math.max(1e-6, at(i) - at(i - 1));
      return frames[i - 1]! + f * (frames[i]! - frames[i - 1]!);
    }
  }
  return frames[n - 1]! + (real - at(n - 1));
}

/**
 * Real time at a moment of the take (ms into the recording). The inverse of
 * realToRecording: frames are the recorded moments, realFrames the
 * performance.now() of each, so slow motion maps onto the real-time video.
 */
export function recordingToReal(realFrames: number[], frames: number[], t: number): number {
  const n = Math.min(realFrames.length, frames.length);
  if (n === 0) return t;
  if (n === 1 || t <= frames[0]!) return realFrames[0]! + (t - frames[0]!);
  for (let i = 1; i < n; i++) {
    if (t <= frames[i]!) {
      const f = (t - frames[i - 1]!) / Math.max(1e-6, frames[i]! - frames[i - 1]!);
      return realFrames[i - 1]! + f * (realFrames[i]! - realFrames[i - 1]!);
    }
  }
  return realFrames[n - 1]! + (t - frames[n - 1]!);
}

/** A LoAF/long-task entry, reduced to what the export needs. */
export interface RawLongFrame {
  startTime: number; // real
  duration: number;
  blocking: number;
  script: string | null;
}

export function describeScript(entry: PerformanceEntry): string | null {
  const scripts = (
    entry as PerformanceEntry & {
      scripts?: {
        invoker?: string;
        sourceFunctionName?: string;
        sourceURL?: string;
        duration?: number;
      }[];
    }
  ).scripts;
  if (!scripts?.length) return null;
  const top = scripts.slice().sort((a, b) => (b.duration ?? 0) - (a.duration ?? 0))[0];
  const file = top!.sourceURL ? top!.sourceURL.split("?")[0]!.split("/").slice(-1)[0] : "";
  const what = top!.invoker || top!.sourceFunctionName || "script";
  return file ? `${what} (${file})` : what;
}
