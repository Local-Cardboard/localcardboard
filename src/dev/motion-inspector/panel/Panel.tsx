import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent as ReactFocusEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import type { AgentationControls } from "../agentation";
import { SPEEDS, type Engine, type ReplayState } from "../engine";
import { realTime } from "../realtime";
import { isBarShortcut } from "../shortcuts";
import { DETAIL_LEVELS, type AmbientFilter, type DetailLevel } from "../types";
import { Overlays } from "./Overlays";
import {
  barPlacement,
  chromeLiftSample,
  isTypingInPage,
  layoutOrigin,
  layoutSize,
  setOriginProbe,
  settledLift,
  visibleArea,
} from "./viewport";

export interface PanelProps {
  engine: Engine;
  copy(): void;
  /** Open or close Agentation's annotation mode. */
  toggleAnnotate(): void;
  /** Agentation's annotation mode is on (it needs the page's clicks). */
  isAnnotating(): boolean;
  /** Agentation's extras (its own toolbar is hidden; this bar is the only one). */
  agentation: AgentationControls;
}

// One combined bar (ours + Agentation's controls), always centered: bottom by
// default, or top if dragged there.
type Slot = "top-center" | "bottom-center";
const SLOT_KEY = "motion-inspector:panel-slot";
const DEFAULT_SLOT: Slot = "bottom-center";
const MARGIN = 16;
const DRAG_THRESHOLD = 4;
const COPIED_MS = 1800;
const MORPH_MS = 280; // matches .clip[data-animate] in styles.ts
const LABEL_LINGER_MS = 600;

const FLASH_MS = 1600;
const FILTER_LABEL: Record<AmbientFilter, string> = {
  involved: "",
  active: "active",
  all: "all animations",
};

const DETAIL_LABEL: Record<DetailLevel, string> = {
  brief: "Brief",
  moderate: "Moderate",
  detailed: "Detailed",
  granular: "Granular",
};

type TipId =
  | "record"
  | "freeze"
  | "speed"
  | "inspect"
  | "stop"
  | "back"
  | "play"
  | "annotate"
  | "detail"
  | "copy"
  | "more";

function loadSlot(): Slot {
  try {
    const v = localStorage.getItem(SLOT_KEY);
    if (v) return v.startsWith("top") ? "top-center" : "bottom-center"; // older corner slots map to center
  } catch {
    // ignore
  }
  return DEFAULT_SLOT;
}

/** Top slot if the bar's center is in the upper half of what is on screen. */
function nearestSlot(cy: number): Slot {
  const area = visibleArea();
  return cy < area.top + area.height / 2 ? "top-center" : "bottom-center";
}

/**
 * Pinch zoom: where to move the bar from its CSS anchor so it sits in the visible
 * area, scaled back to its normal size on screen (viewport.ts). Its tooltips and
 * menus are its children, so they come with it. `probe` is the fixed probe at the
 * layout's bottom: on iOS Safari the fixed layout runs further down than the
 * document does. Measuring changes nothing; `apply` writes it to the bar. `key` is
 * the placement as text, to tell when it changed.
 */
function measurePlacement(
  el: HTMLElement,
  slot: Slot,
  probe: HTMLElement | null,
): { key: string; scale: number; apply(): void } {
  const top = slot === "top-center";
  // Fixed elements are placed from the layout viewport's corner, which client
  // coordinates don't always start at (viewport.ts): measure from the corner.
  const origin = layoutOrigin();
  const seen = visibleArea();
  const area = { ...seen, left: seen.left - origin.x, top: seen.top - origin.y };
  const layout = layoutSize();
  if (probe) layout.height = probe.getBoundingClientRect().top - origin.y;
  // The CSS anchor: 16px plus the phone's safe area.
  const style = getComputedStyle(el);
  const inset = parseFloat(top ? style.top : style.bottom);
  const p = barPlacement(
    layout,
    area,
    top ? "top" : "bottom",
    MARGIN,
    Number.isFinite(inset) ? inset : MARGIN,
  );
  return {
    key: `${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.scale.toFixed(3)}`,
    scale: p.scale,
    apply() {
      el.style.setProperty("--vx", `${p.x}px`);
      el.style.setProperty("--vy", `${p.y}px`);
      el.style.setProperty("--vs", `${p.scale}`);
      // Zoomed, the visible area stops above Safari's toolbar by itself.
      el.style.setProperty("--lift-on", p.scale !== 1 ? "0" : "1");
    },
  };
}

/** Touch: the view must be unchanged for this many frames in a row before the bar returns. */
const STILL_FRAMES = 6;
/** Touch: with every finger up, the bar returns after this long whatever the view reports. */
const RETURN_CAP_MS = 1200;
/** Matches .panel[data-returning] in styles.ts. */
const RETURN_FADE_MS = 240;

/** The bar's own px are this many layout px: 1, or 1/zoom while pinch-zoomed. */
const barScale = () => 1 / visibleArea().scale;

// The bar is anchored with CSS (left: 50%, and bottom or top: BAR_INSET), not
// positioned from window.innerHeight: iOS Safari's toolbar grows and shrinks while
// scrolling, and a bottom-anchored fixed element follows it without waiting for JS.
// Agentation's settings panel is pinned with the same expressions (see agentation.ts).
const POPOVER_GAP = 8;
const BAR_INSET_BOTTOM = `(${MARGIN}px + env(safe-area-inset-bottom, 0px))`;
const BAR_INSET_TOP = `(${MARGIN}px + env(safe-area-inset-top, 0px))`;

function setOffset(el: HTMLElement, dx: number, dy: number) {
  el.style.setProperty("--dx", `${dx}px`);
  el.style.setProperty("--dy", `${dy}px`);
}

export function Panel({ engine, copy, toggleAnnotate, isAnnotating, agentation }: PanelProps) {
  const state = useSyncExternalStore(engine.subscribe, engine.getState);
  const panelRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const probeRef = useRef<HTMLDivElement>(null);
  /** Samples the Safari toolbar lift now (set by the lift effect, used when the bar returns). */
  const sampleLift = useRef<(() => void) | null>(null);
  const [typing, setTyping] = useState(false);
  const [viewportDebug, setViewportDebug] = useState<string | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [contentSize, setContentSize] = useState<{ w: number; h: number } | null>(null);
  const contentWidth = contentSize?.w ?? null;
  const [animateWidth, setAnimateWidth] = useState(false);
  const clipRef = useRef<HTMLDivElement>(null);
  const clipSize = useRef<{ w: number; h: number } | null>(null);
  const morphTimer = useRef<number | null>(null);
  const [slot, setSlot] = useState<Slot>(loadSlot);
  const [dragging, setDragging] = useState(false);
  const [menu, setMenu] = useState<"speed" | "more" | null>(null);
  const menuOpen = menu !== null;
  const setMenuOpen = (open: boolean) => setMenu((m) => (open ? (m ?? "speed") : null));
  const [annotationCount, setAnnotationCount] = useState(0);
  const [markersHidden, setMarkersHidden] = useState<boolean | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tip, setTip] = useState<{ id: TipId; el: HTMLElement } | null>(null);
  const [tipX, setTipX] = useState<number | null>(null);
  /** The bar is zoomed into view (pinch zoom): Agentation's settings are pinned by agentation.ts then. */
  const [zoomed, setZoomed] = useState(false);
  const [copied, setCopied] = useState<{ tokens: number | null; ok: boolean } | null>(null);
  const [annotating, setAnnotating] = useState(false);
  const [flash, setFlash] = useState<{ text: string; key: string } | null>(null);

  useEffect(() => {
    if (!state.flash) return;
    setFlash({ text: state.flash.text, key: state.flash.key });
    const id = realTime.setTimeout(() => setFlash(null), FLASH_MS);
    return () => realTime.clearTimeout(id);
  }, [state.flash]);

  // ---- size: the bar's width follows its content, animated between modes ----
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const content = contentRef.current;
    if (!panel || !content) return;
    const measure = () => {
      setSize({ w: panel.offsetWidth, h: panel.offsetHeight });
      setContentSize({ w: content.offsetWidth, h: content.offsetHeight });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(panel);
    ro.observe(content);
    // Only animate width changes after the first layout.
    const id = realTime.requestAnimationFrame(() => setAnimateWidth(true));
    return () => {
      ro.disconnect();
      realTime.cancelAnimationFrame(id);
    };
  }, [state.mode]);

  // ---- iOS Safari: lift the bar above the floating toolbar, and keep it still (see viewport.ts) ----
  useEffect(() => {
    const vv = window.visualViewport;
    const debug = new URLSearchParams(location.search).get("mi-debug") === "viewport";
    let lift = 0;
    let applied = -1;
    // The layout's width, not innerWidth: WebKit shrinks innerWidth while pinch-zoomed.
    let width = layoutSize().width;
    let timer: number | null = null;
    const apply = () => {
      if (lift === applied) return;
      applied = lift;
      panelRef.current?.style.setProperty("--lift", `${lift}px`);
      document
        .querySelector<HTMLElement>("agentation-toolbar")
        ?.style.setProperty("--mi-lift", `${lift}px`);
    };
    const measure = () => {
      timer = null;
      const probe = probeRef.current;
      if (!probe) return;
      if (layoutSize().width !== width) {
        width = layoutSize().width; // rotated: the toolbar's height changed too
        lift = 0;
      }
      const fixedBottom = probe.getBoundingClientRect().top;
      const sample = chromeLiftSample(fixedBottom, vv, isTypingInPage());
      lift = settledLift(lift, sample);
      apply();
      if (debug) {
        setViewportDebug(
          `inner ${window.innerHeight} · vv ${vv ? `${Math.round(vv.height)} @${Math.round(vv.offsetTop)} ×${vv.scale.toFixed(2)}` : "none"} · fixed ${Math.round(fixedBottom)} · sample ${sample ?? "–"} · lift ${lift} · scrollY ${Math.round(window.scrollY)}`,
        );
      }
    };
    // Sample once things have been quiet for a moment (Safari's numbers swing mid-scroll).
    const settle = () => {
      if (timer !== null) realTime.clearTimeout(timer);
      timer = realTime.setTimeout(measure, debug ? 0 : 150);
    };
    measure();
    sampleLift.current = measure;
    const late = realTime.setTimeout(measure, 600); // after the first layout settles
    vv?.addEventListener("resize", settle);
    vv?.addEventListener("scroll", settle);
    window.addEventListener("touchend", settle, { passive: true, capture: true }); // Safari re-lays out without an event
    window.addEventListener("resize", settle);
    window.addEventListener("scroll", settle, { passive: true, capture: true });
    return () => {
      if (timer !== null) realTime.clearTimeout(timer);
      realTime.clearTimeout(late);
      vv?.removeEventListener("resize", settle);
      vv?.removeEventListener("scroll", settle);
      window.removeEventListener("touchend", settle, true);
      window.removeEventListener("resize", settle);
      window.removeEventListener("scroll", settle, true);
    };
  }, []);

  // ---- pinch zoom: keep the bar in view at its normal size ----
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    // With a mouse or trackpad the browser reports every frame of a pinch, and the
    // bar follows it. On touch (Safari on the phone) the browser scales the page, bar
    // included, by itself and reports late, so a bar that follows is a frame or two
    // behind: it grew and slid with the page under the fingers. It can't be made to
    // track, so there it is away while the view moves. From the frame-by-frame review
    // of Ronny's iPhone recording (Nov 10, 2026; emil:review-animations):
    // - it goes the moment a pinch is known (two fingers down, or a finger moving
    //   while zoomed), at once: a fade only shows the wrong size for longer;
    // - while it is away its placement is not touched, so nothing moves mid-exit;
    // - it returns only with every finger up and the view unchanged for
    //   STILL_FRAMES frames, never while Safari is bouncing back from below 1x;
    // - it returns in place (no slide), fading and growing in over 240ms on one
    //   gentle curve; the Safari toolbar lift is sampled first, so it doesn't
    //   arrive after the bar and move it;
    // - once back, a change of place with no touch and the same zoom (Safari still
    //   resizing its toolbar) eases to the new place instead of blinking the bar
    //   out: that blink read as jumping up and down (Ronny, Nov 10, 2026).
    const probe = () => probeRef.current;
    const coarse = window.matchMedia("(pointer: coarse)");
    const first = measurePlacement(el, slot, probe());
    first.apply();
    setZoomed(first.scale !== 1);
    let placed = first.key;
    let placedScale = first.scale;
    let away = false;
    let fingers = 0;
    let frame: number | null = null;
    let restore: number | null = null;

    const watch = () => {
      if (frame !== null) return;
      let last = "";
      let same = 0;
      let armed = false; // placed, waiting one frame so it is drawn before it shows
      let allUpAt: number | null = null;
      const tick = () => {
        const vv = window.visualViewport;
        const m = measurePlacement(el, slot, probe());
        const key = `${m.key} ${vv ? `${vv.width.toFixed(1)} ${vv.height.toFixed(1)}` : ""}`;
        same = key === last ? same + 1 : 0;
        last = key;
        if (fingers > 0) allUpAt = null;
        else allUpAt ??= realTime.now();
        const bouncing = !!vv && vv.scale < 0.99;
        const overdue = allUpAt !== null && realTime.now() - allUpAt > RETURN_CAP_MS;
        const still = fingers === 0 && ((same >= STILL_FRAMES && !bouncing) || overdue);
        if (still && armed) {
          frame = null;
          away = false;
          // After the cap the view may still be moving: come back where it is now.
          if (m.key !== placed) {
            m.apply();
            placed = m.key;
            placedScale = m.scale;
            setZoomed(m.scale !== 1);
          }
          el.setAttribute("data-returning", "");
          el.removeAttribute("data-moving");
          // Easing of later changes of place is back once the bar is in.
          restore = realTime.setTimeout(() => {
            restore = null;
            el.removeAttribute("data-returning");
            el.style.removeProperty("--lift-ms");
            place();
          }, RETURN_FADE_MS + 40);
          return;
        }
        armed = still;
        if (still) {
          el.style.setProperty("--lift-ms", "0ms"); // in place, not sliding there
          sampleLift.current?.();
          m.apply();
          placed = m.key;
          placedScale = m.scale;
          setZoomed(m.scale !== 1);
        }
        frame = realTime.requestAnimationFrame(tick);
      };
      frame = realTime.requestAnimationFrame(tick);
    };
    const hide = () => {
      if (restore !== null) realTime.clearTimeout(restore);
      restore = null;
      away = true;
      el.removeAttribute("data-returning");
      el.setAttribute("data-moving", "");
      watch();
    };
    const place = () => {
      if (away) return; // frozen until it returns
      const m = measurePlacement(el, slot, probe());
      if (m.key === placed) return;
      // Touch, and the zoom changed with no touch seen: the fallback for a pinch.
      if (coarse.matches && Math.abs(m.scale / placedScale - 1) > 0.02) return hide();
      // Otherwise move there: every frame with a mouse, eased on touch (--lift-ms).
      m.apply();
      placed = m.key;
      placedScale = m.scale;
      setZoomed(m.scale !== 1);
    };
    const touch = { passive: true, capture: true } as const;
    const zoomed = () => Math.abs((window.visualViewport?.scale ?? 1) - 1) > 0.01;
    const onBar = (e: Event) => e.composedPath().includes(el);
    const onTouchStart = (e: TouchEvent) => {
      fingers = e.touches.length;
      // A touch's end goes to the element it started on. If that element leaves the
      // page first, the end never reaches the window, so listen on the element too.
      for (const t of Array.from(e.changedTouches)) {
        if (touched.has(t.target)) continue;
        touched.add(t.target);
        t.target.addEventListener("touchend", onTouchEnd as EventListener, touch);
        t.target.addEventListener("touchcancel", onTouchEnd as EventListener, touch);
      }
      if (fingers >= 2 && !onBar(e)) hide();
    };
    const onTouchMove = (e: TouchEvent) => {
      fingers = e.touches.length;
      if (zoomed() && !onBar(e)) hide(); // a pan while zoomed
    };
    const touched = new Set<EventTarget>();
    const letGoOfTouched = () => {
      for (const t of touched) {
        t.removeEventListener("touchend", onTouchEnd as EventListener, true);
        t.removeEventListener("touchcancel", onTouchEnd as EventListener, true);
      }
      touched.clear();
    };
    const onTouchEnd = (e: TouchEvent) => {
      fingers = e.touches.length;
      if (fingers === 0) letGoOfTouched();
    };
    // Desktop Safari sends it for a trackpad pinch too, where the bar follows instead.
    const onGesture = () => {
      if (coarse.matches) hide();
    };
    const vv = window.visualViewport;
    vv?.addEventListener("resize", place);
    vv?.addEventListener("scroll", place);
    window.addEventListener("resize", place);
    window.addEventListener("touchstart", onTouchStart, touch);
    window.addEventListener("touchmove", onTouchMove, touch);
    window.addEventListener("touchend", onTouchEnd, touch);
    window.addEventListener("touchcancel", onTouchEnd, touch);
    window.addEventListener("gesturestart", onGesture, true); // Safari's own pinch event
    return () => {
      if (frame !== null) realTime.cancelAnimationFrame(frame);
      if (restore !== null) realTime.clearTimeout(restore);
      el.removeAttribute("data-moving");
      el.removeAttribute("data-returning");
      el.style.removeProperty("--lift-ms");
      vv?.removeEventListener("resize", place);
      vv?.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
      window.removeEventListener("touchstart", onTouchStart, true);
      window.removeEventListener("touchmove", onTouchMove, true);
      window.removeEventListener("touchend", onTouchEnd, true);
      window.removeEventListener("touchcancel", onTouchEnd, true);
      window.removeEventListener("gesturestart", onGesture, true);
      letGoOfTouched();
    };
  }, [slot]);

  // ---- a shortcut changes the bar at once ----
  // Keyboard-initiated actions get no animation (emil:review-animations, standard 2):
  // for a moment after a key the bar's morph and its content's fade are off. Long
  // enough for Annotate's state, which is read from Agentation on a 150ms tick.
  useEffect(() => {
    let timer: number | null = null;
    const onKey = (e: KeyboardEvent) => {
      const el = panelRef.current;
      if (!el || !isBarShortcut(e)) return;
      el.setAttribute("data-instant", "");
      if (timer !== null) realTime.clearTimeout(timer);
      timer = realTime.setTimeout(() => el.removeAttribute("data-instant"), 400);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (timer !== null) realTime.clearTimeout(timer);
    };
  }, []);

  // ---- touch: step aside while the keyboard is up ----
  // Safari's URL pill and the keyboard bar take the space the bar would use, and
  // nothing on the bar is needed mid-sentence. Pointer-gated: desktops keep it.
  useEffect(() => {
    const coarse = window.matchMedia("(pointer: coarse)");
    const update = () => setTyping(coarse.matches && isTypingInPage());
    const onFocusOut = () => realTime.setTimeout(update, 0); // activeElement settles after focusout
    document.addEventListener("focusin", update, true);
    document.addEventListener("focusout", onFocusOut, true);
    return () => {
      document.removeEventListener("focusin", update, true);
      document.removeEventListener("focusout", onFocusOut, true);
    };
  }, []);

  // ---- the morph between modes: resize once, reveal with clip-path ----
  // Animating width/height would lay the bar out every frame. Instead the bar takes
  // the larger of its old and new sizes at once, a clip-path inset animates from the
  // old shape to the new one (paint only), and the bar settles to the new size when
  // it ends. Content sits at the anchored edge, so the bar grows away from the
  // screen edge it's pinned to.
  useLayoutEffect(() => {
    const el = clipRef.current;
    const next = contentSize;
    if (!el || !next) return;
    const prev = clipSize.current;
    // Same size again (the observer re-measuring): leave a morph in progress alone.
    if (prev && prev.w === next.w && prev.h === next.h) return;
    clipSize.current = next;
    if (morphTimer.current !== null) realTime.clearTimeout(morphTimer.current);
    morphTimer.current = null;
    const settle = () => {
      morphTimer.current = null;
      el.style.width = `${next.w}px`;
      el.style.height = `${next.h}px`;
      el.style.clipPath = "";
    };
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!prev || !animateWidth || reduce) return settle();
    const W = Math.max(prev.w, next.w);
    const H = Math.max(prev.h, next.h);
    const r = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
    const fromBottom = slot === "bottom-center";
    const inset = ({ w, h }: { w: number; h: number }) => {
      const x = (W - w) / 2;
      const y = H - h;
      return fromBottom
        ? `inset(${y}px ${x}px 0px ${x}px round ${r}px)`
        : `inset(0px ${x}px ${y}px ${x}px round ${r}px)`;
    };
    el.removeAttribute("data-animate");
    el.style.width = `${W}px`;
    el.style.height = `${H}px`;
    el.style.clipPath = inset(prev);
    void el.offsetWidth; // start from the old shape
    el.setAttribute("data-animate", "");
    el.style.clipPath = inset(next);
    morphTimer.current = realTime.setTimeout(settle, MORPH_MS + 20);
  }, [contentSize, animateWidth, slot]);
  useEffect(
    () => () => {
      if (morphTimer.current !== null) realTime.clearTimeout(morphTimer.current);
    },
    [],
  );

  // ---- the tooltip sits over its button, and stays over it when the bar changes width ----
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!tip || !panel || !tip.el.isConnected) return setTipX(null);
    const b = tip.el.getBoundingClientRect();
    const p = panel.getBoundingClientRect();
    setTipX((b.left + b.width / 2 - p.left) / barScale());
  }, [tip, size, contentSize]);

  // ---- copy feedback: the copy icon turns into a check, the tooltip shows the tokens ----
  const lastCopy = useRef(state.copyCount);
  useEffect(() => {
    if (state.copyCount === lastCopy.current) return;
    lastCopy.current = state.copyCount;
    setCopied({ tokens: state.lastCopyTokens, ok: state.lastCopyOk });
    const id = realTime.setTimeout(() => setCopied(null), COPIED_MS);
    return () => realTime.clearTimeout(id);
  }, [state.copyCount, state.lastCopyOk, state.lastCopyTokens]);

  // ---- Agentation's annotation mode (it needs the page's clicks, so no shield) ----
  const wantsShield = engine.blocksPage;
  useEffect(() => {
    const check = () => {
      setAnnotating(isAnnotating() && !agentation.annotateBorrowed());
      setAnnotationCount(agentation.count());
      setMarkersHidden(agentation.markersHidden());
      setSettingsOpen(agentation.settingsOpen());
    };
    check();
    const id = realTime.setInterval(check, 150);
    return () => realTime.clearInterval(id);
  }, [isAnnotating, agentation, wantsShield, state.mode]);

  // ---- Agentation's settings panel opens against our bar: right edges aligned, just above (or below) it ----
  useEffect(() => {
    const host = document.querySelector<HTMLElement>("agentation-toolbar");
    // Pinch-zoomed, agentation.ts pins the popover to where the bar really is.
    if (!host || contentWidth === null || zoomed) return;
    const top = slot.startsWith("top");
    const barHeight = size?.h ?? 36; // 48 on touch screens
    const vars: Record<string, string> = {
      "--mi-anchor-right": `calc(50% - ${contentWidth / 2}px)`,
      "--mi-anchor-top": top ? `calc(${BAR_INSET_TOP} + ${barHeight + POPOVER_GAP}px)` : "auto",
      "--mi-anchor-bottom": top
        ? "auto"
        : `calc(${BAR_INSET_BOTTOM} + ${barHeight + POPOVER_GAP}px + var(--mi-lift, 0px))`,
      "--mi-anchor-origin": top ? "top right" : "bottom right",
      "--mi-anchor-offset-y": top ? "-4px" : "4px",
    };
    for (const [k, v] of Object.entries(vars)) host.style.setProperty(k, v);
  }, [contentWidth, size, slot, settingsOpen, zoomed]);

  // Escape closes Agentation's settings, and Agentation then focuses its own (hidden)
  // settings button, which drops focus to the page. Put it back on ⋯.
  useEffect(() => {
    if (!settingsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") realTime.setTimeout(() => moreRef.current?.focus(), 30);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [settingsOpen]);

  // ---- speed menu: close on outside pointer or Escape ----
  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (e: PointerEvent) => {
      if (!e.composedPath().includes(panelRef.current as EventTarget)) setMenuOpen(false);
    };
    // From the keyboard: ↓ and ↑ move through the menu, and Escape hands focus back
    // to the button that opened it (the focused row unmounts with the menu).
    const onKey = (e: KeyboardEvent) => {
      const panel = panelRef.current;
      const root = panel?.getRootNode() as ShadowRoot | undefined;
      const focused = root?.activeElement ?? null;
      if (!panel || !focused || !panel.contains(focused)) {
        if (e.key === "Escape") setMenuOpen(false);
        return;
      }
      if (e.key === "Escape") {
        panel.querySelector<HTMLElement>('.content [aria-expanded="true"]')?.focus();
        setMenuOpen(false);
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const rows = [...panel.querySelectorAll<HTMLElement>(".menu button")].filter(
          (b) => b.offsetParent && !b.classList.contains("disabled"),
        );
        if (!rows.length) return;
        const at = rows.indexOf(focused as HTMLElement);
        const step = e.key === "ArrowDown" ? 1 : -1;
        const next =
          at < 0 ? (step > 0 ? 0 : rows.length - 1) : (at + step + rows.length) % rows.length;
        rows[next]!.focus();
        e.preventDefault(); // the page doesn't scroll
        e.stopPropagation(); // nor does the outline step out or in
      }
    };
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [menuOpen]);
  // The hovered button unmounts when the bar changes mode, so pointerleave never comes.
  useEffect(() => {
    setMenuOpen(false);
    setTip(null);
  }, [state.mode]);
  // Detail, copy and ⋯ show when there is something to copy: Annotate on, an
  // annotation on this page, or a take on the timeline. Their shortcuts always work.
  // Agentation's settings hang off ⋯, so the bar keeps them while those are open.
  const expanded = state.mode === "replay" || annotating || annotationCount > 0 || settingsOpen;
  // ⋯ leaves the bar when the last annotation goes or Annotate is turned off (⇧A).
  // Their buttons unmount under the pointer, so no pointerleave comes for a tooltip.
  useEffect(() => {
    if (expanded) return;
    setMenu((m) => (m === "more" ? null : m));
    setTip((t) => (t && (t.id === "detail" || t.id === "copy" || t.id === "more") ? null : t));
  }, [expanded]);

  // ---- drag anywhere on the bar (except the track) to move it; snap to the nearest slot ----
  // Imperative: --dx/--dy offset the bar from its CSS anchor while dragging, and a
  // FLIP settles it into the new anchor.
  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || !size) return;
      if ((e.target as Element).closest(".track, .menu")) return;
      const el = panelRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const grab = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const start = { x: e.clientX, y: e.clientY };
      let moved = false;
      let base = { x: 0, y: 0 }; // the bar's anchored position (offset 0)
      let last = { x: rect.left, y: rect.top };

      const onMove = (ev: PointerEvent) => {
        if (!moved) {
          // The threshold is in px on screen; the pointer's are layout px.
          if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < DRAG_THRESHOLD * barScale())
            return;
          moved = true;
          el.removeAttribute("data-settling");
          setOffset(el, 0, 0);
          const b = el.getBoundingClientRect();
          base = { x: b.left, y: b.top };
          setDragging(true);
          setMenuOpen(false);
          setTip(null);
        }
        // Kept inside what is on screen. The offsets are in the bar's own px.
        const area = visibleArea();
        const x = Math.min(
          Math.max(ev.clientX - grab.x, area.left),
          area.left + area.width - rect.width,
        );
        const y = Math.min(
          Math.max(ev.clientY - grab.y, area.top),
          area.top + area.height - rect.height,
        );
        last = { x, y };
        const k = barScale();
        setOffset(el, (x - base.x) / k, (y - base.y) / k);
      };
      // Snap from the last move position: pointerup/pointercancel coordinates can be 0.
      const onUp = () => {
        window.removeEventListener("pointermove", onMove, true);
        window.removeEventListener("pointerup", onUp, true);
        window.removeEventListener("pointercancel", onUp, true);
        if (!moved) return;
        // The button under the pointer would get a click; this was a drag.
        const swallow = (ev: Event) => {
          ev.stopPropagation();
          ev.preventDefault();
        };
        el.addEventListener("click", swallow, { capture: true, once: true });
        realTime.setTimeout(() => el.removeEventListener("click", swallow, true), 0);
        const next = nearestSlot(last.y + rect.height / 2);
        // FLIP: move the anchor, offset back to where the bar is, then animate the offset to 0.
        el.dataset.slot = next;
        measurePlacement(el, next, probeRef.current).apply();
        setOffset(el, 0, 0);
        const b = el.getBoundingClientRect();
        const k = barScale();
        setOffset(el, (last.x - b.left) / k, (last.y - b.top) / k);
        void el.offsetWidth;
        el.setAttribute("data-settling", "");
        setOffset(el, 0, 0);
        setDragging(false);
        setSlot(next);
        try {
          localStorage.setItem(SLOT_KEY, next);
        } catch {
          // ignore
        }
      };
      window.addEventListener("pointermove", onMove, true);
      window.addEventListener("pointerup", onUp, true);
      window.addEventListener("pointercancel", onUp, true);
    },
    [size],
  );

  // ---- tooltips: instant, centered above (or below) the hovered button ----
  const tipHandlers = (id: TipId) => ({
    // Over and out, not enter and leave: React works those out from the element the
    // pointer came from, and across the bar's shadow root that is a page element, so
    // a pointer landing on a button straight from the page never "entered" it.
    onPointerOver: (e: ReactPointerEvent<HTMLElement>) => {
      // Mouse only: on touch, enter/leave wrap every tap (a flash), and shortcuts don't apply.
      if (dragging || e.pointerType !== "mouse") return;
      const el = e.currentTarget;
      setTip((t) => (t?.id === id && t.el === el ? t : { id, el }));
    },
    onPointerOut: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return; // still on the button
      setTip((t) => (t?.id === id ? null : t));
    },
    // From the keyboard too: the name and the shortcut aren't for the mouse alone.
    onFocus: (e: ReactFocusEvent<HTMLElement>) => {
      const el = e.currentTarget;
      if (el.matches(":focus-visible")) setTip({ id, el });
    },
    onBlur: () => setTip((t) => (t?.id === id ? null : t)),
  });

  const below = slot.startsWith("top");
  const mode = state.mode;
  const rs = state.replay;

  const tipText = (id: TipId): [string, string] => {
    switch (id) {
      case "record":
        return [
          state.scopeCount
            ? `Record ${state.scopeCount} scoped element${state.scopeCount === 1 ? "" : "s"}`
            : "Record",
          "⇧R",
        ];
      case "stop":
        return state.video ? ["Stop video take", "⇧V"] : ["Stop recording", "⇧R"];
      case "freeze":
        return [state.frozen ? "Unfreeze" : "Freeze", "⌥P"];
      case "speed":
        return [`Speed ${state.speed}×`, "⇧S"];
      case "inspect":
        return [state.inspect ? "Stop inspecting" : "Inspect", "⇧I"];
      case "back":
        return ["Discard take", ""];
      case "play":
        return [rs?.playing ? "Pause" : "Play", "⌥P"];
      case "annotate":
        return [annotating ? "Stop annotating" : "Annotate", "⇧A"];
      case "detail":
        return [
          `${DETAIL_LABEL[state.detail]}${FILTER_LABEL[state.filter] ? ` · ${FILTER_LABEL[state.filter]}` : ""}`,
          "⇧D",
        ];
      case "more":
        return ["More", ""];
      case "copy":
        if (copied)
          return [
            copied.ok
              ? `Copied${copied.tokens !== null ? ` · ~${copied.tokens} tokens` : ""}`
              : "Copy failed (see console)",
            "⇧C",
          ];
        return ["Copy", "⇧C"];
    }
  };

  // Copy feedback when the copy button isn't visible or hovered (⇧C from the keyboard),
  // and short messages from the engine (⇧F, scope changes).
  const floatingCopied = copied && !(tip?.id === "copy") && mode !== "recording";
  const shown: { text: [string, string]; x: number | null } | null =
    tip && tipX !== null && !menuOpen && !settingsOpen
      ? { text: tipText(tip.id), x: tipX }
      : flash
        ? { text: [flash.text, flash.key], x: null }
        : floatingCopied
          ? { text: tipText("copy"), x: null }
          : null;

  // Annotate (Agentation), then detail, copy and "more" when the bar is expanded:
  // the same on idle and the timeline.
  const annotationGroup = (
    <>
      <button
        type="button"
        className="btn rel"
        aria-label="Annotate"
        aria-pressed={annotating}
        onClick={() => {
          toggleAnnotate();
          realTime.setTimeout(() => setAnnotating(isAnnotating()), 50);
        }}
        {...tipHandlers("annotate")}
      >
        <CommentIcon />
        {annotationCount > 0 && <span className="badge">{annotationCount}</span>}
      </button>
      {expanded && (
        <>
          <button
            type="button"
            className="btn btn-detail"
            aria-label={`Detail level: ${DETAIL_LABEL[state.detail]}`}
            onClick={() => engine.cycleDetail()}
            {...tipHandlers("detail")}
          >
            <DetailIcon level={state.detail} />
          </button>
          <button
            type="button"
            className="btn"
            aria-label="Copy animation state"
            onClick={copy}
            {...tipHandlers("copy")}
          >
            {copied?.ok ? <CopiedIcon key="ok" /> : <CopyIcon key="copy" />}
          </button>
          <button
            type="button"
            ref={moreRef}
            className="btn"
            aria-label={settingsOpen ? "Close Agentation settings" : "More"}
            aria-haspopup={settingsOpen ? undefined : "menu"}
            aria-expanded={menu === "more" || settingsOpen}
            data-settings-toggle=""
            onClick={() => {
              // While Agentation's settings hang off this button, it closes them.
              if (settingsOpen) {
                agentation.closeSettings();
                setSettingsOpen(false);
              } else setMenu((m) => (m === "more" ? null : "more"));
            }}
            {...tipHandlers("more")}
          >
            <MoreIcon />
          </button>
        </>
      )}
    </>
  );

  // Inspect works live, frozen and on the timeline (to read an element's name before annotating).
  const inspectButton = (
    <button
      type="button"
      className="btn"
      aria-pressed={state.inspect}
      aria-label="Inspect"
      onClick={() => engine.toggleInspect()}
      {...tipHandlers("inspect")}
    >
      <InspectIcon />
    </button>
  );

  let content: ReactNode;
  if (mode === "recording") {
    content = (
      <button
        type="button"
        className="btn stop"
        aria-label="Stop recording"
        onClick={() => engine.stopRecording()}
        {...tipHandlers("stop")}
      >
        <span className="stop-square" />
      </button>
    );
  } else if (mode === "replay" && rs) {
    content = (
      <>
        <button
          type="button"
          className="btn"
          aria-label="Discard take"
          onClick={() => engine.exitReplay()}
          {...tipHandlers("back")}
        >
          <BackIcon />
        </button>
        <button
          type="button"
          className="btn"
          aria-label={rs.playing ? "Pause" : "Play"}
          onClick={() => engine.togglePlay()}
          {...tipHandlers("play")}
        >
          {rs.playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <Track engine={engine} rs={rs} />
        {inspectButton}
        {annotationGroup}
      </>
    );
  } else {
    content = (
      <>
        <button
          type="button"
          className="btn rec"
          aria-label="Record"
          onClick={() => engine.startRecording()}
          {...tipHandlers("record")}
        >
          <RecordIcon />
          {state.scopeCount > 0 && <span className="badge">{state.scopeCount}</span>}
        </button>
        <button
          type="button"
          className="btn"
          aria-pressed={state.frozen}
          aria-label={state.frozen ? "Unfreeze" : "Freeze"}
          onClick={() => engine.toggleFreeze()}
          {...tipHandlers("freeze")}
        >
          {state.frozen ? <PlayIcon /> : <PauseIcon />}
        </button>
        <button
          type="button"
          className={`btn${state.speed !== 1 ? " speed-on" : ""}`}
          aria-haspopup="menu"
          aria-expanded={menu === "speed"}
          aria-label={`Speed ${state.speed}×`}
          onClick={() => setMenu((m) => (m === "speed" ? null : "speed"))}
          {...tipHandlers("speed")}
        >
          {state.speed === 1 ? <SpeedIcon /> : <span className="speed-value">{state.speed}×</span>}
        </button>
        {inspectButton}
        <span className="divider" />
        {annotationGroup}
      </>
    );
  }

  return (
    <>
      {wantsShield && !annotating && <div className="shield" data-mode={mode} />}
      {mode === "replay" && rs && state.video?.status === "ready" && state.video.url && (
        <VideoLayer
          engine={engine}
          url={state.video.url}
          time={rs.time}
          hidden={!state.video.visible}
        />
      )}
      <Overlays engine={engine} state={state} annotating={annotating} agentation={agentation} />
      <div ref={probeRef} className="vv-probe" aria-hidden="true" />
      <div ref={setOriginProbe} className="vv-probe vv-origin" aria-hidden="true" />
      {viewportDebug && <div className="vv-debug">{viewportDebug}</div>}
      <div
        ref={panelRef}
        className="panel"
        role="toolbar"
        aria-label="Motion inspector"
        data-ready={size ? "" : undefined}
        data-dragging={dragging ? "" : undefined}
        data-slot={slot}
        data-mode={mode}
        data-hidden={typing ? "" : undefined}
        aria-hidden={typing || undefined}
        onPointerDown={onPointerDown}
        onTransitionEnd={(e) => {
          if (e.propertyName === "transform" && e.target === e.currentTarget)
            e.currentTarget.removeAttribute("data-settling");
        }}
      >
        {/* The shadow lives on the shell, so the clip-path morph can't cut it off. */}
        <div className="shell">
          {/* Sized from the content (one row, or two on a phone's timeline); see the morph effect. */}
          <div ref={clipRef} className="clip" data-animate={animateWidth ? "" : undefined}>
            <div ref={contentRef} className="content" key={mode}>
              {content}
            </div>
          </div>
        </div>

        {shown && (
          <div
            className="tip"
            data-side={below ? "below" : "above"}
            style={shown.x === null ? undefined : { left: shown.x }}
            role="status"
          >
            <span>{shown.text[0]}</span>
            {shown.text[1] && <kbd>{shown.text[1]}</kbd>}
          </div>
        )}

        {menu === "more" && expanded && mode !== "recording" && (
          <div className="menu menu-right" role="menu" data-side={below ? "below" : "above"}>
            {/* Narrow touch screens move detail here (CSS shows one or the other). It stays open to cycle. */}
            <button
              type="button"
              role="menuitem"
              className="detail-item"
              onClick={() => engine.cycleDetail()}
            >
              Detail
              <kbd>{DETAIL_LABEL[state.detail]}</kbd>
            </button>
            {markersHidden !== null && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  agentation.toggleMarkers();
                  setMenu(null);
                }}
              >
                {markersHidden ? "Show markers" : "Hide markers"}
                <kbd>H</kbd>
              </button>
            )}
            {state.video?.status === "ready" ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  engine.toggleVideoView();
                  setMenu(null);
                }}
              >
                {state.video.visible ? "Show replayed page" : "Show video"}
                <kbd>⇧V</kbd>
              </button>
            ) : (
              <button
                type="button"
                role="menuitem"
                className={engine.videoSupported ? undefined : "disabled"}
                aria-disabled={!engine.videoSupported}
                onClick={() => {
                  if (!engine.videoSupported) return;
                  setMenu(null);
                  void engine.startVideoTake().catch(() => undefined); // in the click: capture needs the gesture
                }}
              >
                {engine.videoSupported ? "Video take" : "Video take (desktop Chromium)"}
                {engine.videoSupported && <kbd>⇧V</kbd>}
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className={annotationCount ? "danger" : "disabled"}
              onClick={() => {
                if (!annotationCount) return;
                // Agentation's clear only works with its feedback mode on: borrow it, then put it back.
                const wasOn = isAnnotating();
                if (!wasOn) toggleAnnotate();
                realTime.setTimeout(
                  () => {
                    agentation.clearAll();
                    if (!wasOn) realTime.setTimeout(() => isAnnotating() && toggleAnnotate(), 100);
                  },
                  wasOn ? 0 : 250,
                );
                setMenu(null);
              }}
            >
              {annotationCount
                ? `Clear ${annotationCount} annotation${annotationCount === 1 ? "" : "s"}`
                : "No annotations"}
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                agentation.openSettings();
                setSettingsOpen(true);
                setMenu(null);
              }}
            >
              Agentation settings
            </button>
          </div>
        )}

        {menu === "speed" && mode === "idle" && (
          <div className="menu" role="menu" data-side={below ? "below" : "above"}>
            {SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                role="menuitemradio"
                aria-checked={s === state.speed}
                className={s === state.speed ? "on" : undefined}
                onClick={(e) => {
                  engine.setSpeed(s);
                  // Chosen from the keyboard (no pointer, detail 0): focus goes back to Speed,
                  // as Escape does, since this row unmounts with the menu.
                  if (e.detail === 0)
                    panelRef.current
                      ?.querySelector<HTMLElement>('.content [aria-expanded="true"]')
                      ?.focus();
                  setMenuOpen(false);
                }}
              >
                {s}×{s === 1 && <kbd>normal</kbd>}
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

// ---- video takes: the recorded tab over the replayed page, seeked with the playhead ----

function VideoLayer({
  engine,
  url,
  time,
  hidden,
}: {
  engine: Engine;
  url: string;
  time: number;
  hidden: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const target = useRef<number | null>(null);

  // MediaRecorder's WebM has no duration until the browser has indexed it; a seek
  // far past the end makes it do that. MP4 reports its duration right away.
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    setReady(false);
    const onMeta = () => {
      if (Number.isFinite(v.duration)) return setReady(true);
      const onDuration = () => {
        if (!Number.isFinite(v.duration)) return;
        v.removeEventListener("durationchange", onDuration);
        setReady(true);
      };
      v.addEventListener("durationchange", onDuration);
      v.currentTime = 1e101;
    };
    v.addEventListener("loadedmetadata", onMeta, { once: true });
    return () => v.removeEventListener("loadedmetadata", onMeta);
  }, [url]);

  // One seek at a time: while the video is seeking, remember the latest playhead.
  useEffect(() => {
    const v = ref.current;
    const t = engine.videoTimeAt(time);
    if (!v || !ready || t === null) return;
    target.current = t;
    if (!v.seeking) v.currentTime = t;
  }, [engine, time, ready]);

  return (
    <video
      ref={ref}
      className="video-layer"
      data-hidden={hidden ? "" : undefined}
      data-ready={ready ? "" : undefined}
      src={url}
      muted
      playsInline
      preload="auto"
      aria-hidden="true"
      onSeeked={(e) => {
        const v = e.currentTarget;
        if (target.current !== null && Math.abs(v.currentTime - target.current) > 0.002)
          v.currentTime = target.current;
      }}
    />
  );
}

// ---- the timeline track ----

const TRACK_PAD = 10; // px between the frame's inner edge and time 0 / the end
const FINE_FACTOR = 8; // Shift-drag (or press-and-hold on touch) scrubs this many times finer
const HOLD_MS = 300; // touch: hold this long without moving to switch to fine scrubbing
const HOLD_SLOP = 6; // px a finger may drift during the hold

function Track({ engine, rs }: { engine: Engine; rs: ReplayState }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const [fineMode, setFineMode] = useState(false);
  const [labelVisible, setLabelVisible] = useState(false);
  const hideTimer = useRef<number | null>(null);

  const timeAt = (clientX: number): number => {
    const el = ref.current;
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    const pad = TRACK_PAD * barScale(); // the track's box is in layout px, smaller under pinch zoom
    const usable = r.width - pad * 2;
    const f = Math.min(Math.max((clientX - r.left - pad) / usable, 0), 1);
    return f * rs.duration;
  };
  const xOf = (t: number) =>
    `calc(${TRACK_PAD}px + (100% - ${TRACK_PAD * 2}px) * ${rs.duration ? t / rs.duration : 0})`;

  const showLabel = () => {
    if (hideTimer.current !== null) realTime.clearTimeout(hideTimer.current);
    hideTimer.current = null;
    setLabelVisible(true);
  };
  const lingerLabel = () => {
    if (hideTimer.current !== null) realTime.clearTimeout(hideTimer.current);
    hideTimer.current = realTime.setTimeout(() => setLabelVisible(false), LABEL_LINGER_MS);
  };
  useEffect(
    () => () => {
      if (hideTimer.current !== null) realTime.clearTimeout(hideTimer.current);
    },
    [],
  );
  // Play shows the time too.
  useEffect(() => {
    if (rs.playing) showLabel();
    else if (!scrubbing) lingerLabel();
    // Only when play starts or stops; a change in scrubbing alone shouldn't re-run it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rs.playing]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const handle = (e.target as Element).closest<HTMLElement>("[data-handle]");
    const el = ref.current;
    if (!el) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    engine.stopPlaying();
    const which = handle?.dataset.handle as "in" | "out" | undefined;
    if (!which) {
      setScrubbing(true);
      showLabel();
      if (!e.shiftKey) engine.seek(timeAt(e.clientX));
    }
    // Fine scrubbing: the playhead moves 1/8 as fast as the pointer. Hold Shift while
    // dragging, or on touch press and hold still for HOLD_MS before dragging.
    const msPerPx =
      rs.duration / Math.max(1, el.getBoundingClientRect().width - TRACK_PAD * 2 * barScale());
    let fine = e.shiftKey;
    let held = false;
    let anchor = { x: e.clientX, t: engine.getState().replay?.time ?? 0 };
    let lastX = e.clientX;
    setFineMode(fine);
    const start = e.clientX;
    let holdTimer: number | null =
      !which && e.pointerType !== "mouse"
        ? realTime.setTimeout(() => {
            holdTimer = null;
            held = true;
            fine = true;
            anchor = { x: lastX, t: engine.getState().replay?.time ?? 0 };
            setFineMode(true);
          }, HOLD_MS)
        : null;
    const cancelHold = () => {
      if (holdTimer !== null) realTime.clearTimeout(holdTimer);
      holdTimer = null;
    };
    const onMove = (ev: PointerEvent) => {
      const cur = engine.getState().replay;
      if (!cur) return;
      if (which) {
        const t = timeAt(ev.clientX);
        if (which === "in") engine.setTrim(t, cur.outPoint);
        else engine.setTrim(cur.inPoint, t);
        return;
      }
      if (holdTimer !== null && Math.abs(ev.clientX - start) > HOLD_SLOP) cancelHold();
      const wantFine = held || ev.shiftKey;
      if (wantFine !== fine) {
        // Switch modes from where the pointer was, so nothing jumps.
        fine = wantFine;
        anchor = { x: lastX, t: cur.time };
        setFineMode(fine);
      }
      lastX = ev.clientX;
      engine.seek(
        fine ? anchor.t + ((ev.clientX - anchor.x) * msPerPx) / FINE_FACTOR : timeAt(ev.clientX),
      );
    };
    const onUp = () => {
      cancelHold();
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      setScrubbing(false);
      setFineMode(false);
      lingerLabel();
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
  };

  const inX = xOf(rs.inPoint);
  const outX = xOf(rs.outPoint);
  return (
    <div
      ref={ref}
      className="track"
      role="slider"
      aria-label="Timeline"
      aria-valuemin={0}
      aria-valuemax={Math.round(rs.duration)}
      aria-valuenow={Math.round(rs.time)}
      aria-valuetext={`${Math.round(rs.time)}ms of ${Math.round(rs.duration)}ms`}
      data-scrubbing={scrubbing ? "" : undefined}
      data-fine={fineMode ? "" : undefined}
      onPointerDown={onPointerDown}
    >
      <div className="lane" />
      {rs.pins.map((p) => (
        <span
          key={p.id}
          className="pin"
          style={{ left: xOf(p.time) }}
          title={`${JSON.stringify(p.comment)} @ ${Math.round(p.time)}ms`}
          onPointerDown={(e) => {
            e.stopPropagation();
            engine.stopPlaying();
            engine.seek(p.time);
          }}
        />
      ))}
      {rs.markers.map((m, i) => (
        <span
          key={i}
          className="marker"
          style={{ left: xOf(m) }}
          data-out={m < rs.inPoint || m > rs.outPoint ? "" : undefined}
        />
      ))}
      <span className="playhead" style={{ left: xOf(rs.time) }} />
      <span className="ms" data-visible={labelVisible ? "" : undefined}>
        {Math.round(rs.time)}ms{fineMode ? " · fine" : ""}
      </span>
      <span className="trim-dim" style={{ left: 0, width: inX }} />
      <span className="trim-dim" style={{ left: outX, right: 0 }} />
      <span
        className="frame"
        style={{
          left: `calc(${inX} - ${TRACK_PAD}px)`,
          right: `calc(100% - ${outX} - ${TRACK_PAD}px)`,
        }}
      >
        <span className="handle" data-handle="in" />
        <span className="handle" data-handle="out" />
      </span>
    </div>
  );
}

// ---- icons (18px, 1.5 stroke, like Lapse's) ----

const iconProps = {
  viewBox: "0 0 18 18",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

/** A ring that opens into a circular arrow on hover. */
function RecordIcon() {
  return (
    <svg {...iconProps} aria-hidden="true" className="record-icon">
      <circle className="ring" cx="9" cy="9" r="6" pathLength={100} />
      <path className="arrowhead" d="M3.6 3.9v2.6h2.6" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg {...iconProps} aria-hidden="true">
      <path d="M6.5 4.5v9M11.5 4.5v9" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg {...iconProps} aria-hidden="true">
      <path d="M5.5 3.8v10.4L14 9 5.5 3.8Z" />
    </svg>
  );
}

function SpeedIcon() {
  return (
    <svg {...iconProps} aria-hidden="true">
      <circle cx="9" cy="9" r="6.2" />
      <path d="m9 9 1.9 1.9" />
    </svg>
  );
}

function InspectIcon() {
  return (
    <svg {...iconProps} aria-hidden="true">
      <path d="M3 6V4.5A1.5 1.5 0 0 1 4.5 3H6M10 3h1.5A1.5 1.5 0 0 1 13 4.5V6M3 10v1.5A1.5 1.5 0 0 0 4.5 13H6" />
      <path d="m9 9 6.5 2.3-2.8 1.1-1.1 2.8L9 9Z" />
    </svg>
  );
}

function BackIcon() {
  return (
    <svg {...iconProps} aria-hidden="true">
      <path d="M6.5 4 3.5 7l3 3" />
      <path d="M3.5 7h7a4 4 0 0 1 0 8H8" />
    </svg>
  );
}

function CommentIcon() {
  return (
    <svg {...iconProps} aria-hidden="true">
      <path d="M4.5 3.5h9a2 2 0 0 1 2 2v5.5a2 2 0 0 1-2 2H10.5L9 14.8 7.5 13H4.5a2 2 0 0 1-2-2V5.5a2 2 0 0 1 2-2Z" />
    </svg>
  );
}

/** Four bars; the lit ones show the level (1 brief … 4 granular). */
function DetailIcon({ level }: { level: DetailLevel }) {
  const lit = DETAIL_LEVELS.indexOf(level) + 1;
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true" className="detail-icon">
      {[0, 1, 2, 3].map((i) => (
        <rect
          key={i}
          x="3.5"
          y={4 + i * 3}
          width="11"
          height="1.6"
          rx="0.8"
          className={i < lit ? "lit" : "unlit"}
        />
      ))}
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg viewBox="0 0 18 18" fill="currentColor" aria-hidden="true">
      <circle cx="4" cy="9" r="1.4" />
      <circle cx="9" cy="9" r="1.4" />
      <circle cx="14" cy="9" r="1.4" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg {...iconProps} aria-hidden="true" className="swap-in">
      <rect x="3.5" y="7.5" width="7" height="7" rx="1.8" />
      <path d="M7.5 5.5v-.2A1.8 1.8 0 0 1 9.3 3.5h3.4a1.8 1.8 0 0 1 1.8 1.8v3.4a1.8 1.8 0 0 1-1.8 1.8h-.2" />
    </svg>
  );
}

function CopiedIcon() {
  return (
    <svg {...iconProps} aria-hidden="true" className="swap-in copied">
      <circle cx="9" cy="9" r="6.5" />
      <path d="m6.3 9.2 1.9 1.9 3.6-4" />
    </svg>
  );
}
