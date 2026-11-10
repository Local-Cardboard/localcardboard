// Serializable snapshot types. Snapshots are stored in localStorage, so no
// element references here: elements are described by labels and selectors.

import type { LabelParts } from "./names";
import type { PerfSummary } from "./perf";
import type { TriggerSummary } from "./triggers";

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
  element: string; // Agentation's element name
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
