import { execFileSync } from "node:child_process";
import type { CheckRun, PrReader } from "./types";

/** Runs gh with these arguments and returns what it printed. */
export type Gh = (args: string[]) => string;

// gh's error message is kept (not printed) so the command can say it in one line.
const gh: Gh = (args) =>
  execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** A read of GitHub that failed, with gh's own first line as the message. */
export class GithubError extends Error {
  constructor(
    message: string,
    readonly notFound: boolean,
  ) {
    super(message);
  }
}

const REPO = "repos/{owner}/{repo}"; // gh fills these in from the clone

/**
 * PrReader over gh's REST calls. Every call is a plain `gh api <path>`, which is
 * a GET: no method, field or input flag, so it can't change anything.
 */
export function githubReader(run: Gh = gh): PrReader {
  const get = <T>(path: string): T => {
    let out: string;
    try {
      out = run(["api", `${REPO}/${path}`]);
    } catch (error) {
      const said = String((error as { stderr?: unknown }).stderr ?? "").trim();
      const line = said.split("\n")[0] || (error as Error).message;
      throw new GithubError(line, /\(HTTP 404\)/.test(said));
    }
    return JSON.parse(out) as T;
  };
  return {
    async pullRequest(pr) {
      let found;
      try {
        found = get<{ head: { sha: string }; state: string; merged: boolean }>(`pulls/${pr}`);
      } catch (error) {
        if (error instanceof GithubError && error.notFound) return null;
        throw error;
      }
      const state = found.merged ? "merged" : found.state === "open" ? "open" : "closed";
      return { commit: found.head.sha, state };
    },
    async checkRuns(commit) {
      const { check_runs } = get<{ check_runs: GhCheckRun[] }>(
        `commits/${commit}/check-runs?per_page=100`,
      );
      return check_runs.map((run): CheckRun => ({
        name: run.name,
        app: run.app?.slug ?? "",
        status: run.status,
        conclusion: run.conclusion,
        startedAt: run.started_at,
      }));
    },
    // GitHub opens a check suite for each app as a push arrives, so the first
    // suite's creation is when the commit was pushed.
    async pushedAt(commit) {
      const { check_suites } = get<{ check_suites: { created_at: string }[] }>(
        `commits/${commit}/check-suites?per_page=100`,
      );
      const first = check_suites.map((suite) => suite.created_at).sort()[0];
      return first ? new Date(first) : null;
    },
  };
}

type GhCheckRun = {
  name: string;
  app: { slug: string } | null;
  status: string;
  conclusion: string | null;
  started_at: string | null;
};
