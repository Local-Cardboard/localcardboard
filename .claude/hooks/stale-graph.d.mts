/**
 * Runs `graphify update .` from the top of the checkout holding `cwd` when its graph is
 * stale, cut off after `cutoffMs`. Throws when `cwd` is in no checkout.
 */
export function updateStaleGraph(
  cwd: string,
  options: { graphify: string; cutoffMs: number },
): void;
