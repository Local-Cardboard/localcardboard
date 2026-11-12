import { isDocPr } from "../doc-pr";
import type { Condition, PrComment, Subject } from "../types";

// On a ticket PR, a review of ours is recorded, and one names the last commit
// whenever no outside reviewer has read that commit; a doc PR needs none (spec #311,
// "The check-and-merge script", "What the merge needs", "A doc PR").
//
// A review of ours is recorded as a PR comment by our bot whose first line is
//   Our review: Sol read <full commit>
//   Our review: a fresh Claude thread read <full commit>
// written exactly so, the commit as all 40 characters (capitals are taken too).
// pr-ready.ts's usage comment says the same, for the session that writes it.
export const OUR_BOT = "lcb-claude[bot]";
const RECORD = /^Our review: (?:Sol|a fresh Claude thread) read ([0-9a-fA-F]{40})\s*$/;

/** The commit a review of ours read, from a comment of our bot's; null otherwise. */
export function reviewedCommit(comment: PrComment): string | null {
  if (comment.author !== OUR_BOT) return null;
  return RECORD.exec(comment.body.split("\n")[0] ?? "")?.[1]?.toLowerCase() ?? null;
}

/**
 * The last commit each outside reviewer (Greptile, CodeRabbit) read on this PR.
 * #331 supplies the real answer: until it is joined, no outside reviewer counts as
 * having read anything, so a ticket PR always needs a review of ours of its last
 * commit. That only ever asks for more, never lets a PR through early.
 */
export async function lastCommitsOutsideReviewersRead(): Promise<string[]> {
  return [];
}

/** The condition, with how to learn what the outside reviewers last read. */
export function ourReviewCondition(
  outsideRead: (subject: Subject) => Promise<string[]> = lastCommitsOutsideReviewersRead,
): Condition {
  return {
    name: "our own review",
    async waits(subject) {
      const { pr, commit, github } = subject;
      if (isDocPr(await github.changedFiles(pr))) return [];
      const short = commit.slice(0, 7);
      const reviewed = (await github.comments(pr)).map(reviewedCommit).filter((c) => c !== null);
      const how = `recorded on the PR as "Our review: Sol read ${commit}"`;
      if (reviewed.length === 0) return [`a review of ours of ${short}, ${how}`];
      if (reviewed.includes(commit) || (await outsideRead(subject)).includes(commit)) return [];
      const last = reviewed.at(-1)!.slice(0, 7);
      return [
        `a review of ours of ${short}: ours last read ${last}, and no outside reviewer has read ${short}; ${how}`,
      ];
    },
  };
}

export const ourReview = ourReviewCondition();
