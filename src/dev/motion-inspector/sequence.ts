// The Sequence: everything that moved in a take, in order, under what set it
// off. Pure: a take in, serializable groups out; the formatter prints them.

import { keyframeInfos, motionEasing, propertyRanges } from "./describe";
import { labelParts } from "./dom";
import type { LabelParts } from "./names";
import { startTimeOf, type AnimRecord, type Take } from "./recorder";
import { inputText, START_SLACK_MS, startLinker, type InputEntry } from "./triggers";
import type { SequenceGroup, SequenceMotion } from "./types";

export interface SequenceOptions {
  /** What names an element (dom.ts `labelParts` on the page). */
  parts?: (el: Element) => LabelParts;
  /** The trim handles (take time, ms): only motions moving inside them. Default: the whole take. */
  range?: { from: number; to: number };
}

/** One recorded animation as a motion; the recorder's keyframes are already density-corrected. */
function motionOf(
  rec: AnimRecord,
  clock: number,
  parts: LabelParts,
  take: Take,
  rangeEnd: number,
): SequenceMotion {
  // The keyframes are already the stylesheet's (the recorder corrected them): factor 1.
  const keyframes = keyframeInfos(rec.keyframes, 1);
  const duration = typeof rec.timing.duration === "number" ? rec.timing.duration : null;
  const delay = rec.timing.delay ?? 0;
  const start = clock + delay;
  const planned = duration === null ? null : start + duration * (rec.timing.iterations ?? 1);
  // A canceled one (a hover left half-way) ends where it was cut.
  const end =
    planned === null
      ? (rec.finishedAt ?? rec.endedAt ?? take.duration)
      : Math.min(planned, rec.endedAt ?? Infinity);
  return {
    element: parts,
    ...(rec.pseudo ? { pseudo: rec.pseudo } : {}),
    kind: rec.kind,
    properties: propertyRanges(keyframes),
    start,
    end,
    duration,
    easing: motionEasing(rec.timing.easing ?? "linear", keyframes),
    delay,
    running: end > rangeEnd,
  };
}

/** Same element, started together with the same timing: one motion (opacity and transform of one change). */
const together = (a: SequenceMotion, b: SequenceMotion) =>
  a.pseudo === b.pseudo &&
  a.kind === b.kind &&
  a.duration === b.duration &&
  a.delay === b.delay &&
  a.easing === b.easing &&
  Math.abs(a.start - b.start) < START_SLACK_MS;

/** The same motion, apart from when it starts: what staggered siblings share. */
const sameMotion = (a: SequenceMotion, b: SequenceMotion) =>
  a.pseudo === b.pseudo &&
  a.kind === b.kind &&
  a.mounted === b.mounted &&
  a.duration === b.duration &&
  a.easing === b.easing &&
  JSON.stringify(a.properties) === JSON.stringify(b.properties);

interface Entry {
  el: Element;
  motion: SequenceMotion;
}

/** Siblings with the same motion: one entry with their count and the spacing of their starts. */
function collapseSiblings(entries: Entry[]): SequenceMotion[] {
  const out: { els: Element[]; motion: SequenceMotion; starts: number[] }[] = [];
  for (const { el, motion } of entries) {
    const into = out.find(
      (o) =>
        !!el.parentElement &&
        o.els[0]!.parentElement === el.parentElement &&
        !o.els.includes(el) &&
        sameMotion(o.motion, motion),
    );
    if (!into) {
      out.push({ els: [el], motion: { ...motion }, starts: [motion.start] });
      continue;
    }
    into.els.push(el);
    into.starts.push(motion.start);
    into.motion.end = Math.max(into.motion.end, motion.end);
    into.motion.running ||= motion.running;
  }
  return out.map(({ motion, starts }) => {
    if (starts.length < 2) return motion;
    const first = Math.min(...starts);
    const spacing = Math.round((Math.max(...starts) - first) / (starts.length - 1));
    return { ...motion, start: first, stagger: { count: starts.length, spacing } };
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
    const motion = motionOf(rec, clock, parts(rec.target), take, to);
    if (motion.end < from || motion.start > to) return [];
    const link = linkOf(rec.target, clock);
    if (link.change?.kind === "mount") motion.mounted = true;
    return [{ rec, clock, motion, link }];
  });
  // Motions with no input are one group between two inputs, so the groups stay in time order.
  const inputTimes = linked.flatMap(({ link }) => (link.input ? [link.input.t] : []));
  const groups = new Map<
    InputEntry | number,
    Omit<SequenceGroup, "motions"> & { entries: Entry[] }
  >();
  for (const { rec, motion, link } of linked.sort((a, b) => a.clock - b.clock)) {
    const key = link.input ?? inputTimes.filter((t) => t <= link.at).length;
    const group = groups.get(key) ?? {
      at: link.at,
      input: link.input ? { text: inputText(link.input), grade: link.grade } : null,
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
