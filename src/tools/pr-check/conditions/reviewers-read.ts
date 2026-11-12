import { REVIEWERS, type Reviewer } from "../reviewers";
import type { Condition } from "../types";

// Each outside reviewer in use has read the PR at least once (spec #311, "What the
// merge needs"). Its latest review may be of an earlier commit: a review of ours
// covers the commits after it (#317).
export function readBy(reviewers: Reviewer[]): Condition {
  return {
    name: "outside reviewers",
    async waits({ pr, github }) {
      const waits: string[] = [];
      for (const reviewer of reviewers) {
        const read = await reviewer.lastRead(pr, github);
        if (read.commit === null) waits.push(`${reviewer.name} to review the PR: ${read.why}`);
      }
      return waits;
    },
  };
}

export const reviewersRead = readBy(REVIEWERS);
