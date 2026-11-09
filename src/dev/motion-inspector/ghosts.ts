// Ghost animations: paused Web Animations that replay a recorded animation at
// a chosen moment while scrubbing. The engine and the recorder ignore them.

const ghosts = new WeakSet<Animation>();
let creating = 0;

export function isGhost(anim: Animation): boolean {
  return ghosts.has(anim);
}

/** True while a ghost is being created (so the animate() hook skips it). */
export function creatingGhost(): boolean {
  return creating > 0;
}

export function createGhost(
  target: Element,
  keyframes: Keyframe[],
  timing: EffectTiming & { pseudoElement?: string },
): Animation {
  creating++;
  try {
    const anim = target.animate(keyframes, timing);
    ghosts.add(anim);
    anim.id = "motion-inspector-ghost";
    anim.pause();
    return anim;
  } finally {
    creating--;
  }
}
