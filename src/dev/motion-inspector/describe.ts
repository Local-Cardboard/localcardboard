// Turn live Animation objects (and JS-driven style changes) into AnimInfo.

import { transformFactor, trueValue } from "./density";
import { trueFontKeyframes } from "./fonts";
import { animationTarget, camelToKebab } from "./dom";
import { parseEasing } from "./easing";
import { localClass } from "./names";
import type {
  AnimInfo,
  AnimKind,
  KeyframeInfo,
  Phase,
  PropertyRange,
  PropertyState,
  StyleRule,
} from "./types";

const META_KEYS = new Set(["offset", "computedOffset", "easing", "composite"]);

function toMs(value: CSSNumberish | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return value;
  // CSSNumericValue (scroll timelines etc.)
  try {
    return (value as CSSNumericValue).to("ms").value;
  } catch {
    return null;
  }
}

function kindOf(anim: Animation): AnimInfo["kind"] {
  if (typeof CSSTransition !== "undefined" && anim instanceof CSSTransition)
    return "css-transition";
  if (typeof CSSAnimation !== "undefined" && anim instanceof CSSAnimation) return "css-animation";
  return "waapi";
}

function nameOf(anim: Animation, kind: AnimInfo["kind"], props: string[]): string {
  if (kind === "css-transition") return (anim as CSSTransition).transitionProperty;
  if (kind === "css-animation") return (anim as CSSAnimation).animationName;
  return anim.id || props.join(", ") || "animation";
}

/** Find the @keyframes rule text for a CSS animation name. */
export function findKeyframesSource(name: string): string | null {
  let found: string | null = null;
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (found) return;
      if (rule instanceof CSSKeyframesRule && rule.name === name) {
        found = rule.cssText.replace(/\s+/g, " ").trim();
        return;
      }
      if ("cssRules" in rule && (rule as CSSGroupingRule).cssRules)
        visit((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      visit(sheet.cssRules);
    } catch {
      // cross-origin stylesheet
    }
    if (found) break;
  }
  return found;
}

function phaseOf(anim: Animation, timing: ComputedEffectTiming): Phase {
  if (anim.playState === "finished") return "done";
  const local = toMs(timing.localTime);
  const delay = timing.delay ?? 0;
  const active = toMs(timing.activeDuration as CSSNumberish) ?? 0;
  if (local === null) return anim.playState === "idle" ? "done" : "upcoming";
  if (local < delay) return "upcoming";
  if (Number.isFinite(active) && local >= delay + active) return "done";
  return "active";
}

/** An effect's keyframes, kebab-case, with transform lengths divided by `factor` (density.ts). */
export function keyframeInfos(raw: Keyframe[], factor: number): KeyframeInfo[] {
  return raw.map((kf) => {
    const values: Record<string, string> = {};
    for (const [key, value] of Object.entries(kf)) {
      if (META_KEYS.has(key) || value === undefined || value === null) continue;
      values[camelToKebab(key)] = String(trueValue(key, value, factor));
    }
    return {
      offset: (kf.computedOffset as number | undefined) ?? (kf.offset as number | null) ?? 0,
      easing: (kf.easing as string | undefined) ?? "linear",
      values,
    };
  });
}

/** Each property's first and last value, and every distinct value in order when there are more than two. */
export function propertyRanges(keyframes: KeyframeInfo[]): PropertyRange[] {
  const names = Array.from(new Set(keyframes.flatMap((kf) => Object.keys(kf.values))));
  return names.map((property) => {
    const seq = keyframes.filter((kf) => property in kf.values).map((kf) => kf.values[property]!);
    const distinct = seq.filter((v, i) => i === 0 || v !== seq[i - 1]);
    return {
      property,
      from: seq.length > 1 ? seq[0]! : null, // a lone keyframe animates from the current value
      to: seq.length > 0 ? seq[seq.length - 1]! : null,
      path: distinct.length > 2 ? distinct : null,
    };
  });
}

/**
 * The easing that shapes the motion. Chromium reports CSS transition/animation
 * easing on the effect, Firefox on the keyframes; WAAPI can use either. Prefer
 * whichever isn't linear.
 */
export function motionEasing(effectEasing: string, keyframes: KeyframeInfo[]): string {
  if (effectEasing !== "linear") return effectEasing;
  const segments = keyframes.slice(0, -1).map((kf) => kf.easing);
  const uniform = segments.length > 0 && segments.every((e) => e === segments[0]);
  return uniform ? segments[0]! : "per-keyframe";
}

export interface DescribeOptions {
  startedAt: number | null;
  withKeyframesSource?: boolean;
  /** For replay ghosts: what the recorded animation really was. */
  override?: { kind: AnimKind; name: string; playbackRate: number };
  /** The stylesheet rule that set it, read when it started (rule.ts). */
  rule?: StyleRule | null;
}

export function describeAnimation(anim: Animation, opts: DescribeOptions): AnimInfo | null {
  const effect = anim.effect as KeyframeEffect | null;
  const target = animationTarget(anim);
  if (!effect || !target) return null;

  const kind = opts.override?.kind ?? kindOf(anim);
  const timing = effect.getTiming();
  const computed = effect.getComputedTiming();
  const rawKeyframes = trueFontKeyframes(anim, target, effect.getKeyframes());
  // A live transition's distances; a ghost is no transition, and its keyframes are already true.
  const factor = transformFactor(anim, target);

  const keyframes = keyframeInfos(rawKeyframes, factor);
  const ranges = propertyRanges(keyframes);
  const propNames = ranges.map((r) => r.property);
  const style = getComputedStyle(target, effect.pseudoElement ?? undefined);
  const properties: PropertyState[] = ranges.map((r) => ({
    ...r,
    current: style.getPropertyValue(r.property),
  }));
  const effectEasing = timing.easing ?? "linear";
  const easing = motionEasing(effectEasing, keyframes);

  const progress = computed.progress ?? null;
  let easedProgress = progress;
  if (
    progress !== null &&
    keyframes.length === 2 &&
    keyframes[0]!.offset === 0 &&
    keyframes[1]!.offset === 1
  ) {
    easedProgress = parseEasing(keyframes[0]!.easing)(progress);
  }
  const duration =
    typeof timing.duration === "number" ? timing.duration : toMs(computed.duration as CSSNumberish);
  let timeProgress = progress;
  if (effectEasing !== "linear" && duration) {
    const local = toMs(computed.localTime);
    if (local !== null)
      timeProgress = Math.min(
        1,
        Math.max(0, ((local - (timing.delay ?? 0)) % duration) / duration),
      );
  }

  const phase = phaseOf(anim, computed);
  const name = opts.override?.name ?? nameOf(anim, kind, propNames);
  return {
    kind,
    name,
    properties,
    duration,
    delay: timing.delay ?? 0,
    endDelay: timing.endDelay ?? 0,
    iterations: timing.iterations === Infinity ? "infinite" : (timing.iterations ?? 1),
    direction: timing.direction ?? "normal",
    fill: timing.fill ?? "auto",
    easing,
    playState: opts.override ? (phase === "done" ? "finished" : "running") : anim.playState,
    currentTime: toMs(anim.currentTime),
    playbackRate: opts.override?.playbackRate ?? anim.playbackRate,
    phase,
    timeProgress: phase === "done" ? 1 : timeProgress,
    easedProgress: phase === "done" ? 1 : easedProgress,
    iteration: computed.currentIteration ?? null,
    startedAt: opts.startedAt,
    keyframes,
    keyframesSource:
      kind === "css-animation" && opts.withKeyframesSource ? findKeyframesSource(name) : null,
    rule: opts.rule ?? null,
  };
}

/** JS-driven motion: we only know the property and its current value. */
export function describeJsMotion(
  el: Element,
  property: string,
  startedAt: number | null,
): AnimInfo {
  return {
    kind: "js",
    name: property,
    properties: [
      {
        property,
        from: null,
        to: null,
        path: null,
        current: getComputedStyle(el).getPropertyValue(property),
      },
    ],
    duration: null,
    delay: 0,
    endDelay: 0,
    iterations: 1,
    direction: "normal",
    fill: "none",
    easing: "unknown (JS)",
    playState: "running",
    currentTime: null,
    playbackRate: 1,
    phase: "active",
    timeProgress: null,
    easedProgress: null,
    iteration: null,
    startedAt,
    keyframes: [],
    keyframesSource: null,
  };
}

/** Element's computed `transition`, compacted: "opacity 500ms ease-in, transform 200ms ease-out". */
export function transitionConfig(el: Element): string | null {
  const s = getComputedStyle(el);
  const props = splitList(s.transitionProperty);
  const durations = splitList(s.transitionDuration);
  const easings = splitList(s.transitionTimingFunction);
  const delays = splitList(s.transitionDelay);
  const parts: string[] = [];
  props.forEach((prop, i) => {
    const d = durations[i % durations.length];
    if (prop === "none" || (prop === "all" && parseTime(d!) === 0)) return;
    const delay = delays[i % delays.length];
    let part = `${prop} ${formatTime(d!)} ${easings[i % easings.length]}`;
    if (parseTime(delay!) !== 0) part += ` ${formatTime(delay!)} delay`;
    parts.push(part);
  });
  return parts.length ? parts.join(", ") : null;
}

/** Element's computed `animation`, compacted. */
export function animationConfig(el: Element): string | null {
  const s = getComputedStyle(el);
  const names = splitList(s.animationName);
  if (names.every((n) => n === "none")) return null;
  const durations = splitList(s.animationDuration);
  const easings = splitList(s.animationTimingFunction);
  const counts = splitList(s.animationIterationCount);
  return names
    .map((name, i) => {
      const count = counts[i % counts.length];
      // A CSS module's @keyframes by its local name, as everywhere in the copy.
      const keyframes = localClass(name);
      return `${keyframes} ${formatTime(durations[i % durations.length]!)} ${easings[i % easings.length]}${count === "1" ? "" : ` ${count === "infinite" ? "infinite" : `×${count}`}`}`;
    })
    .join(", ");
}

/** Split a computed comma list, respecting parentheses (cubic-bezier(a, b, c, d)). */
function splitList(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.length ? out : [""];
}

function parseTime(v: string): number {
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return 0;
  return v.trim().endsWith("ms") ? n : n * 1000;
}

function formatTime(v: string): string {
  return `${Math.round(parseTime(v))}ms`;
}
