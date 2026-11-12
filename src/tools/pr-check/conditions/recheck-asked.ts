import { REVIEWERS, US, type Reviewer } from "../reviewers";
import type { Condition } from "../types";

// #348: a re-check asked for and not yet read holds the merge (spec #311, "A
// ticket's PR"). A request is a PR comment of ours whose whole body is the
// reviewer's request; only the newest counts, and only once it was posted after the
// last commit was pushed. GitHub gives no time for the push itself, so the boundary
// is one that can't be later than it: the commit's own date, made before the push,
// unless that date is after pushedAt (GitHub's first check, a moment after the
// push), which shows the committing machine's clock is ahead; then, and when there
// is no commit date, it is pushedAt less SLACK. A request made between a commit and
// its push, or in the slack, counts too and holds the PR until the reviewer reads
// the last commit; ask again then.
const SLACK = 2 * 60 * 1000;

export function recheckAskedOf(reviewers: Reviewer[]): Condition {
  return {
    name: "re-checks asked for",
    async waits({ pr, commit, github }) {
      const comments = await github.comments(pr);
      let pushed: Promise<Date | null> | undefined; // read once, and only for a request
      const waits: string[] = [];
      for (const reviewer of reviewers) {
        const asked = comments
          .filter((c) => c.author === US && c.body.trim() === reviewer.request)
          .at(-1);
        if (!asked) continue;
        // Neither time known: every request counts, erring toward the wait.
        const before = await (pushed ??= pushBoundary(
          github.committedAt(commit),
          github.pushedAt(commit),
        ));
        if (before && new Date(asked.createdAt) <= before) continue;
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

/** A time no later than the commit's push, from what GitHub knows, or null. */
async function pushBoundary(
  committedAt: Promise<Date | null>,
  pushedAt: Promise<Date | null>,
): Promise<Date | null> {
  const [committed, pushed] = await Promise.all([committedAt, pushedAt]);
  if (committed && (!pushed || committed <= pushed)) return committed;
  return pushed ? new Date(pushed.getTime() - SLACK) : null;
}
