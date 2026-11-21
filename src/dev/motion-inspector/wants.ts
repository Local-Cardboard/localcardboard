// Which pages get the motion inspector (development only; see
// src/instrumentation-client.ts). Kept apart from boot.tsx so the check loads
// nothing else.

/**
 * The prototype pages on a wide screen (`wide`: the phone versions are judged without it),
 * the inspector's own test page, or any page opened with `?motion`.
 */
export function wantsMotionInspector(
  location: Pick<Location, "pathname" | "search">,
  wide = true,
): boolean {
  return (
    (wide && /^\/prototypes(\/|$)/.test(location.pathname)) ||
    /^\/motion-test(\/|$)/.test(location.pathname) ||
    new URLSearchParams(location.search).has("motion")
  );
}
