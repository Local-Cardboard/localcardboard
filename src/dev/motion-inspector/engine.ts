// The shared engine: owns the clock, the animation registry, speed, freeze,
// captures and export. The panel, the Agentation bridge and the shortcuts are
// thin clients on top, and so are the MCP server and the Playwright adapter,
// through engine.command() (commands.ts).

import { VirtualClock } from "./clock";
import {
  captureFrame,
  captureRecordedFrame,
  pageAnimations,
  type CaptureTarget,
  type FrameItem,
} from "./capture";
import { describeAnimation } from "./describe";
import { animationTarget, deepActiveElement, elementLabel, isToolUI } from "./dom";
import { estimateTokens, formatExport, inspectLines } from "./format";
import { creatingGhost, isGhost } from "./ghosts";
import {
  currentTimeAt,
  inScope,
  interactionAt,
  jsMotionAt,
  markerTimes,
  Recorder,
  RECENT_DONE_MS,
  startTimeOf,
  type Take,
} from "./recorder";
import { buildSequence } from "./sequence";
import { TriggerLog } from "./triggers";
import { Replay } from "./replay";
import { PAGE_LOAD_KEY } from "./early";
import { wantsMotionInspector } from "./wants";
import { pickAt, stepOut, type Pointer } from "./picker";
import {
  describeScript,
  droppedClusters,
  estimateRefreshHz,
  longFramesToKeep,
  realToRecording,
  recordingToReal,
  type PerfSummary,
  type RawLongFrame,
} from "./perf";
import type { EarlyData, RecorderOptions } from "./recorder";
import {
  hookElementAnimate,
  hookPageControl,
  installTimePatches,
  patchAnimationTimeline,
  patchPlaybackRate,
  type PlaybackRatePatch,
  type TimePatches,
} from "./patches";
import { realTime } from "./realtime";
import { Registry } from "./registry";
import { runCommand } from "./commands";
import { VideoCapture, videoTakesSupported, type VideoClip } from "./video";
import { CaptureStore, pickPending } from "./store";
import {
  AMBIENT_FILTERS,
  DETAIL_LEVELS,
  type AmbientFilter,
  type AnnotationCapture,
  type DetailLevel,
  type ElementSnap,
  type FrameSnapshot,
  type InteractionState,
  type Rect,
} from "./types";

export const SPEEDS = [1, 0.5, 0.25, 0.1, 2] as const;

export type Mode = "idle" | "recording" | "replay";

export interface ReplayState {
  /** Playhead, ms into the recording. */
  time: number;
  duration: number;
  /** Trim handles (ms). Scrubbing and play stay inside them. */
  inPoint: number;
  outPoint: number;
  playing: boolean;
  /** Where animations start, for the diamonds on the track. */
  markers: number[];
  /** The take hit the size cap and stopped early. */
  truncated: boolean;
  /** Annotations pinned to moments of this take. */
  pins: { id: string; time: number; comment: string }[];
  /** Number of elements the take was scoped to (0 = whole page). */
  scoped: number;
}

/** What the inspect card shows for the element under the pointer. */
export interface InspectInfo {
  label: string;
  rect: Rect;
  lines: string[];
}

/** A video take (⇧V): recording, the clip being finalized, or ready to scrub. */
export interface VideoState {
  status: "recording" | "processing" | "ready";
  /** The clip's object URL, once ready. */
  url: string | null;
  /** The timeline shows the video (on) or the replayed page (off); ⇧V toggles. */
  visible: boolean;
}

export interface EngineSnapshot {
  speed: number;
  frozen: boolean;
  detail: DetailLevel;
  mode: Mode;
  /** ⇧I: inspect elements under the pointer; the page gets hover (and clicks, unless scrubbing). */
  inspect: boolean;
  replay: ReplayState | null;
  /** Which ambient animations the export lists (⇧F). */
  filter: AmbientFilter;
  /** Elements scoped for the next take (hold S + click). */
  scopeCount: number;
  /** S is held: clicks pick elements for the scope. */
  scopePicking: boolean;
  /** A short message for the panel to flash (⇧F, scope changes), with a counter so repeats show. */
  flash: { text: string; key: string; seq: number } | null;
  /** Increments on every copy, so the panel can flash. */
  copyCount: number;
  lastCopyTokens: number | null;
  lastCopyOk: boolean;
  video: VideoState | null;
}

/** What the engine needs to know about an annotation (Agentation's fields). */
export interface AnnotationInput {
  id: string;
  comment: string;
  element: string;
  elementPath: string;
  sourceFile?: string;
  reactComponents?: string;
  boundingBox?: { x: number; y: number; width: number; height: number };
  isFixed?: boolean;
  isMultiSelect?: boolean;
  /** The text selected on the page, for a text-selection note. */
  selectedText?: string;
}

/** An annotation as the export numbers it: which capture, and the note. */
export type AnnotationRef = Pick<AnnotationInput, "id" | "comment" | "selectedText">;

interface PendingCapture {
  stamp: number;
  result: Promise<{ snapshot: FrameSnapshot; target: ElementSnap | null }>;
}

const DETAIL_KEY = "motion-inspector:detail";
const FILTER_KEY = "motion-inspector:filter";
const FRAME_MS = 1000 / 60;

function loadFilter(): AmbientFilter {
  try {
    const v = localStorage.getItem(FILTER_KEY) as AmbientFilter | null;
    if (v && AMBIENT_FILTERS.includes(v)) return v;
  } catch {
    // ignore
  }
  return "involved";
}

function loadDetail(): DetailLevel {
  try {
    const v = localStorage.getItem(DETAIL_KEY) as DetailLevel | null;
    if (v && DETAIL_LEVELS.includes(v)) return v;
  } catch {
    // ignore
  }
  return "moderate";
}

export class Engine {
  readonly clock: VirtualClock;
  readonly registry: Registry;
  readonly captures: CaptureStore;
  private patches: TimePatches;

  private state: EngineSnapshot;
  private listeners = new Set<() => void>();

  private baseRate = new WeakMap<Animation, number>();
  private appliedSpeed = new WeakMap<Animation, number>();
  private pausedByUs = new Set<Animation>();
  private rate: PlaybackRatePatch | null = null;
  private sweepHandle: number | null = null;

  private pending: PendingCapture[] = [];
  private recorder: Recorder | null = null;
  private replay: Replay | null = null;
  private playHandle: number | null = null;
  private domObserver: MutationObserver | null = null;
  private lastHovered: Element | null = null;
  private lastFocused: Element | null = null;
  private triggerLog: TriggerLog;
  private scope: Element[] = [];
  /** The share prompt for a video take is open. */
  private videoStarting = false;
  private pausedByScope = new Set<Animation>();
  private longFrames: RawLongFrame[] = [];
  private perfTier: PerfSummary["tier"] = "no long-frame API";
  private bootHz: number | null = null;
  private videoCapture: VideoCapture | null = null;
  private videoClip: VideoClip | null = null;
  /** Annotations in display order (Agentation's, via the bridge); defaults to our captures. */
  private annotationSource: () => AnnotationRef[] = () =>
    this.captures.all().map((c) => ({ id: c.id, comment: c.comment }));

  /** ↑ and ↓ while picking: how many levels above the picker's own pick the outline sits. */
  private stepped: { from: Element | null; levels: number } = { from: null, levels: 0 };

  /** Last copied text, for the smoke test and debugging. */
  lastCopy: { text: string; ok: boolean } | null = null;

  constructor() {
    this.clock = new VirtualClock(realTime);
    this.patches = installTimePatches(this.clock);
    this.registry = new Registry(
      () => this.clock.now(),
      () => this.clock.speed,
    );
    this.captures = new CaptureStore();
    this.triggerLog = new TriggerLog(() => this.clock.now());
    this.state = {
      speed: 1,
      frozen: false,
      detail: loadDetail(),
      mode: "idle",
      inspect: false,
      replay: null,
      filter: loadFilter(),
      scopeCount: 0,
      scopePicking: false,
      flash: null,
      copyCount: 0,
      lastCopyTokens: null,
      lastCopyOk: true,
      video: null,
    };

    patchAnimationTimeline(this.clock, (anim) => {
      const t = animationTarget(anim);
      return t !== null && !isToolUI(t);
    });
    this.rate = patchPlaybackRate({
      speed: () => this.clock.speed,
      isPageAnimation: (anim) => {
        const t = animationTarget(anim);
        return t !== null && !isToolUI(t) && !isGhost(anim);
      },
      base: this.baseRate,
      applied: this.appliedSpeed,
    });
    hookPageControl((anim) => this.pausedByUs.delete(anim));
    hookElementAnimate((anim) => this.consider(anim));
    this.observe();
    this.observePerformance();
    for (const a of pageAnimations()) this.consider(a);
    this.resumePageLoadTake();
    realTime.setInterval(() => {
      this.registry.prune();
      this.ensurePatched();
    }, 1000);
  }

  // ---- state ----

  getState = (): EngineSnapshot => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private setState(patch: Partial<EngineSnapshot>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  // ---- speed ----

  setSpeed(speed: number): void {
    if (speed === this.state.speed) return;
    this.ensurePatched();
    this.clock.setSpeed(speed);
    this.setState({ speed });
    this.sweep(true);
    this.updateSweepLoop();
  }

  cycleSpeed(): void {
    const i = SPEEDS.indexOf(this.state.speed as (typeof SPEEDS)[number]);
    this.setSpeed(SPEEDS[(i + 1) % SPEEDS.length]!);
  }

  private applySpeed(anim: Animation): void {
    const speed = this.state.speed;
    // The browser's rate is the page's (baseRate) × speed. The page's own writes keep
    // baseRate current (patches.ts); a rate the browser changed itself (reverse()) shows
    // as a difference, which makes it the new base.
    const raw = this.rate ? this.rate.raw(anim) : anim.playbackRate;
    const settled = this.rate?.settled(anim) ?? true;
    let base = this.baseRate.get(anim);
    const applied = this.appliedSpeed.get(anim);
    if (base === undefined) base = raw;
    else if (applied !== undefined && settled && Math.abs(raw - base * applied) > 1e-9) {
      base = raw / applied;
    } else if (!settled && applied === speed) {
      return; // the page's updatePlaybackRate is on its way to base × speed
    }
    this.baseRate.set(anim, base);
    const want = base * speed;
    // An update still on its way was made for the old speed: writing the rate drops it,
    // even when the browser already runs at the rate wanted.
    if (raw !== want || !settled) {
      if (this.rate) this.rate.setRaw(anim, want);
      else anim.playbackRate = want; // keeps currentTime
    }
    this.appliedSpeed.set(anim, speed);
  }

  // ---- freeze ----

  freeze(): void {
    if (this.state.frozen) return;
    this.ensurePatched();
    this.clock.setFrozen(true);
    this.setState({ frozen: true });
    this.sweep(false);
    this.updateSweepLoop();
  }

  unfreeze(): void {
    if (!this.state.frozen) return;
    this.setState({ frozen: false });
    for (const anim of this.pausedByUs) {
      try {
        if (anim.playState === "paused") anim.play();
      } catch {
        // animation was removed or became invalid
      }
    }
    this.pausedByUs.clear();
    this.clock.setFrozen(false);
    this.updateSweepLoop();
  }

  toggleFreeze(): void {
    // On the timeline the page is always still; the pause key plays/pauses the take instead.
    if (this.replay) {
      this.togglePlay();
      return;
    }
    if (this.state.frozen) this.unfreeze();
    else this.freeze();
  }

  // ---- detail ----

  setDetail(detail: DetailLevel): void {
    try {
      localStorage.setItem(DETAIL_KEY, detail);
    } catch {
      // ignore
    }
    this.setState({ detail });
  }

  cycleDetail(): void {
    const i = DETAIL_LEVELS.indexOf(this.state.detail);
    this.setDetail(DETAIL_LEVELS[(i + 1) % DETAIL_LEVELS.length]!);
  }

  // ---- animation tracking ----

  /** Every new or existing page animation passes through here. */
  private consider(anim: Animation): void {
    if (creatingGhost() || isGhost(anim)) return;
    if (!this.registry.add(anim)) return; // tool UI or no target
    this.recorder?.noteAnimation(anim);
    this.applySpeed(anim);
    this.holdOutOfScope(anim);
    if (this.state.frozen && anim.playState === "running") {
      anim.pause();
      // A pause only lands on the next frame; setting currentTime pins it now,
      // so the animations stop where the clock stopped.
      const t = anim.currentTime;
      if (t !== null) anim.currentTime = t;
      this.pausedByUs.add(anim);
    }
  }

  /** Apply speed/freeze to every page animation. `includeFinished` also resets ones the browser dropped. */
  private sweep(includeFinished: boolean): void {
    for (const a of pageAnimations()) this.consider(a);
    if (includeFinished)
      for (const e of this.registry.recentlyFinished(Infinity)) this.applySpeed(e.anim);
  }

  private updateSweepLoop(): void {
    const needed = this.state.speed !== 1 || this.state.frozen;
    if (needed && this.sweepHandle === null) {
      const loop = () => {
        this.sweep(false);
        this.sweepHandle =
          this.state.speed !== 1 || this.state.frozen ? realTime.requestAnimationFrame(loop) : null;
      };
      this.sweepHandle = realTime.requestAnimationFrame(loop);
    }
  }

  private observe(): void {
    // Transitions and CSS animations announce themselves; catch them as they start.
    const onStart = (e: Event) => {
      const t = e.target;
      if (!(t instanceof Element) || isToolUI(t)) return;
      const pseudo = (e as TransitionEvent).pseudoElement;
      for (const a of t.getAnimations(pseudo ? { subtree: true } : undefined)) this.consider(a);
    };
    document.addEventListener("transitionrun", onStart, true);
    document.addEventListener("animationstart", onStart, true);

    // DOM changes: record JS-driven style changes, and while slowed or frozen,
    // flush styles right away so new transitions get the speed (or pause)
    // before their first frame instead of one frame late.
    this.domObserver = new MutationObserver((records) => {
      if (this.replay) return; // our own seeking, not the app
      for (const r of records) {
        if (r.type === "attributes" && r.attributeName === "style" && r.target instanceof Element) {
          this.registry.noteStyleChange(r.target);
        }
      }
      if (this.state.speed !== 1 || this.state.frozen) this.sweep(false);
    });
    this.domObserver.observe(document.documentElement, {
      subtree: true,
      attributes: true,
      childList: true,
    });

    // Interaction state, ignoring Agentation and our panel.
    window.addEventListener(
      "pointerover",
      (e) => {
        const t = e.composedPath()[0];
        if (t instanceof Element && !isToolUI(t)) this.lastHovered = t;
      },
      true,
    );
    window.addEventListener(
      "focusin",
      (e) => {
        const t = e.composedPath()[0];
        if (t instanceof Element && !isToolUI(t)) this.lastFocused = t;
      },
      true,
    );
  }

  /**
   * Put the virtual clock back if something replaced the globals. Agentation
   * does this once when it mounts (wrapping the real timers it saved at load),
   * so the app calls this quietly right after mounting it.
   */
  ensurePatched(quiet = false): void {
    const fixed = this.patches.ensure();
    if (fixed.length && !quiet && !this.expectedAgentationWrap())
      console.warn(
        `[motion-inspector] something replaced ${fixed.join(", ")}; re-applied the virtual clock`,
      );
  }

  private agentationWrapSeen = false;

  /** Agentation wraps the timers exactly once (when its toolbar mounts); that one is expected. */
  private expectedAgentationWrap(): boolean {
    const ag = (window as unknown as { __agentation_freeze?: { installed?: boolean } })
      .__agentation_freeze;
    if (this.agentationWrapSeen || !ag?.installed) return false;
    this.agentationWrapSeen = true;
    return true;
  }

  interaction(): InteractionState {
    const hovered = this.lastHovered?.isConnected ? elementLabel(this.lastHovered) : null;
    const active = deepActiveElement();
    let focused: string | null = null;
    if (active && active !== document.body && !isToolUI(active)) focused = elementLabel(active);
    else if (active && isToolUI(active) && this.lastFocused?.isConnected)
      focused = elementLabel(this.lastFocused);
    return { hovered, focused };
  }

  // ---- captures ----

  private captureContext() {
    return {
      registry: this.registry,
      now: () => this.clock.now(),
      speed: this.state.speed,
      frozen: this.state.frozen,
      interaction: this.interaction(),
    };
  }

  /** Snapshot the current frame: live, or the recorded moment under the playhead. */
  async captureFrame(target: CaptureTarget = { element: null, point: null }) {
    const replay = this.replay;
    if (!replay) {
      const r = await captureFrame(this.captureContext(), target, this.triggerLog.data);
      r.snapshot.performance = this.livePerformance(r.snapshot.frameTime);
      return r;
    }
    const t = replay.time;
    const items: FrameItem[] = [];
    for (const { rec, ghost } of replay.currentGhosts()) {
      // Long-finished animations still hold their end value on screen, but aren't part of the moment.
      if (rec.finishedAt !== null && t >= rec.finishedAt + RECENT_DONE_MS) continue;
      const ct = currentTimeAt(rec, t);
      const seg = rec.segments.filter((s) => s.t <= t).pop() ?? rec.segments[0];
      const info = describeAnimation(ghost, {
        startedAt: startTimeOf(rec),
        withKeyframesSource: true,
        override: {
          kind: rec.kind,
          name: rec.name,
          playbackRate: seg && seg.rate !== 0 ? seg.rate : 1,
        },
        rule: rec.rule,
      });
      if (!info || ct === null) continue;
      items.push({ anim: ghost, info });
    }
    const ctx = { ...this.captureContext(), interaction: this.recordedInteraction(replay.take, t) };
    const take = replay.take;
    const r = captureRecordedFrame(ctx, target, items, jsMotionAt(take, t), {
      time: t,
      duration: take.duration,
      takeId: take.id,
      scoped: take.scope.length,
      pageLoad: take.pageLoad,
      video: !!this.state.video,
    });
    r.snapshot.performance = take.perf;
    return r;
  }

  private recordedInteraction(take: Take, t: number): InteractionState {
    const s = interactionAt(take, t);
    return {
      hovered: s?.hovered ? elementLabel(s.hovered) : null,
      focused: s?.focused ? elementLabel(s.focused) : null,
    };
  }

  // ---- record and scrub ----

  /** ⇧R: start; stop (and scrub); from the timeline, start a new take. */
  toggleRecording(): void {
    if (this.state.mode === "recording") this.stopRecording();
    else this.startRecording();
  }

  startRecording(opts: RecorderOptions = {}): void {
    if (this.state.mode === "recording") return;
    if (this.state.mode === "replay") this.exitReplay();
    if (this.state.frozen) this.unfreeze();
    // Inspect takes the page's clicks (and taps); the interaction you're recording needs them.
    if (this.state.inspect) this.setState({ inspect: false });
    this.ensurePatched();
    this.recorder = new Recorder(
      {
        now: () => this.clock.now(),
        baseRate: (a) => this.baseRate.get(a) ?? a.playbackRate,
        pausedByUs: (a) => this.pausedByUs.has(a),
        pageAnimations,
        hovered: () => (this.lastHovered?.isConnected ? this.lastHovered : null),
        focused: () => {
          const a = deepActiveElement();
          return a && a !== document.body && !isToolUI(a) ? a : null;
        },
        requestFrame: (cb) => realTime.requestAnimationFrame(cb),
        cancelFrame: (id) => realTime.cancelAnimationFrame(id),
        scope: this.scope.filter((el) => el.isConnected),
        triggerSlice: (from, to) => this.triggerLog.slice(from, to),
        realNow: () => realTime.now(),
        speed: () => this.state.speed,
        frozen: () => this.state.frozen,
        // Read when the registry first saw it, which for one already running is before the take.
        styleRule: (a) => (this.registry.get(a) ?? this.registry.add(a))?.rule ?? null,
      },
      () => queueMicrotask(() => this.stopRecording()),
      opts,
    );
    // The take's Sequence needs every input in it, however long it runs.
    this.triggerLog.keepFrom = this.clock.now();
    this.setState({ mode: "recording" });
    // Scoped take: everything else holds still while recording.
    for (const a of pageAnimations()) this.holdOutOfScope(a);
  }

  // ---- page-load takes (⇧L) ----

  /** ⇧L: reload with recording live from document_start (the early script in <head> starts it). False: nothing was started. */
  startPageLoadTake(): boolean {
    // The reload would land on a page the clock never patches (after a router move to one):
    // no engine would start there to clear the flag.
    if (!wantsMotionInspector(location)) {
      this.flashMessage("This page has no inspector clock: open it with ?motion first", "⇧L");
      return false;
    }
    try {
      sessionStorage.setItem(
        PAGE_LOAD_KEY,
        JSON.stringify({ speed: this.state.speed, at: realTime.dateNow() }),
      );
    } catch {
      console.warn("[motion-inspector] page-load takes need sessionStorage");
      return false;
    }
    if (this.replay) this.exitReplay();
    location.reload();
    return true;
  }

  /** On boot: continue the page-load take the early script started. */
  private resumePageLoadTake(): void {
    const early = (window as unknown as { __motionInspectorEarly?: EarlyData & { flag: string } })
      .__motionInspectorEarly;
    try {
      sessionStorage.removeItem(PAGE_LOAD_KEY); // one take per ⇧L, not every reload
    } catch {
      // ignore
    }
    if (!early) return;
    let speed = 1;
    try {
      speed = Number(JSON.parse(early.flag).speed) || 1;
    } catch {
      // ignore
    }
    // Virtual time equals real time until the first speed change, so the
    // navigation start (performance time 0) is the take's origin.
    this.startRecording({
      origin: 0,
      early,
      firstPaint: () => {
        const paints = performance.getEntriesByType("paint");
        const fp =
          paints.find((p) => p.name === "first-paint") ??
          paints.find((p) => p.name === "first-contentful-paint");
        return fp ? fp.startTime : null;
      },
    });
    if (speed !== 1) this.setSpeed(speed);
  }

  // ---- performance ----

  private observePerformance(): void {
    const types =
      (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes) || [];
    const type = types.includes("long-animation-frame")
      ? "long-animation-frame"
      : types.includes("longtask")
        ? "longtask"
        : null;
    if (type) {
      this.perfTier = type === "long-animation-frame" ? "LoAF" : "long-task";
      try {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            this.longFrames.push({
              startTime: e.startTime,
              duration: e.duration,
              blocking:
                (e as PerformanceEntry & { blockingDuration?: number }).blockingDuration ??
                Math.max(0, e.duration - 50),
              script: describeScript(e),
            });
          }
          this.longFrames = longFramesToKeep(
            this.longFrames,
            realTime.now(),
            this.recorder?.startedReal,
          );
        }).observe({ type, buffered: true });
      } catch {
        this.perfTier = "no long-frame API";
      }
    }
    // Refresh rate: time 40 frames once at boot.
    const stamps: number[] = [];
    const tick = (ts: number) => {
      stamps.push(ts);
      if (stamps.length < 40) realTime.requestAnimationFrame(tick);
      else this.bootHz = estimateRefreshHz(stamps);
    };
    realTime.requestAnimationFrame(tick);
  }

  private takePerformance(take: Take): PerfSummary {
    const toRec = (real: number) =>
      realToRecording(take.framesReal, take.frames, real, take.frozenSpans);
    const realStart = take.pageLoad ? 0 : take.framesReal[0];
    const realEnd = take.framesReal[take.framesReal.length - 1] ?? realTime.now();
    const hz = estimateRefreshHz(take.framesReal) ?? this.bootHz;
    let maxGap = 0;
    for (let i = 1; i < take.frames.length; i++) {
      const realGap = take.framesReal[i]! - take.framesReal[i - 1]!;
      if (realGap < 1000) maxGap = Math.max(maxGap, take.frames[i]! - take.frames[i - 1]!);
    }
    return {
      tier: this.perfTier,
      speed: this.state.speed,
      speeds: take.speeds,
      live: false,
      refreshHz: hz,
      longFrames: this.longFrames
        .filter((f) => f.startTime + f.duration >= realStart! && f.startTime <= realEnd)
        .map((f) => ({
          at: Math.round(toRec(f.startTime)),
          duration: Math.round(f.duration),
          blocking: Math.round(f.blocking),
          script: f.script,
        })),
      dropped: hz ? droppedClusters(take.framesReal, hz, toRec, take.frozenSpans) : null,
      maxFrameGap: take.frames.length > 1 ? Math.round(maxGap) : null,
    };
  }

  /** Live frames: long frames in the last 3s (times relative to the frame origin). */
  private livePerformance(frameTime: number | null): PerfSummary {
    const nowReal = realTime.now();
    const nowVirtual = this.clock.now();
    const base = nowVirtual - (frameTime ?? 0);
    return {
      tier: this.perfTier,
      speed: this.state.speed,
      live: true,
      refreshHz: this.bootHz,
      longFrames: this.longFrames
        .filter((f) => f.startTime >= nowReal - 3000)
        .map((f) => ({
          at: Math.round(this.clock.toVirtual(f.startTime) - base),
          duration: Math.round(f.duration),
          blocking: Math.round(f.blocking),
          script: f.script,
        })),
      dropped: null,
      maxFrameGap: null,
    };
  }

  /** During a scoped take, pause animations outside the scope (resumed when it stops). */
  private holdOutOfScope(anim: Animation): void {
    if (!this.recorder || !this.scope.length || anim.playState !== "running") return;
    const t = animationTarget(anim);
    if (!t || inScope(this.scope, t)) return;
    anim.pause();
    this.pausedByScope.add(anim);
  }

  private releaseScopeHolds(): void {
    for (const a of this.pausedByScope) {
      try {
        if (a.playState === "paused") a.play();
      } catch {
        // gone
      }
    }
    this.pausedByScope.clear();
  }

  stopRecording(): void {
    const recorder = this.recorder;
    if (!recorder) return;
    this.recorder = null;
    const take = recorder.stop();
    this.triggerLog.keepFrom = null;
    const capture = this.videoCapture;
    this.videoCapture = null;
    this.releaseScopeHolds();
    take.perf = this.takePerformance(take);
    if (take.duration < 1) {
      // Nothing was kept, so the scope waits for the next take.
      void capture?.stop().then((clip) => clip && URL.revokeObjectURL(clip.url));
      this.setState({ mode: "idle", video: null });
      return;
    }
    // A scope is for one take: the next is the whole page unless it is scoped again.
    this.scope = [];
    if (this.state.scopeCount) this.setState({ scopeCount: 0 });
    this.freeze();
    const replay = new Replay(take);
    this.replay = replay;
    replay.enter();
    replay.seek(0);
    this.setState({
      mode: "replay",
      replay: {
        time: 0,
        duration: take.duration,
        inPoint: 0,
        outPoint: take.duration,
        playing: false,
        markers: markerTimes(take, take.duration * 0.02),
        truncated: take.truncated,
        pins: [],
        scoped: take.scope.length,
      },
      video: capture ? { status: "processing", url: null, visible: true } : null,
    });
    if (capture) {
      this.flashMessage("Preparing the video…", "⇧V");
      void capture.stop().then((clip) => {
        if (this.replay !== replay || !clip) {
          if (clip) URL.revokeObjectURL(clip.url);
          if (this.replay === replay) {
            this.setState({ video: null });
            this.flashMessage("The video take recorded no frames; showing the DOM take", "⇧V");
          }
          return;
        }
        this.videoClip = clip;
        this.setState({ video: { status: "ready", url: clip.url, visible: true } });
      });
    }
  }

  // ---- video takes (⇧V) ----

  get videoSupported(): boolean {
    return videoTakesSupported();
  }

  /**
   * ⇧V: start a video take; stop it while recording; on a video take's timeline,
   * switch between the video and the replayed page. Must run in a user gesture
   * (the browser asks which tab to share).
   */
  videoShortcut(): void {
    const s = this.state;
    if (s.mode === "recording") this.stopRecording();
    else if (s.mode === "replay" && s.video?.status === "ready") this.toggleVideoView();
    else void this.startVideoTake().catch(() => undefined);
  }

  async startVideoTake(): Promise<void> {
    // Not while recording, while the browser's share prompt is open, or while the
    // last video take's clip is processing (a second press would throw that take away).
    if (
      this.state.mode === "recording" ||
      this.videoStarting ||
      this.state.video?.status === "processing"
    )
      return;
    if (!videoTakesSupported()) {
      this.flashMessage("Video takes need tab capture, which this browser doesn't have", "⇧V");
      throw new Error("Video takes need getDisplayMedia and MediaRecorder (desktop Chromium).");
    }
    // A take on the timeline stays there until sharing is granted: a refused prompt
    // changes nothing (startRecording below leaves the timeline).
    const replayAtPrompt = this.replay;
    this.videoStarting = true;
    let capture: VideoCapture;
    try {
      capture = await VideoCapture.start();
    } catch (e) {
      const err = e as Error;
      this.flashMessage(
        err.name === "NotAllowedError"
          ? "Video take cancelled"
          : `Video take failed: ${err.message}`,
        "⇧V",
      );
      throw e;
    } finally {
      this.videoStarting = false;
    }
    // A take began or ended while the prompt was open: starting now would throw the new one away.
    if (this.recorder || this.replay !== replayAtPrompt) {
      void capture.stop().then((clip) => clip && URL.revokeObjectURL(clip.url));
      this.flashMessage("Video take cancelled: another take began first", "⇧V");
      return;
    }
    this.videoCapture = capture;
    // "Stop sharing" in the browser's own bar ends the take like ⇧V would.
    capture.onEnded = () => {
      if (this.videoCapture === capture) this.stopRecording();
    };
    // The DOM recorder starts with the video's first frame, so their clocks line up.
    this.startRecording();
    this.setState({ video: { status: "recording", url: null, visible: true } });
  }

  /** On a video take's timeline: show the video, or the replayed page under it. */
  toggleVideoView(): void {
    const v = this.state.video;
    if (v?.status !== "ready") return;
    const visible = !v.visible;
    this.setState({ video: { ...v, visible } });
    this.flashMessage(visible ? "Showing the video" : "Showing the replayed page", "⇧V");
  }

  /** Where the video is at a moment of the take (seconds), or null without a video take. */
  videoTimeAt(t: number): number | null {
    const clip = this.videoClip;
    const take = this.replay?.take;
    if (!clip || !take) return null;
    return Math.max(0, (recordingToReal(take.framesReal, take.frames, t) - clip.realStart) / 1000);
  }

  private flashMessage(text: string, key: string): void {
    this.setState({ flash: { text, key, seq: (this.state.flash?.seq ?? 0) + 1 } });
  }

  /** Leave the timeline: put the app's end state back and go live. */
  exitReplay(): void {
    const replay = this.replay;
    if (!replay) return;
    this.stopPlaying();
    replay.exit();
    this.replay = null;
    this.domObserver?.takeRecords(); // our redo, not the app
    if (this.videoClip) URL.revokeObjectURL(this.videoClip.url);
    this.videoClip = null;
    this.setState({ mode: "idle", replay: null, video: null });
    this.unfreeze();
  }

  /** Move the playhead (ms into the recording), kept inside the trim handles. */
  seek(time: number): void {
    const replay = this.replay;
    const rs = this.state.replay;
    if (!replay || !rs) return;
    const t = Math.min(Math.max(time, rs.inPoint), rs.outPoint);
    replay.seek(t);
    this.setState({ replay: { ...rs, time: replay.time } });
  }

  setTrim(inPoint: number, outPoint: number): void {
    const rs = this.state.replay;
    if (!rs) return;
    const minGap = Math.min(50, rs.duration);
    const i = Math.min(Math.max(0, inPoint), rs.duration - minGap);
    const o = Math.max(Math.min(rs.duration, outPoint), i + minGap);
    this.setState({ replay: { ...rs, inPoint: i, outPoint: o } });
    if (rs.time < i || rs.time > o) this.seek(rs.time);
  }

  /**
   * ← →: on the timeline, the previous/next recorded frame. While frozen
   * (not scrubbing), → advances the page by one 60Hz frame: timers, rAF and
   * paused animations, so you can step through how it responds.
   */
  stepFrame(direction: -1 | 1): void {
    const replay = this.replay;
    const rs = this.state.replay;
    if (!replay || !rs) {
      if (this.state.frozen && direction > 0) this.stepFrozen();
      return;
    }
    this.stopPlaying();
    const frames = replay.take.frames;
    const t = rs.time;
    let next: number | undefined;
    if (direction > 0) next = frames.find((f) => f > t + 0.5);
    else for (const f of frames) if (f < t - 0.5) next = f;
    this.seek(next ?? (direction > 0 ? rs.outPoint : rs.inPoint));
  }

  togglePlay(): void {
    if (this.state.replay?.playing) this.stopPlaying();
    else this.play();
  }

  /** Play the take from the playhead at the current speed. */
  play(): void {
    const rs = this.state.replay;
    if (!rs || rs.playing) return;
    if (rs.time >= rs.outPoint - 0.5) this.seek(rs.inPoint);
    this.setState({ replay: { ...this.state.replay!, playing: true } });
    let last = realTime.now();
    const loop = () => {
      const cur = this.state.replay;
      if (!cur?.playing) return;
      const now = realTime.now();
      const t = cur.time + (now - last) * this.state.speed;
      last = now;
      if (t >= cur.outPoint) {
        this.seek(cur.outPoint);
        this.stopPlaying();
        return;
      }
      this.seek(t);
      this.playHandle = realTime.requestAnimationFrame(loop);
    };
    this.playHandle = realTime.requestAnimationFrame(loop);
  }

  stopPlaying(): void {
    if (this.playHandle !== null) realTime.cancelAnimationFrame(this.playHandle);
    this.playHandle = null;
    const rs = this.state.replay;
    if (rs?.playing) this.setState({ replay: { ...rs, playing: false } });
  }

  /** Advance a frozen page by one frame. */
  stepFrozen(ms = FRAME_MS): void {
    if (!this.state.frozen || this.replay) return;
    this.ensurePatched();
    this.sweep(false); // pause anything new first
    for (const anim of Array.from(this.pausedByUs)) {
      const ct = anim.currentTime;
      if (typeof ct !== "number" || anim.playState !== "paused") continue;
      const rate = this.baseRate.get(anim) ?? 1;
      const next = ct + ms * rate;
      const end = anim.effect?.getComputedTiming().endTime;
      // Crossing the end: finish it, as real time would (fires finish/transitionend,
      // and keeps it in the frame as "@ done"). Paused past its end, the browser
      // would silently drop it instead.
      if (rate > 0 && typeof end === "number" && Number.isFinite(end) && next >= end) {
        this.pausedByUs.delete(anim);
        anim.finish();
      } else anim.currentTime = next;
    }
    this.clock.stepFrozen(ms);
    this.setState({});
  }

  toggleInspect(): void {
    this.setState({ inspect: !this.state.inspect });
  }

  /** The inspect card's content for an element at the current frame (live or scrubbed). */
  async inspect(el: Element, point: { x: number; y: number } | null): Promise<InspectInfo> {
    const { target } = await this.captureFrame({ element: el, point });
    const r = el.getBoundingClientRect();
    const snap = target ?? null;
    return {
      label: snap?.label ?? el.tagName.toLowerCase(),
      rect: { x: r.left, y: r.top, width: r.width, height: r.height },
      lines: snap ? inspectLines(snap) : [],
    };
  }

  // ---- picking (Inspect, Annotate, scope) ----

  /**
   * The element a click at this point picks: the picker's, moved out by the ↑ steps
   * taken on it. The overlay's outline and the click both ask here, so what is
   * outlined is what gets picked. The steps reset when the picker's own pick changes.
   */
  pick(x: number, y: number, pointer: Pointer = "mouse"): Element | null {
    const from = pickAt(x, y, pointer);
    if (from !== this.stepped.from) this.stepped = { from, levels: 0 };
    return from && stepOut(from, this.stepped.levels);
  }

  /**
   * The pick as it stands: the last one, with the steps taken on it since. A tapped
   * element has no pointer to ask again, so its outline follows this.
   */
  currentPick(): Element | null {
    const { from, levels } = this.stepped;
    return from && stepOut(from, levels);
  }

  /** ↑ (1): out to the parent. ↓ (-1): back in, as far as the picker's own pick. */
  stepPick(direction: 1 | -1): void {
    const { from, levels } = this.stepped;
    const next = levels + direction;
    if (!from || next < 0) return;
    // Nothing further out than the last element below the body: don't count a step that goes nowhere.
    if (direction > 0 && stepOut(from, next) === stepOut(from, levels)) return;
    this.stepped.levels = next;
  }

  /** Inspect and Annotate are both off: the steps taken go with them. */
  clearSteps(): void {
    this.stepped = { from: null, levels: 0 };
  }

  // ---- ambient filter ----

  cycleFilter(): void {
    const i = AMBIENT_FILTERS.indexOf(this.state.filter);
    this.setFilter(AMBIENT_FILTERS[(i + 1) % AMBIENT_FILTERS.length]!);
  }

  setFilter(filter: AmbientFilter): void {
    try {
      localStorage.setItem(FILTER_KEY, filter);
    } catch {
      // ignore
    }
    const label =
      filter === "involved" ? "involved only" : filter === "active" ? "active" : "all animations";
    this.setState({
      filter,
      flash: { text: `Ambient filter: ${label}`, key: "⇧F", seq: (this.state.flash?.seq ?? 0) + 1 },
    });
  }

  // ---- scope (hold S + click) ----

  scopeElements(): readonly Element[] {
    this.scope = this.scope.filter((el) => el.isConnected);
    return this.scope;
  }

  setScopePicking(on: boolean): void {
    if (on !== this.state.scopePicking) this.setState({ scopePicking: on });
  }

  /** Add or remove an element; picking the page background clears the scope. */
  toggleScope(el: Element | null): void {
    if (this.state.mode !== "idle") return;
    if (!el || el === document.body || el === document.documentElement || el.id === "root")
      this.scope = [];
    else if (this.scope.includes(el)) this.scope = this.scope.filter((x) => x !== el);
    else this.scope = [...this.scope.filter((x) => !el.contains(x) && !x.contains(el)), el];
    const n = this.scope.length;
    this.setState({
      scopeCount: n,
      flash: {
        text: n
          ? `Next take scoped to ${n} element${n === 1 ? "" : "s"}`
          : "Scope cleared: whole page",
        key: "S+click",
        seq: (this.state.flash?.seq ?? 0) + 1,
      },
    });
  }

  /** Scope the next take to these elements (MCP / Playwright: by selector). Empty = whole page. */
  setScope(elements: Element[]): void {
    if (this.state.mode !== "idle") return;
    this.scope = elements.filter(
      (el, i) => el.isConnected && !elements.some((o, j) => j !== i && o.contains(el) && o !== el),
    );
    this.setState({ scopeCount: this.scope.length });
  }

  /** Recompute the timeline's annotation pins (after annotations change). */
  refreshPins(): void {
    const replay = this.replay;
    const rs = this.state.replay;
    if (!replay || !rs) return;
    const pins = this.captures
      .all()
      .filter((c) => c.snapshot.recording?.takeId === replay.take.id)
      .map((c) => ({ id: c.id, time: c.snapshot.recording!.time, comment: c.comment }));
    this.setState({ replay: { ...rs, pins } });
  }

  /** The page is a still frame (frozen or scrubbing) and inspect is off: block hover and clicks on it. */
  get blocksPage(): boolean {
    return (this.state.mode === "replay" || this.state.frozen) && !this.state.inspect;
  }

  /**
   * Called on every page click while annotating, before Agentation's own click
   * handler. Agentation's annotation ID is Date.now() from that handler.
   */
  beginClickCapture(element: Element | null, point: { x: number; y: number }): void {
    const stamp = this.clock.dateNow();
    this.pending.push({ stamp, result: this.captureFrame({ element, point }) });
    if (this.pending.length > 10) this.pending.shift();
  }

  async attachAnnotation(a: AnnotationInput): Promise<void> {
    const path = location.pathname; // the page the note belongs to, whatever happens while we capture
    const match = pickPending(this.pending, Number(a.id));
    let capturedAt: AnnotationCapture["capturedAt"] = "click";
    let result: { snapshot: FrameSnapshot; target: ElementSnap | null };
    if (match) {
      this.pending = this.pending.filter((p) => p !== match);
      result = await match.result;
    } else {
      // No click seen (multi-select, area drag): capture now at the element's box.
      capturedAt = "submit";
      const point = a.boundingBox
        ? {
            x: a.boundingBox.x + a.boundingBox.width / 2,
            y:
              (a.isFixed ? a.boundingBox.y : a.boundingBox.y - window.scrollY) +
              a.boundingBox.height / 2,
          }
        : null;
      const element = point ? pickAt(point.x, point.y) : null;
      result = await this.captureFrame({ element, point });
    }
    this.captures.set(
      {
        id: a.id,
        comment: a.comment,
        element: a.element,
        ...(a.isMultiSelect ? { multi: true as const } : {}),
        elementPath: a.elementPath,
        sourceFile: a.sourceFile,
        reactComponents: a.reactComponents,
        capturedAt,
        target: result.target,
        snapshot: result.snapshot,
      },
      path,
    );
    this.setState({});
    this.refreshPins();
  }

  // ---- export ----

  /** The Lapse-format export for the current frame plus the given annotations, in Agentation's order. */
  async buildExport(
    annotations: AnnotationRef[],
    detail = this.state.detail,
    filter = this.state.filter,
  ): Promise<string> {
    const { snapshot } = await this.captureFrame();
    const replay = this.replay;
    const rs = this.state.replay;
    // A take's copy carries its Sequence, bounded by the trim handles.
    const range = rs && { from: rs.inPoint, to: rs.outPoint };
    const sequence =
      replay && range
        ? {
            groups: buildSequence(replay.take, { range }),
            trimmed: range.from > 0 || range.to < replay.take.duration ? range : null,
          }
        : undefined;
    const root = document.documentElement;
    return formatExport({
      frame: snapshot,
      sequence,
      // The layout viewport, which pinch zoom leaves alone (iOS Safari's innerWidth
      // follows the pinch); ⌘+ zoom shrinks it and raises devicePixelRatio with it.
      page: {
        path: location.pathname + location.search + location.hash,
        width: root.clientWidth,
        height: root.clientHeight,
        density: window.devicePixelRatio,
      },
      detail,
      filter,
      annotations: annotations.map((a, i) => ({
        number: i + 1,
        comment: a.comment,
        selectedText: a.selectedText,
        capture: this.captures.get(a.id) ?? null,
      })),
    });
  }

  /** The annotations the export numbers, in display order (the Agentation bridge sets this). */
  setAnnotationSource(source: () => AnnotationRef[]): void {
    this.annotationSource = source;
  }

  annotations(): AnnotationRef[] {
    return this.annotationSource();
  }

  /** One entry point for remote clients (MCP, Playwright): see commands.ts. */
  command(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    return runCommand(this, name, args);
  }

  async writeClipboard(text: string): Promise<boolean> {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      ok = copyWithExecCommand(text);
    }
    this.lastCopy = { text, ok };
    const tokens = estimateTokens(text);
    if (ok) console.info(`[motion-inspector] copied ~${tokens} tokens`);
    else console.warn("[motion-inspector] clipboard write failed; here is the export:\n\n" + text);
    this.setState({ copyCount: this.state.copyCount + 1, lastCopyTokens: tokens, lastCopyOk: ok });
    return ok;
  }
}

function copyWithExecCommand(text: string): boolean {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

const KEY = "__motionInspector";

/** The one engine per page. Created by install.ts before the app loads. */
export function getSharedEngine(): Engine {
  const w = window as unknown as Record<string, Engine | undefined>;
  return w[KEY] ?? (w[KEY] = new Engine());
}
