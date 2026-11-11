// Bridge to Agentation, through its public props plus a few DOM hooks:
// - capture at the click that picks an element (before Agentation's handler),
// - send Agentation's pause (button and P key) to our freeze, since its own
//   pause cancels CSS transitions and replaces the timer globals,
// - copy: ours alone, whichever copy is pressed; Agentation's markdown is dropped,
//   since each annotation's block already holds what it said (comment, React
//   components, source),
// - one toolbar: Agentation's own bar is hidden (its popup and markers stay)
//   and our bar drives it: annotate, markers, clear, settings.
// - one picking rule: for the length of one click, Agentation's "what is at this
//   point" lookup is answered with the picker's element, so the note lands on
//   the element our overlay outlined. Its own hover outline and label are hidden.

import { loadAnnotations, type AgentationProps, type Annotation } from "agentation";
import { isToolUI } from "./dom";
import type { Engine } from "./engine";
import { hasPointer, pointerOf } from "./picker";
import { layoutOrigin, layoutSize, visibleArea } from "./panel/viewport";
import { realTime } from "./realtime";

const PAUSE_LABELS = new Set(["Pause animations", "Resume animations"]);

function toolbarRoot(): ShadowRoot | null {
  return document.querySelector("agentation-toolbar")?.shadowRoot ?? null;
}

// Hides Agentation's bar. Its note popup and markers are siblings, unaffected.
// Descendants too: some of Agentation's children set visibility: visible, which beats an inherited hidden.
// With settings open we reveal only its settings panel (it lives inside the bar) and pin it
// to our bar: fixed, right-aligned with our bar, just above (or below) it. Our panel sets
// the --mi-anchor-* variables on the host (see Panel.tsx).
const REVEAL_ATTR = "data-motion-inspector-reveal";
const MULTI_ATTR = "data-motion-inspector-multi";
const NOTE_BOX = "[data-annotation-popup]";
const SETTINGS = "[data-agentation-settings-panel]";
const ZOOM_ATTR = "data-motion-inspector-zoomed";
const MARKERS = ":is([data-annotation-marker], [data-annotation-pending])";
const HIDE_CSS = `
/* Pinch zoom (followZoom below): Agentation places its note box, markers and settings
   as if nothing were zoomed, so they come out magnified. --mi-k is 1/zoom: each is
   scaled back about the point Agentation anchors it at, and the note box is moved
   into what is on screen. */
:host([${ZOOM_ATTR}]) ${NOTE_BOX} {
  transform-origin: 0 0 !important;
  scale: var(--mi-k, 1);
  translate: var(--mi-note-x, 0px) var(--mi-note-y, 0px);
}
:host([${ZOOM_ATTR}]) ${MARKERS} { transform-origin: 0 0 !important; scale: var(--mi-k, 1); }
:host([${ZOOM_ATTR}]) ${SETTINGS} { scale: var(--mi-k, 1); }
:host(:not([${REVEAL_ATTR}])) :is([data-agentation-toolbar], [data-agentation-toolbar] *),
:host([${REVEAL_ATTR}]) :is([data-agentation-toolbar], [data-agentation-toolbar] *):not(${SETTINGS}, ${SETTINGS} *) {
  visibility: hidden !important;
  pointer-events: none !important;
}
:host([${REVEAL_ATTR}]) ${SETTINGS} {
  position: fixed !important;
  left: auto !important;
  right: var(--mi-anchor-right, 16px) !important;
  top: var(--mi-anchor-top, auto) !important;
  bottom: var(--mi-anchor-bottom, auto) !important;
  --panel-origin: var(--mi-anchor-origin, bottom right);
  --panel-offset-y: var(--mi-anchor-offset-y, 4px);
}
/* Dark theme: the same surface as our bar's menus, so the popover reads as part of the bar. */
[data-agentation-theme=dark] ${SETTINGS} {
  background: #161616 !important;
  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.08), 0 8px 24px rgb(0 0 0 / 0.28) !important;
}
[data-agentation-theme=dark] ${SETTINGS}::before { background: linear-gradient(to right, #161616, transparent) !important; }
[data-agentation-theme=dark] ${SETTINGS}::after { background: linear-gradient(to left, #161616, transparent) !important; }
/* The copy is ours alone and our detail button its one level control: Agentation's
   Output Detail row goes (its only use left would be how far it looks for React components). */
${SETTINGS} [class*="__settingsRow_"]:has(> [class*="__cycleButton_"]) { display: none !important; }
${SETTINGS} [class*="__settingsRow_"]:has(> [class*="__cycleButton_"]) + * { margin-top: 0 !important; }
/* The hover outline and label are ours (panel/Overlays.tsx), on the picker's element. Agentation's
   own show only while ⌘ or Ctrl is held: multi-select picks by its own rule. */
:host(:not([${MULTI_ATTR}])) :is([class*="__hoverHighlight_"], [class*="__hoverTooltip_"]) {
  display: none !important;
}`;

const STYLED_ATTR = "data-motion-inspector-styled";
const AGENTATION_SETTINGS_KEY = "feedback-toolbar-settings";

/**
 * Agentation looks for an annotation's React components only above its "compact"
 * output detail. With that setting's row hidden (HIDE_CSS), a page left on compact
 * would lose them for good, so it is moved to Agentation's default before it loads
 * its settings (it reads them once, on mount).
 */
function keepReactComponents(): void {
  try {
    const saved = JSON.parse(localStorage.getItem(AGENTATION_SETTINGS_KEY) ?? "null");
    if (saved?.outputDetail !== "compact") return;
    localStorage.setItem(
      AGENTATION_SETTINGS_KEY,
      JSON.stringify({ ...saved, outputDetail: "standard" }),
    );
  } catch {
    // Storage blocked or the value unreadable: Agentation falls back to its default too.
  }
}

/**
 * Inject the hide rule into Agentation's shadow root (once it exists). Until it is
 * in, a rule in the page keeps the whole of Agentation invisible, and its mounting
 * is watched for, so its own toolbar never shows: polling alone let its button
 * flash beside our bar for up to half a second on every load (Ronny, Nov 10, 2026).
 * Opacity, because Agentation's parts set their own visibility.
 */
function hideNativeToolbar(): () => void {
  const guard = document.createElement("style");
  guard.setAttribute("data-motion-inspector-guard", "");
  guard.textContent = `agentation-toolbar:not([${STYLED_ATTR}]) { opacity: 0 !important; pointer-events: none !important; }`;
  document.head.appendChild(guard);
  const apply = () => {
    const host = document.querySelector("agentation-toolbar");
    const root = host?.shadowRoot;
    if (!host || !root) return;
    if (!root.querySelector("style[data-motion-inspector-hide]")) {
      const style = document.createElement("style");
      style.setAttribute("data-motion-inspector-hide", "");
      style.textContent = HIDE_CSS;
      root.appendChild(style);
    }
    if (!host.hasAttribute(STYLED_ATTR)) host.setAttribute(STYLED_ATTR, "");
  };
  apply();
  const seen = new MutationObserver(apply); // Agentation mounts its host on the body
  seen.observe(document.body, { childList: true });
  const id = realTime.setInterval(apply, 500); // and may remount, or lose the rule, later
  return () => {
    seen.disconnect();
    realTime.clearInterval(id);
    guard.remove();
  };
}

/**
 * Pinch zoom: keep Agentation's own pieces at their size and on screen, as our bar
 * and overlays are (panel/viewport.ts). Its note box is placed from the click and
 * kept inside the window, not inside what is on screen; its settings are pinned to
 * where our bar is laid out, not to where the bar has been moved to. None of its
 * code is ours to change, so its host gets the scale and the places as variables
 * for the rules in HIDE_CSS.
 */
function followZoom(): () => void {
  const GAP = 8; // between our bar and the settings, as in Panel.tsx
  const sync = () => {
    const host = document.querySelector<HTMLElement>("agentation-toolbar");
    const root = host?.shadowRoot;
    if (!host || !root) return;
    const area = visibleArea();
    const zoomed = area.scale !== 1;
    host.toggleAttribute(ZOOM_ATTR, zoomed);
    if (!zoomed) return;
    const k = 1 / area.scale;
    host.style.setProperty("--mi-k", `${k}`);
    // Client coordinates don't always start at the corner fixed elements are placed
    // from (Safari; viewport.ts): `origin` is that corner in client coordinates.
    const origin = layoutOrigin();

    // The settings: right edges aligned with the bar, a gap above (or below) it.
    const bar = document
      .querySelector("[data-motion-inspector]")
      ?.shadowRoot?.querySelector<HTMLElement>(".panel");
    const clip = bar?.querySelector(".clip")?.getBoundingClientRect();
    if (bar && clip && host.hasAttribute(REVEAL_ATTR)) {
      const layout = layoutSize();
      const top = bar.dataset.slot === "top-center";
      host.style.setProperty("--mi-anchor-right", `${layout.width - (clip.right - origin.x)}px`);
      host.style.setProperty(
        "--mi-anchor-top",
        top ? `${clip.bottom - origin.y + GAP * k}px` : "auto",
      );
      host.style.setProperty(
        "--mi-anchor-bottom",
        top ? "auto" : `${layout.height - (clip.top - origin.y) + GAP * k}px`,
      );
    }

    // The note box: where Agentation put it, moved by the least that brings it
    // inside what is on screen (and, in Safari, to the coordinates it meant).
    const note = root.querySelector<HTMLElement>(NOTE_BOX);
    if (!note) return;
    const read = (name: string) => parseFloat(host.style.getPropertyValue(name)) || 0;
    const moved = { x: read("--mi-note-x"), y: read("--mi-note-y") };
    const r = note.getBoundingClientRect();
    const pad = 8 * k;
    // Where it would be with no move of ours, corrected for the corner.
    const left = r.left - moved.x - origin.x;
    const top = r.top - moved.y - origin.y;
    const fit = (at: number, size: number, from: number, extent: number) =>
      Math.min(Math.max(at, from + pad), Math.max(from + pad, from + extent - size - pad));
    const x = fit(left, r.width, area.left, area.width) - (r.left - moved.x);
    const y = fit(top, r.height, area.top, area.height) - (r.top - moved.y);
    if (Math.abs(x - moved.x) > 0.1) host.style.setProperty("--mi-note-x", `${x}px`);
    if (Math.abs(y - moved.y) > 0.1) host.style.setProperty("--mi-note-y", `${y}px`);
  };
  const vv = window.visualViewport;
  vv?.addEventListener("resize", sync);
  vv?.addEventListener("scroll", sync);
  // The note box and the settings appear after a click: look again as Agentation changes.
  let watched: ShadowRoot | null = null;
  const changes = new MutationObserver(sync);
  const watch = () => {
    const root = toolbarRoot();
    if (root && root !== watched) {
      watched = root;
      changes.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["style", "class", "aria-hidden"],
      });
      changes.observe(root.host, { attributes: true, attributeFilter: [REVEAL_ATTR] });
    }
    sync();
  };
  watch();
  const id = realTime.setInterval(watch, 500);
  return () => {
    vv?.removeEventListener("resize", sync);
    vv?.removeEventListener("scroll", sync);
    changes.disconnect();
    realTime.clearInterval(id);
  };
}

function agentationButton(label: string | RegExp): HTMLButtonElement | null {
  const root = toolbarRoot();
  if (!root) return null;
  for (const b of Array.from(
    root.querySelectorAll<HTMLButtonElement>("[data-agentation-toolbar] button[aria-label]"),
  )) {
    const l = b.getAttribute("aria-label") ?? "";
    if (typeof label === "string" ? l === label : label.test(l)) return b;
  }
  return null;
}

/** Agentation's toolbar is open (feedback mode on). */
export function isAgentationActive(): boolean {
  const toggle = toolbarRoot()?.querySelector('[aria-keyshortcuts*="Shift+F"]');
  return toggle?.getAttribute("aria-expanded") === "true";
}

/** Agentation's annotations in its own order (it saves them on every change). */
function agentationAnnotations(): Annotation[] {
  try {
    return loadAnnotations(location.pathname).filter((a) => !a.kind || a.kind === "feedback");
  } catch {
    return [];
  }
}

let restoreTimer: number | null = null;

function restoreLookup(): void {
  // The own property goes; the document's real elementFromPoint is on its prototype.
  delete (document as Partial<Document>).elementFromPoint;
  window.removeEventListener("click", restoreLookup);
  if (restoreTimer !== null) realTime.clearTimeout(restoreTimer);
  restoreTimer = null;
}

/**
 * For the length of one click, answer `document.elementFromPoint` at the click
 * point with the picker's element. Agentation 3.1.2 finds a plain click's target
 * with that call (its deepElementFromPoint), and builds the annotation's name,
 * React components, source and marker from what it returns.
 *
 * Called from our click listener, which is on `window` and so runs before
 * Agentation's on `document`. The lookup is put back when the click has finished
 * travelling: by a listener at the end of its path, and by a timer, because
 * Agentation stops the click at the document when "block interactions" is on. A
 * microtask would run before Agentation's listener: too early.
 */
function answerLookupForThisClick(el: Element, x: number, y: number): void {
  restoreLookup();
  const real = Document.prototype.elementFromPoint;
  document.elementFromPoint = (px, py) => (px === x && py === y ? el : real.call(document, px, py));
  window.addEventListener("click", restoreLookup);
  restoreTimer = realTime.setTimeout(restoreLookup, 0);
}

function isPauseButton(path: EventTarget[]): boolean {
  return path.some(
    (t) =>
      t instanceof HTMLButtonElement &&
      PAUSE_LABELS.has(t.getAttribute("aria-label") ?? "") &&
      isToolUI(t),
  );
}

export interface AgentationBridge {
  props: AgentationProps;
  /** ⇧C / panel copy: our export, the copy's only text. */
  requestCopy(): void;
  /** Our export as it would be copied now. */
  previewExport(): Promise<string>;
  /** ⇧A / the timeline's annotate button: open or close Agentation's feedback mode. */
  toggleAnnotate(): void;
  /** Agentation's extras, driven from our bar while its own toolbar is hidden. */
  agentation: AgentationControls;
  dispose(): void;
}

export interface AgentationControls {
  /** Annotations on this page. */
  count(): number;
  /** null when Agentation's markers button isn't available (feedback mode off). */
  markersHidden(): boolean | null;
  toggleMarkers(): void;
  clearAll(): void;
  /** Open Agentation's settings panel next to our bar (its own bar stays hidden). */
  openSettings(): void;
  closeSettings(): void;
  settingsOpen(): boolean;
  /** Feedback mode is on only because settings need it: don't show annotate as on. */
  annotateBorrowed(): boolean;
  /** ⌘ or Ctrl is held while annotating: Agentation's multi-select, which picks and outlines by its own rule. */
  multiSelectHeld(): boolean;
  /** Agentation's note box is open: a click now edits or shakes it, and picks nothing. */
  noteBoxOpen(): boolean;
}

export function createAgentationBridge(engine: Engine): AgentationBridge {
  keepReactComponents();
  const stopHiding = hideNativeToolbar();
  const stopFollowingZoom = followZoom();
  let revealTimer: number | null = null;

  const agentation: AgentationControls = {
    count: () => agentationAnnotations().length,
    markersHidden() {
      const b = agentationButton(/^(Hide|Show) markers$/);
      if (!b || b.disabled) return null;
      return b.getAttribute("aria-label") === "Show markers";
    },
    toggleMarkers: () => agentationButton(/^(Hide|Show) markers$/)?.click(),
    clearAll() {
      const b = agentationButton("Clear all");
      if (b && !b.disabled) b.click();
    },
    annotateBorrowed: () => enabledFeedbackForSettings,
    multiSelectHeld: () =>
      document.querySelector("agentation-toolbar")?.hasAttribute(MULTI_ATTR) ?? false,
    noteBoxOpen: () =>
      !!(toolbarRoot()?.querySelector(NOTE_BOX) ?? document.querySelector(NOTE_BOX)),
    settingsOpen: () =>
      document.querySelector("agentation-toolbar")?.hasAttribute(REVEAL_ATTR) ?? false,
    openSettings() {
      const host = document.querySelector("agentation-toolbar");
      if (!host || host.hasAttribute(REVEAL_ATTR)) return;
      host.setAttribute(REVEAL_ATTR, "");
      const open = () => {
        const settings = agentationButton("Settings");
        if (settings?.getAttribute("aria-expanded") !== "true") settings?.click();
        stopWatching();
        // Watch for the panel closing (our ⋯, a tap outside, Escape, Agentation's L…).
        revealTimer = realTime.setInterval(() => {
          if (agentationButton("Settings")?.getAttribute("aria-expanded") === "true") return;
          finishSettings();
        }, 150);
        window.addEventListener("pointerdown", onOutside, true);
      };
      // Settings live in Agentation's expanded toolbar: open feedback mode first, and
      // close it again with the settings so opening settings doesn't leave annotate on.
      enabledFeedbackForSettings = !isAgentationActive();
      if (enabledFeedbackForSettings) {
        toolbarRoot()?.querySelector<HTMLButtonElement>('[aria-keyshortcuts*="Shift+F"]')?.click();
        realTime.setTimeout(open, 250);
      } else open();
    },
    closeSettings() {
      const settings = agentationButton("Settings");
      if (settings?.getAttribute("aria-expanded") === "true") settings.click();
      else finishSettings();
    },
  };

  let enabledFeedbackForSettings = false;
  const stopWatching = () => {
    if (revealTimer !== null) realTime.clearInterval(revealTimer);
    revealTimer = null;
    window.removeEventListener("pointerdown", onOutside, true);
  };
  const finishSettings = () => {
    stopWatching();
    const host = document.querySelector("agentation-toolbar");
    if (!host?.hasAttribute(REVEAL_ATTR)) return;
    // Keep the panel visible through its 120ms exit transition.
    realTime.setTimeout(() => host.removeAttribute(REVEAL_ATTR), 160);
    if (enabledFeedbackForSettings && isAgentationActive()) {
      toolbarRoot()?.querySelector<HTMLButtonElement>('[aria-keyshortcuts*="Shift+F"]')?.click();
    }
    enabledFeedbackForSettings = false;
  };
  // A press outside the settings panel closes it, like any popover. Our ⋯ button
  // (data-settings-toggle) toggles it itself.
  const onOutside = (e: PointerEvent) => {
    const path = e.composedPath();
    if (
      path.some(
        (t) =>
          t instanceof Element && (t.matches(SETTINGS) || t.hasAttribute("data-settings-toggle")),
      )
    )
      return;
    agentation.closeSettings();
  };

  // Exports number annotations in Agentation's order, for every client (⇧C, MCP, Playwright).
  engine.setAnnotationSource(() =>
    agentationAnnotations().map((a) => ({
      id: a.id,
      comment: a.comment,
      selectedText: a.selectedText,
    })),
  );
  const exportFor = () => engine.buildExport(engine.annotations());
  const copyOurs = () => void exportFor().then((text) => engine.writeClipboard(text));

  const onClick = (e: MouseEvent) => {
    const path = e.composedPath();
    if (isPauseButton(path)) {
      // Agentation's pause → ours. Stop it before Agentation's React handler sees it.
      e.preventDefault();
      e.stopImmediatePropagation();
      engine.toggleFreeze();
      return;
    }
    if (!isAgentationActive()) return;
    if (path.some((t) => t instanceof Element && isToolUI(t))) return;
    // A tap while only annotating has no outline to show a step, so it never carries one.
    if (pointerOf(e) === "touch" && !engine.getState().inspect) engine.clearSteps();
    // A click from Enter, Space or a script has no pointer (it reports 0, 0): it is on
    // the element it was sent to.
    const sentTo = path[0] instanceof Element ? path[0] : null;
    const picked = hasPointer(e) ? engine.pick(e.clientX, e.clientY, pointerOf(e)) : sentTo;
    engine.beginClickCapture(picked, { x: e.clientX, y: e.clientY });
    // ⌘/Ctrl-click is Agentation's multi-select: left to its own picking.
    if (picked && !e.metaKey && !e.ctrlKey) answerLookupForThisClick(picked, e.clientX, e.clientY);
  };

  // Agentation's own hover outline shows only while its multi-select modifier is held.
  const onModifier = (e: KeyboardEvent | PointerEvent | FocusEvent) =>
    document
      .querySelector("agentation-toolbar")
      ?.toggleAttribute(MULTI_ATTR, "metaKey" in e && (e.metaKey || e.ctrlKey));
  const modifierTypes = ["keydown", "keyup", "pointermove", "blur"] as const;

  const onKeyDown = (e: KeyboardEvent) => {
    // Agentation's plain P → our freeze (only when its toolbar is open, like its own shortcut).
    if (
      e.code !== "KeyP" ||
      e.altKey ||
      e.shiftKey ||
      e.metaKey ||
      e.ctrlKey ||
      e.repeat ||
      e.defaultPrevented
    )
      return;
    const t = e.composedPath()[0];
    if (
      t instanceof Element &&
      (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || (t as HTMLElement).isContentEditable)
    )
      return;
    if (!isAgentationActive()) return;
    e.preventDefault(); // Agentation skips events that are already handled
    engine.toggleFreeze();
  };

  // Inspecting a scrubbed frame: hover reaches the page, clicks don't. The app's
  // state is at the end of the take, so a click would act on the wrong state.
  const blockedTypes = [
    "pointerdown",
    "mousedown",
    "pointerup",
    "mouseup",
    "click",
    "dblclick",
    "auxclick",
  ] as const;
  const onBlockable = (e: MouseEvent) => {
    const s = engine.getState();
    if (s.mode !== "replay" || !s.inspect || isAgentationActive()) return;
    const t = e.composedPath()[0];
    if (t instanceof Element && isToolUI(t)) return;
    e.preventDefault();
    e.stopPropagation();
  };

  window.addEventListener("click", onClick, true);
  window.addEventListener("keydown", onKeyDown, true);
  for (const type of modifierTypes) window.addEventListener(type, onModifier, true);
  for (const type of blockedTypes) window.addEventListener(type, onBlockable, true);

  const props: AgentationProps = {
    copyToClipboard: false,
    onAnnotationAdd: (a) => void engine.attachAnnotation(a),
    onAnnotationUpdate: (a) => engine.captures.updateComment(a.id, a.comment),
    onAnnotationDelete: (a) => {
      engine.captures.delete([a.id]);
      engine.refreshPins();
    },
    onAnnotationsClear: (list) => {
      engine.captures.delete(list.map((a) => a.id));
      engine.refreshPins();
    },
    // Agentation's own copy (its plain C, with its toolbar open) copies ours instead.
    onCopy: copyOurs,
  };

  // Drop captures for annotations deleted while the page was closed.
  engine.captures.keepOnly(new Set(agentationAnnotations().map((a) => a.id)));

  return {
    props,
    agentation,
    previewExport: exportFor,
    toggleAnnotate() {
      const toggle = toolbarRoot()?.querySelector<HTMLButtonElement>(
        '[aria-keyshortcuts*="Shift+F"]',
      );
      if (toggle) toggle.click();
      else console.warn("[motion-inspector] Agentation's toolbar isn't on the page");
    },
    requestCopy: copyOurs,
    dispose() {
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("keydown", onKeyDown, true);
      for (const type of modifierTypes) window.removeEventListener(type, onModifier, true);
      restoreLookup();
      for (const type of blockedTypes) window.removeEventListener(type, onBlockable, true);
      stopHiding();
      stopFollowingZoom();
      stopWatching();
    },
  };
}
