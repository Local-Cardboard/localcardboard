import type { Verdict } from "./check";

// What pr:ready and pr:merge share around the check: reading the PR's number (all
// four PR tools read it here, #375), and saying the verdict in plain lines with
// its exit code.

/**
 * The PR number from one argument, `329` or `#329`; null for `0`, a number too
 * long to hold exactly, or anything that isn't digits.
 */
export function prNumber(arg: string | undefined): number | null {
  const digits = /^#?(\d+)$/.exec(arg ?? "")?.[1];
  const pr = Number(digits);
  return digits && Number.isSafeInteger(pr) && pr > 0 ? pr : null;
}

/**
 * The verdict's lines and exit code: 0 ready, 1 waits (the list follows), 2 no
 * such PR, 3 closed or already merged.
 */
export function verdictReport(verdict: Verdict): { code: number; lines: string[] } {
  if (verdict.state === "missing") return { code: 2, lines: [`There is no PR #${verdict.pr}.`] };
  const at = `#${verdict.pr} at ${verdict.commit.slice(0, 7)}`;
  if (verdict.state !== "open") {
    const why = verdict.state === "merged" ? "already merged" : "closed without merging";
    return { code: 3, lines: [`${at}: ${why}, so there is nothing to check`] };
  }
  if (verdict.waits.length === 0) return { code: 0, lines: [`${at}: ready`] };
  return { code: 1, lines: [`${at} waits for:`, ...verdict.waits.map((wait) => `- ${wait}`)] };
}
