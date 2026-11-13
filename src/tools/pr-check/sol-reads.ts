import { reviewedCommit } from "./conditions/our-review";
import type { PrComment } from "./types";

// #361: docs/agents/pull-requests.md allows three Sol threads a ticket. pr:ready
// counts Sol's records on the PR and says when that cap is passed. It is a note,
// not a condition: it holds nothing, so pr:merge (which never calls this) merges a
// ready PR whatever the count.

const CAP = 3;

/** One of Sol's records: a review record of ours whose first line names Sol. */
export const isSolRead = (comment: PrComment) =>
  reviewedCommit(comment) !== null && comment.body.startsWith("Our review: Sol read ");

/** The note pr:ready prints after its other lines, or null within the cap. */
export function solReadsNote(comments: PrComment[]): string | null {
  const reads = comments.filter(isSolRead).length;
  return reads > CAP ? `Sol has read this PR ${reads} times; the cap is three` : null;
}
