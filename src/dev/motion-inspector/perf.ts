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
  /** Speed while recording (or now, for a live frame). */
  speed: number;
  live: boolean;
  refreshHz: number | null;
  longFrames: LongFrame[];
  /** Null when frames weren't measured (live frames). */
  dropped: DroppedCluster[] | null;
  /** Largest gap between recorded frames (recording ms), for the brief sampling note. */
  maxFrameGap: number | null;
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
 * timestamp to the time printed in the export.
 */
export function droppedClusters(
  realFrames: number[],
  hz: number,
  toFrameTime: (real: number) => number,
): DroppedCluster[] {
  const interval = 1000 / hz;
  const out: DroppedCluster[] = [];
  let cur: { start: number; end: number; frames: number } | null = null;
  for (let i = 1; i < realFrames.length; i++) {
    const g = realFrames[i]! - realFrames[i - 1]!;
    if (g > PAUSE_MS) {
      // A pause ends the current cluster (keep it if it counts).
      if (cur && cur.frames >= MIN_CLUSTER_DROPS)
        out.push({ at: toFrameTime(cur.start), frames: cur.frames, span: cur.end - cur.start });
      cur = null;
      continue;
    }
    const dropped = Math.round(g / interval) - 1;
    if (dropped <= 0) continue;
    const start = realFrames[i - 1]!;
    if (cur && start - cur.end <= CLUSTER_GAP_MS) {
      cur.frames += dropped;
      cur.end = realFrames[i]!;
    } else {
      if (cur && cur.frames >= MIN_CLUSTER_DROPS)
        out.push({ at: toFrameTime(cur.start), frames: cur.frames, span: cur.end - cur.start });
      cur = { start, end: realFrames[i]!, frames: dropped };
    }
  }
  if (cur && cur.frames >= MIN_CLUSTER_DROPS)
    out.push({ at: toFrameTime(cur.start), frames: cur.frames, span: cur.end - cur.start });
  return out.map((c) => ({ ...c, at: Math.round(c.at), span: Math.round(c.span) }));
}

/** Linear map from real timestamps to recording time, through paired frame samples. */
export function realToRecording(realFrames: number[], frames: number[], real: number): number {
  const n = Math.min(realFrames.length, frames.length);
  if (n === 0) return real;
  if (n === 1 || real <= realFrames[0]!) return frames[0]! + (real - realFrames[0]!);
  for (let i = 1; i < n; i++) {
    if (real <= realFrames[i]!) {
      const f = (real - realFrames[i - 1]!) / Math.max(1e-6, realFrames[i]! - realFrames[i - 1]!);
      return frames[i - 1]! + f * (frames[i]! - frames[i - 1]!);
    }
  }
  return frames[n - 1]! + (real - realFrames[n - 1]!);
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
