// The Sequence: everything that moved in a take, in order, under what set it
// off. A take in, serializable groups out; the formatter prints them. Its one
// page read is naming elements (dom.ts `labelParts`), which tests swap out.

import { keyframeInfos, motionEasing, propertyRanges } from "./describe";
import { labelParts } from "./dom";
import type { LabelParts } from "./names";
import {
  JS_GAP_MS,
  scriptMotions,
  startTimeOf,
  type AnimRecord,
  type ScriptMotion,
  type Take,
} from "./recorder";
import { START_SLACK_MS, startLinker, type InputEntry } from "./triggers";
import type { SequenceGroup, SequenceMotion } from "./types";

export interface SequenceOptions {
  /** What names an element (dom.ts `labelParts` on the page). */
  parts?: (el: Element) => LabelParts;
  /** The trim handles (take time, ms): only motions moving inside them. Default: the whole take. */
  range?: { from: number; to: number };
}

/**
 * One recorded animation as a motion, in take time; null when it was canceled
 * before it moved (a hover left during its delay).
 */
function motionOf(
  rec: AnimRecord,
  clock: number,
  takeEnd: number,
  rangeEnd: number,
): Omit<SequenceMotion, "element"> | null {
  // The recorder already corrected the keyframes for density: factor 1.
  const keyframes = keyframeInfos(rec.keyframes, 1);
  const duration = typeof rec.timing.duration === "number" ? rec.timing.duration : null;
  const delay = rec.timing.delay ?? 0;
  // Delay and duration are animation time; the page's own playback rate stretches them.
  const rate = rec.segments.find((s) => s.rate > 0)?.rate ?? 1;
  const start = clock + delay / rate;
  const planned =
    duration === null ? null : start + (duration * (rec.timing.iterations ?? 1)) / rate;
  // A record that ended after it finished only let go of a held end (the page played
  // the animation again): that is no cut-off.
  const cutAt = rec.finishedAt !== null ? null : rec.endedAt;
  const end =
    planned === null
      ? (rec.finishedAt ?? rec.endedAt ?? takeEnd)
      : Math.min(planned, cutAt ?? Infinity);
  if (end < start) return null;
  return {
    ...(rec.pseudo ? { pseudo: rec.pseudo } : {}),
    kind: rec.kind,
    ...(rec.kind === "css-animation" ? { animation: rec.name } : {}),
    ...(rec.rule ? { rule: rec.rule } : {}),
    ...((rec.timing.iterations ?? 1) !== 1 ? { iterations: rec.timing.iterations } : {}),
    properties: propertyRanges(keyframes),
    start,
    end,
    duration,
    easing: motionEasing(rec.timing.easing ?? "linear", keyframes),
    delay,
    running: end > rangeEnd,
    ...(planned !== null && end < planned ? { interrupted: true as const } : {}),
  };
}

/** Each number in a value, in order: `scale(0.34, 0.31)` → [0.34, 0.31]. */
const numbersIn = (value: string) => Array.from(value.matchAll(/-?[\d.]+(?:e-?\d+)?/g), Number);

/**
 * A value that ends where it began (a bounce) still moved: the value furthest
 * from the first, by its numbers, goes between them. Values that word the
 * property another way (a shorthand spelled out) aren't compared.
 */
function turningPath(values: string[]): string[] | null {
  const first = numbersIn(values[0]!);
  let peak: string | null = null;
  let furthest = 0;
  for (const v of values) {
    const n = numbersIn(v);
    if (n.length !== first.length) continue;
    const away = n.reduce((sum, x, i) => sum + Math.abs(x - first[i]!), 0);
    if (away > furthest) [peak, furthest] = [v, away];
  }
  return peak === null ? null : [values[0]!, peak, values[values.length - 1]!];
}

/**
 * A script-driven motion, measured from the recorded frames: its first and
 * last value and the span between its first and last change. Null when its
 * value never differed (written only out of the style attribute and back).
 */
function measuredOf(
  m: ScriptMotion,
  takeEnd: number,
  rangeEnd: number,
): Omit<SequenceMotion, "element"> | null {
  const values = m.values.filter((v): v is string => v !== null);
  if (new Set(values).size < 2) return null;
  const from = values[0]!;
  const to = values[values.length - 1]!;
  return {
    kind: "js",
    properties: [
      { property: m.property, from, to, path: from === to ? turningPath(values) : null },
    ],
    start: m.start,
    end: m.end,
    duration: m.end - m.start,
    easing: "",
    delay: 0,
    // A take that stops while it is still changing can't show where it stopped.
    running: m.end > rangeEnd || takeEnd - m.end < JS_GAP_MS,
    measured: true,
  };
}

const sameTiming = (a: SequenceMotion, b: SequenceMotion) =>
  a.pseudo === b.pseudo &&
  a.kind === b.kind &&
  a.animation === b.animation &&
  a.rule?.selector === b.rule?.selector &&
  a.rule?.file === b.rule?.file &&
  a.easing === b.easing &&
  a.iterations === b.iterations &&
  a.measured === b.measured &&
  // Measured properties of one change stop a frame or two apart.
  (a.measured ? Math.abs(a.end - b.end) < START_SLACK_MS : a.duration === b.duration);

/** Measured spans are a frame or two off each other; the rest are the stylesheet's own. */
const sameDuration = (a: SequenceMotion, b: SequenceMotion) =>
  a.measured
    ? Math.abs((a.duration ?? 0) - (b.duration ?? 0)) < START_SLACK_MS
    : a.duration === b.duration;

/**
 * Same element, started together with the same timing: one motion (opacity and
 * transform of one change). One that moves a property the other already does
 * is a restart (a library cancelling its first try), so a motion of its own.
 */
const together = (a: SequenceMotion, b: SequenceMotion) =>
  sameTiming(a, b) &&
  a.delay === b.delay &&
  Math.abs(a.start - b.start) < START_SLACK_MS &&
  !b.properties.some((p) => a.properties.some((q) => q.property === p.property));

/** The same motion, apart from when it starts: what staggered siblings share. */
const sameMotion = (a: SequenceMotion, b: SequenceMotion) =>
  sameTiming(a, b) &&
  // Siblings that only end together (one long, one short) are not one motion.
  sameDuration(a, b) &&
  a.mounted === b.mounted &&
  a.interrupted === b.interrupted &&
  JSON.stringify(a.properties) === JSON.stringify(b.properties);

interface Entry {
  el: Element;
  motion: SequenceMotion;
}

/** Starts closer than this are at once: half a frame. */
const AT_ONCE_MS = 8;

/**
 * Is `gap` the spacing of a run whose first gap is `first`? Start estimates can
 * each be a frame off, so a gap is even within START_SLACK_MS of the first, and
 * between half and twice it: the slack alone is as wide as a 40ms stagger's gap,
 * which let siblings that start at once pass for the tail of that stagger.
 */
function evenGap(gap: number, first: number): boolean {
  if (first < AT_ONCE_MS || gap < AT_ONCE_MS) return first < AT_ONCE_MS && gap < AT_ONCE_MS;
  return Math.abs(gap - first) < START_SLACK_MS && gap * 2 > first && gap < first * 2;
}

/**
 * Siblings with the same motion, evenly spaced: one entry with their count and
 * the spacing of their starts. Siblings that start at once are a run of their own.
 */
function collapseSiblings(entries: Entry[]): SequenceMotion[] {
  const runs: { els: Element[]; motion: SequenceMotion; starts: number[] }[] = [];
  for (const { el, motion } of entries.sort((a, b) => a.motion.start - b.motion.start)) {
    const run = runs.find((r) => {
      const [first, second] = r.starts;
      const last = r.starts[r.starts.length - 1]!;
      return (
        !!el.parentElement &&
        r.els[0]!.parentElement === el.parentElement &&
        !r.els.includes(el) &&
        sameMotion(r.motion, motion) &&
        (second === undefined || evenGap(motion.start - last, second - first!))
      );
    });
    if (!run) {
      runs.push({ els: [el], motion: { ...motion }, starts: [motion.start] });
      continue;
    }
    run.els.push(el);
    run.starts.push(motion.start);
    run.motion.end = Math.max(run.motion.end, motion.end);
    run.motion.running ||= motion.running;
  }
  return runs.map(({ motion, starts }) => {
    if (starts.length < 2) return motion;
    const spacing = Math.round((starts[starts.length - 1]! - starts[0]!) / (starts.length - 1));
    return { ...motion, stagger: { count: starts.length, spacing } };
  });
}

/** A press and its click are this close at most; a longer hold is a press of its own. */
const PRESS_TO_CLICK_MS = 1000;

/**
 * The pointerdown a click finished: the last one on its element, shortly before
 * it. A click the keyboard or a script fired carries no pointer position and
 * has no press of its own.
 */
function pressOf(click: InputEntry, take: Take): InputEntry | undefined {
  if (!click.pointer) return undefined;
  return take.triggers.inputs.findLast(
    (e) =>
      e.kind === "pointerdown" &&
      e.target === click.target &&
      e.t <= click.t &&
      click.t - e.t < PRESS_TO_CLICK_MS,
  );
}

export function buildSequence(take: Take, opts: SequenceOptions = {}): SequenceGroup[] {
  const parts = opts.parts ?? labelParts;
  const { from, to } = opts.range ?? { from: 0, to: take.duration };
  const linkOf = startLinker(take.triggers);
  const timedMotions = [
    ...take.anims.flatMap((rec) => {
      const clock = startTimeOf(rec);
      // Looping animations stay in the ambient summary.
      if (clock === null || rec.timing.iterations === Infinity) return [];
      // Linked at the moment its clock started, delay included: when the page changed.
      const timed = motionOf(rec, clock, take.duration, to);
      return [{ el: rec.target, named: rec.parts, clock, timed }];
    }),
    ...scriptMotions(take).map((m) => ({
      el: m.el,
      // A script's element is named from the page at the playhead.
      named: undefined,
      clock: m.start,
      timed: measuredOf(m, take.duration, to),
    })),
  ];
  const linked = timedMotions.flatMap(({ el, named, clock, timed }) => {
    if (!timed || timed.end < from || timed.start > to) return [];
    const link = linkOf(el, clock);
    // As it was named when it started; else as the page names it now.
    const motion: SequenceMotion = { element: named ?? parts(el), ...timed };
    if (link.change?.kind === "mount") motion.mounted = true;
    return [{ el, clock, motion, link }];
  });
  // Motions with no input share a group only between the same two inputs, so
  // the groups stay in time order: that stretch's number is their key.
  const inputTimes = linked.flatMap(({ link }) => (link.input ? [link.input.t] : []));
  const noInputStretch = (at: number) => inputTimes.filter((t) => t <= at).length;
  const groups = new Map<
    InputEntry | number,
    Omit<SequenceGroup, "motions"> & { entries: Entry[] }
  >();
  for (const { el, motion, link } of linked.sort((a, b) => a.clock - b.clock)) {
    // One press is one input: what a click's release starts joins the group its
    // press already has (a field that reacts on the press, then again later).
    const press = link.input?.kind === "click" ? pressOf(link.input, take) : undefined;
    const input = press && groups.has(press) ? press : link.input;
    const key = input ?? noInputStretch(link.at);
    const group = groups.get(key) ?? {
      at: link.at,
      // The grade of its first motion, the one closest to the input.
      input: link.input
        ? {
            kind: link.input.kind,
            ...(link.input.key !== undefined ? { key: link.input.key } : {}),
            element: link.input.parts ?? parts(link.input.target),
            grade: link.grade,
          }
        : null,
      entries: [],
    };
    group.at = Math.min(group.at, link.at);
    groups.set(key, group);
    const same = group.entries.find((e) => e.el === el && together(e.motion, motion));
    if (!same) group.entries.push({ el, motion });
    else {
      same.motion.properties.push(...motion.properties);
      if (motion.measured) {
        same.motion.end = Math.max(same.motion.end, motion.end);
        same.motion.duration = same.motion.end - same.motion.start;
        same.motion.running ||= motion.running;
      }
    }
  }
  return Array.from(groups.values(), ({ entries, ...g }) => ({
    ...g,
    motions: collapseSiblings(entries),
  })).sort((a, b) => a.at - b.at);
}
