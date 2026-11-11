// Page overlays drawn from the panel's shadow root (pointer-events: none):
// - inspect: outline the element under the pointer (or the one tapped, on touch)
//   and show what it's doing at this frame;
// - annotate: the same one outline, on the element a click will annotate, and a
//   small chip by the pointer that names it (the card needs Inspect);
// - scope: dashed outlines on scoped elements, and the hover target while S is held.

import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { AgentationControls } from "../agentation";
import type { Engine, EngineSnapshot, InspectInfo } from "../engine";
import { elementLabel, isToolUI } from "../dom";
import { pointerOf } from "../picker";
import { watchPage } from "../pick-watch";
import { realTime } from "../realtime";
import type { Rect } from "../types";
import { layoutOrigin, visibleArea, type VisibleArea } from "./viewport";

const INSPECT_REFRESH_MS = 120;
const CARD_W = 300;
const CHIP_MAX_W = 240;

function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

const boxStyle = (r: Rect) => ({
  transform: `translate(${r.x}px, ${r.y}px)`,
  width: r.width,
  height: r.height,
});

interface Chip {
  label: string;
  x: number;
  y: number;
}

/**
 * Below and right of the pointer; on the other side near the edge of what is on
 * screen. `k` is 1/zoom: the chip keeps its size on screen under pinch zoom.
 */
function chipStyle({ x, y }: Chip, area: VisibleArea, k: number) {
  const dx = x > area.left + area.width - (CHIP_MAX_W + 20) * k ? "calc(-100% - 14px)" : "14px";
  const dy = y > area.top + area.height - 60 * k ? "calc(-100% - 14px)" : "18px";
  return {
    maxWidth: CHIP_MAX_W,
    transform: `translate(${x}px, ${y}px) scale(${k}) translate(${dx}, ${dy})`,
  };
}

function placeBox(box: HTMLElement | null, el: Element | null): void {
  if (!box || !el) return;
  const r = el.getBoundingClientRect();
  box.style.transform = `translate(${r.left}px, ${r.top}px)`;
  box.style.width = `${r.width}px`;
  box.style.height = `${r.height}px`;
}

export function Overlays({
  engine,
  state,
  annotating,
  agentation,
}: {
  engine: Engine;
  state: EngineSnapshot;
  annotating: boolean;
  agentation: AgentationControls;
}) {
  const inspecting = state.inspect;
  const scoping = state.mode !== "replay" && (state.scopePicking || state.scopeCount > 0);
  const active = inspecting || scoping || annotating;

  const point = useRef<{ x: number; y: number } | null>(null);
  // Where the visible area was when the pointer last moved. A pan or a zoom under a
  // still mouse sends no pointer event, yet the pointer is over another part of the
  // page: its place is kept as a place on screen and worked out again each frame.
  const pointArea = useRef<VisibleArea | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const currentRef = useRef<Element | null>(null);
  // The box is positioned directly (not through React state) so it can be re-placed
  // after the page's own rAF callbacks; hoverRect only drives the card and visibility.
  const [hoverRect, setHoverRect] = useState<Rect | null>(null);
  const [scopeRects, setScopeRects] = useState<Rect[]>([]);
  const [info, setInfo] = useState<InspectInfo | null>(null);
  const [chip, setChip] = useState<Chip | null>(null);

  useEffect(() => {
    if (!inspecting && !annotating) engine.clearSteps(); // ↑ ↓ belong to those two modes
    if (!active) {
      setHoverRect(null);
      setScopeRects([]);
      setInfo(null);
      setChip(null);
      return;
    }
    // Mouse: follow the pointer. Touch: lock onto the tapped element, so the outline
    // stays on it while it moves or the page scrolls under a still finger position.
    // The lock is the engine's current pick, so ↑ and ↓ from a keyboard connected
    // to the phone step it too.
    let tapped = false;
    // A pick costs a scan of the page, so it is made when it could answer differently:
    // the pointer moved, or the page did (pick-watch.ts). Otherwise the last one stands.
    let pointerMoved = true;
    const watch = watchPage();
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      point.current = { x: e.clientX, y: e.clientY };
      pointArea.current = visibleArea();
      pointerMoved = true;
      tapped = false;
    };
    const onLeave = (e: PointerEvent) => {
      if (e.pointerType === "mouse") point.current = null;
    };
    // A tap stands in for hover, like iOS does for hover menus: the first tap on an
    // element inspects it (its click is swallowed), a second tap on the same element
    // goes through to the page. While annotating, taps always go through (Agentation
    // needs them), and the element is still inspected.
    //
    // A tap that only picks (the first one while inspecting, any while annotating)
    // is not a press on the page either: the mouse-down and mouse-up the browser
    // makes from it are kept from the page, so nothing takes focus and no keyboard
    // comes up. The search bar focuses its field on a press on its icon; on Ronny's
    // iPhone that brought the keyboard up over what he was picking (Nov 10, 2026).
    // Agentation annotates from the click, which still reaches it. A mouse is left
    // alone: its presses reach the page as before (Agentation's drag-select needs them).
    let swallowClick = false;
    let keepFocus = false;
    const onDown = (e: PointerEvent) => {
      swallowClick = false; // a scroll or long-press never clicks; don't let it eat the next tap
      keepFocus = false;
      if (e.pointerType === "mouse" || !(inspecting || annotating)) return;
      if (e.composedPath().some((t) => t instanceof Element && isToolUI(t))) return;
      if (inspecting) {
        const el = engine.pick(e.clientX, e.clientY, pointerOf(e));
        swallowClick = el !== currentRef.current && !annotating; // not the one outlined already
        tapped = true;
        point.current = null;
      }
      keepFocus = annotating || swallowClick;
    };
    const onCancel = () => {
      swallowClick = false;
      keepFocus = false;
    };
    const onPress = (e: MouseEvent) => {
      if (!keepFocus) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onClick = (e: MouseEvent) => {
      keepFocus = false;
      if (!swallowClick) return;
      swallowClick = false;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointercancel", onCancel, true);
    window.addEventListener("mousedown", onPress, true);
    window.addEventListener("mouseup", onPress, true);
    window.addEventListener("click", onClick, true);
    document.documentElement.addEventListener("pointerleave", onLeave);

    /** Works out where the still pointer is after a pan or zoom; true when the view moved. */
    const pointerNow = (): boolean => {
      const p = point.current;
      const was = pointArea.current;
      if (!p || !was) return false;
      const now = visibleArea();
      if (now.left === was.left && now.top === was.top && now.scale === was.scale) return false;
      const k = was.scale / now.scale;
      point.current = { x: now.left + (p.x - was.left) * k, y: now.top + (p.y - was.top) * k };
      pointArea.current = now;
      return true;
    };
    const targetNow = (): Element | null => {
      const viewMoved = pointerNow();
      const p = point.current;
      const pageChanged = watch.changed(p); // every frame: it also notes what it saw
      if (p) {
        if (!pointerMoved && !viewMoved && !pageChanged) {
          // The outline is placed every frame below; only the pick is skipped.
          const last = engine.currentPick();
          if (!last || last.isConnected) return last; // nothing under the pointer stays nothing
        }
        pointerMoved = false;
        return engine.pick(p.x, p.y);
      }
      const el = tapped ? engine.currentPick() : null;
      return el?.isConnected ? el : null;
    };

    let handle = 0;
    let lastEl: Element | null = null;
    let lastInspect = 0;
    let busy = false;
    let alive = true;
    const loop = () => {
      const el = targetNow();
      // Annotating, a click picks nothing while the note box is open, and ⌘/Ctrl
      // hands the pick (and its outline) to Agentation's multi-select.
      const picking =
        !(annotating && agentation.multiSelectHeld()) &&
        (inspecting || state.scopePicking || (annotating && !agentation.noteBoxOpen()));
      const show =
        el && picking && el !== document.body && el !== document.documentElement ? el : null;
      const p = point.current;
      setChip(
        show && p && annotating && !inspecting
          ? { label: elementLabel(show), x: p.x, y: p.y }
          : null,
      );
      currentRef.current = show;
      setHoverRect(show ? rectOf(show) : null);
      placeBox(boxRef.current, show);
      setScopeRects(scoping ? engine.scopeElements().map(rectOf) : []);
      if (inspecting) {
        const now = realTime.now();
        if (!el) setInfo(null);
        else if (!busy && (el !== lastEl || now - lastInspect > INSPECT_REFRESH_MS)) {
          busy = true;
          lastEl = el;
          lastInspect = now;
          const r = el.getBoundingClientRect();
          engine
            .inspect(el, point.current ?? { x: r.left + r.width / 2, y: r.top + r.height / 2 })
            .then((i) => alive && setInfo(i))
            .catch(() => undefined)
            .finally(() => (busy = false));
        }
      }
      handle = realTime.requestAnimationFrame(loop);
    };
    handle = realTime.requestAnimationFrame(loop);
    // JS-driven motion (rAF loops, Motion springs) moves during the page's rAF
    // callbacks, which can run after ours: re-place the box once they have.
    const stopAfterFrame = engine.clock.onAfterFrame(() =>
      placeBox(boxRef.current, currentRef.current),
    );
    return () => {
      alive = false;
      watch.stop();
      realTime.cancelAnimationFrame(handle);
      stopAfterFrame();
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointercancel", onCancel, true);
      window.removeEventListener("mousedown", onPress, true);
      window.removeEventListener("mouseup", onPress, true);
      window.removeEventListener("click", onClick, true);
      document.documentElement.removeEventListener("pointerleave", onLeave);
    };
  }, [active, inspecting, annotating, scoping, state.scopePicking, engine, agentation]);

  if (!active) return null;

  // Pinch zoom (viewport.ts): the card and the chip are
  // placed inside what is on screen and scaled by k = 1/zoom, so they keep their size
  // on screen; the outline stays on the element and only its line is scaled. This
  // runs every frame while something is outlined (the loop above sets state).
  const area = visibleArea();
  const k = 1 / area.scale;
  // Boxes and the pointer are in client coordinates; the overlays are fixed, placed
  // from the layout viewport's corner. Where the two differ (Safari, viewport.ts),
  // the whole layer is moved by the difference.
  const origin = layoutOrigin();
  const shift = origin.x || origin.y ? `translate(${-origin.x}px, ${-origin.y}px)` : undefined;

  // Card below the element if there's room, else above; kept inside what is on screen.
  // Its width is in its own px; everything else here is in layout px.
  let card = null;
  if (inspecting && info && hoverRect) {
    const right = area.left + area.width;
    const bottom = area.top + area.height;
    const w = Math.min(CARD_W, area.width / k - 16);
    const x = Math.min(Math.max(area.left + 8 * k, hoverRect.x), right - (w + 8) * k);
    const below = hoverRect.y + hoverRect.height + 8 * k;
    const estH = (34 + info.lines.length * 17) * k;
    const y =
      below + estH < bottom - 8 * k
        ? below
        : Math.max(area.top + 8 * k, hoverRect.y - estH - 8 * k);
    card = (
      <div
        className="inspect-card"
        style={{ transform: `translate(${x}px, ${y}px) scale(${k})`, width: w }}
      >
        <div className="inspect-title">
          <span>{info.label}</span>
          <span className="inspect-size">
            {Math.round(info.rect.width)}×{Math.round(info.rect.height)}
          </span>
        </div>
        {info.lines.map((l, i) => (
          <div key={i} className={l.startsWith("  ") ? "inspect-line sub" : "inspect-line"}>
            {l.trim()}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      className="overlays"
      aria-hidden="true"
      style={{ "--k": k, transform: shift } as CSSProperties}
    >
      {scopeRects.map((r, i) => (
        <div key={i} className="scope-box" style={boxStyle(r)} />
      ))}
      {hoverRect && (
        <div
          // Placed as it mounts, so it never shows a frame at the top-left corner.
          ref={(node) => {
            boxRef.current = node;
            placeBox(node, currentRef.current);
          }}
          className={inspecting || annotating ? "inspect-box" : "scope-box picking"}
        />
      )}
      {chip && (
        <div className="pick-chip" style={chipStyle(chip, area, k)}>
          {chip.label}
        </div>
      )}
      {card}
    </div>
  );
}
