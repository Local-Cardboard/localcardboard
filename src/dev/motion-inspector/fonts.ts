// True values for CSS transitions on font properties (#268).
//
// Chromium reports a transition on `font-size` as `0px → 0px`, `font-weight` as
// `400 → 400` and `font-variation-settings` as `normal → normal`, at any density and
// with no inspector on the page (measured in Chromium 156; README.md, "Font
// properties"). The take's ghosts and the copy are built from those keyframes, so
// the text vanished or never changed weight. The true ends are read by seeking the
// transition to 0 and to its end.

import { camelToKebab } from "./dom";

/** The keyframe keys Chromium reports as the same value at both ends for a transition. */
const FONT_KEYS = ["fontSize", "fontWeight", "fontVariationSettings"] as const;

const QUOTED_OR_NUMBER = /"[^"]*"|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;

/** A computed font value to its readable form: numbers to two decimals (`16.0001px` → `16px`). */
export function roundFontValue(value: string): string {
  // A quoted axis tag (`"XT01"`) has digits that are its name, not a value.
  return value.replace(QUOTED_OR_NUMBER, (m) =>
    m.startsWith('"') ? m : String(Number(Number(m).toFixed(2))),
  );
}

/** A transition's true from and to for the font properties it animates; the same for as long as the transition lives. */
const fontEnds = new WeakMap<Animation, Map<string, [string, string]>>();

function readFontEnds(
  anim: Animation,
  target: Element,
  pseudo: string | null,
  properties: string[],
): Map<string, [string, string]> | null {
  const effect = anim.effect as AnimationEffect | null;
  const end = effect?.getComputedTiming().endTime;
  // A negative delay starts the transition partway: at 0 it is already moving, so its
  // start value shows at the delay (a positive delay shows it at 0, filling backwards).
  const start = Math.min(0, Number(effect?.getTiming().delay) || 0);
  const saved = anim.currentTime;
  if (typeof end !== "number" || !Number.isFinite(end) || saved === null) return null;
  const style = getComputedStyle(target, pseudo ?? undefined);
  const at = (time: number) => {
    anim.currentTime = time;
    return properties.map((p) => roundFontValue(style.getPropertyValue(camelToKebab(p))));
  };
  // Back to where it was in the same task: no frame is drawn and no finish event is sent.
  try {
    const from = at(start);
    const to = at(end);
    // A value the browser didn't give: leave the reported keyframes alone.
    if (from.some((v) => v === "") || to.some((v) => v === "")) return null;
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
