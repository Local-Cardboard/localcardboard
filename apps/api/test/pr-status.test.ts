import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gitFixtureEnv } from "./git-fixture";

const TOOL = join(import.meta.dirname, "../../../tools/pr-status.mjs");
const SHA = "a".repeat(40);
const HEAD_SHA = "b".repeat(40);

function suite({
  status = "COMPLETED",
  conclusion = "SUCCESS" as string | null,
  event = "push",
  path = ".github/workflows/ci.yml",
  branch = "main",
  databaseId = 9001,
  createdAt = "2026-12-25T08:00:00Z",
} = {}) {
  return {
    status,
    conclusion,
    createdAt,
    branch: { name: branch },
    workflowRun: {
      databaseId,
      event,
      url: `https://github.com/example/repo/actions/runs/${databaseId}`,
      file: { path },
      workflow: { name: "CI" },
    },
  };
}

function prFixture(overrides: Record<string, unknown> = {}) {
  return {
    number: 1215,
    title: "perf(agents): sample PR",
    url: "https://github.com/example/repo/pull/1215",
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "BEHIND",
    baseRefName: "main",
    headRefName: "lcb/sample",
    headRefOid: HEAD_SHA,
    reviewDecision: "REVIEW_REQUIRED",
    reviewThreads: {
      totalCount: 2,
      pageInfo: { hasNextPage: false },
      nodes: [
        {
          isResolved: true,
          isOutdated: false,
          path: "a.ts",
          line: 10,
          comments: { nodes: [{ author: { login: "alice" }, body: "Fixed", url: "https://x/1" }] },
        },
        {
          isResolved: false,
          isOutdated: false,
          path: "b.ts",
          line: 42,
          comments: {
            nodes: [
              {
                author: { login: "greptile-apps" },
                body: '<a href=""><img alt="P1" src="https://example/p1.svg"></a>\n**Race condition on lock**',
                url: "https://x/2",
              },
            ],
          },
        },
      ],
    },
    commits: {
      nodes: [
        {
          commit: {
            oid: HEAD_SHA,
            statusCheckRollup: {
              state: "FAILURE",
              contexts: {
                pageInfo: { hasNextPage: false },
                nodes: [
                  {
                    __typename: "CheckRun",
                    name: "CI",
                    status: "COMPLETED",
                    conclusion: "SUCCESS",
                    detailsUrl: "https://example/ci",
                  },
                  {
                    __typename: "CheckRun",
                    name: "Lint",
                    status: "IN_PROGRESS",
                    conclusion: null,
                    detailsUrl: "https://example/lint",
                  },
                  {
                    __typename: "CheckRun",
                    name: "Proofs",
                    status: "COMPLETED",
                    conclusion: "FAILURE",
                    detailsUrl: "https://example/proofs",
                  },
                ],
              },
            },
          },
        },
      ],
    },
    ...overrides,
  };
}

function runWithFakeGh(
  args: string[],
  response: { stdout?: string; stderr?: string; status?: number },
  options: { cwd?: string } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "lcb-pr-status-"));
  const argsFile = join(dir, "gh-args.json");
  const respFile = join(dir, "gh-response.json");
  writeFileSync(respFile, JSON.stringify(response));
  writeFileSync(
    join(dir, "gh"),
    `#!${process.execPath}
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
const resp = JSON.parse(fs.readFileSync(${JSON.stringify(respFile)}, "utf8"));
if (resp.stdout) process.stdout.write(resp.stdout);
if (resp.stderr) process.stderr.write(resp.stderr);
process.exit(resp.status ?? 0);
`,
    { mode: 0o700 },
  );
  try {
    const result = spawnSync(process.execPath, [TOOL, ...args], {
      cwd: options.cwd ?? dir,
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? "/usr/bin:/bin"}` },
    });
    const ghArgs = (() => {
      try {
        return JSON.parse(readFileSync(argsFile, "utf8")) as string[];
      } catch {
        return null;
      }
    })();
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, ghArgs };
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

describe("tools/pr-status.mjs", () => {
  it("fetches PR details, checks, unresolved threads, and main CI in one GraphQL call", () => {
    const payload = {
      data: {
        repository: {
          defaultBranchRef: {
            name: "main",
            target: {
              oid: SHA,
              checkSuites: { pageInfo: { hasPreviousPage: false }, nodes: [suite()] },
            },
          },
          pullRequest: prFixture(),
        },
      },
    };
    const text = runWithFakeGh(["1215"], { stdout: JSON.stringify(payload) });
    expect(text.status).toBe(0);
    expect(text.stderr).toBe("");
    expect(text.ghArgs).toEqual(
      expect.arrayContaining([
        "api",
        "graphql",
        "-F",
        "owner={owner}",
        "-F",
        "name={repo}",
        "-F",
        "number=1215",
      ]),
    );
    expect(text.stdout).toContain("PR #1215 [OPEN] perf(agents): sample PR");
    expect(text.stdout).toContain("Merge: MERGEABLE / BEHIND | Review: REVIEW_REQUIRED");
    expect(text.stdout).toContain("Checks: FAILURE (1 passed, 1 pending, 1 failed)");
    expect(text.stdout).toContain("[pending] Lint: IN_PROGRESS");
    expect(text.stdout).toContain("[failed] Proofs: COMPLETED/FAILURE");
    expect(text.stdout).toContain("Review threads: 1 unresolved of 2");
    expect(text.stdout).toContain("b.ts:42 @greptile-apps — [P1] **Race condition on lock**");
    expect(text.stdout).toContain(`Main main@${SHA.slice(0, 8)}: pass (COMPLETED/SUCCESS)`);

    const json = runWithFakeGh(["#1215", "--json"], { stdout: JSON.stringify(payload) });
    expect(json.status).toBe(0);
    const parsed = JSON.parse(json.stdout) as {
      main: { state: string; sha: string };
      pullRequest: { number: number; reviewThreads: { unresolvedCount: number } };
    };
    expect(parsed.main).toMatchObject({ state: "pass", sha: SHA });
    expect(parsed.pullRequest.number).toBe(1215);
    expect(parsed.pullRequest.reviewThreads.unresolvedCount).toBe(1);
  });

  it.each([
    ["pass", [suite({ status: "COMPLETED", conclusion: "SUCCESS" })]],
    ["failure", [suite({ status: "COMPLETED", conclusion: "TIMED_OUT" })]],
    ["pending", [suite({ status: "IN_PROGRESS", conclusion: null })]],
    ["unavailable", [suite({ status: "COMPLETED", conclusion: "CANCELLED" })]],
    ["unavailable", [suite({ status: "QUEUED", conclusion: "SUCCESS" })]],
    ["unavailable", [suite({ event: "pull_request" })]],
    ["unavailable", [suite({ path: ".github/workflows/nightly.yml" })]],
    ["unavailable", []],
  ] as const)("classifies main CI state as %s", (expectedState, nodes) => {
    const payload = {
      data: {
        repository: {
          defaultBranchRef: {
            name: "main",
            target: { oid: SHA, checkSuites: { pageInfo: { hasPreviousPage: false }, nodes } },
          },
        },
      },
    };
    const res = runWithFakeGh(["--main", "--json"], { stdout: JSON.stringify(payload) });
    expect(res.status).toBe(0);
    expect(res.stderr).toBe("");
    const parsed = JSON.parse(res.stdout) as { main: { state: string } };
    expect(parsed.main.state).toBe(expectedState);
  });

  it("reads open PRs in one call with --open", () => {
    const payload = {
      data: {
        repository: {
          defaultBranchRef: {
            name: "main",
            target: {
              oid: SHA,
              checkSuites: { pageInfo: { hasPreviousPage: false }, nodes: [suite()] },
            },
          },
          pullRequests: {
            totalCount: 1,
            pageInfo: { hasNextPage: false },
            nodes: [prFixture({ number: 42, title: "fix(api): example", isDraft: true })],
          },
        },
      },
    };
    const res = runWithFakeGh(["--open", "--repo", "Local-Cardboard/localcardboard"], {
      stdout: JSON.stringify(payload),
    });
    expect(res.status).toBe(0);
    expect(res.ghArgs).toEqual(
      expect.arrayContaining(["-f", "owner=Local-Cardboard", "-f", "name=localcardboard"]),
    );
    expect(res.stdout).toContain("Open PRs: 1");
    expect(res.stdout).toContain("#42 [draft] FAILURE BEHIND (1 unresolved) fix(api): example");
  });

  it("uses the current Git branch when no PR number is passed", () => {
    const repoDir = mkdtempSync(join(tmpdir(), "lcb-pr-branch-"));
    try {
      const env = gitFixtureEnv();
      execFileSync("git", ["init", "-q", "-b", "lcb/my-branch", "--template="], {
        cwd: repoDir,
        env,
      });
      const payload = {
        data: {
          repository: {
            defaultBranchRef: {
              name: "main",
              target: {
                oid: SHA,
                checkSuites: { pageInfo: { hasPreviousPage: false }, nodes: [suite()] },
              },
            },
            pullRequests: { nodes: [prFixture({ number: 77, headRefName: "lcb/my-branch" })] },
          },
        },
      };
      const res = runWithFakeGh([], { stdout: JSON.stringify(payload) }, { cwd: repoDir });
      expect(res.status).toBe(0);
      expect(res.ghArgs).toEqual(expect.arrayContaining(["-f", "branch=lcb/my-branch"]));
      expect(res.stdout).toContain("PR #77 [OPEN]");
    } finally {
      rmSync(repoDir, { force: true, recursive: true });
    }
  });

  it("refuses bad flags with exit 2 and surfaces GraphQL errors with exit 1", () => {
    const bad = runWithFakeGh(["--main", "--open"], {});
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("pr-status:");
    expect(bad.ghArgs).toBeNull();

    const notNumber = runWithFakeGh(["abc"], {});
    expect(notNumber.status).toBe(2);
    expect(notNumber.stderr).toContain("positive integer");

    const gqlError = runWithFakeGh(["1215"], {
      stdout: JSON.stringify({ errors: [{ message: "rate limit exceeded" }] }),
    });
    expect(gqlError.status).toBe(1);
    expect(gqlError.stderr).toContain("rate limit exceeded");
  });
});
