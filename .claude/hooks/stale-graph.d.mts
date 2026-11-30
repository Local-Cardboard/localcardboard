/**
 * Runs `graphify update .` from the top of the checkout holding `cwd` when its graph is
 * stale, cut off after `cutoffMs`, if that checkout is of the repository holding `repo`.
 * Throws when `cwd` or `repo` is in no checkout.
 */
export function updateStaleGraph(
  cwd: string,
  options: { graphify: string; cutoffMs: number; repo: string },
): void;
