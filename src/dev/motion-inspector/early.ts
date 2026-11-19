// The root layout injects this function's source in <head>, so it must be self-contained.
// For a page-load take (⇧L), it records DOM changes and CSS animations and transitions
// before the engine starts and hands them over through window.__motionInspectorEarly.

export const PAGE_LOAD_KEY = "motion-inspector:page-load-take";

export function earlyScript(): void {
  let flag: string | null = null;
  try {
    // The injected function has no access to the module’s PAGE_LOAD_KEY.
    flag = sessionStorage.getItem("motion-inspector:page-load-take");
  } catch {
    return;
  }
  if (!flag) return;
  // A stale flag can survive a reload that never started a take.
  let at = 0;
  try {
    at = Number(JSON.parse(flag).at) || 0;
  } catch {
    // unreadable: counts as stale
  }
  if (!(Math.abs(Date.now() - at) < 10_000)) {
    try {
      sessionStorage.removeItem("motion-inspector:page-load-take");
    } catch {
      // ignore
    }
    return;
  }
  const early = {
    flag,
    records: [] as MutationRecord[],
    times: [] as number[],
    anims: [] as { anim: Animation; t: number; ct: number | null }[],
    observer: null as MutationObserver | null,
    stop: null as null | (() => void),
  };
  (window as unknown as { __motionInspectorEarly: typeof early }).__motionInspectorEarly = early;
  const observer = new MutationObserver((records) => {
    const t = performance.now();
    for (const r of records) {
      early.records.push(r);
      early.times.push(t);
    }
  });
  observer.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeOldValue: true,
    characterData: true,
    characterDataOldValue: true,
  });
  early.observer = observer;
  const seen = new Set<Animation>();
  const onStart = (e: Event) => {
    const t = performance.now();
    const target = e.target as Element | null;
    if (!target || !target.getAnimations) return;
    for (const anim of target.getAnimations()) {
      if (seen.has(anim)) continue;
      seen.add(anim);
      const ct = anim.currentTime;
      early.anims.push({ anim, t, ct: typeof ct === "number" ? ct : null });
    }
  };
  document.addEventListener("animationstart", onStart, true);
  document.addEventListener("transitionrun", onStart, true);
  early.stop = () => {
    document.removeEventListener("animationstart", onStart, true);
    document.removeEventListener("transitionrun", onStart, true);
  };
}
