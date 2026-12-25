#!/usr/bin/env node
// Fetches PR mergeability, check rollup, unresolved review threads, and the latest main
// ci.yml push run in one GitHub GraphQL request (instead of 4-6 sequential gh calls).
//
//   tools/pr-status.mjs [<pr-number>] [--main] [--open] [--json] [--repo <owner/name>]
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";

const MAIN_FRAGMENT = `
defaultBranchRef {
  name
  target {
    ... on Commit {
      oid
      committedDate
      checkSuites(last: 50) {
        pageInfo { hasPreviousPage }
        nodes {
          status
          conclusion
          createdAt
          branch { name }
          workflowRun {
            databaseId
            event
            url
            file { path }
            workflow { name }
          }
        }
      }
    }
  }
}`;

const PR_DETAIL_FIELDS = `
number
title
url
state
isDraft
mergeable
mergeStateStatus
baseRefName
headRefName
headRefOid
reviewDecision
reviewThreads(first: 100) {
  totalCount
  pageInfo { hasNextPage }
  nodes {
    isResolved
    isOutdated
    path
    line
    comments(first: 1) {
      nodes {
        author { login }
        body
        url
      }
    }
  }
}
commits(last: 1) {
  nodes {
    commit {
      oid
      statusCheckRollup {
        state
        contexts(first: 100) {
          pageInfo { hasNextPage }
          nodes {
            ... on CheckRun {
              __typename
              name
              status
              conclusion
              detailsUrl
            }
            ... on StatusContext {
              __typename
              context
              state
              targetUrl
            }
          }
        }
      }
    }
  }
}`;

const QUERY_BY_NUMBER = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    ${MAIN_FRAGMENT}
    pullRequest(number: $number) {
      ${PR_DETAIL_FIELDS}
    }
  }
}`;

const QUERY_BY_BRANCH = `
query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    ${MAIN_FRAGMENT}
    pullRequests(headRefName: $branch, states: [OPEN], last: 1) {
      nodes {
        ${PR_DETAIL_FIELDS}
      }
    }
  }
}`;

const QUERY_MAIN_ONLY = `
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    ${MAIN_FRAGMENT}
  }
}`;

const QUERY_OPEN_PRS = `
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    ${MAIN_FRAGMENT}
    pullRequests(states: [OPEN], first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
      totalCount
      pageInfo { hasNextPage }
      nodes {
        number
        title
        url
        isDraft
        mergeable
        mergeStateStatus
        baseRefName
        headRefName
        headRefOid
        reviewThreads(first: 100) {
          totalCount
          pageInfo { hasNextPage }
          nodes { isResolved }
        }
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup { state }
            }
          }
        }
      }
    }
  }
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
const COMMIT_SHA = /^[0-9a-f]{40}$/;

function usage() {
  console.log(`usage: tools/pr-status.mjs [<pr-number>] [--main] [--open] [--json] [--repo <owner/name>]

Reads PR mergeability, head SHA, check rollup, unresolved review threads, and the
latest main ci.yml push run in one GitHub GraphQL request.

Options:
  <pr-number>          PR number to inspect (default: open PR for current branch)
  --main               Check only the default branch's latest ci.yml push run
  --open               List open PRs with mergeability, CI rollup, and thread counts
  --json               Print structured JSON instead of a text summary
  --repo <owner/name>  Override repository (default: current Git remote via gh)
  -h, --help           Show this help`);
}

function errorMessage(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}

function runGhGraphql(query, vars) {
  const args = ["api", "graphql"];
  for (const [key, value] of Object.entries(vars)) {
    const isPlaceholder = value === "{owner}" || value === "{repo}";
    const flag = typeof value === "number" || isPlaceholder ? "-F" : "-f";
    args.push(flag, `${key}=${value}`);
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
  if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
    const messages = parsed.errors.map((entry) => entry?.message ?? "GraphQL error").join("; ");
    throw new Error(messages);
  }
  if (!parsed.data?.repository) {
    throw new Error("GitHub returned no repository data");
  }
  return parsed.data.repository;
}

function currentBranch() {
  try {
    return execFileSync("git", ["symbolic-ref", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    throw new Error("cannot determine current branch; pass a PR number, --main, or --open", {
      cause: error,
    });
  }
}

function summarizeMainCi(defaultBranchRef) {
  const branch = defaultBranchRef?.name ?? "main";
  const sha = defaultBranchRef?.target?.oid ?? null;
  if (!sha || !COMMIT_SHA.test(sha)) {
    return {
      branch,
      sha,
      state: "unavailable",
      status: null,
      conclusion: null,
      runId: null,
      url: null,
      truncated: false,
    };
  }

  const suites = defaultBranchRef?.target?.checkSuites;
  const nodes = Array.isArray(suites?.nodes) ? suites.nodes : [];
  const truncated = Boolean(suites?.pageInfo?.hasPreviousPage);

  const matching = nodes
    .filter((suite) => {
      const run = suite?.workflowRun;
      if (!run || run.event !== "push") return false;
      if (run.file?.path !== ".github/workflows/ci.yml") return false;
      if (suite.branch?.name && suite.branch.name !== branch) return false;
      return true;
    })
    .toSorted((a, b) => {
      const timeCmp = String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""));
      if (timeCmp !== 0) return timeCmp;
      return Number(b.workflowRun?.databaseId ?? 0) - Number(a.workflowRun?.databaseId ?? 0);
    });

  const latest = matching[0];
  if (!latest) {
    return {
      branch,
      sha,
      state: "unavailable",
      status: null,
      conclusion: null,
      runId: null,
      url: null,
      truncated,
    };
  }

  const status = latest.status ?? null;
  const conclusion = latest.conclusion ?? null;
  let state = "unavailable";
  if (status === "COMPLETED" && conclusion === "SUCCESS") {
    state = "pass";
  } else if (status === "COMPLETED" && FAILURE_CONCLUSIONS.has(conclusion)) {
    state = "failure";
  } else if (PENDING_STATUSES.has(status) && !conclusion) {
    state = "pending";
  }

  return {
    branch,
    sha,
    state,
    status,
    conclusion,
    runId: latest.workflowRun?.databaseId ?? null,
    url: latest.workflowRun?.url ?? null,
    truncated,
  };
}

function normalizeCheck(node) {
  if (!node || typeof node !== "object") return null;
  if (node.__typename === "CheckRun") {
    const status = node.status ?? "UNKNOWN";
    const conclusion = node.conclusion ?? null;
    let bucket = "pending";
    if (status === "COMPLETED") {
      if (conclusion === "SUCCESS") bucket = "passed";
      else if (NEUTRAL_CONCLUSIONS.has(conclusion)) bucket = "neutral";
      else bucket = "failed";
    }
    return {
      name: node.name ?? "(unnamed)",
      status,
      conclusion,
      bucket,
      url: node.detailsUrl ?? null,
    };
  }
  if (node.__typename === "StatusContext") {
    const state = node.state ?? "PENDING";
    let bucket = "pending";
    if (state === "SUCCESS") bucket = "passed";
    else if (state === "FAILURE" || state === "ERROR") bucket = "failed";
    return {
      name: node.context ?? "(unnamed)",
      status: state,
      conclusion: state,
      bucket,
      url: node.targetUrl ?? null,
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

function summarizePr(pr) {
  const commit = pr.commits?.nodes?.[0]?.commit;
  const rollup = commit?.statusCheckRollup;
  const contextNodes = Array.isArray(rollup?.contexts?.nodes) ? rollup.contexts.nodes : [];
  const checks = contextNodes.map(normalizeCheck).filter(Boolean);
  const counts = { passed: 0, pending: 0, failed: 0, neutral: 0 };
  for (const check of checks) counts[check.bucket] += 1;

  const threadsConnection = pr.reviewThreads;
  const threadNodes = Array.isArray(threadsConnection?.nodes) ? threadsConnection.nodes : [];
  const unresolved = threadNodes
    .filter((thread) => !thread.isResolved)
    .map((thread) => {
      const first = thread.comments?.nodes?.[0];
      return {
        path: thread.path ?? null,
        line: thread.line ?? null,
        outdated: Boolean(thread.isOutdated),
        author: first?.author?.login ?? "unknown",
        snippet: commentSnippet(first?.body),
        url: first?.url ?? null,
      };
    });

  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: pr.state,
    isDraft: Boolean(pr.isDraft),
    mergeable: pr.mergeable,
    mergeStateStatus: pr.mergeStateStatus,
    baseRefName: pr.baseRefName,
    headRefName: pr.headRefName,
    headRefOid: pr.headRefOid,
    reviewDecision: pr.reviewDecision ?? null,
    checks: {
      state: rollup?.state ?? "NONE",
      truncated: Boolean(rollup?.contexts?.pageInfo?.hasNextPage),
      counts,
      items: checks,
    },
    reviewThreads: {
      total: threadsConnection?.totalCount ?? threadNodes.length,
      truncated: Boolean(threadsConnection?.pageInfo?.hasNextPage),
      unresolvedCount: unresolved.length,
      unresolved,
    },
  };
}

function summarizeOpenPr(pr) {
  const threadNodes = Array.isArray(pr.reviewThreads?.nodes) ? pr.reviewThreads.nodes : [];
  const unresolvedCount = threadNodes.filter((thread) => !thread.isResolved).length;
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    isDraft: Boolean(pr.isDraft),
    mergeable: pr.mergeable,
    mergeStateStatus: pr.mergeStateStatus,
    baseRefName: pr.baseRefName,
    headRefName: pr.headRefName,
    headRefOid: pr.headRefOid,
    checksState: pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? "NONE",
    unresolvedThreads: unresolvedCount,
    threadsTruncated: Boolean(pr.reviewThreads?.pageInfo?.hasNextPage),
  };
}

function formatMainLine(main) {
  const shortSha = main.sha ? main.sha.slice(0, 8) : "unknown";
  const detail = main.status ? ` (${main.status}/${main.conclusion ?? "none"})` : "";
  const urlPart = main.url ? ` ${main.url}` : "";
  const trunc = main.truncated && main.state === "unavailable" ? " [suites truncated]" : "";
  return `Main ${main.branch}@${shortSha}: ${main.state}${detail}${urlPart}${trunc}`;
}

function formatPrText(pr, main) {
  const lines = [];
  const draftTag = pr.isDraft ? " DRAFT" : "";
  lines.push(`PR #${pr.number} [${pr.state}${draftTag}] ${pr.title}`);
  lines.push(`URL: ${pr.url}`);
  lines.push(`Branch: ${pr.headRefName} -> ${pr.baseRefName} (head ${pr.headRefOid.slice(0, 8)})`);
  const review = pr.reviewDecision ? ` | Review: ${pr.reviewDecision}` : "";
  lines.push(`Merge: ${pr.mergeable} / ${pr.mergeStateStatus}${review}`);

  const { state, counts, truncated, items } = pr.checks;
  const checkParts = [
    `${counts.passed} passed`,
    `${counts.pending} pending`,
    `${counts.failed} failed`,
  ];
  if (counts.neutral > 0) checkParts.push(`${counts.neutral} neutral`);
  const checkSummary = checkParts.join(", ");
  const truncNote = truncated ? " [truncated]" : "";
  lines.push(`Checks: ${state} (${checkSummary})${truncNote}`);
  for (const item of items) {
    if (item.bucket === "passed" || item.bucket === "neutral") continue;
    const outcome = item.conclusion ? `${item.status}/${item.conclusion}` : item.status;
    const urlPart = item.url ? ` ${item.url}` : "";
    lines.push(`  - [${item.bucket}] ${item.name}: ${outcome}${urlPart}`);
  }

  const threadsTrunc = pr.reviewThreads.truncated ? " [truncated]" : "";
  lines.push(
    `Review threads: ${pr.reviewThreads.unresolvedCount} unresolved of ${pr.reviewThreads.total}${threadsTrunc}`,
  );
  for (const thread of pr.reviewThreads.unresolved) {
    const where = thread.path
      ? thread.line
        ? `${thread.path}:${thread.line}`
        : thread.path
      : "(general)";
    const outdated = thread.outdated ? " [outdated]" : "";
    const snippet = thread.snippet ? ` — ${thread.snippet}` : "";
    lines.push(`  - ${where}${outdated} @${thread.author}${snippet}`);
  }

  lines.push(formatMainLine(main));
  return lines.join("\n");
}

function formatOpenText(prs, totalCount, truncated, main) {
  const lines = [formatMainLine(main)];
  const trunc = truncated ? ` (showing first ${prs.length} of ${totalCount})` : "";
  lines.push(`Open PRs: ${totalCount}${trunc}`);
  for (const pr of prs) {
    const draft = pr.isDraft ? " [draft]" : "";
    const threads = pr.threadsTruncated
      ? `${pr.unresolvedThreads}+ unresolved`
      : `${pr.unresolvedThreads} unresolved`;
    lines.push(
      `  #${pr.number}${draft} ${pr.checksState} ${pr.mergeStateStatus} (${threads}) ${pr.title}`,
    );
  }
  return lines.join("\n");
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        main: { type: "boolean", default: false },
        open: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        repo: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    console.error(`pr-status: ${errorMessage(error)}`);
    process.exit(2);
  }

  const { values, positionals } = parsed;
  if (values.help) {
    usage();
    return;
  }

  if (positionals.length > 1) {
    console.error("pr-status: expected at most one PR number");
    process.exit(2);
  }
  if (values.main && values.open) {
    console.error("pr-status: choose either --main or --open, not both");
    process.exit(2);
  }
  if ((values.main || values.open) && positionals.length > 0) {
    console.error("pr-status: do not combine a PR number with --main or --open");
    process.exit(2);
  }

  let owner = "{owner}";
  let name = "{repo}";
  if (values.repo !== undefined) {
    const match = /^([^/\s]+)\/([^/\s]+)$/.exec(values.repo);
    if (!match) {
      console.error(`pr-status: --repo must be owner/name, not ${values.repo}`);
      process.exit(2);
    }
    [, owner, name] = match;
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
      const repo = runGhGraphql(QUERY_MAIN_ONLY, { owner, name });
      const mainStatus = summarizeMainCi(repo.defaultBranchRef);
      if (values.json) console.log(JSON.stringify({ main: mainStatus }, null, 2));
      else console.log(formatMainLine(mainStatus));
      return;
    }

    if (values.open) {
      const repo = runGhGraphql(QUERY_OPEN_PRS, { owner, name });
      const mainStatus = summarizeMainCi(repo.defaultBranchRef);
      const connection = repo.pullRequests;
      const prs = (Array.isArray(connection?.nodes) ? connection.nodes : []).map(summarizeOpenPr);
      const totalCount = connection?.totalCount ?? prs.length;
      const truncated = Boolean(connection?.pageInfo?.hasNextPage);
      if (values.json) {
        console.log(
          JSON.stringify({ main: mainStatus, totalCount, truncated, pullRequests: prs }, null, 2),
        );
      } else {
        console.log(formatOpenText(prs, totalCount, truncated, mainStatus));
      }
      return;
    }

    let repo;
    let rawPr;
    if (prNumber !== null) {
      repo = runGhGraphql(QUERY_BY_NUMBER, { owner, name, number: prNumber });
      rawPr = repo.pullRequest;
      if (!rawPr) throw new Error(`pull request #${prNumber} not found`);
    } else {
      const branch = currentBranch();
      repo = runGhGraphql(QUERY_BY_BRANCH, { owner, name, branch });
      rawPr = repo.pullRequests?.nodes?.[0] ?? null;
      if (!rawPr) throw new Error(`no open pull request found for branch ${branch}`);
    }

    const mainStatus = summarizeMainCi(repo.defaultBranchRef);
    const prStatus = summarizePr(rawPr);
    if (values.json) {
      console.log(JSON.stringify({ main: mainStatus, pullRequest: prStatus }, null, 2));
    } else {
      console.log(formatPrText(prStatus, mainStatus));
    }
  } catch (error) {
    console.error(`pr-status: ${errorMessage(error)}`);
    process.exit(1);
  }
}

main();
