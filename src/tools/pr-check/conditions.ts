import { behindMain } from "./conditions/behind-main";
import { ci } from "./conditions/ci";
import { closingWords } from "./conditions/closing-words"; // #319
import { answeredFor, findingsAnswered } from "./conditions/findings-answered";
import { ourReview, ourReviewCondition } from "./conditions/our-review";
import { readBy, reviewersRead } from "./conditions/reviewers-read";
import { recheckAsked, recheckAskedOf } from "./conditions/recheck-asked"; // #348
import { outsideReads, REVIEWERS, type Reviewer } from "./reviewers"; // #320
import { questions } from "./conditions/questions"; // #318
import { ronnyOk } from "./conditions/ronny-ok"; // #318
import type { Condition } from "./types";

// Every condition a merge needs, checked in this order. A new condition is one
// module in conditions/, its test file in test/pr-check/, and one line here.
export const CONDITIONS: Condition[] = [
  ci,
  reviewersRead, // #331
  findingsAnswered, // #331
  recheckAsked, // #348
  ourReview, // #317
  behindMain, // #317
  // #318
  ronnyOk,
  questions,
  closingWords, // #319
];

/**
 * #320: CONDITIONS with the named outside reviewers dropped ("reviewer out", spec
 * #311, "A reviewer that can't review"): they needn't have read the PR, their
 * findings needn't be answered, a re-check asked of them isn't waited for (#348),
 * and their reads don't count for our own review.
 */
export function conditionsWithout(out: Reviewer[]): Condition[] {
  if (out.length === 0) return CONDITIONS;
  const left = REVIEWERS.filter((reviewer) => !out.includes(reviewer));
  const swap = new Map<Condition, Condition>([
    [reviewersRead, readBy(left)],
    [findingsAnswered, answeredFor(left)],
    [recheckAsked, recheckAskedOf(left)], // #348
    [ourReview, ourReviewCondition(({ pr, github }) => outsideReads(pr, github, left))],
  ]);
  return CONDITIONS.map((condition) => swap.get(condition) ?? condition);
}
