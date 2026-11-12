import { REVIEWERS, US, type Reviewer } from "../reviewers";
import type { Condition } from "../types";

// #348: a re-check asked for and not yet read holds the merge (spec #311, "A
// ticket's PR"). A request is a PR comment of ours whose whole body is the
// reviewer's request; only the newest counts, and only once it was posted after the
// last commit. The commit's committer date stands for its push: GitHub keeps no push
// time on a commit, and a commit is made before it is pushed, so the date is never
// late enough to miss a request. A request made between a commit and its push counts
// too and holds the PR until the reviewer reads the last commit; ask again then.
export function recheckAskedOf(reviewers: Reviewer[]): Condition {
  return {
    name: "re-checks asked for",
    async waits({ pr, commit, github }) {
      const comments = await github.comments(pr);
      let committed: Promise<Date | null> | undefined; // read once, and only for a request
      const waits: string[] = [];
      for (const reviewer of reviewers) {
        const asked = comments
          .filter((c) => c.author === US && c.body.trim() === reviewer.request)
          .at(-1);
        if (!asked) continue;
        // No committer date: every request counts, erring toward the wait.
        const pushed = await (committed ??= github.committedAt(commit));
        if (pushed && new Date(asked.createdAt) <= pushed) continue;
        const read = await reviewer.lastRead(pr, github);
        if (read.commit === commit) continue;
        waits.push(
          `${reviewer.name} to read ${commit.slice(0, 7)}: a re-check asked for at ${asked.createdAt} (${asked.url})`,
        );
      }
      return waits;
    },
  };
}

export const recheckAsked = recheckAskedOf(REVIEWERS);
