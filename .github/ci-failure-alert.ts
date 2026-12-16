// The CI failure alert (decision 152, LCB-202): when a job on main or in a scheduled run
// fails or runs past its timeout, file one Linear issue in LCB's Triage per distinct
// failure. .github/workflows/ci-failure-alert.yml runs it in two jobs:
//   node .github/ci-failure-alert.ts name           names the failure in this run from
//                                                   GitHub's records (gh, GH_TOKEN), of
//                                                   the job JOB names when it's set
//   node .github/ci-failure-alert.ts file           files it (FAILURE, LINEAR_API_KEY)
//   node .github/ci-failure-alert.ts file --dry-run prints the GraphQL, sends nothing
// The name is the issue's title. While an issue with that title is open, the same failure
// adds nothing, not even a comment (docs/agents/linear.md).
// That filing step is fileOnce. Another script can import it and file with its own labels.
// It lives beside its workflow, not in src: it never runs in the app, and code in src/
// may not call fetch directly (oxlint.config.ts), while the app's HTTP client only reads.
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";

// GitHub's records of a run, as its REST API gives them.
type Step = { name: string; conclusion: string | null; started_at: string | null };
type Job = {
  id: number;
  name: string;
  html_url: string;
  conclusion: string | null;
  steps?: Step[];
};
type Run = { name: string; html_url: string; event: string; head_branch: string; head_sha: string };

type Reader = { annotations(jobId: number): string[]; log(jobId: number): string };

export type Failure = {
  title: string;
  timedOut: boolean;
  workflow: string;
  job: string;
  step: string | null;
  test: string | null;
  runUrl: string;
  jobUrl: string;
  event: string;
  branch: string;
  sha: string;
};

type Verdict = { file: true; failure: Failure } | { file: false; reason: string };

// A job that hits its timeout ends cancelled, as one cancelled by hand or by a newer run
// in its concurrency group does. Only a timeout leaves this annotation on the job: "The
// job has exceeded the maximum execution time of 1h0m0s" (job 142304370299). A newer run
// leaves "Canceling since a higher priority waiting request for CI-refs/heads/main exists".
const TIMEOUT = /^The job has exceeded the maximum execution time of /;
const ANSI = /\x1b\[[0-9;]*m/g;
// Vitest's summary line for a failed test: ` FAIL  test/file.test.ts > describe > it`.
const VITEST_FAIL = /^\s*FAIL\s+(\S.*?)\s*$/;

const FAILED = ["failure", "cancelled", "timed_out"];

// A workflow with several jobs to report, as the nightly run has, names each in a call of its
// own: with no name, every call would pick the same first failed job.
export function nameFailure(run: Run, jobs: Job[], read: Reader, only?: string): Verdict {
  const job = only
    ? jobs.find((found) => found.name === only)
    : jobs.find((found) => FAILED.includes(found.conclusion ?? ""));
  if (!job || !FAILED.includes(job.conclusion ?? "")) {
    return {
      file: false,
      reason: `${only ?? "No job"} in ${run.html_url} didn't fail or time out.`,
    };
  }
  const timedOut =
    job.conclusion === "timed_out" ||
    (job.conclusion === "cancelled" && timeoutNoted(read, job.id));
  if (job.conclusion === "cancelled" && !timedOut) {
    return { file: false, reason: `${job.name} was cancelled before its timeout: ${job.html_url}` };
  }
  const step =
    job.steps?.find(
      (found) => found.conclusion === "failure" || found.conclusion === "cancelled",
    ) ?? null;
  const test = step && !timedOut ? firstFailingTest(readLog(read, job.id), step.started_at) : null;
  const parts = [run.name, job.name, step?.name, test].filter(Boolean).join(" / ");
  return {
    file: true,
    failure: {
      title: `${timedOut ? "CI timeout" : "CI failure"}: ${parts}`,
      timedOut,
      workflow: run.name,
      job: job.name,
      step: step?.name ?? null,
      test,
      runUrl: run.html_url,
      jobUrl: job.html_url,
      event: run.event,
      branch: run.head_branch,
      sha: run.head_sha,
    },
  };
}

// Annotations GitHub won't hand over can't show that a newer run cancelled the job. The
// callers skip a run cancelled as a whole, so a job cancelled on its own most likely hit
// its timeout, and it's filed as one.
function timeoutNoted(read: Reader, jobId: number): boolean {
  try {
    return read.annotations(jobId).some((note) => TIMEOUT.test(note));
  } catch {
    return true;
  }
}

// A log GitHub won't hand over names no test, so the failure is filed by its step.
function readLog(read: Reader, jobId: number): string {
  try {
    return read.log(jobId);
  } catch {
    return "";
  }
}

// The first test Vitest reports failed after the step started. Each line of a job's log
// starts with its time, to the 100 nanoseconds; a step's start is to the second.
function firstFailingTest(log: string, since: string | null): string | null {
  const start = since ? Math.floor(Date.parse(since) / 1000) * 1000 : 0;
  for (const line of log.replace(ANSI, "").split("\n")) {
    const at = Date.parse(`${line.slice(0, 19)}Z`);
    const test = VITEST_FAIL.exec(line.slice(line.indexOf(" ") + 1))?.[1];
    if (test && at >= start) return test;
  }
  return null;
}

// LCB's IDs, checked by name with Linear's MCP tools on Nov 30, 2026: an ID outlives a
// rename, and a deleted one makes Linear refuse the issue, which fails the job.
const LINEAR = "https://api.linear.app/graphql";
const TEAM = "84f7db38-ff6d-42a0-a87a-40090dc41845"; // LCB
const TRIAGE = "b909cdf1-b30b-47aa-ad31-e1c764eebe35"; // Triage
// The CI alert's labels. Another script that files through fileOnce passes its own.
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

export type Issue = {
  id: string;
  identifier: string;
  url: string;
  createdAt: string;
  state: { type: string };
};
export type Send = (query: string, variables: Record<string, unknown>) => Promise<unknown>;

/** Files `failure` unless an open issue has its name, and says what it did. */
export async function fileFailure(failure: Failure, send: Send): Promise<string> {
  return fileOnce(failure.title, LABELS, (before) => describe(failure, before), send);
}

/**
 * Files one issue in LCB's Triage with `title` and `labels`, unless an open issue has that
 * title, and says what it did. When closed issues have the title, the new one links to the
 * newest of them. `writeDescription` writes the text from that closed issue, or from none.
 */
export async function fileOnce(
  title: string,
  labels: string[],
  writeDescription: (before: Issue | undefined) => string,
  send: Send,
): Promise<string> {
  const issues = await search(title, send);
  const open = issues.find((issue) => !CLOSED.includes(issue.state.type));
  if (open)
    return `${open.identifier} is open for this failure, so this run adds nothing: ${open.url}`;
  const [before] = issues.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  return fileIssue(title, labels, writeDescription(before), before, send);
}

async function search(title: string, send: Send): Promise<Issue[]> {
  const { issues } = (await send(SEARCH, { team: TEAM, title })) as {
    issues: { nodes: Issue[] };
  };
  return issues.nodes;
}

async function fileIssue(
  title: string,
  labels: string[],
  description: string,
  before: Issue | undefined,
  send: Send,
): Promise<string> {
  const input = {
    teamId: TEAM,
    stateId: TRIAGE,
    labelIds: labels,
    title,
    description,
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

// The shape of Linear's Agent finding template, which the shared Linear guide names
// (docs/agents/linear.md links it).
function describe(failure: Failure, before: Issue | undefined): string {
  const { workflow, job, step, test } = failure;
  const what = failure.timedOut ? "ran past its timeout" : "failed";
  return `**What's wrong:** The ${job} job of ${workflow} ${what}${step ? ` in the step ${step}` : ""}${test ? `, first at the test \`${test}\`` : ""}, on a \`${failure.event}\` run of \`${failure.branch}\`.${before ? ` The same failure was filed before as [${before.identifier}](${before.url}), now closed.` : ""}

**Why it matters:** ${workflow} guards \`main\`. Until this is fixed, each of its runs on \`main\` or on its schedule goes red the same way, and a new break is easier to miss.

**Done when:** A new run of ${workflow} on \`main\` passes the ${job} job.

**Found while:** CI failure alert, run ${failure.runUrl}. Filed by: GitHub Actions (\`.github/workflows/ci-failure-alert.yml\`)

+++ Agent notes

- Evidence: job ${failure.jobUrl}, commit ${failure.sha}. Failing step: ${step ?? "none recorded"}. First failing test: ${test ?? "none named in the job's log"}.
- Related: decision 152, LCB-202${before ? `, ${before.identifier}` : ""}.

+++`;
}

export function linear(key: string, post: typeof fetch = fetch): Send {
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
export const dryRun: Send = async (query, variables) => {
  console.log(JSON.stringify({ query, variables }, null, 2));
  return query === SEARCH
    ? { issues: { nodes: [] } }
    : { issueCreate: { success: true, issue: { id: "", identifier: "LCB-?", url: "(dry run)" } } };
};

// Each read of GitHub's records gets 30 s. The name job reads at most three times: the run,
// its jobs, then one job's annotations or its log. So three stalled reads end in 90 s, well
// inside the job's 3 minutes, and the file job still files. A read that runs out of time
// fails like any other failed read, and the failure is named with what was read.
const READ_MS = 30_000;

type Exec = (
  file: string,
  args: string[],
  options: ExecFileSyncOptionsWithStringEncoding,
) => string;

function gh(exec: Exec, path: string, ...flags: string[]): string {
  try {
    return exec("gh", ["api", ...flags, path], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      // A job's log can run to tens of megabytes.
      maxBuffer: 256 * 1024 * 1024,
      timeout: READ_MS,
      // A stalled gh can't ignore SIGKILL, so the read ends on time.
      killSignal: "SIGKILL",
    });
  } catch (error) {
    console.log(
      `::warning::Couldn't read ${path} from GitHub, so the failure is named with less detail: ${(error as Error).message}`,
    );
    throw error;
  }
}

function readJson<T>(exec: Exec, path: string): T | null {
  try {
    return JSON.parse(gh(exec, path)) as T;
  } catch {
    return null;
  }
}

/** Names the failure in this run from GitHub's records, and hands it to the file job. */
export function name(env: NodeJS.ProcessEnv, exec: Exec = execFileSync): Verdict {
  const runs = `repos/${env.GITHUB_REPOSITORY}/actions`;
  // Without GitHub's record of the run, the runner's variables name it. A called workflow
  // gets its caller's, so GITHUB_WORKFLOW is the run's name and the title stays the same.
  const run = readJson<Run>(exec, `${runs}/runs/${env.GITHUB_RUN_ID}`) ?? {
    name: env.GITHUB_WORKFLOW ?? "",
    html_url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
    event: env.GITHUB_EVENT_NAME ?? "",
    head_branch: env.GITHUB_REF_NAME ?? "",
    head_sha: env.GITHUB_SHA ?? "",
  };
  // Without the run's jobs, the job the caller asked about is filed as failed, with no step.
  const listed = readJson<{ jobs: Job[] }>(
    exec,
    `${runs}/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT ?? 1}/jobs?per_page=100`,
  );
  const jobs = listed?.jobs ?? [
    { id: 0, name: env.JOB || "Unknown job", html_url: run.html_url, conclusion: "failure" },
  ];
  const reader: Reader = {
    annotations: (id) =>
      (
        JSON.parse(
          gh(exec, `repos/${env.GITHUB_REPOSITORY}/check-runs/${id}/annotations?per_page=100`),
        ) as {
          message: string;
        }[]
      ).map((annotation) => annotation.message),
    // Vitest colours its output, and gh refuses to print colour codes unless told to.
    log: (id) => gh(exec, `${runs}/jobs/${id}/logs`, "--allow-escape-sequences"),
  };
  const verdict = nameFailure(run, jobs, reader, env.JOB || undefined);
  const failure = verdict.file ? JSON.stringify(verdict.failure) : "";
  const key = verdict.file
    ? createHash("sha256").update(verdict.failure.title).digest("hex").slice(0, 16)
    : "";
  if (env.GITHUB_OUTPUT)
    appendFileSync(env.GITHUB_OUTPUT, `file=${verdict.file}\nkey=${key}\nfailure=${failure}\n`);
  console.log(
    verdict.file
      ? `Failure: ${verdict.failure.title}\n${failure}`
      : `Nothing to file. ${verdict.reason}`,
  );
  return verdict;
}

async function file(env: NodeJS.ProcessEnv, dry: boolean): Promise<number> {
  const failure = JSON.parse(env.FAILURE ?? "") as Failure;
  const key = env.LINEAR_API_KEY ?? "";
  if (!dry && !key) {
    console.log(
      "::error::LINEAR_API_KEY is missing, so the failure can't be filed in Linear. It lives only in the ci-alerts environment, which only main may use.",
    );
    return 1;
  }
  try {
    const send = dry ? dryRun : linear(key);
    const filed = await fileFailure(failure, send);
    console.log(`::notice::${filed}`);
    return 0;
  } catch (error) {
    console.log(`::error::${(error as Error).message}`);
    return 1;
  }
}

if (import.meta.main) {
  const [command, flag] = process.argv.slice(2);
  if (command === "name" && !flag) name(process.env);
  else if (command === "file" && (!flag || flag === "--dry-run")) {
    process.exitCode = await file(process.env, flag === "--dry-run");
  } else {
    console.log("Usage: node .github/ci-failure-alert.ts name | file [--dry-run]");
    process.exitCode = 2;
  }
}
