// Serializable snapshot types. Snapshots are stored in localStorage, so no
// element references here: elements are described by labels and selectors.

import type { LabelParts } from "./names";
import type { PerfSummary } from "./perf";
import type { InputKind, TriggerLink, TriggerSummary } from "./triggers";

export type DetailLevel = "brief" | "moderate" | "detailed" | "granular";
/** Which ambient (uninvolved) animations the export lists: Lapse's filter. */
export type AmbientFilter = "involved" | "active" | "all";
export const AMBIENT_FILTERS: AmbientFilter[] = ["involved", "active", "all"];
export const DETAIL_LEVELS: DetailLevel[] = ["brief", "moderate", "detailed", "granular"];

export type AnimKind = "css-transition" | "css-animation" | "waapi" | "js";
export type Phase = "upcoming" | "active" | "done";
/** How an element relates to the annotated element. "page" = whole-page frame. */
export type Relation = "self" | "child" | "ancestor" | "under-point" | "page";

export interface PropertyState {
  property: string; // kebab-case
  from: string | null;
  to: string | null;
  /** Distinct keyframe values in order, when there are more than two. */
  path: string[] | null;
  current: string;
}

export interface KeyframeInfo {
  offset: number;
  easing: string;
  values: Record<string, string>;
}

export interface AnimInfo {
  kind: AnimKind;
  /** Transition property, @keyframes name, WAAPI id, or the JS-driven property. */
  name: string;
  properties: PropertyState[];
  duration: number | null; // ms, one iteration
  delay: number;
  endDelay: number;
  iterations: number | "infinite";
  direction: string;
  fill: string;
  easing: string; // the easing that shapes the motion (keyframe easing for CSS)
  playState: string;
  currentTime: number | null; // animation time, ms
  playbackRate: number;
  phase: Phase;
  timeProgress: number | null; // 0..1, time through the current iteration
  easedProgress: number | null; // 0..1, after easing (Lapse's "@ 8%")
  iteration: number | null;
  startedAt: number | null; // virtual ms
  keyframes: KeyframeInfo[];
  keyframesSource: string | null; // @keyframes rule text, CSS animations only
  /** The rule that set it, read when it started; missing on script animations and older captures. */
  rule?: StyleRule | null;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElementSnap {
  label: string; // div.menu "Account menu"; the copy tells alike labels apart (names.ts)
  /** What the label is made from. Missing on captures saved before Nov 10, 2026. */
  parts?: LabelParts;
  tagClass: string; // div.menu
  selector: string; // [data-account-menu]
  relation: Relation;
  rect: Rect;
  anims: AnimInfo[];
  transitionConfig: string | null; // computed `transition` of the element
  animationConfig: string | null; // computed `animation` of the element
}

export interface InteractionState {
  hovered: string | null;
  focused: string | null;
}

export interface FrameSnapshot {
  virtualTime: number;
  speed: number;
  frozen: boolean;
  /** Ms since the earliest involved animation started, or null if nothing involved. */
  frameTime: number | null;
  elements: ElementSnap[];
  ambient: ElementSnap[];
  /** Elements with any animation seen recently (Lapse's "N tracked"). */
  trackedElements: number;
  interaction: InteractionState;
  /** Set when the frame is a moment of a recording (scrubbing). */
  recording?: {
    time: number;
    duration: number;
    takeId?: number;
    scoped?: number;
    pageLoad?: boolean;
    video?: boolean;
  } | null;
  /** Long frames, refresh rate, dropped frames (property costs are derived from elements). */
  performance?: PerfSummary;
  /** Inputs and DOM changes linked to the animations that started after them. */
  triggers?: TriggerSummary[];
}

export interface AnnotationCapture {
  id: string;
  comment: string;
  element: string; // Agentation's element name; for a multi-select note, its "2 elements: …"
  /** A ⌘-click or drag-area note on several elements: `target` is only the one its motion was read from. */
  multi?: true;
  elementPath: string;
  sourceFile?: string;
  reactComponents?: string;
  /** "click": snapshot from the click that picked the element. "submit": fallback. */
  capturedAt: "click" | "submit";
  target: ElementSnap | null; // the annotated element itself
  snapshot: FrameSnapshot;
}

export interface EngineState {
  speed: number;
  frozen: boolean;
  detail: DetailLevel;
}

// ---- the stylesheet rule behind a motion (#260) ----

/** The stylesheet rule that sets a CSS transition or animation (rule.ts). */
export interface StyleRule {
  /** The part of its selector that matched, CSS-module classes by their local names: `.line:hover`. */
  selector: string;
  /** Its CSS module's file (`search-bar.module.css`); null for a global stylesheet. */
  file: string | null;
}

// ---- The Sequence (sequence.ts): everything that moved in a take, under what set it off ----

/** One property's values as authored, after the density correction. */
export type PropertyRange = Omit<PropertyState, "current">;

export interface SequenceMotion {
  /** The element; the copy names it through `distinctLabeller`. */
  element: LabelParts;
  /** `::before` when the motion runs on a pseudo-element. */
  pseudo?: string;
  kind: AnimKind;
  /** A CSS animation's @keyframes name, as on the page (a CSS module's hashed). */
  animation?: string;
  /** The stylesheet rule that set it, read when it started; missing when none was found. */
  rule?: StyleRule;
  /** The change that set it off added the element (or the subtree it is in) to the page. */
  mounted?: true;
  properties: PropertyRange[];
  /** Take time (ms) it starts moving, after its delay. */
  start: number;
  /** Take time it ends: its last iteration's end, or earlier when cut short. */
  end: number;
  /** One iteration, ms; null when unknown. */
  duration: number | null;
  /** How many times it runs, when more than once. */
  iterations?: number;
  easing: string;
  delay: number;
  /** Still running at the end of the take or of the trim range. */
  running: boolean;
  /** Canceled before its end (a hover left half-way): `to` is where it was going, `end` where it stopped. */
  interrupted?: true;
  /** Siblings with this same motion, one after another: how many, and ms between starts. */
  stagger?: { count: number; spacing: number };
  /** Script-driven: measured from the recorded frames, not read from an animation. */
  measured?: true;
}

export interface SequenceGroup {
  /** Take time (ms) of the input, or of the first motion when there is none. */
  at: number;
  /**
   * What the user did (a key press with its key), the element it was on, and
   * the evidence grade; null: no input came shortly before.
   */
  input: {
    kind: InputKind;
    key?: string;
    element: LabelParts;
    grade: TriggerLink["grade"];
  } | null;
  motions: SequenceMotion[];
}
