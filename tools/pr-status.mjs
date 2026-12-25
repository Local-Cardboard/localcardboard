#!/usr/bin/env node
// Fetches PR mergeability, check rollup, unresolved review threads, and the latest main
// ci.yml push run in one GitHub GraphQL request (instead of 4-6 sequential gh calls).
//
//   tools/pr-status.mjs [<pr-number>] [--main]
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";

const MAIN_FRAGMENT = `
defaultBranchRef {
  name
  target {
    ... on Commit {
      oid
      checkSuites(last: 50) {
        pageInfo { hasPreviousPage }
        nodes {
          status conclusion createdAt
          branch { name }
          workflowRun { databaseId event url file { path } }
        }
      }
    }
  }
}`;

const PR_FIELDS = `
number title url state isDraft mergeable mergeStateStatus
baseRefName headRefName headRefOid reviewDecision
reviewThreads(first: 100) {
  totalCount pageInfo { hasNextPage }
  nodes {
    isResolved isOutdated path line
    comments(first: 1) { nodes { author { login } body url } }
  }
}
commits(last: 1) {
  nodes {
    commit {
      statusCheckRollup {
        state
        contexts(first: 100) {
          pageInfo { hasNextPage }
          nodes {
            ... on CheckRun { __typename name status conclusion detailsUrl }
            ... on StatusContext { __typename context state targetUrl }
          }
        }
      }
    }
  }
}`;

const QUERY_BY_NUMBER = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { ${MAIN_FRAGMENT} pullRequest(number: $number) { ${PR_FIELDS} } }
}`;
const QUERY_BY_BRANCH = `query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) { ${MAIN_FRAGMENT} pullRequests(headRefName: $branch, states: [OPEN], last: 1) { nodes { ${PR_FIELDS} } } }
}`;
const QUERY_MAIN_ONLY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { ${MAIN_FRAGMENT} }
}`;

const PENDING_STATUSES = new Set(["QUEUED", "IN_PROGRESS", "WAITING", "PENDING", "REQUESTED"]);
const FAILURE_CONCLUSIONS = new Set([
  "FAILURE",
  "TIMED_OUT",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "ERROR",
]);
const NEUTRAL_CONCLUSIONS = new Set(["SKIPPED", "NEUTRAL"]);

const errorMessage = (error) => (error instanceof Error ? error.message : String(error));

function runGhGraphql(query, vars) {
  const args = ["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}"];
  for (const [key, value] of Object.entries(vars)) {
    args.push(typeof value === "number" ? "-F" : "-f", `${key}=${value}`);
  }
  args.push("-f", `query=${query}`);
  let stdout;
  try {
    stdout = execFileSync("gh", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    const stderr =
      typeof error === "object" && error !== null && "stderr" in error
        ? String(error.stderr ?? "").trim()
        : "";
    throw new Error(stderr || errorMessage(error), { cause: error });
  }
  const parsed = JSON.parse(stdout);
  if (parsed.errors?.length) {
    throw new Error(parsed.errors.map((entry) => entry?.message ?? "GraphQL error").join("; "));
  }
  if (!parsed.data?.repository) throw new Error("GitHub returned no repository data");
  return parsed.data.repository;
}

function currentBranch() {
  try {
    return execFileSync("git", ["symbolic-ref", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    throw new Error("cannot determine current branch; pass a PR number or --main", {
      cause: error,
    });
  }
}

function formatMainLine(ref) {
  const branch = ref?.name ?? "main";
  const sha = ref?.target?.oid;
  const shortSha = sha ? sha.slice(0, 8) : "unknown";
  if (!sha) return `Main ${branch}@${shortSha}: unavailable`;

  const suites = ref.target.checkSuites;
  const matching = (suites?.nodes ?? [])
    .filter((suite) => {
      const run = suite?.workflowRun;
      return (
        run?.event === "push" &&
        run.file?.path === ".github/workflows/ci.yml" &&
        (!suite.branch?.name || suite.branch.name === branch)
      );
    })
    .toSorted(
      (a, b) =>
        String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")) ||
        Number(b.workflowRun?.databaseId ?? 0) - Number(a.workflowRun?.databaseId ?? 0),
    );

  const latest = matching[0];
  if (!latest) {
    const trunc = suites?.pageInfo?.hasPreviousPage ? " [suites truncated]" : "";
    return `Main ${branch}@${shortSha}: unavailable${trunc}`;
  }

  const { status = null, conclusion = null } = latest;
  const state =
    status === "COMPLETED" && conclusion === "SUCCESS"
      ? "pass"
      : status === "COMPLETED" && FAILURE_CONCLUSIONS.has(conclusion)
        ? "failure"
        : PENDING_STATUSES.has(status) && !conclusion
          ? "pending"
          : "unavailable";
  const detail = status ? ` (${status}/${conclusion ?? "none"})` : "";
  const url = latest.workflowRun?.url ? ` ${latest.workflowRun.url}` : "";
  return `Main ${branch}@${shortSha}: ${state}${detail}${url}`;
}

function normalizeCheck(node) {
  if (node?.__typename === "CheckRun") {
    const { status = "UNKNOWN", conclusion = null } = node;
    const bucket =
      status !== "COMPLETED"
        ? "pending"
        : conclusion === "SUCCESS"
          ? "passed"
          : NEUTRAL_CONCLUSIONS.has(conclusion)
            ? "neutral"
            : "failed";
    return { name: node.name ?? "(unnamed)", status, conclusion, bucket, url: node.detailsUrl };
  }
  if (node?.__typename === "StatusContext") {
    const state = node.state ?? "PENDING";
    const bucket =
      state === "SUCCESS"
        ? "passed"
        : state === "FAILURE" || state === "ERROR"
          ? "failed"
          : "pending";
    return {
      name: node.context ?? "(unnamed)",
      status: state,
      conclusion: state,
      bucket,
      url: node.targetUrl,
    };
  }
  return null;
}

function commentSnippet(body) {
  const parts = [];
  for (const raw of String(body ?? "").split(/\r?\n/)) {
    const cleaned = raw
      .replace(/<img[^>]*\balt="([^"]+)"[^>]*>/gi, "[$1]")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) continue;
    parts.push(cleaned);
    if (!/^\[[^\]]+\]$/.test(cleaned)) break;
  }
  const text = parts.join(" ");
  return text.length > 100 ? `${text.slice(0, 97)}...` : text;
}

function formatPrText(pr, defaultBranchRef) {
  const draft = pr.isDraft ? " DRAFT" : "";
  const review = pr.reviewDecision ? ` | Review: ${pr.reviewDecision}` : "";
  const lines = [
    `PR #${pr.number} [${pr.state}${draft}] ${pr.title}`,
    `URL: ${pr.url}`,
    `Branch: ${pr.headRefName} -> ${pr.baseRefName} (head ${pr.headRefOid.slice(0, 8)})`,
    `Merge: ${pr.mergeable} / ${pr.mergeStateStatus}${review}`,
  ];

  const rollup = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup;
  const checks = (rollup?.contexts?.nodes ?? []).map(normalizeCheck).filter(Boolean);
  const counts = { passed: 0, pending: 0, failed: 0, neutral: 0 };
  for (const check of checks) counts[check.bucket] += 1;
  const checkParts = [
    `${counts.passed} passed`,
    `${counts.pending} pending`,
    `${counts.failed} failed`,
    ...(counts.neutral > 0 ? [`${counts.neutral} neutral`] : []),
  ];
  const checkSummary = checkParts.join(", ");
  const checksTrunc = rollup?.contexts?.pageInfo?.hasNextPage ? " [truncated]" : "";
  lines.push(`Checks: ${rollup?.state ?? "NONE"} (${checkSummary})${checksTrunc}`);
  for (const item of checks) {
    if (item.bucket === "passed" || item.bucket === "neutral") continue;
    const outcome = item.conclusion ? `${item.status}/${item.conclusion}` : item.status;
    const url = item.url ? ` ${item.url}` : "";
    lines.push(`  - [${item.bucket}] ${item.name}: ${outcome}${url}`);
  }

  const threads = pr.reviewThreads;
  const unresolved = (threads?.nodes ?? []).filter((thread) => !thread.isResolved);
  const threadsTrunc = threads?.pageInfo?.hasNextPage ? " [truncated]" : "";
  const totalThreads = threads?.totalCount ?? threads?.nodes?.length ?? 0;
  lines.push(`Review threads: ${unresolved.length} unresolved of ${totalThreads}${threadsTrunc}`);
  for (const thread of unresolved) {
    const first = thread.comments?.nodes?.[0];
    const where = thread.path
      ? thread.line
        ? `${thread.path}:${thread.line}`
        : thread.path
      : "(general)";
    const outdated = thread.isOutdated ? " [outdated]" : "";
    const snippet = commentSnippet(first?.body);
    const note = snippet ? ` — ${snippet}` : "";
    lines.push(`  - ${where}${outdated} @${first?.author?.login ?? "unknown"}${note}`);
  }

  lines.push(formatMainLine(defaultBranchRef));
  return lines.join("\n");
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        main: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    console.error(`pr-status: ${errorMessage(error)}`);
    process.exit(2);
  }
  const { values, positionals } = parsed;
  if (values.help) {
    console.log("usage: tools/pr-status.mjs [<pr-number>] [--main]");
    return;
  }
  if (positionals.length > 1 || (values.main && positionals.length > 0)) {
    console.error("pr-status: pass either one PR number or --main");
    process.exit(2);
  }

  let prNumber = null;
  if (positionals.length === 1) {
    const raw = positionals[0].replace(/^#/, "");
    if (!/^[1-9]\d*$/.test(raw)) {
      console.error(`pr-status: PR number must be a positive integer, not ${positionals[0]}`);
      process.exit(2);
    }
    prNumber = Number(raw);
  }

  try {
    if (values.main) {
      console.log(formatMainLine(runGhGraphql(QUERY_MAIN_ONLY, {}).defaultBranchRef));
      return;
    }
    let repo;
    let rawPr;
    if (prNumber !== null) {
      repo = runGhGraphql(QUERY_BY_NUMBER, { number: prNumber });
      rawPr = repo.pullRequest;
      if (!rawPr) throw new Error(`pull request #${prNumber} not found`);
    } else {
      const branch = currentBranch();
      repo = runGhGraphql(QUERY_BY_BRANCH, { branch });
      rawPr = repo.pullRequests?.nodes?.[0] ?? null;
      if (!rawPr) throw new Error(`no open pull request found for branch ${branch}`);
    }
    console.log(formatPrText(rawPr, repo.defaultBranchRef));
  } catch (error) {
    console.error(`pr-status: ${errorMessage(error)}`);
    process.exit(1);
  }
}

main();
