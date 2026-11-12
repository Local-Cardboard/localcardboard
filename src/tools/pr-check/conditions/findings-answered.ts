import { REVIEWERS, US, type Reviewer } from "../reviewers";
import type { Condition } from "../types";

// Every finding of an outside reviewer has a later reply from us in its thread
// (spec #311, "The check-and-merge script"). A finding is a review thread the
// reviewer started; GitHub gives every reply in a thread the thread's first comment
// as in_reply_to_id. A reviewer's answer to our reply asks for none: CodeRabbit
// answers each reply with an acknowledgement (PR #329).
export function answeredFor(reviewers: Reviewer[]): Condition {
  return {
    name: "outside findings answered",
    async waits({ pr, github }) {
      const comments = await github.reviewComments(pr);
      const waits: string[] = [];
      for (const finding of comments) {
        if (finding.inReplyTo !== null) continue;
        const reviewer = reviewers.find((r) => r.login === finding.author);
        if (!reviewer) continue;
        const answered = comments.some(
          (reply) =>
            reply.author === US &&
            reply.inReplyTo === finding.id &&
            reply.createdAt > finding.createdAt,
        );
        if (!answered) waits.push(`a reply from us to ${reviewer.name}'s comment ${finding.url}`);
      }
      return waits;
    },
  };
}

export const findingsAnswered = answeredFor(REVIEWERS);
