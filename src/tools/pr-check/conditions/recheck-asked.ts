import { REVIEWERS, US, type Reviewer } from "../reviewers";
import type { Condition } from "../types";

// #348: a re-check asked for and not yet read holds the merge (spec #311, "A
// ticket's PR"). A request is a PR comment of ours whose whole body is the
// reviewer's request; only the newest counts, and only once it was posted after the
// last commit was pushed. Neither time GitHub gives for that is the push itself: the
// commit's own date is set where it was made, before the push but by that machine's
// clock, and pushedAt is when GitHub's first check started, a moment after. The
// earlier of the two is used, so neither a clock ahead nor a slow check can skip a
// request made after the push. A request made between a commit and its push counts
// too and holds the PR until the reviewer reads the last commit; ask again then.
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
        const before = await (pushed ??= earliest(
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

/** The earlier of the times that are known, or null when none is. */
async function earliest(...times: Promise<Date | null>[]): Promise<Date | null> {
  const known = (await Promise.all(times)).filter((time) => time !== null);
  return known.length === 0 ? null : new Date(Math.min(...known.map((time) => time.getTime())));
}
