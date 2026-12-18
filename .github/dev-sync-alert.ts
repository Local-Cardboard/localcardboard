// The dev sync alert (LCB-385): deploy/dev/tell.sh on the dev machine starts
// .github/workflows/dev-sync-alert.yml once the shared dev API's updater has failed for
// over an hour. This files one Linear issue for the streak:
//   node .github/dev-sync-alert.ts            files it (REASON, SINCE, API, SERVED,
//                                             LINEAR_API_KEY), from main only
//   node .github/dev-sync-alert.ts --dry-run  prints the GraphQL, sends nothing
// The title never changes, so while the issue is open a new streak adds nothing.

// LCB's IDs, checked by name with Linear's MCP tools on Nov 30, 2026: an ID outlives a
// rename, and a deleted one makes Linear refuse the issue, which fails the job.
const LINEAR = "https://api.linear.app/graphql";
const TEAM = "84f7db38-ff6d-42a0-a87a-40090dc41845"; // LCB
const TRIAGE = "b909cdf1-b30b-47aa-ad31-e1c764eebe35"; // Triage
const LABELS = [
  "6de5a7a3-fb5a-4334-82e4-b02f08a741b5", // Bug (Type)
  "10f0f46f-a69b-4044-989b-62e977d0765b", // tooling (Area)
  "66849860-6faa-48d0-a798-7cb07c4ac24a", // backend (Visibility)
];
const CLOSED = ["completed", "canceled", "duplicate"];

const SEARCH = `query Search($team: ID!, $title: String!) {
  issues(filter: { team: { id: { eq: $team } }, title: { eq: $title } }, includeArchived: true, first: 50) {
    nodes { id identifier url createdAt state { type } }
  }
}`;
const CREATE = `mutation Create($input: IssueCreateInput!) {
  issueCreate(input: $input) { success issue { id identifier url } }
}`;
const RELATE = `mutation Relate($input: IssueRelationCreateInput!) {
  issueRelationCreate(input: $input) { success }
}`;

type Issue = {
  id: string;
  identifier: string;
  url: string;
  createdAt: string;
  state: { type: string };
};
type Send = (query: string, variables: Record<string, unknown>) => Promise<unknown>;

const TITLE = "The dev API sync has been failing for over an hour";
const GUIDE =
  "https://github.com/Local-Cardboard/localcardboard-api/blob/main/docs/agents/local-dev.md";

// What tell.sh sends: the last run's stop line, when the failures began, and two API commits.
export type Streak = { reason: string; since: string; api: string; served: string };

/** Files `streak` unless an open issue has the title, and says what it did. */
export async function fileStreak(streak: Streak, send: Send): Promise<string> {
  const issues = await search(send);
  const open = issues.find((issue) => !CLOSED.includes(issue.state.type));
  if (open)
    return `${open.identifier} is open for this failure, so this run adds nothing: ${open.url}`;
  const [before] = issues.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  return fileIssue(streak, before, send);
}

async function search(send: Send): Promise<Issue[]> {
  const { issues } = (await send(SEARCH, { team: TEAM, title: TITLE })) as {
    issues: { nodes: Issue[] };
  };
  return issues.nodes;
}

async function fileIssue(streak: Streak, before: Issue | undefined, send: Send): Promise<string> {
  const input = {
    teamId: TEAM,
    stateId: TRIAGE,
    labelIds: LABELS,
    title: TITLE,
    description: describe(streak, before),
  };
  const { issueCreate } = (await send(CREATE, { input })) as {
    issueCreate: {
      success: boolean;
      issue: { id: string; identifier: string; url: string } | null;
    };
  };
  if (!issueCreate.success || !issueCreate.issue)
    throw new Error("Linear didn't create the issue.");
  const filed = issueCreate.issue;
  if (before) {
    const relation = { issueId: filed.id, relatedIssueId: before.id, type: "related" };
    const { issueRelationCreate } = (await send(RELATE, { input: relation })) as {
      issueRelationCreate: { success: boolean };
    };
    if (!issueRelationCreate.success) {
      throw new Error(
        `Filed ${filed.identifier}, but Linear didn't link it to ${before.identifier}.`,
      );
    }
    return `Filed ${filed.identifier}, linked to ${before.identifier}, closed before: ${filed.url}`;
  }
  return `Filed ${filed.identifier}: ${filed.url}`;
}

function linear(key: string, post: typeof fetch = fetch): Send {
  return async (query, variables) => {
    const response = await post(LINEAR, {
      method: "POST",
      headers: { Authorization: key, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await response.json().catch(() => null)) as {
      data?: unknown;
      errors?: { message: string; extensions?: { code?: string } }[];
    } | null;
    const messages = body?.errors?.map((error) => error.message).join("; ");
    const refused =
      response.status === 401 ||
      response.status === 403 ||
      body?.errors?.some((error) => error.extensions?.code === "AUTHENTICATION_ERROR");
    if (refused) {
      throw new Error(
        `Linear rejected LINEAR_API_KEY (HTTP ${response.status}): ${messages ?? "no reason given"}.`,
      );
    }
    // Linear answers a refused query with HTTP 200 and an errors field.
    if (messages)
      throw new Error(`Linear answered with errors (HTTP ${response.status}): ${messages}.`);
    if (!response.ok || !body?.data)
      throw new Error(`Linear answered HTTP ${response.status} with no data.`);
    return body.data;
  };
}

// Prints each request instead of sending it, as if LCB had no issue by that name.
const dryRun: Send = async (query, variables) => {
  console.log(JSON.stringify({ query, variables }, null, 2));
  return query === SEARCH
    ? { issues: { nodes: [] } }
    : { issueCreate: { success: true, issue: { id: "", identifier: "LCB-?", url: "(dry run)" } } };
};

// The shape of Linear's Agent finding template.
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
