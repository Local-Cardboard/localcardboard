// Which pages get the motion inspector (development only; see
// src/instrumentation-client.ts). Kept apart from boot.tsx so the check loads
// nothing else.

/** The design pages, the inspector's own test page, or any page opened with `?motion`. */
export function wantsMotionInspector(location: Pick<Location, "pathname" | "search">): boolean {
  return (
    /^\/(prototypes|preview|motion-test)(\/|$)/.test(location.pathname) ||
    new URLSearchParams(location.search).has("motion")
  );
}
