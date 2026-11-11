// Triggers: what the user did, what changed in the DOM, and which animations
// started right after. Linked by timing only, so the export words them as
// evidence ("+4ms, handler"), not causation.
//
// The log always runs (rolling, in virtual time), so live frames get triggers
// too. A take copies its window of the log in take time, and its copy prints
// the Sequence (sequence.ts) from it through the same linking rule, `startLinker`;
// the Triggers section is for a frame with no take.

import {
  elementName,
  interactionName,
  isToolUI,
  labelParts,
  stableAttribute,
  tagWithClass,
} from "./dom";
import type { LabelParts } from "./names";
import { hasPointer } from "./picker";

export type InputKind = "click" | "pointerdown" | "keydown" | "focus" | "hover" | "unhover";

export interface InputEntry {
  t: number;
  kind: InputKind;
  target: Element;
  /** For keydown: the key. */
  key?: string;
  /** For pointer inputs: where the pointer was (client coordinates). */
  pointer?: { x: number; y: number };
  /** For hover and pointer-left: a wheel or trackpad scrolled since the last click, key or press. */
  scrolled?: true;
  /**
   * For hover and pointer-left: whether the pointer had moved to get there,
   * known as it is logged. The browser sends a move with every real hover; the
   * hover it makes when the page changes under a still pointer comes alone, at
   * exactly the pointer's last position. Unset when that position wasn't known
   * (and in made-up logs): then the entries' own positions are compared.
   */
  moved?: boolean;
  /**
   * What names its element, read as it is logged: a button may read "Show"
   * when clicked and "Hide" later in the take. Not read for a hover or
   * pointer-left (too many, and a big container's text is slow to read): the
   * Sequence names those from the page at the playhead.
   */
  parts?: LabelParts;
}

export interface ChangeEntry {
  t: number;
  /** The input whose event task this change happened in (its handler made it). */
  sameTaskAs?: InputEntry;
  kind: "attr" | "mount";
  el: Element;
  name?: string;
  old?: string | null;
  next?: string | null;
}

export interface TriggerLogData {
  inputs: InputEntry[];
  changes: ChangeEntry[];
  /** For a slice: where the pointer was before its first entry, if known. */
  pointerBefore?: { x: number; y: number };
}

/** One linked chain in a frame, serializable (stored with annotation captures). */
export interface TriggerLink {
  /** e.g. `data-state changed on Account menu (open → closed)`, or null if no DOM change was found. */
  change: string | null;
  /** ms from the input to the change (or to the animation start, without a change). */
  delta: number;
  grade: "handler" | "next frame" | "async";
  /** Animation names that started, e.g. ["opacity", "transform"]. */
  started: string[];
  on: string;
  /** The animation ran on a different element than the one that changed. */
  onOther?: boolean;
  /** Identical links on this many elements (e.g. 8 sections), collapsed into one line. */
  count?: number;
}

export interface TriggerSummary {
  /** e.g. `click on "Account"`, or null when nothing the user did came shortly before. */
  input: string | null;
  /** ms from the frame's origin. */
  at: number;
  links: TriggerLink[];
}

const KEEP_MS = 30_000;
const LOOKBACK_MS = 1500;
/** A change counts for an animation that started up to a frame before it (same React commit). */
const SAME_FRAME_MS = 16;
/**
 * How far apart two start times can be and still be one moment. A start is an
 * estimate: a finished animation keeps the one made when it was first seen, a
 * running one is worked back from its currentTime, and each can be a frame off
 * in either direction. Two frames, with a little room.
 */
export const START_SLACK_MS = 40;
/** A focus this soon after a click or key was caused by it. */
const FOCUS_FOLLOWS_MS = 100;
/**
 * A pointer less than this far from where the last input had it hasn't moved.
 * Chrome reports a click at whole pixels (599, 449) and its pointer events at
 * fractions (599.99, 449.5).
 */
const STILL_PX = 1;
/** Two pointer events this close are at one spot: the page-made hover repeats the last position exactly. */
const SAME_SPOT_PX = 0.01;
const TRACKED_ATTR = /^(class|open|hidden|checked|disabled|aria-.+|data-.+)$/;

/**
 * Short name for an element: aria-label, else its stable hook, else tag.class
 * with its text in quotes (a badge is `span.badge "5"`, never `5`).
 */
export function shortName(el: Element): string {
  const aria = el.getAttribute("aria-label");
  if (aria) return aria.trim();
  const hook = stableAttribute(el);
  if (hook) return hook;
  const text = elementName(el);
  const tagClass = tagWithClass(el);
  return text ? `${tagClass} "${text}"` : tagClass;
}

/**
 * Where the pointer was for this event. A click the keyboard or code fired
 * (detail 0) reports (0, 0), which isn't where the pointer is.
 */
function pointerAt(e: Event): InputEntry["pointer"] {
  if (!(e instanceof MouseEvent) || !hasPointer(e)) return undefined;
  return { x: e.clientX, y: e.clientY };
}

export class TriggerLog {
  data: TriggerLogData = { inputs: [], changes: [] };
  private lastHover: Element | null = null;
  /** The input whose task is still running: mutation callbacks run before a posted message. */
  private taskInput: InputEntry | null = null;
  private taskEnd = new MessageChannel();
  /** A wheel or trackpad scroll since the last click, key or press: it moved the page under the pointer. */
  private scrolled = false;
  /** Where the last pointer event had the pointer, moves included. */
  private pointer: InputEntry["pointer"];

  constructor(private readonly now: () => number) {
    this.taskEnd.port1.onmessage = () => {
      this.taskInput = null;
    };
    const add = (kind: InputKind) => (e: Event) => {
      const target = e.composedPath()[0];
      if (!(target instanceof Element) || isToolUI(target)) return;
      const scrolled = this.scrolled ? (true as const) : undefined;
      if (kind !== "hover") this.scrolled = false;
      // A click's position is rounded to whole pixels, so it isn't kept.
      const pointer = pointerAt(e);
      const moved =
        kind === "hover" && pointer && this.pointer
          ? Math.abs(pointer.x - this.pointer.x) > SAME_SPOT_PX ||
            Math.abs(pointer.y - this.pointer.y) > SAME_SPOT_PX
          : undefined;
      if (pointer && kind !== "click") this.pointer = pointer;
      if (kind === "hover") {
        if (target === this.lastHover) return;
        if (this.lastHover)
          this.push({
            t: this.now(),
            kind: "unhover",
            target: this.lastHover,
            pointer,
            scrolled,
            moved,
          });
        this.lastHover = target;
      }
      this.push({
        t: this.now(),
        kind,
        target,
        key: e instanceof KeyboardEvent ? e.key : undefined,
        pointer,
        scrolled: kind === "hover" ? scrolled : undefined,
        moved,
        parts: kind === "hover" ? undefined : labelParts(target),
      });
    };
    window.addEventListener("pointerdown", add("pointerdown"), true);
    window.addEventListener("click", add("click"), true);
    window.addEventListener("keydown", add("keydown"), true);
    window.addEventListener("focusin", add("focus"), true);
    window.addEventListener("pointerover", add("hover"), true);
    // The wheel, not the scroll event: Chrome sends the hover a scroll brings
    // before that frame's scroll event. A scroll a click's handler makes (into
    // view) stays the click's.
    const onWheel = (e: Event) => {
      const target = e.composedPath()[0];
      if (target instanceof Element && !isToolUI(target)) this.scrolled = true;
    };
    window.addEventListener("wheel", onWheel, { capture: true, passive: true });
    // Moves inside one element aren't logged, only remembered: Chrome sends a
    // hover before the move that caused it, so a real hover is away from here.
    const onMove = (e: PointerEvent) => {
      this.pointer = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener("pointermove", onMove, { capture: true, passive: true });

    new MutationObserver((records) => {
      const t = this.now();
      for (const r of records) {
        if (r.type === "attributes") {
          const el = r.target as Element;
          if (!r.attributeName || !TRACKED_ATTR.test(r.attributeName) || isToolUI(el)) continue;
          const next = el.getAttribute(r.attributeName);
          if (next === r.oldValue) continue;
          this.data.changes.push({
            t,
            kind: "attr",
            el,
            name: r.attributeName,
            old: r.oldValue,
            next,
            sameTaskAs: this.taskInput ?? undefined,
          });
        } else {
          for (const n of Array.from(r.addedNodes)) {
            if (n instanceof Element && !isToolUI(n))
              this.data.changes.push({
                t,
                kind: "mount",
                el: n,
                sameTaskAs: this.taskInput ?? undefined,
              });
          }
        }
      }
      this.prune();
    }).observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeOldValue: true,
    });
  }

  private push(entry: InputEntry): void {
    this.data.inputs.push(entry);
    if (entry.kind === "hover" || entry.kind === "unhover") return;
    // Changes made before this task ends were made by this input's handlers.
    // A focus never takes over: a click's handler focusing a field fires
    // focusin in the same task, and that focus is a consequence. Chrome runs
    // input events ahead of posted messages, so a pointerdown's "task ended"
    // message can arrive after the click: the latest pointer/key input wins.
    if (entry.kind === "focus" && this.taskInput) return;
    this.taskInput = entry;
    this.taskEnd.port2.postMessage(null);
    this.prune();
  }

  /** Virtual time a take that is recording started at; null when none is. Its inputs are kept until it stops. */
  keepFrom: number | null = null;

  private prune(): void {
    const cutoff = pruneCutoff(this.now(), this.keepFrom);
    const { inputs, changes } = this.data;
    while (inputs.length && inputs[0]!.t < cutoff) inputs.shift();
    while (changes.length && changes[0]!.t < cutoff) changes.shift();
  }

  /** Entries between two virtual times, shifted so `from` is 0 (for a take). */
  slice(from: number, to: number): TriggerLogData {
    const within = (e: { t: number }) => e.t >= from - LOOKBACK_MS && e.t <= to;
    const copies = new Map<InputEntry, InputEntry>();
    const inputs = this.data.inputs.filter(within).map((e) => {
      const copy = { ...e, t: e.t - from };
      copies.set(e, copy);
      return copy;
    });
    const changes = this.data.changes.filter(within).map((c) => ({
      ...c,
      t: c.t - from,
      sameTaskAs: c.sameTaskAs ? copies.get(c.sameTaskAs) : undefined,
    }));
    const before = this.data.inputs.findLast(
      (e) => e.t < from - LOOKBACK_MS && e.pointer && e.kind !== "unhover",
    );
    return { inputs, changes, pointerBefore: before?.pointer };
  }
}

/** `click on "Undo"`: an input as a live frame's Triggers section words it. */
function inputText(e: InputEntry): string {
  const who = interactionName(e.target);
  switch (e.kind) {
    case "keydown":
      return `key ${e.key === " " ? "Space" : e.key} on ${who}`;
    case "focus":
      return `focus on ${who}`;
    case "hover":
      return `hover on ${who}`;
    case "unhover":
      return `pointer left ${who}`;
    default:
      return `${e.kind} on ${who}`;
  }
}

/**
 * Entries older than this go: 30 seconds back, or, while a take is recording
 * (they can run two minutes), back to its start and the look-back before it.
 */
export function pruneCutoff(now: number, keepFrom: number | null): number {
  const cutoff = now - KEEP_MS;
  return keepFrom === null ? cutoff : Math.min(cutoff, keepFrom - LOOKBACK_MS);
}

function changeText(c: ChangeEntry): string {
  if (c.kind === "mount") return `${shortName(c.el)} mounted`;
  const values = c.name === "class" ? "" : ` (${c.old ?? "none"} → ${c.next ?? "none"})`;
  return `${c.name} changed on ${shortName(c.el)}${values}`;
}

function grade(delta: number, sameTask: boolean): TriggerLink["grade"] {
  if ((sameTask && delta <= 50) || delta <= 8) return "handler";
  if (delta <= 50) return "next frame";
  return "async";
}

/**
 * The inputs that count. A hover or pointer-left entry counts only when the
 * pointer moved since the last input that knew where it was: one made by the
 * page changing under a still pointer (the browser re-checks what is under it)
 * is dropped, so the click or key that changed the page owns what follows.
 * A wheel or trackpad scroll moves the page under the pointer as a move
 * would, so a hover after one counts.
 */
function withoutStillHovers(
  inputs: InputEntry[],
  pointerBefore?: InputEntry["pointer"],
): InputEntry[] {
  let last = pointerBefore;
  return inputs.filter((e) => {
    const p = e.pointer;
    const sameAsLast =
      !!p && !!last && Math.abs(p.x - last.x) < STILL_PX && Math.abs(p.y - last.y) < STILL_PX;
    const still =
      (e.kind === "hover" || e.kind === "unhover") &&
      !e.scrolled &&
      // Known when it was logged; else told from the positions in the log.
      (e.moved === undefined ? sameAsLast : !e.moved);
    // A pointer-left entry shares its position with the hover logged with it.
    if (p && e.kind !== "unhover") last = p;
    return !still;
  });
}

const related = (a: Element, b: Element) => a === b || a.contains(b) || b.contains(a);

export interface StartedAnimation {
  el: Element;
  name: string;
  /** Same time base as the log. */
  startedAt: number;
}

/** What set off animations that started on one element at one moment. */
export interface StartLink {
  /** The input, or null when nothing the user did came shortly before. */
  input: InputEntry | null;
  /** The DOM change on the element (or an ancestor, or its mount) just before it started. */
  change: ChangeEntry | null;
  /** When it was set off: the input's time, else the change's, else the start. */
  at: number;
  /** ms from the input to the change (or to the start, without a change); without an input, from the change to the start. */
  delta: number;
  grade: TriggerLink["grade"];
}

/**
 * The one rule that links an animation to the change and the input just
 * before it, for the Triggers section and the Sequence alike: the log's inputs
 * without the hovers a still pointer made, read once per log.
 */
export function startLinker(log: TriggerLogData): (el: Element, startedAt: number) => StartLink {
  const inputs = withoutStillHovers(log.inputs, log.pointerBefore);
  return (el, startedAt) => {
    let change: ChangeEntry | null = null;
    for (const c of log.changes) {
      if (c.t > startedAt + SAME_FRAME_MS || c.t < startedAt - LOOKBACK_MS) continue;
      if (c.el === el || c.el.contains(el)) change = c; // latest wins (sorted by time)
    }
    const pivot = change ? change.t : startedAt;
    let input: InputEntry | null = null;
    for (const e of inputs) {
      if (e.t > pivot + 2 || e.t < pivot - LOOKBACK_MS) continue;
      // Hover only counts on a related element; clicks and keys count anywhere.
      if (
        (e.kind === "hover" || e.kind === "unhover") &&
        !related(e.target, el) &&
        !(change && related(e.target, change.el))
      )
        continue;
      if (
        e.kind === "pointerdown" &&
        inputs.some(
          (x) => x.kind === "click" && x.target === e.target && x.t >= e.t && x.t <= pivot + 2,
        )
      )
        continue;
      input = e;
    }
    // A focus right after a click or key press is its consequence, not the cause.
    if (input?.kind === "focus") {
      const cause = inputs
        .filter(
          (x) =>
            (x.kind === "click" || x.kind === "keydown" || x.kind === "pointerdown") &&
            x.t <= input!.t &&
            input!.t - x.t <= FOCUS_FOLLOWS_MS,
        )
        .pop();
      if (cause) input = cause;
    }
    const delta = Math.max(0, Math.round(pivot - (input ? input.t : pivot)));
    return {
      input,
      change,
      at: input ? input.t : pivot,
      delta: input ? delta : Math.round(startedAt - (change?.t ?? startedAt)),
      grade: input ? grade(delta, !!change && change.sameTaskAs === input) : "async",
    };
  };
}

/**
 * Link animations that started to the DOM change and the input just before them.
 * `base` is the time that prints as 0ms.
 */
export function findTriggers(
  started: StartedAnimation[],
  log: TriggerLogData,
  base: number,
): TriggerSummary[] {
  // Animations that started together on one element are one link.
  const groups: { el: Element; startedAt: number; names: string[] }[] = [];
  for (const a of started) {
    const g = groups.find(
      (x) => x.el === a.el && Math.abs(x.startedAt - a.startedAt) < START_SLACK_MS,
    );
    if (g) {
      if (!g.names.includes(a.name)) g.names.push(a.name);
    } else groups.push({ el: a.el, startedAt: a.startedAt, names: [a.name] });
  }

  const linkOf = startLinker(log);
  const byInput = new Map<InputEntry | null, { at: number; links: TriggerLink[] }>();
  for (const g of groups.sort((a, b) => a.startedAt - b.startedAt)) {
    const { input, change, at, delta, grade } = linkOf(g.el, g.startedAt);
    const link: TriggerLink = {
      change: change ? changeText(change) : null,
      delta,
      grade,
      started: g.names,
      on: shortName(g.el),
      onOther: change !== null && change.el !== g.el,
    };
    const entry = byInput.get(input) ?? { at: Math.round(at - base), links: [] };
    const same = entry.links.find(
      (l) =>
        l.change === link.change &&
        l.on === link.on &&
        l.grade === link.grade &&
        l.started.join() === link.started.join(),
    );
    if (same) same.count = (same.count ?? 1) + 1;
    else entry.links.push(link);
    byInput.set(input, entry);
  }

  return Array.from(byInput, ([input, v]) => ({
    input: input ? inputText(input) : null,
    at: v.at,
    links: v.links,
  })).sort((a, b) => a.at - b.at);
}
