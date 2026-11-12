import { CONDITIONS } from "./conditions";
import type { Condition, PrReader } from "./types";

export type Verdict =
  | { pr: number; state: "missing" }
  /** Closed or merged: refused before any condition, since it can't merge. */
  | { pr: number; state: "closed" | "merged"; commit: string }
  | {
      pr: number;
      state: "open";
      /** The last commit, read first; every condition was tested against it. */
      commit: string;
      /** What the PR still waits for, every condition's lines in list order. */
      waits: string[];
      /** #321: the PR's head branch. */
      branch: string;
    };

/**
 * Checks an open PR against every condition, all against its last commit. A PR
 * that isn't open is refused here, so pr:ready and pr:merge both refuse it.
 */
export async function checkPr(
  pr: number,
  github: PrReader,
  now: Date,
  conditions: Condition[] = CONDITIONS,
): Promise<Verdict> {
  const read = await github.pullRequest(pr);
  if (!read) return { pr, state: "missing" };
  const { commit, state, branch } = read;
  if (state !== "open") return { pr, state, commit };
  const waits: string[] = [];
  for (const condition of conditions)
    waits.push(...(await condition.waits({ pr, commit, now, github })));
  return { pr, state, commit, waits, branch };
}
