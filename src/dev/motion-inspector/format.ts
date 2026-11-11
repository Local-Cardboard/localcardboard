// Lapse-format markdown export. Pure: snapshots in, text out.

import { distinctLabeller, labelOf, localClass, type LabelParts } from "./names";
import { costLabel, type PerfSummary } from "./perf";
import type { TriggerSummary } from "./triggers";
import type {
  AmbientFilter,
  AnimInfo,
  AnnotationCapture,
  DetailLevel,
  ElementSnap,
  FrameSnapshot,
  InteractionState,
  SequenceGroup,
  SequenceMotion,
  StyleRule,
} from "./types";

export interface ExportAnnotation {
  /** Its place in Agentation's own order (its markers carry the same number). */
  number: number;
  comment: string;
  /** The text selected on the page when the note was made, for a text-selection note. */
  selectedText?: string;
  capture: AnnotationCapture | null;
}

/** What Ronny was looking at when he copied: the layout viewport in CSS pixels, and devicePixelRatio. */
export interface ExportPage {
  path: string;
  width: number;
  height: number;
  density: number;
}

export interface ExportInput {
  frame: FrameSnapshot;
  page?: ExportPage;
  annotations: ExportAnnotation[];
  detail: DetailLevel;
  /** Which ambient animations to list (default: summarize them). */
  filter?: AmbientFilter;
  /** A take's Sequence (sequence.ts), and the trim handles when they were dragged in. */
  sequence?: { groups: SequenceGroup[]; trimmed: { from: number; to: number } | null };
}

const atLeast = (detail: DetailLevel, level: DetailLevel) =>
  ["brief", "moderate", "detailed", "granular"].indexOf(detail) >=
  ["brief", "moderate", "detailed", "granular"].indexOf(level);

// ---- small formatters ----

export function ms(n: number): string {
  return `${Math.round(n)}ms`;
}

/** Round decimals inside a CSS value: "matrix(0.979999, 0, 0, 0.98, 0, -4.0001)" → "matrix(0.98, 0, 0, 0.98, 0, -4)". */
export function roundValue(value: string, digits: number): string {
  return value.replace(/-?\d*\.\d+(e-?\d+)?/g, (m) => {
    const n = Number(m);
    if (!Number.isFinite(n)) return m;
    const s = String(Number(n.toFixed(digits)));
    return s === "-0" ? "0" : s;
  });
}

const MATRIX_2D = /^matrix\(([^)]*)\)$/;
/** Below this, a matrix entry is the browser's noise (`1.22465e-16` in a half turn), not a turn. */
const NOISE = 1e-6;

/**
 * A value as the copy prints it. A computed `matrix()` that is a plain 2D move,
 * scale and turn reads as `translate… rotate… scale…` (CSS applies them in that
 * order), so a distance needs no decoding; the identity reads `none`. A skew or a
 * `matrix3d()` stays as it is. Every other value is only rounded.
 */
export function valueText(value: string, digits: number): string {
  const args = MATRIX_2D.exec(value.trim())?.[1]?.split(",").map(Number);
  if (args?.length !== 6 || !args.every(Number.isFinite)) return roundValue(value, digits);
  const [a, b, c, d, x, y] = args as [number, number, number, number, number, number];
  // `|| 0` turns -0 into 0; toFixed also rounds what the browser writes as `1e-7`.
  const round = (v: number) => Number(v.toFixed(digits)) || 0;
  let deg: number, sx: number, sy: number;
  if (Math.abs(b) < NOISE && Math.abs(c) < NOISE) {
    // No turn: a flip keeps its sign, and both axes flipped read as a half turn.
    [deg, sx, sy] = a < 0 && d < 0 ? [180, -a, -d] : [0, a, d];
  } else {
    sx = Math.hypot(a, b);
    if (sx < NOISE) {
      // X scaled to nothing (`rotate(30deg) scaleX(0)`): the turn reads from the Y axis.
      [sx, sy] = [0, Math.hypot(c, d)];
      deg = (Math.atan2(-c, d) * 180) / Math.PI;
    } else {
      sy = (a * d - b * c) / sx;
      // A skew leaves the two axes at other than a right angle.
      if (Math.abs(a * c + b * d) > 1e-4 * sx * Math.hypot(c, d)) return roundValue(value, digits);
      deg = (Math.atan2(b, a) * 180) / Math.PI;
    }
  }
  const [tx, ty, turn, scaleX, scaleY] = [x, y, deg, sx, sy].map(round) as number[];
  const parts: string[] = [];
  if (tx && ty) parts.push(`translate(${tx}px, ${ty}px)`);
  else if (tx) parts.push(`translateX(${tx}px)`);
  else if (ty) parts.push(`translateY(${ty}px)`);
  if (turn) parts.push(`rotate(${turn}deg)`);
  if (scaleX === scaleY) {
    if (scaleX !== 1) parts.push(`scale(${scaleX})`);
  } else if (scaleY === 1) parts.push(`scaleX(${scaleX})`);
  else if (scaleX === 1) parts.push(`scaleY(${scaleY})`);
  else parts.push(`scale(${scaleX}, ${scaleY})`);
  return parts.join(" ") || "none";
}

export function speedLabel(speed: number): string {
  return `${speed}×`;
}

/** "1×", "1× and 0.1×", "1×, 0.1× and 2×": every speed a take was recorded at. */
export function speedsLabel(speeds: readonly number[]): string {
  const labels = speeds.map(speedLabel);
  if (labels.length < 2) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

export function progressLabel(a: AnimInfo): string {
  if (a.kind === "js") return "JS";
  if (a.phase === "upcoming") return "upcoming";
  if (a.phase === "done") return "done";
  if (a.easedProgress === null) return "?";
  return `${Math.round(a.easedProgress * 100)}%`;
}

function timingText(a: AnimInfo): string {
  const parts: string[] = [];
  if (a.duration !== null) parts.push(ms(a.duration));
  if (a.easing) parts.push(a.easing);
  return `${parts.join(" ")} @ ${progressLabel(a)}`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function valueRange(p: AnimInfo["properties"][number], digits: number): string {
  const r = (v: string) => roundValue(v, digits);
  if (p.path) return `[${p.path.map(r).join(" → ")}]`;
  if (p.from === null && p.to === null) return "";
  return `[${p.from === null ? "current" : r(p.from)} → ${p.to === null ? "?" : r(p.to)}]`;
}

function relationNote(el: ElementSnap, brief: boolean): string {
  switch (el.relation) {
    case "child":
      return brief ? " (on child)" : ` (on child ${el.label})`;
    case "ancestor":
      return brief ? " (on ancestor)" : ` (on ancestor ${el.label})`;
    case "under-point":
      return brief ? " (under click point)" : ` (under click point: ${el.label})`;
    default:
      return "";
  }
}

function timingDetails(a: AnimInfo): string {
  const bits: string[] = [];
  bits.push(`delay ${ms(a.delay)}`);
  if (a.endDelay) bits.push(`end delay ${ms(a.endDelay)}`);
  bits.push(
    a.iterations === "infinite" ? "infinite iterations" : plural(a.iterations, "iteration"),
  );
  if (a.iteration !== null && a.iterations !== 1) bits.push(`on iteration ${a.iteration + 1}`);
  bits.push(a.direction, `fill ${a.fill}`, a.playState);
  if (a.currentTime !== null) bits.push(`currentTime ${ms(a.currentTime)}`);
  bits.push(`rate ${roundValue(String(a.playbackRate), 3)}×`);
  if (a.timeProgress !== null && a.phase === "active")
    bits.push(`time ${Math.round(a.timeProgress * 100)}%`);
  return bits.join(" · ");
}

function keyframesText(a: AnimInfo, digits: number): string {
  return a.keyframes
    .map((kf) => {
      const values = Object.entries(kf.values)
        .map(([k, v]) => `${k}: ${roundValue(v, digits)}`)
        .join("; ");
      return `${Math.round(kf.offset * 100)}% {${values}} ${kf.easing}`;
    })
    .join(" → ");
}

function interactionLines(i: InteractionState, brief: boolean): string[] {
  if (brief) {
    const bits: string[] = [];
    if (i.hovered) bits.push(`hovered ${i.hovered}`);
    if (i.focused) bits.push(`focused ${i.focused}`);
    return [`Interaction state: ${bits.length ? bits.join(", ") : "none"}`];
  }
  if (!i.hovered && !i.focused) return ["Interaction state: none"];
  const lines = ["Interaction state:"];
  if (i.hovered) lines.push(`- Hovered: ${i.hovered}`);
  if (i.focused) lines.push(`- Focused: ${i.focused}`);
  return lines;
}

function captureMode(s: FrameSnapshot): string {
  return `${s.frozen ? "frozen" : "live"} at ${speedLabel(s.speed)}`;
}

function rectText(el: ElementSnap): string {
  const r = el.rect;
  return `${Math.round(r.width)}×${Math.round(r.height)} at (${Math.round(r.x)}, ${Math.round(r.y)}) viewport`;
}

/** Brief per-element summary: "opacity @ 8%; transform @ done". */
function briefAnims(el: ElementSnap, withRelation: boolean): string[] {
  const out: string[] = [];
  for (const a of el.anims) {
    for (const p of a.properties) {
      const label = a.kind === "js" ? `${p.property} (JS)` : `${p.property} @ ${progressLabel(a)}`;
      out.push(withRelation ? label + relationNote(el, true) : label);
    }
  }
  return out;
}

/** Timing line + value lines for one animation, as list items at `indent`. */
function animLines(
  a: AnimInfo,
  el: ElementSnap,
  indent: string,
  detail: DetailLevel,
  digits: number,
  seenKeyframes: Set<string>,
): string[] {
  const lines: string[] = [];
  const rel = relationNote(el, false);
  if (a.kind === "js") {
    for (const p of a.properties)
      lines.push(`${indent}- ${p.property} (JS): ${valueText(p.current, digits)}${rel}`);
    return lines;
  }
  lines.push(`${indent}- ${animName(a)} (${timingText(a)})${rel}${ruleNote(a, " — ")}`);
  for (const p of a.properties) {
    const range = valueRange(p, digits);
    lines.push(
      `${indent}- ${p.property}: ${valueText(p.current, digits)}${range ? ` ${range}` : ""}`,
    );
  }
  if (atLeast(detail, "detailed")) {
    lines.push(`${indent}  - ${timingDetails(a)}`);
    if (a.keyframesSource && !seenKeyframes.has(a.name)) {
      seenKeyframes.add(a.name);
      lines.push(`${indent}  - ${keyframesSourceText(a)}`);
    }
  }
  if (atLeast(detail, "granular") && a.keyframes.length) {
    lines.push(`${indent}  - keyframes: ${keyframesText(a, digits)}`);
  }
  return lines;
}

/** `set by .line in search-bar.module.css` after `lead`; "" when no rule was found. */
function ruleNote(a: { rule?: StyleRule | null }, lead: string): string {
  if (!a.rule) return "";
  const where = a.rule.file ? ` in ${a.rule.file}` : "";
  return `${lead}set by ${a.rule.selector}${where}`;
}

/** An animation's name as the copy prints it: a CSS module's @keyframes by its local name. */
function animName(a: AnimInfo): string {
  return a.kind === "css-animation" ? localClass(a.name) : a.name;
}

/** The @keyframes rule text with its name as the copy prints it. */
function keyframesSourceText(a: AnimInfo): string | null {
  return a.keyframesSource && a.keyframesSource.replace(a.name, animName(a));
}

// ---- sections ----

function header(frame: FrameSnapshot, page: ExportPage | undefined): string {
  const title = headerTitle(frame);
  if (!page) return title;
  const size = `${Math.round(page.width)}×${Math.round(page.height)}`;
  const density = roundValue(String(page.density), 2);
  return `${title}\nPage: ${page.path} · viewport ${size} · density ${density}×`;
}

function headerTitle(frame: FrameSnapshot): string {
  if (frame.recording) {
    const r = frame.recording;
    const notes = [
      r.pageLoad ? "page load, from first paint" : "",
      r.video ? "video take" : "",
      r.scoped ? `scoped to ${plural(r.scoped, "element")}` : "",
    ].filter(Boolean);
    return `# Animation State at ${ms(r.time)} into ${ms(r.duration)} recording${notes.length ? ` (${notes.join(", ")})` : ""}`;
  }
  const at = frame.frameTime !== null ? ` at ${ms(frame.frameTime)}` : "";
  return `# Animation State${at} (${captureMode(frame)}, no recording)`;
}

const ANNOTATIONS_HEADING = "## Annotations (user feedback pinned to elements at timeline moments)";

function annotationEntry(
  a: ExportAnnotation,
  detail: DetailLevel,
  digits: number,
  seenKeyframes: Set<string>,
): string[] {
  const c = a.capture;
  const quote = JSON.stringify(a.comment);
  const selection = selectedTextLine(a);
  if (!c)
    return [
      `### ${a.number}. ${quote} — no animation capture (made before the inspector was running)`,
      ...selection,
    ];
  const s = c.snapshot;
  const animated = s.elements.filter((e) => e.anims.length > 0);
  // Plain feedback, with nothing animating, stays short below detailed: the comment, the
  // element, its components and source (and, in a take, the moment, to find it on the timeline).
  const plainFeedback = animated.length === 0 && !atLeast(detail, "detailed");
  // Pinned to a moment of a recording, Lapse-style; otherwise say how the live frame was taken.
  const liveAt = s.frameTime !== null ? `at ${ms(s.frameTime)}` : "no running animation";
  const moment = s.recording
    ? ` — at ${ms(s.recording.time)}`
    : plainFeedback
      ? ""
      : ` — ${liveAt} (${captureMode(s)})`;
  const lines = [`### ${a.number}. ${quote}${moment}`];
  const target = c.target;
  if (c.multi) {
    // Several elements: Agentation's own list of them, since our capture holds one.
    lines.push(`- Elements: ${c.element}`);
    if (target && !plainFeedback) lines.push(`- Motion read from: ${withHook(target)}`);
  } else lines.push(`- Element: ${target ? withHook(target) : c.element}`);
  lines.push(...selection);
  // Both as Agentation found them when the note was made.
  if (c.reactComponents) lines.push(`- React components: ${c.reactComponents}`);
  if (c.sourceFile) lines.push(`- Source: ${c.sourceFile}`);
  if (plainFeedback) return lines;
  if (target) {
    const state =
      s.frameTime !== null ? `in its ${ms(s.frameTime)} state` : "in its captured state";
    lines.push(`- Position: ${rectText(target)}, ${state}`);
  }
  if (c.capturedAt === "submit")
    lines.push("- Note: captured when the note was saved, not at the click");
  if (atLeast(detail, "detailed")) {
    const i = s.interaction;
    lines.push(
      `- Interaction: ${[i.hovered && `hovered ${i.hovered}`, i.focused && `focused ${i.focused}`].filter(Boolean).join(", ") || "none"}`,
    );
  }

  if (animated.length === 0) {
    lines.push("- Animation state: nothing animating at the click");
  } else {
    lines.push(
      s.frameTime !== null ? `- Animation state at ${ms(s.frameTime)}:` : "- Animation state:",
    );
    for (const el of animated)
      for (const anim of el.anims)
        lines.push(...animLines(anim, el, "  ", detail, digits, seenKeyframes));
  }
  // Configured motion on the element is the useful fact when nothing is running (e.g. a finished hover).
  if (target && (animated.length === 0 || atLeast(detail, "detailed"))) {
    if (target.transitionConfig) lines.push(`- Transitions: ${target.transitionConfig}`);
    if (target.animationConfig) lines.push(`- Animations: ${target.animationConfig}`);
  }
  return lines;
}

const SELECTED_TEXT_LIMIT = 200;

/** `- Selected text: "…"` for a text-selection note, cut at 200 characters; nothing for any other. */
function selectedTextLine(a: ExportAnnotation): string[] {
  const text = (a.selectedText ?? "").replace(/\s+/g, " ").trim();
  if (!text) return [];
  const cut =
    text.length > SELECTED_TEXT_LIMIT ? `${text.slice(0, SELECTED_TEXT_LIMIT - 1)}…` : text;
  return [`- Selected text: ${JSON.stringify(cut)}`];
}

function briefAnnotationLine(a: ExportAnnotation): string {
  const c = a.capture;
  const quote = JSON.stringify(a.comment);
  if (!c) return `- ${a.number}. ${quote} — no animation capture`;
  const s = c.snapshot;
  const at = s.frameTime !== null ? ` @ ${ms(s.frameTime)}` : "";
  const parts = s.elements.flatMap((e) => briefAnims(e, true));
  const where = c.target ? c.target.selector : c.element;
  const saved = c.capturedAt === "submit" ? " (captured at save)" : "";
  return `- ${a.number}. ${quote}${at}${saved} — ${where}: ${parts.length ? parts.join("; ") : "nothing animating"}`;
}

/** Animations listed in a frame element section: finished ones only from detailed up. */
function sectionAnims(el: ElementSnap, detail: DetailLevel): AnimInfo[] {
  return atLeast(detail, "detailed") ? el.anims : el.anims.filter((a) => a.phase !== "done");
}

function elementSection(
  el: ElementSnap,
  detail: DetailLevel,
  digits: number,
  seenKeyframes: Set<string>,
): string[] {
  const shown = sectionAnims(el, detail);
  const lines = [`## ${withHook(el)}`, ""];
  if (atLeast(detail, "detailed")) {
    lines.push(`Selector: ${el.selector} · Position: ${rectText(el)}`, "");
  }
  const byKind = (kind: AnimInfo["kind"]) => shown.filter((a) => a.kind === kind);
  const summary = (list: AnimInfo[]) => {
    const text = (a: AnimInfo) =>
      `${animName(a)} ${a.duration !== null ? ms(a.duration) : ""} ${a.easing}${a.iterations === "infinite" ? " infinite" : ""}`
        .replace(/\s+/g, " ")
        .trim();
    // One rule for them all is said once, at the end; otherwise each says its own.
    const rules = new Set(list.map((a) => ruleNote(a, "")));
    if (rules.size === 1) {
      const motions = list.map(text).join(", ");
      return `${motions}${ruleNote(list[0]!, " — ")}`;
    }
    const eachWithItsRule = list.map((a) => (a.rule ? `${text(a)} (${ruleNote(a, "")})` : text(a)));
    return eachWithItsRule.join(", ");
  };
  const kinds: [AnimInfo["kind"], string][] = [
    ["css-transition", "Transitions"],
    ["css-animation", "Animations"],
    ["waapi", "Web Animations"],
  ];
  let wroteSummary = false;
  for (const [kind, heading] of kinds) {
    const list = byKind(kind);
    if (list.length) {
      lines.push(`${heading}: ${summary(list)}`);
      wroteSummary = true;
    }
  }
  const js = byKind("js");
  if (js.length) {
    lines.push(`JS-driven: ${js.map((a) => a.name).join(", ")}`);
    wroteSummary = true;
  }
  if (atLeast(detail, "detailed") && el.transitionConfig) {
    lines.push(`Transition config: ${el.transitionConfig}`);
    wroteSummary = true;
  }
  if (wroteSummary) lines.push("");

  for (const a of shown) {
    if (a.kind === "js") {
      for (const p of a.properties)
        lines.push(`- ${p.property} (JS): ${valueText(p.current, digits)}`);
      continue;
    }
    for (const p of a.properties) {
      const range = valueRange(p, digits);
      lines.push(
        `- ${p.property}: ${valueText(p.current, digits)}${range ? ` ${range}` : ""} (${timingText(a)})`,
      );
    }
    if (atLeast(detail, "detailed")) {
      lines.push(`  - ${animName(a)}: ${timingDetails(a)}`);
      if (a.keyframesSource && !seenKeyframes.has(a.name)) {
        seenKeyframes.add(a.name);
        lines.push(`  - ${keyframesSourceText(a)}`);
      }
    }
    if (atLeast(detail, "granular") && a.keyframes.length)
      lines.push(`  - keyframes: ${keyframesText(a, digits)}`);
  }
  return lines;
}

/** Ambient animations still mid-flight (finite and running, or JS-driven). */
function isActiveAmbient(a: AnimInfo): boolean {
  return a.kind === "js" || (a.iterations !== "infinite" && a.phase === "active");
}

function ambientSection(frame: FrameSnapshot, filter: AmbientFilter): string[] {
  const elements = frame.ambient.length;
  if (elements === 0) return [];
  const anims = frame.ambient.reduce((n, e) => n + e.anims.length, 0);
  if (filter === "involved") {
    return [
      `…plus ${plural(anims, "ambient animation")} on ${plural(elements, "uninvolved element")} — filter 'active' or 'all animations' lists them.`,
    ];
  }
  const listed = frame.ambient
    .map((el) => ({ ...el, anims: filter === "all" ? el.anims : el.anims.filter(isActiveAmbient) }))
    .filter((el) => el.anims.length > 0);
  const title = filter === "all" ? "all animations" : "active";
  const lines = [`## Ambient animations (filter: ${title})`, ""];
  if (!listed.length) lines.push("- none active at this frame");
  for (const el of listed)
    lines.push(`- ${el.label} — ${el.selector}: ${briefAnims(el, false).join("; ")}`);
  const hidden = anims - listed.reduce((n, e) => n + e.anims.length, 0);
  if (hidden > 0)
    lines.push(
      "",
      `…plus ${plural(hidden, "looping or finished animation")} — filter 'all animations' lists them.`,
    );
  return lines;
}

const LONG_FRAME_MS = 50;

/** `div.menu "Account menu" animates opacity (composite); 6 × div.row animates transform (composite)` */
export function propertyCosts(elements: ElementSnap[]): string | null {
  // Alike elements are grouped under the label they share before the copy tells them apart.
  const groups = new Map<string, { shared: string; single: string; what: string; count: number }>();
  for (const el of elements) {
    const props = new Map<string, boolean>(); // property → JS-driven
    for (const a of el.anims)
      for (const p of a.properties)
        props.set(p.property, (props.get(p.property) ?? false) || a.kind === "js");
    if (!props.size) continue;
    const shared = sharedLabel(el);
    // In one order, so alike elements group whichever of their animations was seen first.
    const sorted = Array.from(props).sort(([a], [b]) => a.localeCompare(b));
    const what = sorted.map(([p, js]) => `${p} (${costLabel(p, js)})`).join(", ");
    const key = `${shared}|${what}`;
    const g = groups.get(key);
    if (g) g.count++;
    else groups.set(key, { shared, single: el.label, what, count: 1 });
  }
  if (!groups.size) return null;
  return Array.from(groups.values(), (g) => {
    const who = g.count > 1 ? `${g.count} × ${g.shared}` : g.single;
    return `${who} animates ${g.what}`;
  }).join("; ");
}

function performanceLines(perf: PerfSummary, frame: FrameSnapshot): string[] {
  const how = perf.live
    ? `live at ${speedLabel(perf.speed)}`
    : `recorded at ${perf.speeds?.length ? speedsLabel(perf.speeds) : speedLabel(perf.speed)}`;
  const display = perf.refreshHz ? `, display ${perf.refreshHz}Hz` : "";
  const lines = [`## Performance (${perf.tier} tier, ${how}${display})`, ""];
  const window = perf.live ? " in the last 3s" : "";
  if (perf.tier === "no long-frame API")
    lines.push("- Long frames: not measurable in this browser");
  else if (!perf.longFrames.length)
    lines.push(`- No long frames (≥${LONG_FRAME_MS}ms) observed${window}`);
  else {
    const list = perf.longFrames
      .slice(0, 5)
      .map(
        (f) =>
          `${ms(f.duration)} @ ${ms(f.at)} (blocking ${ms(f.blocking)}${f.script ? `, ${f.script}` : ""})`,
      )
      .join("; ");
    const more = perf.longFrames.length > 5 ? ` …and ${perf.longFrames.length - 5} more` : "";
    lines.push(
      `- ${plural(perf.longFrames.length, "long frame")} (≥${LONG_FRAME_MS}ms)${window}: ${list}${more}`,
    );
  }
  if (perf.dropped === null) lines.push("- Dropped frames: measured during recordings only (⇧R)");
  else if (!perf.dropped.length) lines.push("- No dropped-frame clusters detected");
  else
    lines.push(
      `- Dropped-frame clusters: ${perf.dropped.map((c) => `${plural(c.frames, "frame")} over ${ms(c.span)} @ ${ms(c.at)}`).join("; ")}`,
    );
  const costs = propertyCosts(frame.elements);
  if (costs) lines.push(`- Animated property costs: ${costs}`);
  return lines;
}

function triggerLines(triggers: TriggerSummary[]): string[] {
  const lines = ["## Triggers (evidence-graded, not causation claims)", ""];
  for (const t of triggers) {
    lines.push(
      t.input
        ? `- ${t.input} @ ${ms(t.at)}`
        : `- no input in the 1.5s before @ ${ms(t.at)} (timer, network or another animation)`,
    );
    for (const l of t.links) {
      const started = `${l.started.map((n) => JSON.stringify(n)).join(", ")} started`;
      const evidence = `(+${ms(l.delta)}, ${l.grade})`;
      const on = `${l.count && l.count > 1 ? `${l.count} × ` : ""}${l.on}`;
      lines.push(
        l.change
          ? `  - ${l.change} ${evidence} → ${started}${l.onOther || (l.count ?? 1) > 1 ? ` on ${on}` : ""}`
          : `  - ${started} on ${on} ${evidence}`,
      );
    }
  }
  return lines;
}

/** `click button.undo "Undo"`: what the user did, and on what. */
function inputWords(input: NonNullable<SequenceGroup["input"]>, on: string): string {
  switch (input.kind) {
    case "keydown":
      return `key ${input.key === " " ? "Space" : input.key} on ${on}`;
    case "unhover":
      return `pointer left ${on}`;
    case "pointerdown":
      // The press of a click: what it starts comes before the click itself.
      return `press ${on}`;
    default:
      return `${input.kind} ${on}`;
  }
}

/** `211–331ms div.notice: opacity 1 → 0 (120ms ease-out)`, then its rule. */
function motionLine(m: SequenceMotion, label: (p: LabelParts) => string, digits: number): string {
  const printed = (value: string | null) => (value === null ? "current" : valueText(value, digits));
  // A stagger prints the label its siblings share, without their text.
  const name =
    (m.stagger ? labelOf({ ...m.element, text: "" }) : label(m.element)) + (m.pseudo ?? "");
  const spacing = m.stagger?.spacing ? `${ms(m.stagger.spacing)} apart` : "together";
  const who = m.stagger ? `${m.stagger.count} × ${name}, ${spacing}` : name;
  const values = m.properties
    .map((p) => {
      const range = p.path
        ? p.path.map(printed).join(" → ")
        : `${printed(p.from)} → ${printed(p.to)}`;
      return `${p.property} ${range}`;
    })
    .join("; ");
  const timing = [
    m.animation ? localClass(m.animation) : "",
    m.duration !== null ? ms(m.duration) : "",
    // A repeating one's span is its duration that many times over.
    m.iterations ? `×${m.iterations}` : "",
    m.easing,
  ].filter(Boolean);
  const notes = [
    timing.join(" "),
    m.delay ? `delay ${ms(m.delay)}` : "",
    // Script-driven: from the recorded frames, not read from an animation.
    m.measured ? "measured" : "",
    m.interrupted ? "interrupted" : "",
    m.running ? "still running" : "",
  ].filter(Boolean);
  const span = `${Math.round(m.start)}–${ms(m.end)}`;
  const mounted = m.mounted ? ", mounted" : "";
  const notesText = notes.join(", ");
  return `  - ${span} ${who}${mounted}: ${values} (${notesText})${ruleNote(m, " — ")}`;
}

function sequenceLines(
  sequence: NonNullable<ExportInput["sequence"]>,
  label: (p: LabelParts) => string,
  digits: number,
): string[] {
  const { groups, trimmed } = sequence;
  const range = trimmed ? `, trimmed to ${Math.round(trimmed.from)}–${ms(trimmed.to)}` : "";
  const lines = [`## Sequence${range} (evidence-graded, not causation claims)`, ""];
  if (!groups.length) lines.push("- nothing moved");
  for (const g of groups) {
    if (g.input) {
      const words = inputWords(g.input, label(g.input.element));
      lines.push(`- ${ms(g.at)} ${words} (${g.input.grade})`);
    } else
      lines.push(`- ${ms(g.at)} no input in the 1.5s before (timer, network or another animation)`);
    for (const m of g.motions) lines.push(motionLine(m, label, digits));
  }
  return lines;
}

/** Short lines for the inspect card: what this element is doing at this frame. */
export function inspectLines(el: ElementSnap): string[] {
  const lines: string[] = [];
  for (const a of el.anims) {
    if (a.kind === "js") {
      for (const p of a.properties) lines.push(`${p.property}: ${valueText(p.current, 2)} (JS)`);
      continue;
    }
    for (const p of a.properties) {
      const range = valueRange(p, 2);
      lines.push(`${p.property}: ${valueText(p.current, 2)}${range ? ` ${range}` : ""}`);
    }
    const timing = [a.duration !== null ? ms(a.duration) : null, a.easing]
      .filter(Boolean)
      .join(" ");
    lines.push(`  ${animName(a)} @ ${progressLabel(a)} · ${timing}`);
  }
  if (!lines.length) {
    lines.push("Not animating at this frame");
    if (el.transitionConfig) lines.push(`Transitions: ${el.transitionConfig}`);
    if (el.animationConfig) lines.push(`Animations: ${el.animationConfig}`);
  }
  return lines;
}

// ---- names ----

/** The label, then the selector when it carries a stable hook: `div.menu "Account menu" — [data-account-menu]`. */
function withHook(el: ElementSnap): string {
  if (!/^[[#]/.test(el.selector)) return el.label;
  // `b#inside` already shows its hook, and so does a label saved with it in front.
  const shown =
    el.label.split(" ")[0]!.endsWith(el.selector) || el.label.startsWith(`${el.selector} `);
  return shown ? el.label : `${el.label} — ${el.selector}`;
}

/** The label alike elements share before the copy tells them apart. */
function sharedLabel(el: ElementSnap): string {
  return el.parts ? labelOf(el.parts) : el.label;
}

/** The copy's input with `fn` applied to every element it prints, and to no other. */
function mapPrinted(
  frame: FrameSnapshot,
  annotations: ExportAnnotation[],
  filter: AmbientFilter,
  fn: (el: ElementSnap) => ElementSnap,
): { frame: FrameSnapshot; annotations: ExportAnnotation[] } {
  // An annotation prints its element and what was animating at its moment.
  const atMoment = (s: FrameSnapshot): FrameSnapshot => ({
    ...s,
    elements: s.elements.map((el) => (el.anims.length ? fn(el) : el)),
  });
  return {
    frame: {
      ...frame,
      elements: frame.elements.map(fn),
      ambient: filter === "involved" ? frame.ambient : frame.ambient.map(fn),
    },
    annotations: annotations.map((a) =>
      a.capture
        ? {
            ...a,
            capture: {
              ...a.capture,
              target: a.capture.target && fn(a.capture.target),
              snapshot: atMoment(a.capture.snapshot),
            },
          }
        : a,
    ),
  };
}

/**
 * Every element the copy prints, relabelled so that no two share a label
 * (names.ts), and the labeller that names the Sequence's elements alike.
 */
function relabel(
  frame: FrameSnapshot,
  annotations: ExportAnnotation[],
  filter: AmbientFilter,
  sequence: SequenceGroup[],
): { frame: FrameSnapshot; annotations: ExportAnnotation[]; label: (p: LabelParts) => string } {
  const printed: LabelParts[] = [];
  mapPrinted(frame, annotations, filter, (el) => {
    if (el.parts) printed.push(el.parts);
    return el;
  });
  for (const g of sequence) {
    if (g.input) printed.push(g.input.element);
    // A stagger prints the label its siblings share.
    for (const m of g.motions) if (!m.stagger) printed.push(m.element);
  }
  const label = distinctLabeller(printed);
  return {
    ...mapPrinted(frame, annotations, filter, (el) =>
      el.parts ? { ...el, label: label(el.parts) } : el,
    ),
    label,
  };
}

// ---- entry point ----

export function formatExport(input: ExportInput): string {
  const { detail, filter = "involved" } = input;
  // Brief prints no Sequence, so its elements change no other label.
  const sequence = detail === "brief" ? undefined : input.sequence;
  const { frame, annotations, label } = relabel(
    input.frame,
    input.annotations,
    filter,
    sequence?.groups ?? [],
  );
  const digits = atLeast(detail, "detailed") ? 3 : 2;
  const seenKeyframes = new Set<string>();
  const blocks: string[][] = [[header(frame, input.page)]];

  if (detail === "brief") {
    if (annotations.length)
      blocks.push([ANNOTATIONS_HEADING, ...annotations.map(briefAnnotationLine)]);
    blocks.push(interactionLines(frame.interaction, true));
    blocks.push([
      `> Withheld at brief detail: elements (${frame.trackedElements} tracked), timing and easing, values, keyframes, performance, ${input.sequence ? "sequence" : "triggers"}, source files — a higher detail level includes them.`,
    ]);
    const gap = frame.performance?.maxFrameGap;
    if (frame.recording && gap && gap > 25) {
      blocks.push([
        `> Frame spacing: recorded frames were up to ${ms(gap)} apart on this heavy page — scrub granularity is coarser.`,
      ]);
    }
    const list = frame.elements.map(
      (el) => `- ${el.label} — ${el.selector}: ${briefAnims(el, false).join("; ")}`,
    );
    if (list.length) blocks.push(list);
    else if (!annotations.length) blocks.push(["Nothing is animating at this frame."]);
    return blocks.map((b) => b.join("\n")).join("\n\n") + "\n";
  }

  if (annotations.length) {
    const entries = annotations.map((a) =>
      annotationEntry(a, detail, digits, seenKeyframes).join("\n"),
    );
    blocks.push([ANNOTATIONS_HEADING, "", entries.join("\n\n")]);
  }
  blocks.push(interactionLines(frame.interaction, false));
  if (frame.performance) blocks.push(performanceLines(frame.performance, frame));
  // A take's Sequence; a frame with no take keeps its Triggers section.
  if (sequence) blocks.push(sequenceLines(sequence, label, digits));
  else if (frame.triggers?.length) blocks.push(triggerLines(frame.triggers));
  const sections = frame.elements.filter((el) => sectionAnims(el, detail).length > 0);
  for (const el of sections) blocks.push(elementSection(el, detail, digits, seenKeyframes));
  if (sections.length === 0 && !annotations.length)
    blocks.push(["Nothing is animating at this frame."]);
  const ambient = ambientSection(frame, filter);
  if (ambient.length) blocks.push(ambient);
  return blocks.map((b) => b.join("\n").trimEnd()).join("\n\n") + "\n";
}

/** Rough token count, shown in the panel: ~4 characters per token. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
