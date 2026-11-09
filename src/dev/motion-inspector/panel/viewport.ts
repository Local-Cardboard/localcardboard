// Keeping a bottom-anchored bar visible, and still, on iOS Safari.
//
// iOS 26 Safari lays fixed elements out in an area that runs under its floating
// bottom toolbar, while visualViewport (and innerHeight) stop above it, so
// `bottom: 16px` alone puts the bar behind the toolbar. We measure that gap with
// a zero-size fixed probe at `bottom: 0` and lift the bar by it.
//
// While scrolling, Safari collapses and expands the toolbar and its viewport
// numbers swing (offsetTop especially), so following them makes the bar jump.
// Instead the lift only grows: it settles at the expanded toolbar's height and
// stays there while the toolbar collapses (the bar just floats a little higher).
// Samples are taken once scrolling has been quiet, implausible ones are dropped,
// and the lift resets when the width changes (rotation). Elsewhere the gap is 0.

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

/** The lift only grows, so the bar stays put while Safari's toolbar comes and goes. */
export function stickyLift(current: number, sample: number | null): number {
  return sample === null ? current : Math.max(current, sample);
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
