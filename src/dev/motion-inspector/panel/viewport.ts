// Keeping a bottom-anchored bar visible, and still, on iOS Safari.
//
// iOS 26 Safari lays fixed elements out in an area that runs under its floating
// bottom toolbar, while visualViewport (and innerHeight) stop above it, so
// `bottom: 16px` alone puts the bar behind the toolbar. We measure that gap with
// a zero-size fixed probe at `bottom: 0` and lift the bar by it.
//
// While scrolling, Safari collapses and expands the toolbar and its viewport
// numbers swing (offsetTop especially), so following them live makes the bar jump.
// Samples are taken once things have been quiet, implausible ones are dropped, and
// the lift follows the latest trusted sample, down as well as up. It used to only
// grow, on the idea that the gap under an expanded toolbar is always the same. It
// isn't: on Ronny's iPhone (Nov 10, 2026) Safari also lays the fixed layout out
// above the toolbar (gap 0), and a 93px lift kept from earlier left the bar
// floating mid-screen. Elsewhere the gap is 0.

/** Larger gaps are the keyboard or a mid-scroll glitch, not the toolbar. */
export const MAX_CHROME_LIFT = 160;

/**
 * One sample of how far the fixed layout's bottom sits below the visible area's
 * bottom (px), or null when it can't be trusted: pinch zoom, typing (keyboard up),
 * negative or implausibly large. offsetTop is ignored on purpose (it swings mid-scroll).
 */
export function chromeLiftSample(
  fixedBottom: number,
  vv: { height: number; scale: number } | null,
  typing: boolean,
): number | null {
  if (!vv) return 0;
  if (typing || Math.abs(vv.scale - 1) > 0.01) return null;
  const gap = Math.round(fixedBottom - vv.height);
  return gap >= 0 && gap <= MAX_CHROME_LIFT ? gap : null;
}

/** The lift follows each sample it can trust; one it can't (null) leaves it as it is. */
export function settledLift(current: number, sample: number | null): number {
  return sample === null ? current : sample;
}

// ---- pinch zoom: the bar and the overlays stay in view ----
//
// Fixed elements are laid out against the whole window (the layout viewport). A
// pinch zoom shows only a piece of it, magnified, so a bar anchored at the bottom
// ends up off screen and three times too big. The visible area says which piece is
// on screen; what must stay readable is moved into it and scaled by 1/zoom.
// The same on touch (Ronny, Nov 10, 2026: zoomed in on his phone, the bar was gone).
// While zoomed the visible area already stops above Safari's toolbar, so the lift
// above is switched off (Panel.tsx).

// Client coordinates (an element's box, the pointer) are measured from the layout
// viewport's corner in Chromium. Safari measures them from the corner of what is on
// screen whenever that is offset: pinch-zoomed and panned, or pushed up by the
// keyboard. Fixed elements are placed from the layout viewport's corner in both. A
// fixed probe at that corner (the bar registers it) says where it is in client
// coordinates, so nothing here assumes either convention. Seen on Ronny's iPhone,
// Nov 10, 2026: no bar when pinched in, and the outline 60px above its element.
let originProbe: Element | null = null;

/** The fixed, zero-size element at the layout viewport's top-left corner. */
export function setOriginProbe(el: Element | null): void {
  originProbe = el;
}

/** The layout viewport's corner in client coordinates: (0, 0) in Chromium. */
export function layoutOrigin(): { x: number; y: number } {
  if (!originProbe?.isConnected) return { x: 0, y: 0 };
  const r = originProbe.getBoundingClientRect();
  return { x: r.left, y: r.top };
}

/** The piece of the page that is on screen, in client coordinates, and its zoom. */
export interface VisibleArea {
  left: number;
  top: number;
  width: number;
  height: number;
  scale: number;
}

const ZOOM_SLACK = 0.01;

/** The area the bar and overlays are placed in: the whole window when nothing is zoomed. */
export function visibleArea(): VisibleArea {
  const whole = { left: 0, top: 0, ...layoutSize(), scale: 1 };
  const vv = window.visualViewport;
  if (!vv || Math.abs(vv.scale - 1) <= ZOOM_SLACK) return whole;
  const origin = layoutOrigin();
  return {
    left: origin.x + vv.offsetLeft,
    top: origin.y + vv.offsetTop,
    width: vv.width,
    height: vv.height,
    scale: vv.scale,
  };
}

/** The size of the layout viewport that fixed elements are placed in (no scrollbars). */
export function layoutSize(): { width: number; height: number } {
  const root = document.documentElement;
  return { width: root.clientWidth, height: root.clientHeight };
}

/**
 * `layout` and `area` are measured from the layout viewport's corner.
 * How to move and scale the bar from its CSS anchor (centred, `inset` from the
 * bottom or top of the layout viewport: the margin plus a phone's safe area) so it
 * sits centred in the visible area, `margin` px on screen from its edge, at its
 * normal size on screen. With no zoom: no move, scale 1.
 */
export function barPlacement(
  layout: { width: number; height: number },
  area: VisibleArea,
  slot: "top" | "bottom",
  margin = 16,
  inset = margin,
): { x: number; y: number; scale: number } {
  if (Math.abs(area.scale - 1) <= ZOOM_SLACK) return { x: 0, y: 0, scale: 1 };
  const scale = 1 / area.scale;
  const x = area.left + area.width / 2 - layout.width / 2;
  const y =
    slot === "bottom"
      ? area.top + area.height - margin * scale - (layout.height - inset)
      : area.top + margin * scale - inset;
  return { x, y, scale };
}

/** The focused element, looking through open shadow roots. */
function deepActiveElement(): Element | null {
  let el: Element | null = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

const NON_TEXT_INPUTS = new Set([
  "button",
  "checkbox",
  "radio",
  "range",
  "color",
  "file",
  "submit",
  "reset",
  "image",
  "hidden",
]);

/** A field that brings up the software keyboard. */
export function isTextEntry(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly;
  if (el instanceof HTMLInputElement) return !el.readOnly && !NON_TEXT_INPUTS.has(el.type);
  return el instanceof HTMLElement && el.isContentEditable;
}

export function isTypingInPage(): boolean {
  return isTextEntry(deepActiveElement());
}
