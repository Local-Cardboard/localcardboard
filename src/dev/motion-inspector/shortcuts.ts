// Keyboard shortcuts, matched by physical key (Option+letter types characters on a Mac).
//   Alt+P  freeze / unfreeze (on the timeline: play / pause the take)
//   ⇧R     record: start, stop (then scrub); on the timeline, a new take
//   ⇧I     inspect: let the frozen or scrubbed page get hover and clicks
//   ⇧A     annotate: open or close Agentation's feedback mode
//   ⇧S     cycle speed
//   ⇧D     cycle detail level
//   ⇧C     copy (cancelled, like the rest, so Agentation's C doesn't copy too)
//   ⇧L     page-load take: reload with recording live from document_start
//          (cancelled so Agentation's L, layout mode, doesn't fire on it)
//   ⇧F     cycle the ambient filter: involved → active → all animations
//   ⇧V     video take: start (the browser asks to share this tab), stop; on a
//          video take's timeline, switch between the video and the replayed page
//   ← →    on the timeline: previous / next recorded frame; frozen: → steps one frame
//          (held, they keep stepping, one frame per key repeat)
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
import { hasPointer, pointerOf } from "./picker";

export interface ShortcutActions {
  copy(): void;
  toggleAnnotate(): void;
  /** Agentation's annotation mode is on (its clicks and S key win). */
  isAnnotating(): boolean;
}

/** The inspector's Shift + letter shortcuts, by physical key. */
const SHIFT_KEYS: Record<string, (engine: Engine, actions: ShortcutActions) => void> = {
  KeyS: (engine) => engine.cycleSpeed(),
  KeyD: (engine) => engine.cycleDetail(),
  KeyL: (engine) => engine.startPageLoadTake(), // cancelled, which also keeps Agentation's L (layout mode) off
  KeyR: (engine) => engine.toggleRecording(),
  KeyI: (engine) => engine.toggleInspect(),
  KeyA: (_, actions) => actions.toggleAnnotate(),
  KeyF: (engine) => engine.cycleFilter(),
  KeyV: (engine) => engine.videoShortcut(), // in the keydown: tab capture needs the user gesture
  KeyC: (_, actions) => actions.copy(),
};

/** A key the inspector acts on with Shift or Alt: the bar changes at once for these. */
export function isBarShortcut(e: KeyboardEvent): boolean {
  if (e.isComposing || e.metaKey || e.ctrlKey) return false;
  if (isTypingTarget(e.composedPath()[0] ?? null)) return false;
  if (e.altKey && !e.shiftKey) return e.code === "KeyP";
  return e.shiftKey && !e.altKey && e.code in SHIFT_KEYS;
}

/** A control the arrow keys move: a slider, or a radio within its group. */
function movesByArrows(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement && (target.type === "range" || target.type === "radio");
}

export function installShortcuts(engine: Engine, actions: ShortcutActions): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing) return;
    if (isTypingTarget(e.composedPath()[0] ?? null)) return;
    if (e.metaKey || e.ctrlKey) return;
    // A focused slider or radio moves by the arrows: they stay its own.
    if (e.code.startsWith("Arrow") && movesByArrows(e.composedPath()[0] ?? null)) return;

    if (!e.shiftKey && !e.altKey && (e.code === "ArrowUp" || e.code === "ArrowDown")) {
      if (!engine.getState().inspect && !actions.isAnnotating()) return;
      // From the bar while one of its menus is open they are the menu's: they move
      // through its rows (the first one comes from the button that opened it).
      const from = e.composedPath()[0];
      if (from instanceof Element && isToolUI(from)) {
        const root = from.getRootNode();
        if (root instanceof ShadowRoot && root.querySelector(".menu")) return;
      }
      // Taken from the page, a held key too: it would scroll the page under the outline.
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) engine.stepPick(e.code === "ArrowUp" ? 1 : -1);
      return;
    }
    const arrow = !e.shiftKey && !e.altKey && (e.code === "ArrowLeft" || e.code === "ArrowRight");
    // A held ← or → keeps stepping; every other shortcut ignores the repeats.
    if (e.repeat && !arrow) return;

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
    if (arrow) {
      const st = engine.getState();
      if (st.mode !== "replay" && !st.frozen) return;
      e.preventDefault();
      engine.stepFrame(e.code === "ArrowLeft" ? -1 : 1);
      return;
    }
    if (!e.shiftKey || e.altKey) return;
    const run = SHIFT_KEYS[e.code];
    if (!run) return;
    e.preventDefault();
    run(engine, actions);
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
    // A click from Enter, Space or a script has no pointer (it reports 0, 0): it is the page's.
    if (!hasPointer(e)) return;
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
