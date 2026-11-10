// Keyboard shortcuts, matched by physical key (Option+letter types characters on a Mac).
//   Alt+P  freeze / unfreeze (on the timeline: play / pause the take)
//   ⇧R     record: start, stop (then scrub); on the timeline, a new take
//   ⇧I     inspect: let the frozen or scrubbed page get hover and clicks
//   ⇧A     annotate: open or close Agentation's feedback mode
//   ⇧S     cycle speed
//   ⇧D     cycle detail level
//   ⇧C     copy (passed on to Agentation's own C so it can add its markdown)
//   ⇧L     page-load take: reload with recording live from document_start
//          (cancelled so Agentation's L, layout mode, doesn't fire on it)
//   ⇧F     cycle the ambient filter: involved → active → all animations
//   ⇧V     video take: start (the browser asks to share this tab), stop; on a
//          video take's timeline, switch between the video and the replayed page
//   ← →    on the timeline: previous / next recorded frame; frozen: → steps one frame
//   ↑ ↓    while Inspect or Annotate is on: step the outline out to the parent and
//          back in (the page no longer scrolls by these keys; the trackpad still does)
//   hold S + click   scope the next take to elements (click the page background to
//          clear). Only while Agentation's toolbar is closed, which is exactly when
//          its own S shortcut is inactive.
//
// Agentation's letter shortcuts don't check Shift, so we cancel ours:
// Agentation skips events that are already handled.

import { isToolUI, isTypingTarget } from "./dom";
import type { Engine } from "./engine";
import { pointerOf } from "./picker";

export interface ShortcutActions {
  copy(): void;
  toggleAnnotate(): void;
  /** Agentation's annotation mode is on (its clicks and S key win). */
  isAnnotating(): boolean;
}

/** Shift + these letters are the inspector's (the switch below). */
const SHIFT_LETTERS = new Set([
  "KeyS",
  "KeyD",
  "KeyL",
  "KeyR",
  "KeyI",
  "KeyA",
  "KeyF",
  "KeyV",
  "KeyC",
]);

/** A key the inspector acts on with Shift or Alt: the bar changes at once for these. */
export function isBarShortcut(e: KeyboardEvent): boolean {
  if (e.isComposing || e.metaKey || e.ctrlKey) return false;
  if (isTypingTarget(e.composedPath()[0] ?? null)) return false;
  if (e.altKey && !e.shiftKey) return e.code === "KeyP";
  return e.shiftKey && !e.altKey && SHIFT_LETTERS.has(e.code);
}

export function installShortcuts(engine: Engine, actions: ShortcutActions): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing) return;
    if (isTypingTarget(e.composedPath()[0] ?? null)) return;
    if (e.metaKey || e.ctrlKey) return;

    if (!e.shiftKey && !e.altKey && (e.code === "ArrowUp" || e.code === "ArrowDown")) {
      if (!engine.getState().inspect && !actions.isAnnotating()) return;
      // From the bar's own controls they are the bar's: its menus move through their rows.
      const from = e.composedPath()[0];
      if (from instanceof Element && isToolUI(from)) return;
      // Taken from the page, a held key too: it would scroll the page under the outline.
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) engine.stepPick(e.code === "ArrowUp" ? 1 : -1);
      return;
    }
    if (e.repeat) return;

    if (e.code === "KeyS" && !e.shiftKey && !e.altKey) {
      if (engine.getState().mode === "idle" && !actions.isAnnotating())
        engine.setScopePicking(true);
      return;
    }
    if (e.altKey && !e.shiftKey && e.code === "KeyP") {
      e.preventDefault();
      engine.toggleFreeze();
      return;
    }
    if (!e.shiftKey && !e.altKey && (e.code === "ArrowLeft" || e.code === "ArrowRight")) {
      const st = engine.getState();
      if (st.mode !== "replay" && !st.frozen) return;
      e.preventDefault();
      engine.stepFrame(e.code === "ArrowLeft" ? -1 : 1);
      return;
    }
    if (!e.shiftKey || e.altKey) return;
    switch (e.code) {
      case "KeyS":
        e.preventDefault();
        engine.cycleSpeed();
        break;
      case "KeyD":
        e.preventDefault();
        engine.cycleDetail();
        break;
      case "KeyL":
        e.preventDefault(); // also keeps Agentation's L (layout mode) off
        engine.startPageLoadTake();
        break;
      case "KeyR":
        e.preventDefault();
        engine.toggleRecording();
        break;
      case "KeyI":
        e.preventDefault();
        engine.toggleInspect();
        break;
      case "KeyA":
        e.preventDefault();
        actions.toggleAnnotate();
        break;
      case "KeyF":
        e.preventDefault();
        engine.cycleFilter();
        break;
      case "KeyV":
        e.preventDefault();
        engine.videoShortcut(); // in this keydown: tab capture needs the user gesture
        break;
      case "KeyC":
        // Not cancelled: Agentation's C copies if it has annotations, and its onCopy appends ours.
        actions.copy();
        break;
    }
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.code === "KeyS") engine.setScopePicking(false);
  };
  const onBlur = () => engine.setScopePicking(false);

  // While S is held, clicks pick scope elements instead of reaching the app.
  const onPointer = (e: MouseEvent) => {
    if (!engine.getState().scopePicking || e.button !== 0) return;
    const t = e.composedPath()[0];
    if (t instanceof Element && isToolUI(t)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "click") engine.toggleScope(engine.pick(e.clientX, e.clientY, pointerOf(e)));
  };
  const pointerTypes = ["pointerdown", "mousedown", "pointerup", "mouseup", "click"] as const;

  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", onBlur);
  for (const type of pointerTypes) window.addEventListener(type, onPointer, true);
  return () => {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", onBlur);
    for (const type of pointerTypes) window.removeEventListener(type, onPointer, true);
  };
}
