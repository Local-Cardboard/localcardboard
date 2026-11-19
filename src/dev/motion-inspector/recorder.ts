// Recording a take: everything needed to put the real DOM back into the state
// it was in at any moment of the recording.
//
// - DOM changes (nodes added/removed, attributes, text) from a MutationObserver,
//   with old and new values so they can be undone and redone in order.
// - Form values (typing doesn't change the DOM), from input/change events.
// - Every page animation with its keyframes, timing and a piecewise-linear
//   map from recording time to the animation's currentTime.
// - Frame times (for frame-by-frame stepping) and hover/focus changes.
//
// Times are recording time: virtual ms since the take started, so a take
// recorded at 0.25× is measured in animation time, like the export.

import { pageFactor, transformFactor, trueValue } from "./density";
import { trueFontKeyframes } from "./fonts";
import { animationTarget, isToolUI, labelParts } from "./dom";
import { isGhost } from "./ghosts";
import { FrozenSpans, realToRecording, type FrozenSpan, type PerfSummary } from "./perf";
import type { LabelParts } from "./names";
import type { TriggerLogData } from "./triggers";
import type { AnimKind, StyleRule } from "./types";

export type Op =
  | {
      t: number;
      type: "child";
      parent: Node;
      added: Node[];
      removed: Node[];
      prev: Node | null;
      next: Node | null;
    }
  | {
      t: number;
      type: "attr";
      el: Element;
      name: string;
      ns: string | null;
      old: string | null;
      next: string | null;
      styleProps?: string[];
      /** For a style change in a scoped take: was the element inside the scope when it happened? */
      inScope?: boolean;
    }
  | { t: number; type: "text"; node: CharacterData; old: string; next: string }
  | {
      t: number;
      type: "value";
      el: FormControl;
      prop: "value" | "checked";
      old: string | boolean;
      next: string | boolean;
    };

type FormControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** One stretch of an animation's clock: currentTime = ct + (t - t0) * rate. */
interface Segment {
  t: number;
  ct: number;
  rate: number;
}

export interface AnimRecord {
  seq: number;
  anim: Animation;
  target: Element;
  pseudo: string | null;
  kind: AnimKind;
  name: string;
  /** What names its element, read when it started: its text may change later in the take. */
  parts?: LabelParts;
  keyframes: Keyframe[];
  timing: EffectTiming;
  /** First seen (recording time); -Infinity if it was already running when the take started. */
  bornAt: number;
  finishedAt: number | null;
  /**
   * Stops affecting the page from here: cancelled or auto-removed, or, after it
   * finished, moved off its held end by the page (played again, reversed, sought).
   */
  endedAt: number | null;
  /**
   * A finished CSS transition keeps showing its end value until this moment: when
   * the next transition on the same element and property starts, else the take's
   * end (Infinity). Replay can't put the pointer or the keyboard focus back on an
   * element, so without the hold a hovered, pressed or focused look falls back to
   * rest as its transition ends. null: holds nothing. Set by markHolds.
   */
  heldUntil: number | null;
  segments: Segment[];
  /** The stylesheet rule that set it, read when it was noted: replay can't put the hover back. */
  rule: StyleRule | null;
  /**
   * The page itself had paused it (`pause()`) when the take stopped. Not a pause of
   * ours, and not one from `animation-play-state`, which the style puts back by itself.
   */
  pausedByPage?: boolean;
}

export interface InteractionSample {
  t: number;
  hovered: Element | null;
  focused: Element | null;
}

export interface Take {
  id: number;
  /** Started from document_start by a page-load take (⇧L); time 0 is the first paint. */
  pageLoad: boolean;
  /** Real (performance timeline) timestamp of every recorded frame, paired with `frames`. */
  framesReal: number[];
  /** Real time the page spent frozen during the take: no frames are kept in it. */
  frozenSpans: FrozenSpan[];
  /** Every speed the take was recorded at, in the order it first used them. */
  speeds: number[];
  /** Virtual time when the take started. */
  startedAt: number;
  /** Inputs and DOM changes during the take (recording time), for triggers. */
  triggers: TriggerLogData;
  /** Elements the take was scoped to (hold S + click); empty = whole page. */
  scope: Element[];
  /** Performance over the take, filled in by the engine when it stops. */
  perf?: PerfSummary;
  duration: number;
  ops: Op[];
  anims: AnimRecord[];
  frames: number[];
  interactions: InteractionSample[];
  /** Hit the size cap and stopped early. */
  truncated: boolean;
}

export interface RecorderHost {
  now(): number; // virtual
  /** The app's own playbackRate for an animation (without our speed factor). */
  baseRate(anim: Animation): number;
  /** True if the engine paused it for a freeze (its clock still counts as running). */
  pausedByUs(anim: Animation): boolean;
  pageAnimations(): Animation[];
  hovered(): Element | null;
  focused(): Element | null;
  requestFrame(cb: () => void): number;
  cancelFrame(id: number): void;
  /** Scoped take: only animations inside these elements are recorded. Empty = all. */
  scope: Element[];
  /** The trigger log's entries between two virtual times, rebased to the first. */
  triggerSlice(from: number, to: number): TriggerLogData;
  /** Real time (performance timeline), for frame timing. */
  realNow(): number;
  /** The speed the page is running at now. */
  speed(): number;
  /** The page is frozen: the recorder keeps no frames while it is. */
  frozen(): boolean;
  /** The stylesheet rule that set an animation, read when it started (rule.ts). */
  styleRule(anim: Animation): StyleRule | null;
}

/** What the early script (early.ts) collected before the engine booted. */
export interface EarlyData {
  records: MutationRecord[];
  times: number[];
  anims: { anim: Animation; t: number; ct: number | null }[];
  observer: MutationObserver | null;
  stop: (() => void) | null;
}

export interface RecorderOptions {
  /** Virtual time the take counts from (default: now). Page-load takes start at 0, the navigation. */
  origin?: number;
  /** Page-load take: DOM changes and CSS animations caught before boot. */
  early?: EarlyData;
  /** Page-load take: at stop, move time 0 to the first paint (a real timestamp), if known. */
  firstPaint?: () => number | null;
}

/**
 * Take IDs, unique across reloads: saved annotations keep the ID of the take they
 * were pinned to, so a count that restarted at 1 gave a new take the last
 * session's pins. Starts from the clock and counts up.
 */
let lastTakeId = 0;
// Real time: the page's Date.now is the inspector's, which runs ahead at 2× and would
// let a reload start below the last session's IDs. Read at call time (realtime.ts
// saves the real one on window), so this module loads without a window in tests.
const realDateNow = () =>
  (
    globalThis as { __motionInspectorReal?: { dateNow(): number } }
  ).__motionInspectorReal?.dateNow() ?? Date.now();
const nextTakeId = () => (lastTakeId = Math.max(lastTakeId + 1, realDateNow()));

const MAX_OPS = 60_000;
const MAX_DURATION = 120_000;
const DRIFT_MS = 2;
/** One frame at 60Hz. */
const FRAME_MS = 1000 / 60;

function kindOf(anim: Animation): AnimKind {
  if (typeof CSSTransition !== "undefined" && anim instanceof CSSTransition)
    return "css-transition";
  if (typeof CSSAnimation !== "undefined" && anim instanceof CSSAnimation) return "css-animation";
  return "waapi";
}

function nameOf(anim: Animation, kind: AnimKind, keyframes: Keyframe[]): string {
  if (kind === "css-transition") return (anim as CSSTransition).transitionProperty;
  if (kind === "css-animation") return (anim as CSSAnimation).animationName;
  if (anim.id) return anim.id;
  const props = new Set<string>();
  for (const kf of keyframes)
    for (const k of Object.keys(kf))
      if (!["offset", "easing", "composite", "computedOffset"].includes(k)) props.add(k);
  return Array.from(props).join(", ") || "animation";
}

function isFormControl(el: unknown): el is FormControl {
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  );
}

function controlValue(el: FormControl, prop: "value" | "checked"): string | boolean {
  return prop === "checked" ? (el as HTMLInputElement).checked : el.value;
}

function valueProp(el: FormControl): "value" | "checked" {
  return el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")
    ? "checked"
    : "value";
}

/** The radios that share a name with `radio`: same form (or none) in the same tree. */
function radioGroup(radio: HTMLInputElement): HTMLInputElement[] {
  if (!radio.name) return [radio];
  const root = radio.getRootNode() as Document | ShadowRoot;
  return Array.from(root.querySelectorAll<HTMLInputElement>('input[type="radio"]')).filter(
    (r) => r.name === radio.name && r.form === radio.form,
  );
}

/** "transform: x; opacity: 1" → Map */
function parseStyle(text: string | null): Map<string, string> {
  const out = new Map<string, string>();
  if (!text) return out;
  for (const part of text.split(";")) {
    const i = part.indexOf(":");
    if (i < 0) continue;
    out.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  return out;
}

function changedStyleProps(old: string | null, next: string | null): string[] {
  const a = parseStyle(old);
  const b = parseStyle(next);
  const out: string[] = [];
  for (const [k, v] of b) if (a.get(k) !== v) out.push(k);
  for (const k of a.keys()) if (!b.has(k)) out.push(k);
  return out;
}

function isToolNode(node: Node): boolean {
  const el = node instanceof Element ? node : node.parentElement;
  return el ? isToolUI(el) : false;
}

export class Recorder {
  private take: Take;
  private records = new Map<Animation, AnimRecord>();
  /** Removes the listeners noteAnimation put on the page's animations. */
  private unlisten = new Map<Animation, () => void>();
  /** Page-load take: on the page before the engine booted (seen early, or found at boot). */
  private onPageAtBoot = new WeakSet<AnimRecord>();
  private seq = 0;
  private observer: MutationObserver;
  private frameHandle: number | null = null;
  private lastValues = new WeakMap<FormControl, string | boolean>();
  private stopped = false;
  private onLimit: () => void;
  private frozen = new FrozenSpans();

  private firstPaint: (() => number | null) | null;

  constructor(
    private readonly host: RecorderHost,
    onLimit: () => void,
    opts: RecorderOptions = {},
  ) {
    this.onLimit = onLimit;
    this.firstPaint = opts.firstPaint ?? null;
    pageFactor(true); // measured as the take starts, before the observer below is listening
    const startedAt = opts.origin ?? host.now();
    this.take = {
      id: nextTakeId(),
      pageLoad: !!opts.early,
      framesReal: [host.realNow()],
      frozenSpans: this.frozen.spans,
      speeds: [],
      startedAt,
      triggers: { inputs: [], changes: [] },
      scope: host.scope,
      duration: 0,
      ops: [],
      anims: [],
      frames: [host.now() - startedAt],
      interactions: [],
      truncated: false,
    };
    if (opts.early) this.ingestEarly(opts.early);

    // Form values at the start, so the first edit knows what it replaced.
    for (const el of Array.from(document.querySelectorAll("input, textarea, select"))) {
      if (isFormControl(el) && !isToolUI(el))
        this.lastValues.set(el, controlValue(el, valueProp(el)));
    }
    for (const anim of host.pageAnimations()) {
      if (!opts.early) {
        this.noteAnimation(anim, -Infinity);
        continue;
      }
      // Page-load take: an animation the early script missed (the app booted before
      // the frame that dispatches its animationstart) began before now. Seed it with
      // its currentTime, so noteAnimation back-dates it to its real start, like the
      // ones the early script saw. Before boot the page ran at 1×.
      const now = this.t();
      const ct = anim.currentTime;
      this.noteAnimation(anim, now, typeof ct === "number" ? { t: now, ct } : undefined);
    }
    this.sampleInteraction(this.t());

    this.observer = new MutationObserver((records) => this.onMutations(records));
    this.observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeOldValue: true,
      characterData: true,
      characterDataOldValue: true,
    });
    window.addEventListener("input", this.onInput, true);
    window.addEventListener("change", this.onInput, true);
    const loop = () => {
      this.frame();
      if (!this.stopped) this.frameHandle = host.requestFrame(loop);
    };
    this.frameHandle = host.requestFrame(loop);
  }

  private t(): number {
    return this.host.now() - this.take.startedAt;
  }

  /** Page-load take: replay what the early script saw, in order, with its own times. */
  private ingestEarly(early: EarlyData): void {
    if (early.observer) {
      const t = this.host.now();
      for (const r of early.observer.takeRecords()) {
        early.records.push(r);
        early.times.push(t);
      }
      early.observer.disconnect();
    }
    early.stop?.();
    let i = 0;
    while (i < early.records.length) {
      const t = early.times[i];
      const batch: MutationRecord[] = [];
      while (i < early.records.length && early.times[i] === t) batch.push(early.records[i++]!);
      this.onMutations(batch, t! - this.take.startedAt);
    }
    for (const a of early.anims)
      this.noteAnimation(
        a.anim,
        a.t - this.take.startedAt,
        a.ct === null ? undefined : { t: a.t - this.take.startedAt, ct: a.ct },
        true,
      );
  }

  // ---- animations ----

  /** Real time the take began at: 0 for a page-load take, which starts with the page. */
  get startedReal(): number {
    return this.take.pageLoad ? 0 : (this.take.framesReal[0] ?? this.host.realNow());
  }

  /** Called for every page animation the engine sees while recording. */
  noteAnimation(
    anim: Animation,
    bornAt = this.t(),
    seed?: { t: number; ct: number },
    /** The early script saw it start in the page, so its element is taken whatever has happened to it since. */
    seenInPage = false,
  ): void {
    if (this.stopped || isGhost(anim) || this.records.has(anim)) return;
    const target = animationTarget(anim);
    const effect = anim.effect as KeyframeEffect | null;
    if (!target || !effect || isToolUI(target)) return;
    // Never in the page when first seen: Motion's feature test animates a <div> it never
    // adds. Looked at once, here, so an element removed later in the take still counts.
    // One the early script saw was in the page when it saw it.
    if (!seenInPage && !target.isConnected) return;
    if (!inScope(this.host.scope, target)) return;
    let keyframes: Keyframe[];
    try {
      // The ghosts are built from these, so the take moves as far as the page did.
      const factor = transformFactor(anim, target);
      keyframes = trueFontKeyframes(anim, target, effect.getKeyframes()).map((kf) => {
        const copy: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(kf))
          if (k !== "computedOffset" && v !== undefined) copy[k] = trueValue(k, v, factor);
        return copy as Keyframe;
      });
    } catch {
      return;
    }
    const kind = kindOf(anim);
    const rec: AnimRecord = {
      seq: this.seq++,
      anim,
      target,
      pseudo: effect.pseudoElement ?? null,
      kind,
      name: nameOf(anim, kind, keyframes),
      parts: labelParts(target),
      keyframes,
      timing: effect.getTiming(),
      bornAt,
      finishedAt: null,
      endedAt: null,
      heldUntil: null,
      segments: [],
      rule: this.host.styleRule(anim),
    };
    this.records.set(anim, rec);
    this.take.anims.push(rec);
    if (seed) {
      this.onPageAtBoot.add(rec);
      // Seen by the early script, or back-dated at boot: its clock was at ct then; if it has finished since, say when.
      const rate = this.host.baseRate(anim) || 1;
      rec.segments.push({ t: seed.t, ct: seed.ct, rate });
      // It started ct ago, not when we saw it: animationstart fires a frame after the
      // start, which can be after first paint (take time 0) for an intro animation.
      if (rate > 0) rec.bornAt = Math.min(rec.bornAt, seed.t - seed.ct / rate);
      if (anim.playState === "finished") {
        const end = effect.getComputedTiming().endTime;
        if (typeof end === "number" && Number.isFinite(end))
          rec.finishedAt = seed.t + (end - seed.ct) / rate;
      }
    }
    this.sampleAnimation(rec, this.t());
    const end = (finished: boolean) => () => {
      if (this.stopped) return;
      const t = this.t();
      if (finished) rec.finishedAt ??= t;
      else rec.endedAt ??= t;
    };
    const onFinish = end(true);
    const onEnd = end(false);
    anim.addEventListener("finish", onFinish);
    anim.addEventListener("cancel", onEnd);
    anim.addEventListener("remove", onEnd);
    // Taken off at stop: a long-lived animation would otherwise keep every take alive.
    // And when the page plays it again: that run's end belongs to its own record.
    this.unlisten.set(anim, () => {
      anim.removeEventListener("finish", onFinish);
      anim.removeEventListener("cancel", onEnd);
      anim.removeEventListener("remove", onEnd);
    });
  }

  /** Keep the animation's time map accurate: add a segment when it drifts (pause, seek, rate change). */
  private sampleAnimation(rec: AnimRecord, t: number): void {
    const { anim } = rec;
    if (rec.endedAt !== null || rec.finishedAt !== null) return;
    const ct = typeof anim.currentTime === "number" ? anim.currentTime : null;
    if (ct === null) return;
    const running = anim.playState === "running" || this.host.pausedByUs(anim);
    const rate = running ? this.host.baseRate(anim) : 0;
    const last = rec.segments[rec.segments.length - 1];
    if (last) {
      const predicted = last.ct + (t - last.t) * last.rate;
      if (Math.abs(predicted - ct) <= DRIFT_MS && last.rate === rate) return;
    }
    rec.segments.push({ t, ct, rate });
  }

  // ---- DOM ----

  private onMutations(records: MutationRecord[], at?: number): void {
    if (this.stopped) return;
    const t = at ?? this.t();
    const ops = this.take.ops;
    // The new value of an attribute/text change is the old value of the next
    // change to the same thing in this batch, or the current value.
    // Latest change per element+attribute in this batch, and per text node.
    const pendingAttr = new Map<Element, Map<string, Extract<Op, { type: "attr" }>>>();
    const batchAttr: Extract<Op, { type: "attr" }>[] = [];
    const pendingText = new Map<CharacterData, Extract<Op, { type: "text" }>>();

    for (const r of records) {
      if (r.type === "childList") {
        if (isToolNode(r.target)) continue;
        const added = Array.from(r.addedNodes).filter((n) => !isToolNode(n));
        const removed = Array.from(r.removedNodes).filter(
          (n) => !(n instanceof Element && isToolUI(n)),
        );
        if (!added.length && !removed.length) continue;
        ops.push({
          t,
          type: "child",
          parent: r.target,
          added,
          removed,
          prev: r.previousSibling,
          next: r.nextSibling,
        });
      } else if (r.type === "attributes") {
        const el = r.target as Element;
        if (isToolUI(el) || !r.attributeName) continue;
        const key = `${r.attributeNamespace ?? ""}|${r.attributeName}`;
        let perEl = pendingAttr.get(el);
        if (!perEl) pendingAttr.set(el, (perEl = new Map()));
        const prev = perEl.get(key);
        if (prev) prev.next = r.oldValue;
        const op: Extract<Op, { type: "attr" }> = {
          t,
          type: "attr",
          el,
          name: r.attributeName,
          ns: r.attributeNamespace,
          old: r.oldValue,
          next: null,
        };
        perEl.set(key, op);
        batchAttr.push(op);
        ops.push(op);
      } else if (r.type === "characterData") {
        const node = r.target as CharacterData;
        if (isToolNode(node)) continue;
        const prev = pendingText.get(node);
        if (prev) prev.next = r.oldValue ?? "";
        const op: Extract<Op, { type: "text" }> = {
          t,
          type: "text",
          node,
          old: r.oldValue ?? "",
          next: "",
        };
        pendingText.set(node, op);
        ops.push(op);
      }
    }
    for (const perEl of pendingAttr.values()) {
      for (const op of perEl.values())
        op.next = op.ns ? op.el.getAttributeNS(op.ns, op.name) : op.el.getAttribute(op.name);
    }
    for (const op of pendingText.values()) op.next = op.node.data;
    for (const op of batchAttr) {
      if (op.name !== "style") continue;
      op.styleProps = changedStyleProps(op.old, op.next);
      // Noted now: by the time of a copy the replay may have taken the element off the page.
      op.inScope = inScope(this.host.scope, op.el);
    }
    if (ops.length > MAX_OPS) this.hitLimit();
  }

  private onInput = (e: Event): void => {
    if (this.stopped) return;
    const el = e.composedPath()[0];
    if (!isFormControl(el) || isToolUI(el)) return;
    const prop = valueProp(el);
    const next = controlValue(el, prop);
    const fallback =
      prop === "checked"
        ? (el as HTMLInputElement).defaultChecked
        : el instanceof HTMLSelectElement
          ? ""
          : el.defaultValue;
    const old = this.lastValues.has(el) ? this.lastValues.get(el)! : fallback;
    if (old === next) return;
    this.lastValues.set(el, next);
    const t = this.t();
    // The browser unchecked the group's other radio; scrubbing back must check it again.
    if (el instanceof HTMLInputElement && el.type === "radio" && next === true) {
      for (const other of radioGroup(el)) {
        // A radio mounted after the take began has no noted value: its markup's.
        const was = this.lastValues.has(other) ? this.lastValues.get(other) : other.defaultChecked;
        if (other === el || was !== true) continue;
        this.lastValues.set(other, false);
        this.take.ops.push({ t, type: "value", el: other, prop, old: true, next: false });
      }
    }
    this.take.ops.push({ t, type: "value", el, prop, old, next });
  };

  // ---- per frame ----

  private frame(): void {
    if (this.stopped) return;
    const t = this.t();
    const frames = this.take.frames;
    const real = this.host.realNow();
    const frozen = this.host.frozen();
    const pushed = t > frames[frames.length - 1]!;
    if (pushed) {
      frames.push(t);
      this.take.framesReal.push(real);
      // A step of a frozen page moves the clock by a fixed frame, whatever the speed.
      const speed = this.host.speed();
      if (!frozen && !this.take.speeds.includes(speed)) this.take.speeds.push(speed);
    }
    this.frozen.note(frozen, real, pushed); // no frames in a freeze, and no dropped ones
    for (const anim of this.host.pageAnimations()) {
      // One the page moves again after it finished or was cancelled: its record ends
      // here, as a held end (fill: forwards) let go on the page. Played forwards it is
      // a motion of its own; a run backwards (reverse()) would read as its keyframes
      // forwards, so it gets no record.
      const known = this.records.get(anim);
      // At rate 0 a finished animation reads as running, but it stays at its end.
      const rate = this.host.baseRate(anim);
      const moving =
        rate !== 0 &&
        (anim.playState === "running" ||
          (anim.playState === "paused" && this.host.pausedByUs(anim)));
      if (known && (known.finishedAt !== null || known.endedAt !== null) && moving) {
        known.endedAt ??= t;
        if (rate > 0) {
          this.unlisten.get(anim)?.();
          this.records.delete(anim);
        }
      }
      this.noteAnimation(anim, t);
    }
    for (const rec of this.take.anims) this.sampleAnimation(rec, t);
    this.sampleInteraction(t);
    if (t > MAX_DURATION) this.hitLimit();
  }

  private sampleInteraction(t: number): void {
    const hovered = this.host.hovered();
    const focused = this.host.focused();
    const list = this.take.interactions;
    const last = list[list.length - 1];
    if (last && last.hovered === hovered && last.focused === focused) return;
    list.push({ t, hovered, focused });
  }

  private hitLimit(): void {
    if (this.take.truncated) return;
    this.take.truncated = true;
    this.onLimit();
  }

  // ---- finish ----

  private rebase(delta: number): void {
    shiftTake(this.take, delta);
  }

  stop(): Take {
    if (!this.stopped) {
      // Disconnecting the observer would discard these queued mutations.
      this.onMutations(this.observer.takeRecords());
      const t = this.t();
      this.frame();
      this.frozen.end(this.host.realNow()); // stopped while frozen
      this.stopped = true;
      this.observer.disconnect();
      window.removeEventListener("input", this.onInput, true);
      window.removeEventListener("change", this.onInput, true);
      for (const rec of this.take.anims)
        rec.pausedByPage =
          rec.kind === "css-animation" &&
          rec.endedAt === null &&
          rec.anim.playState === "paused" &&
          !this.host.pausedByUs(rec.anim) &&
          !getComputedStyle(rec.target, rec.pseudo ?? undefined).animationPlayState.includes(
            "paused",
          );
      for (const off of this.unlisten.values()) off();
      this.unlisten.clear();
      if (this.frameHandle !== null) this.host.cancelFrame(this.frameHandle);
      this.take.duration = Math.max(t, this.take.frames[this.take.frames.length - 1] ?? 0);
      const fp = this.firstPaint?.();
      if (fp !== null && fp !== undefined) {
        this.rebase(
          realToRecording(this.take.framesReal, this.take.frames, fp, this.take.frozenSpans),
        );
        for (const rec of this.take.anims) if (this.onPageAtBoot.has(rec)) startAtFirstPaint(rec);
      }
      this.take.triggers = this.host.triggerSlice(
        this.take.startedAt,
        this.take.startedAt + this.take.duration,
      );
      // Ops are pushed in order, but keep them strictly sorted for the seek cursor.
      this.take.ops.sort((a, b) => a.t - b.t);
      markHolds(this.take.anims);
    }
    return this.take;
  }
}

/** Move time 0 forward by `delta` (page-load takes start the timeline at the first paint). */
function shiftTake(take: Take, delta: number): void {
  if (!delta) return;
  take.startedAt += delta;
  take.duration = Math.max(0, take.duration - delta);
  for (const op of take.ops) op.t -= delta;
  for (const rec of take.anims) {
    rec.bornAt -= delta;
    if (rec.finishedAt !== null) rec.finishedAt -= delta;
    if (rec.endedAt !== null) rec.endedAt -= delta;
    for (const seg of rec.segments) seg.t -= delta;
  }
  take.frames = take.frames.map((f) => f - delta);
  for (const i of take.interactions) i.t -= delta;
}

/** Inside one of the scoped elements (or no scope at all). */
export function inScope(scope: readonly Element[], el: Element): boolean {
  return scope.length === 0 || scope.some((s) => s === el || s.contains(el));
}

// ---- helpers used by replay and export ----

/** The animation's currentTime at recording time t (null before it existed). */
export function currentTimeAt(rec: AnimRecord, t: number): number | null {
  const segs = rec.segments;
  if (!segs.length) return null;
  let seg = segs[0];
  for (const s of segs) {
    if (s.t <= t) seg = s;
    else break;
  }
  return seg!.ct + (t - seg!.t) * seg!.rate;
}

/**
 * Page-load take, for an animation on the page before the engine booted: if its clock
 * began within a frame after first paint (take time 0), it was already in that paint
 * at its first keyframe; the clock only starts on the next tick. So it is born at 0
 * and its clock holds at 0 until it began. Without this, 0ms showed it not
 * yet born, or before its start: the test page's boot bar full instead of empty.
 */
export function startAtFirstPaint(rec: AnimRecord): void {
  const start = rec.bornAt;
  if (!(start > 0 && start < FRAME_MS)) return;
  // Held at its first keyframe until its clock began, then running from there: its
  // first sample may come much later (found when the engine started).
  const rate = rec.segments.find((s) => s.rate > 0)?.rate ?? 1;
  rec.bornAt = 0;
  rec.segments.unshift({ t: 0, ct: 0, rate: 0 }, { t: start, ct: 0, rate });
}

/** Recording time at which the animation's currentTime was 0 (its start), if it ran forwards. */
export function startTimeOf(rec: AnimRecord): number | null {
  const seg = rec.segments.find((s) => s.rate > 0);
  if (seg) return seg.t - seg.ct / seg.rate;
  return Number.isFinite(rec.bornAt) ? rec.bornAt : null;
}

function fillsForwards(rec: AnimRecord): boolean {
  const fill = rec.timing.fill;
  return fill === "forwards" || fill === "both";
}

/** Finished animations stay in a frame this long, shown "@ done". */
export const RECENT_DONE_MS = 1000;

/** Does this animation affect the page (or belong in the frame) at time t? */
export function animActiveAt(rec: AnimRecord, t: number): boolean {
  if (t < rec.bornAt) return false;
  if (rec.endedAt !== null && t >= rec.endedAt) return false;
  if (
    rec.finishedAt !== null &&
    t >= rec.finishedAt + RECENT_DONE_MS &&
    !fillsForwards(rec) &&
    !holdsAt(rec, t)
  )
    return false;
  return rec.segments.length > 0;
}

/** Give every finished CSS transition its hold (AnimRecord.heldUntil), once the take's times are final. */
export function markHolds(anims: AnimRecord[]): void {
  for (const rec of anims) {
    if (rec.kind !== "css-transition" || rec.finishedAt === null) continue;
    const next = anims.filter(
      (o) =>
        o.seq > rec.seq &&
        o.kind === "css-transition" &&
        o.target === rec.target &&
        o.pseudo === rec.pseudo &&
        o.name === rec.name,
    );
    rec.heldUntil = Math.min(Infinity, ...next.map((o) => o.bornAt));
  }
}

/**
 * Is this transition's hold on at time t? It is from the transition's start, though
 * it only shows once the transition is past its end: so no frame falls between the
 * end and the finish event that reports it.
 */
function holdsAt(rec: AnimRecord, t: number): boolean {
  return rec.heldUntil !== null && t < rec.heldUntil;
}

// Composite order: later animations still win in a take, as they did live.
const KIND_RANK = { "css-transition": 0, "css-animation": 1, waapi: 2, js: 3 } as const;

/**
 * The recorded animations a take shows at time t, in composite order. `held`: a
 * transition that, once past its end, goes on showing its end value (a known limit:
 * a later change to that property made with no transition is not seen).
 */
export function shownAt(take: Take, t: number): { rec: AnimRecord; held: boolean }[] {
  return take.anims
    .filter((rec) => animActiveAt(rec, t) && rec.target.isConnected)
    .sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.seq - b.seq)
    .map((rec) => ({ rec, held: holdsAt(rec, t) }));
}

/** Markers on the timeline: where finite animations (and JS-driven bursts) start, merged when close. */
export function markerTimes(take: Take, mergeWithin: number): number[] {
  const starts: number[] = [];
  for (const rec of take.anims) {
    if (rec.timing.iterations === Infinity) continue;
    const s = rec.bornAt === -Infinity ? null : rec.bornAt;
    if (s !== null && s >= 0 && s <= take.duration) starts.push(s);
  }
  for (const m of scriptMotions(take)) starts.push(m.start);
  starts.sort((a, b) => a - b);
  const out: number[] = [];
  for (const s of starts) {
    if (out.length && s - out[out.length - 1]! < mergeWithin) continue;
    out.push(s);
  }
  return out;
}

// JS motion = a style property changed in at least 3 frames with gaps of 150ms at most.
const JS_MIN_CHANGES = 3;
/** A script-driven property resting longer than this has stopped: its next change starts another motion. */
export const JS_GAP_MS = 150;
const JS_ACTIVE_MS = 300;

/** One run of a script-driven property's changes (JS motion), measured from the recorded frames. */
export interface ScriptMotion {
  el: Element;
  property: string;
  /** Take time of its first and last change. */
  start: number;
  end: number;
  /** Its value after each change, in order; null where the script took it out of the style attribute. */
  values: (string | null)[];
}

/**
 * The page's JS motion in a take. Only the style attribute as each recorded
 * moment left it counts: Motion writes a value in several steps within one
 * frame (each longhand of a border-radius), and those steps are not changes.
 */
export function scriptMotions(take: Take): ScriptMotion[] {
  const byEl = new Map<
    Element,
    { before: string | null; moments: { t: number; style: string | null }[] }
  >();
  for (const op of take.ops) {
    if (op.type !== "attr" || op.name !== "style" || !op.styleProps) continue;
    if (!(op.inScope ?? inScope(take.scope, op.el))) continue;
    let el = byEl.get(op.el);
    if (!el) byEl.set(op.el, (el = { before: op.old, moments: [] }));
    const last = el.moments[el.moments.length - 1];
    // The last change of a moment holds the attribute as that moment left it.
    if (last?.t === op.t) last.style = op.next;
    else el.moments.push({ t: op.t, style: op.next });
  }
  const motions: ScriptMotion[] = [];
  for (const [el, { before, moments }] of byEl) {
    const changes = new Map<string, { t: number; value: string | null }[]>();
    let prev = before;
    for (const { t, style } of moments) {
      const cur = parseStyle(style);
      for (const property of changedStyleProps(prev, style)) {
        const list = changes.get(property) ?? [];
        list.push({ t, value: cur.get(property) ?? null });
        changes.set(property, list);
      }
      prev = style;
    }
    for (const [property, list] of changes) {
      let start = 0;
      for (let i = 1; i <= list.length; i++) {
        if (i < list.length && list[i]!.t - list[i - 1]!.t <= JS_GAP_MS) continue;
        if (i - start >= JS_MIN_CHANGES) {
          const run = list.slice(start, i);
          motions.push({
            el,
            property,
            start: run[0]!.t,
            end: run[run.length - 1]!.t,
            values: run.map((c) => c.value),
          });
        }
        start = i;
      }
    }
  }
  return motions;
}

/** Elements with JS-driven motion at time t, with each moving property and when it started moving. */
export function jsMotionAt(
  take: Take,
  t: number,
): { el: Element; props: { property: string; startedAt: number }[] }[] {
  const byEl = new Map<Element, { property: string; startedAt: number }[]>();
  for (const m of scriptMotions(take)) {
    // From its first change until shortly after its last.
    if (t < m.start || t > m.end + JS_ACTIVE_MS) continue;
    const list = byEl.get(m.el) ?? [];
    list.push({ property: m.property, startedAt: m.start });
    byEl.set(m.el, list);
  }
  return Array.from(byEl, ([el, props]) => ({ el, props }));
}

export function interactionAt(take: Take, t: number): InteractionSample | null {
  let found: InteractionSample | null = null;
  for (const s of take.interactions) {
    if (s.t <= t) found = s;
    else break;
  }
  return found;
}
