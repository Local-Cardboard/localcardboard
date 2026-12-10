import type { ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileFailure, name } from "../.github/ci-failure-alert";

// The runner's variables in a called alert, as a push to main sets them.
const ENV: NodeJS.ProcessEnv = {
  NODE_ENV: "test",
  GITHUB_REPOSITORY: "o/r",
  GITHUB_RUN_ID: "9",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_SERVER_URL: "https://github.com",
  GITHUB_WORKFLOW: "CI",
  GITHUB_EVENT_NAME: "push",
  GITHUB_REF_NAME: "main",
  GITHUB_SHA: "abc123",
  JOB: "CI",
};
const RUN_URL = "https://github.com/o/r/actions/runs/9";

const job = (conclusion: string) => ({
  id: 7,
  name: "CI",
  html_url: `${RUN_URL}/job/7`,
  conclusion,
  steps: [
    { name: "Lint", conclusion: "success", started_at: "2026-11-30T10:00:00Z" },
    { name: "Test", conclusion, started_at: "2026-11-30T10:01:00Z" },
  ],
});
const LOG = "2026-11-30T10:01:20.0000000Z  FAIL  test/a.test.ts > reads printings";

type Read = "run" | "jobs" | "annotations" | "log";

// GitHub as gh reads it. A read in `stalled` runs out of time, as Node ends a hung gh.
function github(conclusion: string, stalled: Read | null) {
  const calls: ExecFileSyncOptionsWithStringEncoding[] = [];
  const exec = (_file: string, args: string[], options: ExecFileSyncOptionsWithStringEncoding) => {
    calls.push(options);
    const path = args.at(-1) ?? "";
    const read: Read = path.endsWith("/logs")
      ? "log"
      : path.includes("/annotations")
        ? "annotations"
        : path.includes("/jobs?")
          ? "jobs"
          : "run";
    if (read === stalled) {
      throw Object.assign(new Error("spawnSync gh ETIMEDOUT"), { code: "ETIMEDOUT" });
    }
    const answers: Record<Read, unknown> = {
      run: {
        name: "CI",
        html_url: RUN_URL,
        event: "push",
        head_branch: "main",
        head_sha: "abc123",
      },
      jobs: { jobs: [job(conclusion)] },
      annotations: [{ message: "Canceling since a higher priority waiting request exists" }],
      log: LOG,
    };
    return read === "log" ? LOG : JSON.stringify(answers[read]);
  };
  return { exec, calls };
}

// Linear with no issue of that title yet: the alert files one and says so.
function linear() {
  const created: { title: string }[] = [];
  const send = async (query: string, variables: Record<string, unknown>) => {
    if (!query.includes("issueCreate")) return { issues: { nodes: [] } };
    created.push(variables.input as { title: string });
    return {
      issueCreate: {
        success: true,
        issue: { id: "i", identifier: "LCB-1", url: "https://linear.app/i" },
      },
    };
  };
  return { send, created };
}

describe("a stalled GitHub read", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [
      "no read stalls",
      "failure",
      null,
      "CI failure: CI / CI / Test / test/a.test.ts > reads printings",
    ],
    ["the log stalls", "failure", "log", "CI failure: CI / CI / Test"],
    [
      "the run's record stalls",
      "failure",
      "run",
      "CI failure: CI / CI / Test / test/a.test.ts > reads printings",
    ],
    ["the job list stalls", "failure", "jobs", "CI failure: CI / CI"],
    [
      "a cancelled job's annotations stall",
      "cancelled",
      "annotations",
      "CI timeout: CI / CI / Test",
    ],
  ] as const)(
    "still files an issue when %s, inside the name job's 3 minutes",
    async (_what, conclusion, stalled, title) => {
      const { exec, calls } = github(conclusion, stalled);
      const verdict = name(ENV, exec);
      if (!verdict.file) throw new Error(verdict.reason);
      expect(verdict.failure).toMatchObject({ title, runUrl: RUN_URL, sha: "abc123" });

      // Each read is stopped outright at its limit, and all of them end in 90 s.
      expect(calls.every((call) => call.killSignal === "SIGKILL")).toBe(true);
      const limits = calls.map((call) => call.timeout ?? Infinity);
      expect(limits.reduce((sum, limit) => sum + limit, 0)).toBeLessThanOrEqual(90_000);

      const { send, created } = linear();
      expect(await fileFailure(verdict.failure, send)).toBe("Filed LCB-1: https://linear.app/i");
      expect(created).toMatchObject([{ title }]);
    },
  );
});
