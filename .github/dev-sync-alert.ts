// The dev sync alert (LCB-385): deploy/dev/tell.sh on the dev machine starts
// .github/workflows/dev-sync-alert.yml once the shared dev API's updater has failed for
// over an hour. This files one Linear issue for the streak through the CI alert's fileOnce:
//   node .github/dev-sync-alert.ts            files it (REASON, SINCE, API, SERVED,
//                                             LINEAR_API_KEY), from main only
//   node .github/dev-sync-alert.ts --dry-run  prints the GraphQL, sends nothing
// The title never changes, so while the issue is open a new streak adds nothing.
import { dryRun, fileOnce, LABELS, linear, type Issue, type Send } from "./ci-failure-alert.ts";

const TITLE = "The dev API sync has been failing for over an hour";
const GUIDE =
  "https://github.com/Local-Cardboard/localcardboard-api/blob/main/docs/agents/local-dev.md";

// What tell.sh sends: the last run's stop line, when the failures began, and two API commits.
export type Streak = { reason: string; since: string; api: string; served: string };

/** Files `streak` unless an open issue has the title, and says what it did. */
export async function fileStreak(streak: Streak, send: Send): Promise<string> {
  return fileOnce(TITLE, LABELS, (before) => describe(streak, before), send);
}

// The shape of Linear's Agent finding template, as the CI alert writes it.
function describe(streak: Streak, before: Issue | undefined): string {
  return `**What's wrong:** Every run of the dev API updater has failed since ${streak.since}. The last one stopped with \`${streak.reason}\`. The dev API still serves API commit \`${streak.served}\`, while \`main\` offers \`${streak.api}\`.${before ? ` The same alert was filed before as [${before.identifier}](${before.url}), now closed.` : ""}

**Why it matters:** Web changes tested against the shared dev API meet an old build, and the updater fails again every five minutes.

**Done when:** A run of \`lcb-dev-sync.service\` succeeds, or the timer is paused on purpose with the reason recorded here.

**Found while:** Dev sync alert, after an hour of failed runs on the dev machine. Filed by: GitHub Actions (\`.github/workflows/dev-sync-alert.yml\`)

+++ Agent notes

- Guide: [keep the dev API in sync with web](${GUIDE}#keep-the-dev-api-in-sync-with-web). A contract change needs [a recorded check](${GUIDE}#check-a-changed-contract).
- Evidence: \`journalctl --user -u lcb-dev-sync.service -n 30\` on the dev machine.
- Related: LCB-385${before ? `, ${before.identifier}` : ""}.

+++`;
}

export async function file(env: NodeJS.ProcessEnv, dry: boolean): Promise<number> {
  // ci-alerts is open to main alone. A run from another ref may carry an edited workflow.
  if (!dry && env.GITHUB_REF !== "refs/heads/main") {
    console.log(`::error::Only a run from main files the alert, not ${env.GITHUB_REF ?? "none"}.`);
    return 1;
  }
  const key = env.LINEAR_API_KEY ?? "";
  if (!dry && !key) {
    console.log("::error::LINEAR_API_KEY is missing. It lives only in the ci-alerts environment.");
    return 1;
  }
  const streak: Streak = {
    reason: env.REASON ?? "",
    since: env.SINCE ?? "",
    api: env.API ?? "",
    served: env.SERVED ?? "",
  };
  try {
    console.log(`::notice::${await fileStreak(streak, dry ? dryRun : linear(key))}`);
    return 0;
  } catch (error) {
    console.log(`::error::${(error as Error).message}`);
    return 1;
  }
}

if (import.meta.main) {
  const flag = process.argv.slice(2);
  if (flag.length === 0 || (flag.length === 1 && flag[0] === "--dry-run")) {
    process.exitCode = await file(process.env, flag[0] === "--dry-run");
  } else {
    console.log("Usage: node .github/dev-sync-alert.ts [--dry-run]");
    process.exitCode = 2;
  }
}
