// True distances for CSS transitions on `transform`.
//
// Chromium reports the keyframes of a CSS transition on `transform` in device
// pixels: every length in the list is multiplied by the layout zoom, which is
// the screen density × the browser's zoom × the element's CSS zoom. On a Retina
// screen a `translateY(-4px)` reads as `translateY(-8px)`. The page itself is
// right, and so is everything else we read: other properties, CSS animations,
// script animations, percentages and scale factors (measured in Chromium 156;
// README.md, "Density"). The recorder and the live description divide the
// lengths back, so a take's ghosts and the copy state what the stylesheet sets.
//
// Three properties come out wrong in another way (#268): Chromium reports a
// transition on `font-size` as `0px → 0px`, `font-weight` as `400 → 400` and
// `font-variation-settings` as `normal → normal`, whatever the density. Their true
// ends are read by seeking the transition (`trueFontKeyframes`, below).

import { camelToKebab, PROBE_ATTR } from "./dom";

const PROBE_PX = 100;

const NUMBER = String.raw`-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?`;
const PX_LENGTH = new RegExp(`(${NUMBER})px`, "gi");
const MATRIX = /\b(matrix|matrix3d)\(([^)]*)\)/g;
/** Where the translation sits in matrix() and matrix3d(). */
const TRANSLATION_ARGS = { matrix: [4, 5], matrix3d: [12, 13, 14] } as const;

function divide(n: string, factor: number): string {
  return String(Number((Number(n) / factor).toFixed(4)));
}

/** Divide every length in a transform list by `factor`. Percentages, scale factors and angles stay. */
export function correctTransformList(value: string, factor: number): string {
  if (factor === 1) return value;
  return value
    .replace(MATRIX, (_, fn: keyof typeof TRANSLATION_ARGS, args: string) => {
      const translation: readonly number[] = TRANSLATION_ARGS[fn];
      const parts = args
        .split(",")
        .map((arg, i) => (translation.includes(i) ? divide(arg, factor) : arg.trim()));
      return `${fn}(${parts.join(", ")})`;
    })
    .replace(PX_LENGTH, (_, n: string) => `${divide(n, factor)}px`);
}

/** The zoom an element is laid out at: its own CSS `zoom` times its ancestors'. */
function cssZoom(el: Element): number {
  const zoom = (el as Element & { currentCSSZoom?: number }).currentCSSZoom;
  return typeof zoom === "number" && zoom > 0 ? zoom : 1;
}

/**
 * Start a transition of a known distance on a hidden element and read it back.
 * The probe counts as tool UI (dom.ts), and is gone before a frame is drawn.
 */
function measure(): number {
  const probe = document.createElement("div");
  probe.setAttribute(PROBE_ATTR, "");
  // Inline and !important, so the replay's freeze sheet and the page's own rules can't stop it.
  probe.style.cssText =
    "position: fixed !important; left: -9999px !important; top: 0 !important; width: 1px !important; height: 1px !important; visibility: hidden !important; transition: transform 1s linear !important; transform: translateX(0px) !important;";
  document.documentElement.appendChild(probe);
  try {
    void getComputedStyle(probe).transform;
    probe.style.setProperty("transform", `translateX(${PROBE_PX}px)`, "important");
    void getComputedStyle(probe).transform;
    const effect = probe.getAnimations()[0]?.effect as KeyframeEffect | null | undefined;
    const to = effect?.getKeyframes().pop()?.transform;
    const read = typeof to === "string" ? parseFloat(to.replace(/^translateX\(/, "")) : NaN;
    const factor = read / PROBE_PX / cssZoom(probe);
    return Number.isFinite(factor) && factor > 0 ? factor : 1;
  } finally {
    probe.remove();
  }
}

let measured: { density: number; factor: number } | null = null;

/**
 * The page's factor: the screen density × the browser's zoom, as the probe
 * reads it. Measured again when a take starts (`fresh`) and when the density
 * changes.
 */
export function pageFactor(fresh = false): number {
  const density = window.devicePixelRatio;
  if (fresh || measured?.density !== density) measured = { density, factor: measure() };
  return measured.factor;
}

/** What to divide the lengths in this animation's `transform` keyframes by; 1 unless it is a CSS transition. */
export function transformFactor(anim: Animation, target: Element): number {
  if (typeof CSSTransition === "undefined" || !(anim instanceof CSSTransition)) return 1;
  return pageFactor() * cssZoom(target);
}

/** A keyframe's value as the stylesheet states it: a `transform` corrected by `factor`, anything else as it is. */
export function trueValue<T>(property: string, value: T, factor: number): T | string {
  return property === "transform" ? correctTransformList(String(value), factor) : value;
}

// ---- font properties (#268) ----

/** The keyframe keys Chromium reports as the same value at both ends for a transition. */
const FONT_KEYS = ["fontSize", "fontWeight", "fontVariationSettings"] as const;

/** A computed font value to its readable form: numbers to two decimals (`16.0001px` → `16px`). */
export function roundFontValue(value: string): string {
  return value.replace(new RegExp(NUMBER, "g"), (n) => String(Number(Number(n).toFixed(2))));
}

/** A transition's true from and to for the font properties it animates; the same for as long as the transition lives. */
const fontEnds = new WeakMap<Animation, Map<string, [string, string]>>();

function readFontEnds(
  anim: Animation,
  target: Element,
  pseudo: string | null,
  properties: string[],
): Map<string, [string, string]> | null {
  const end = (anim.effect as AnimationEffect | null)?.getComputedTiming().endTime;
  const saved = anim.currentTime;
  if (typeof end !== "number" || !Number.isFinite(end) || saved === null) return null;
  const style = getComputedStyle(target, pseudo ?? undefined);
  const at = (time: number) => {
    anim.currentTime = time;
    return properties.map((p) => roundFontValue(style.getPropertyValue(camelToKebab(p))));
  };
  // Back to where it was in the same task: no frame is drawn and no finish event is sent.
  try {
    const from = at(0);
    const to = at(end);
    return new Map(properties.map((p, i) => [p, [from[i]!, to[i]!]]));
  } finally {
    anim.currentTime = saved;
  }
}

/**
 * A transition's keyframes with its font properties' true values. A transition on
 * `font-size`, `font-weight` or `font-variation-settings` reads the same at both
 * ends, so seek it to 0 and to its end and read the computed style. Anything else
 * (an animation, a ghost, another property) comes back as it is.
 */
export function trueFontKeyframes(
  anim: Animation,
  target: Element,
  keyframes: Keyframe[],
): Keyframe[] {
  if (typeof CSSTransition === "undefined" || !(anim instanceof CSSTransition)) return keyframes;
  const properties = FONT_KEYS.filter((k) => keyframes.some((kf) => k in kf));
  if (properties.length === 0) return keyframes;
  let ends = fontEnds.get(anim);
  if (!ends) {
    try {
      const pseudo = (anim.effect as KeyframeEffect | null)?.pseudoElement ?? null;
      ends = readFontEnds(anim, target, pseudo, properties) ?? undefined;
    } catch {
      ends = undefined;
    }
    if (!ends) return keyframes;
    fontEnds.set(anim, ends);
  }
  const last = keyframes.length - 1;
  return keyframes.map((kf, i) => {
    if (i !== 0 && i !== last) return kf;
    const copy: Keyframe = { ...kf };
    for (const [property, [from, to]] of ends)
      if (property in copy) copy[property] = i === 0 ? from : to;
    return copy;
  });
}
