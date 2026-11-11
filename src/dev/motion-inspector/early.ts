// Page-load takes (⇧L): this runs as an inline script at the very top of
// <head>, before the app bundle, and only when a page-load take was requested.
// It records what the engine can't see yet: DOM changes from document_start
// and CSS animations/transitions that start before the app's JS runs. The
// engine picks it up from window.__motionInspectorEarly when it boots.
//
// Self-contained on purpose: the root layout injects `(${earlyScript})()`
// (EarlyScript in ./mount.tsx).

export const PAGE_LOAD_KEY = "motion-inspector:page-load-take";

export function earlyScript(): void {
  let flag: string | null = null;
  try {
    flag = sessionStorage.getItem("motion-inspector:page-load-take");
  } catch {
    return;
  }
  if (!flag) return;
  // A flag older than a few seconds is left over from a reload that never started a take
  // (this literal stays here: the layout injects only this function's text).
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
