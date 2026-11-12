import type { CheckRun, Condition } from "../types";

// CI finished and passed on the PR's last commit (spec #311, "The check-and-merge
// script"). Still running 30 minutes after the push, the report says so, so the
// session tells Ronny in chat.
export const LATE_AFTER_MINUTES = 30;

export const ci: Condition = {
  name: "CI",
  async waits({ commit, now, github }) {
    const short = commit.slice(0, 7);
    const run = latest((await github.checkRuns(commit)).filter(isCi));
    if (run?.status === "completed") {
      if (run.conclusion === "success") return [];
      return [`CI to pass on ${short}: it ended ${run.conclusion ?? "without a conclusion"}`];
    }
    const wait = run ? `CI to finish on ${short}` : `CI to start on ${short}`;
    const pushedAt = await github.pushedAt(commit);
    const minutes = pushedAt && Math.floor((now.getTime() - pushedAt.getTime()) / 60_000);
    if (minutes !== null && minutes >= LATE_AFTER_MINUTES)
      return [`${wait}: still not done ${minutes} minutes after the push; tell Ronny in chat`];
    return [wait];
  },
};

/** Our one workflow's one job (CLAUDE.md, "Keep CI to one workflow and one job"). */
function isCi(run: CheckRun) {
  return run.name === "CI" && run.app === "github-actions";
}

/** The run started last, so a rerun on the same commit counts over the first try. */
export function latest(runs: CheckRun[]) {
  return runs.reduce<CheckRun | undefined>(
    (last, run) => (!last || (run.startedAt ?? "") > (last.startedAt ?? "") ? run : last),
    undefined,
  );
}
