// Evaluate CSS easing functions, so we can report eased progress ("@ 8%") the
// way Lapse does. CSS transitions carry their easing on the keyframe, and
// getComputedTiming().progress is only time progress.

export type EasingFn = (t: number) => number;

const KEYWORDS: Record<string, [number, number, number, number]> = {
  ease: [0.25, 0.1, 0.25, 1],
  "ease-in": [0.42, 0, 1, 1],
  "ease-out": [0, 0, 0.58, 1],
  "ease-in-out": [0.42, 0, 0.58, 1],
};

export function cubicBezier(x1: number, y1: number, x2: number, y2: number): EasingFn {
  const bx = (t: number) => 3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t * t * x2 + t ** 3;
  const by = (t: number) => 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t * t * y2 + t ** 3;
  return (x) => {
    if (x <= 0) return x1 > 0 ? (y1 / x1) * x : 0;
    if (x >= 1) return x2 < 1 ? 1 + ((y2 - 1) / (x2 - 1)) * (x - 1) : 1;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (bx(mid) < x) lo = mid;
      else hi = mid;
    }
    return by((lo + hi) / 2);
  };
}

function steps(count: number, position: string): EasingFn {
  const n = Math.max(1, Math.floor(count));
  return (t) => {
    if (t >= 1) return 1;
    if (t <= 0)
      return position === "jump-start" || position === "start" || position === "jump-both"
        ? 1 / (n + 1)
        : 0;
    switch (position) {
      case "jump-start":
      case "start":
        return Math.min(1, Math.ceil(t * n) / n);
      case "jump-none":
        return n === 1 ? 0 : Math.min(1, Math.floor(t * n) / (n - 1));
      case "jump-both":
        return Math.min(1, (Math.floor(t * n) + 1) / (n + 1));
      default:
        return Math.floor(t * n) / n;
    }
  };
}

/** CSS linear(): points with optional input percentages. */
function linearFn(args: string): EasingFn | null {
  const pts: { x: number | null; y: number }[] = [];
  for (const raw of args.split(",")) {
    const parts = raw.trim().split(/\s+/);
    const y = Number(parts[0]);
    if (!Number.isFinite(y)) return null;
    const xs = parts.slice(1).map((p) => Number(p.replace("%", "")) / 100);
    if (xs.length === 0) pts.push({ x: null, y });
    else for (const x of xs) pts.push({ x, y });
  }
  if (pts.length < 2) return null;
  if (pts[0]!.x === null) pts[0]!.x = 0;
  if (pts[pts.length - 1]!.x === null) pts[pts.length - 1]!.x = 1;
  // Clamp to be non-decreasing, then spread missing inputs evenly.
  let max = -Infinity;
  for (const p of pts) if (p.x !== null) p.x = max = Math.max(max, p.x);
  for (let i = 1; i < pts.length; i++) {
    if (pts[i]!.x !== null) continue;
    let j = i;
    while (pts[j]!.x === null) j++;
    const a = pts[i - 1]!.x as number;
    const b = pts[j]!.x as number;
    for (let k = i; k < j; k++) pts[k]!.x = a + ((b - a) * (k - i + 1)) / (j - i + 1);
  }
  const fixed = pts as { x: number; y: number }[];
  return (t) => {
    if (t <= fixed[0]!.x) return fixed[0]!.y;
    for (let i = 1; i < fixed.length; i++) {
      const a = fixed[i - 1];
      const b = fixed[i];
      if (t <= b!.x)
        return b!.x === a!.x ? b!.y : a!.y + ((b!.y - a!.y) * (t - a!.x)) / (b!.x - a!.x);
    }
    return fixed[fixed.length - 1]!.y;
  };
}

/** Parse a CSS easing string. Unknown syntax falls back to linear. */
export function parseEasing(input: string | undefined | null): EasingFn {
  const s = (input ?? "linear").trim().toLowerCase();
  if (s === "linear" || s === "") return (t) => t;
  if (KEYWORDS[s]) return cubicBezier(...KEYWORDS[s]);
  if (s === "step-start") return steps(1, "jump-start");
  if (s === "step-end") return steps(1, "jump-end");
  const fn = /^([a-z-]+)\((.*)\)$/.exec(s);
  if (fn) {
    const [, name, args] = fn;
    if (name === "cubic-bezier") {
      const n = args!.split(",").map(Number);
      if (n.length === 4 && n.every(Number.isFinite))
        return cubicBezier(n[0]!, n[1]!, n[2]!, n[3]!);
    }
    if (name === "steps") {
      const [count, position = "jump-end"] = args!.split(",").map((a) => a.trim());
      return steps(Number(count), position);
    }
    if (name === "linear") {
      const f = linearFn(args!);
      if (f) return f;
    }
  }
  return (t) => t;
}
