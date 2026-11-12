import { CONDITIONS } from "./conditions";
import type { Condition, PrReader } from "./types";

export type Verdict = {
  pr: number;
  /** The last commit, read first; every condition was tested against it. */
  commit: string;
  /** What the PR still waits for, every condition's lines in list order. */
  waits: string[];
};

/** Checks a PR against every condition, all against its last commit. */
export async function checkPr(
  pr: number,
  github: PrReader,
  now: Date,
  conditions: Condition[] = CONDITIONS,
): Promise<Verdict> {
  const commit = await github.lastCommit(pr);
  const waits: string[] = [];
  for (const condition of conditions)
    waits.push(...(await condition.waits({ pr, commit, now, github })));
  return { pr, commit, waits };
}
