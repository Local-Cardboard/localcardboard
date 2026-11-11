// When a pick could give another answer. The overlay used to pick every frame,
// 2ms each on the test page and more on a bigger one, even with the pointer still.
// The pointer moving is the caller's to say; this watches the page:
// - a DOM mutation (a script's style writes included);
// - the view scrolling (any scroller) or resizing;
// - a running animation whose target moved, resized or faded, or an animation starting or ending.
//   One that only draws (transform, opacity, colour) matters only near the pointer: a
//   pulsing dot across the page cannot change the pick. Any other (width, top,
//   clip-path, z-index, a variable) can change it anywhere, so it counts every frame.
//   A frozen page's paused animations count when stepped or scrubbed;
// - a safety refresh every REFRESH_MS, for what none of those sees (a font or image
//   loading, a stylesheet change, a clip-path).

import { animationTarget, isToolUI } from "./dom";
import { FORGIVENESS } from "./picker";
import { realTime } from "./realtime";

const REFRESH_MS = 500;

/** Animated properties that change how an element draws, not where its neighbours sit. */
const DRAW_ONLY = new Set([
  "transform",
  "translate",
  "rotate",
  "scale",
  "opacity",
  "visibility",
  "filter",
  "color",
  "backgroundColor",
  "borderColor",
  "outlineColor",
  "boxShadow",
]);
const NOT_PROPERTIES = new Set(["offset", "computedOffset", "easing", "composite"]);
/** Reach of the near-miss rule, so an element close to the pointer counts as at it. */
const NEAR = Math.max(...Object.values(FORGIVENESS));

/** Does the animation change only how its target draws? Read once; the keyframes don't change. */
const drawOnly = new WeakMap<Animation, boolean>();
function drawsOnly(anim: Animation): boolean {
  let known = drawOnly.get(anim);
  if (known === undefined) {
    const frames = (anim.effect as KeyframeEffect | null)?.getKeyframes?.() ?? [];
    known = frames.every((f) =>
      Object.keys(f).every((k) => NOT_PROPERTIES.has(k) || DRAW_ONLY.has(k)),
    );
    drawOnly.set(anim, known);
  }
  return known;
}

interface Look {
  /** What a pick reads of an element an animation changes: its box and whether it shows. */
  key: string;
  box: DOMRect;
}

function lookOf(anim: Animation, el: Element): Look {
  const box = el.getBoundingClientRect();
  const s = getComputedStyle(el);
  // A paused animation's time moves when the page is stepped or scrubbed.
  const at = anim.playState === "running" ? "" : anim.currentTime;
  return {
    key: `${box.left} ${box.top} ${box.width} ${box.height} ${s.opacity} ${s.visibility} ${s.display} ${at}`,
    box,
  };
}

function near(box: DOMRect, p: { x: number; y: number }): boolean {
  return (
    p.x >= box.left - NEAR &&
    p.x <= box.right + NEAR &&
    p.y >= box.top - NEAR &&
    p.y <= box.bottom + NEAR
  );
}

export interface PageWatch {
  /** Has the page changed, as far as a pick at `pointer` could tell, since the last call? The first call says yes. */
  changed(pointer: { x: number; y: number } | null): boolean;
  stop(): void;
}

export function watchPage(): PageWatch {
  let dirty = true;
  let lastAt = -Infinity;
  const mark = () => {
    dirty = true;
  };
  const observer = new MutationObserver(mark);
  observer.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  window.addEventListener("scroll", mark, { capture: true, passive: true });
  window.addEventListener("resize", mark, { passive: true });

  let looks = new Map<Animation, Look>();
  const animationsMoved = (pointer: { x: number; y: number } | null): boolean => {
    const next = new Map<Animation, Look>();
    let moved = false;
    for (const anim of document.getAnimations()) {
      if (anim.playState !== "running" && anim.playState !== "paused") continue;
      const target = animationTarget(anim);
      if (!target || isToolUI(target)) continue;
      const look = lookOf(anim, target);
      next.set(anim, look);
      const before = looks.get(anim);
      if (!drawsOnly(anim)) {
        if (anim.playState === "running" || before?.key !== look.key) moved = true;
        continue;
      }
      if (before?.key === look.key) continue;
      // A new one, or one that changed. A drawing-only one counts near the pointer.
      if (!before || !pointer || near(look.box, pointer) || near(before.box, pointer)) moved = true;
    }
    if (next.size !== looks.size) moved = true; // one ended
    looks = next;
    return moved;
  };

  return {
    changed(pointer) {
      const now = realTime.now();
      const moved = animationsMoved(pointer);
      if (!dirty && !moved && now - lastAt < REFRESH_MS) return false;
      dirty = false;
      lastAt = now;
      return true;
    },
    stop() {
      observer.disconnect();
      window.removeEventListener("scroll", mark, true);
      window.removeEventListener("resize", mark);
    },
  };
}
