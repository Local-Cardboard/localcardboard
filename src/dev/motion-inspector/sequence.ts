// The Sequence: everything that moved in a take, in order, under what set it
// off. A take in, serializable groups out; the formatter prints them. Its one
// page read is naming elements (dom.ts `labelParts`), which tests swap out.

import { keyframeInfos, motionEasing, propertyRanges } from "./describe";
import { labelParts } from "./dom";
import type { LabelParts } from "./names";
import { startTimeOf, type AnimRecord, type Take } from "./recorder";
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
  const end =
    planned === null
      ? (rec.finishedAt ?? rec.endedAt ?? takeEnd)
      : Math.min(planned, rec.endedAt ?? Infinity);
  if (end < start) return null;
  return {
    ...(rec.pseudo ? { pseudo: rec.pseudo } : {}),
    kind: rec.kind,
    ...(rec.kind === "css-animation" ? { animation: rec.name } : {}),
    ...(rec.rule ? { rule: rec.rule } : {}),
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

const sameTiming = (a: SequenceMotion, b: SequenceMotion) =>
  a.pseudo === b.pseudo &&
  a.kind === b.kind &&
  a.animation === b.animation &&
  a.rule?.selector === b.rule?.selector &&
  a.rule?.file === b.rule?.file &&
  a.duration === b.duration &&
  a.easing === b.easing;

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
  a.mounted === b.mounted &&
  a.interrupted === b.interrupted &&
  JSON.stringify(a.properties) === JSON.stringify(b.properties);

interface Entry {
  el: Element;
  motion: SequenceMotion;
}

/**
 * Siblings with the same motion, evenly spaced: one entry with their count and
 * the spacing of their starts. Start estimates can each be a frame off, so a
 * gap counts as even within START_SLACK_MS of the run's first gap.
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
        (second === undefined || Math.abs(motion.start - last - (second - first!)) < START_SLACK_MS)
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

export function buildSequence(take: Take, opts: SequenceOptions = {}): SequenceGroup[] {
  const parts = opts.parts ?? labelParts;
  const { from, to } = opts.range ?? { from: 0, to: take.duration };
  const linkOf = startLinker(take.triggers);
  const linked = take.anims.flatMap((rec) => {
    const clock = startTimeOf(rec);
    // Looping animations stay in the ambient summary.
    if (clock === null || rec.timing.iterations === Infinity) return [];
    const timed = motionOf(rec, clock, take.duration, to);
    if (!timed || timed.end < from || timed.start > to) return [];
    // Linked at the moment its clock started, delay included: when the page changed.
    const link = linkOf(rec.target, clock);
    const motion: SequenceMotion = { element: parts(rec.target), ...timed };
    if (link.change?.kind === "mount") motion.mounted = true;
    return [{ rec, clock, motion, link }];
  });
  // Motions with no input share a group only between the same two inputs, so
  // the groups stay in time order: that stretch's number is their key.
  const inputTimes = linked.flatMap(({ link }) => (link.input ? [link.input.t] : []));
  const noInputStretch = (at: number) => inputTimes.filter((t) => t <= at).length;
  const groups = new Map<
    InputEntry | number,
    Omit<SequenceGroup, "motions"> & { entries: Entry[] }
  >();
  for (const { rec, motion, link } of linked.sort((a, b) => a.clock - b.clock)) {
    const key = link.input ?? noInputStretch(link.at);
    const group = groups.get(key) ?? {
      at: link.at,
      // The grade of its first motion, the one closest to the input.
      input: link.input
        ? {
            kind: link.input.kind,
            ...(link.input.key !== undefined ? { key: link.input.key } : {}),
            element: parts(link.input.target),
            grade: link.grade,
          }
        : null,
      entries: [],
    };
    group.at = Math.min(group.at, link.at);
    groups.set(key, group);
    const same = group.entries.find((e) => e.el === rec.target && together(e.motion, motion));
    if (same) same.motion.properties.push(...motion.properties);
    else group.entries.push({ el: rec.target, motion });
  }
  return Array.from(groups.values(), ({ entries, ...g }) => ({
    ...g,
    motions: collapseSiblings(entries),
  })).sort((a, b) => a.at - b.at);
}
