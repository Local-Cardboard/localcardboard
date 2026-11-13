import { execFileSync } from "node:child_process";
import type { CheckRun, OpenPr, PrComment, PrReader } from "./types";

/** Runs gh with these arguments and returns what it printed. */
export type Gh = (args: string[]) => string;

// gh's error message is kept (not printed) so the command can say it in one line.
// #353: a page of 100 PRs with their bodies passes Node's 1 MB default buffer.
export const gh: Gh = (args) =>
  execFileSync("gh", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });

/** A read of GitHub that failed, with gh's own first line as the message. */
export class GithubError extends Error {
  constructor(
    message: string,
    readonly notFound: boolean,
  ) {
    super(message);
  }
}

/** A failed gh run as a GithubError, gh's own first line as its message. */
export function ghFailure(error: unknown): GithubError {
  const said = String((error as { stderr?: unknown }).stderr ?? "").trim();
  const line = said.split("\n")[0] || (error as Error).message;
  return new GithubError(line, /\(HTTP 404\)/.test(said));
}

const REPO = "repos/{owner}/{repo}"; // gh fills these in from the clone

/**
 * Plain GETs of this repo's REST paths through gh: one answer, or (getAll) every
 * page of a list. ticket:sizes (#353) reads through these too.
 */
export function githubGets(run: Gh = gh) {
  const get = <T>(path: string): T => {
    let out: string;
    try {
      out = run(["api", `${REPO}/${path}`]);
    } catch (error) {
      throw ghFailure(error);
    }
    return JSON.parse(out) as T;
  };
  // #317: a list GitHub hands out 100 at a time, read page by page until a short
  // page, since a plain `gh api` reads only the page it is asked for.
  const getAll = <T>(path: string): T[] => {
    const all: T[] = [];
    for (let page = 1; ; page++) {
      const paged = `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`;
      const got = get<unknown>(paged);
      if (!Array.isArray(got))
        throw new GithubError(`expected a list from ${REPO}/${paged}`, false);
      all.push(...(got as T[]));
      if (got.length < 100) return all;
    }
  };
  return { get, getAll };
}

/**
 * PrReader over gh's REST calls. Every call is a plain `gh api <path>`, which is
 * a GET: no method, field or input flag, so it can't change anything.
 */
export function githubReader(run: Gh = gh): PrReader {
  const { get, getAll } = githubGets(run);
  return {
    async pullRequest(pr) {
      let found;
      try {
        found = get<{ head: { sha: string; ref: string }; state: string; merged: boolean }>(
          `pulls/${pr}`,
        );
      } catch (error) {
        if (error instanceof GithubError && error.notFound) return null;
        throw error;
      }
      const state = found.merged ? "merged" : found.state === "open" ? "open" : "closed";
      return { commit: found.head.sha, state, branch: found.head.ref };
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
        title: run.output?.title ?? null,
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

    // #317
    async changedFiles(pr) {
      return getAll<GhFile>(`pulls/${pr}/files`).flatMap(bothNames);
    },
    async comments(pr) {
      return getAll<GhComment>(`issues/${pr}/comments`).map(comment);
    },
    // GitHub's compare of commit...main lists the files main changed since their
    // merge base, so this doesn't depend on the local clone having fetched main.
    // per_page=1 keeps the commit list short; the files come on the first page,
    // at most 300 of them.
    async mainChangedSince(commit) {
      const { files } = get<{ files?: GhFile[] }>(`compare/${commit}...main?per_page=1`);
      // No list at all says nothing about the files, so it can't count as none.
      if (!files) return { files: [], complete: false };
      return { files: files.flatMap(bothNames), complete: files.length < COMPARE_FILES_LIMIT };
    },

    // Outside reviewers (#331). GitHub lists at most 250 of a PR's commits.
    async commits(pr) {
      return getAll<{ sha: string }>(`pulls/${pr}/commits`).map((commit) => commit.sha);
    },
    async reviewComments(pr) {
      return getAll<GhComment>(`pulls/${pr}/comments`).map(comment);
    },

    // #318
    async labels(pr) {
      return getAll<{ name: string }>(`issues/${pr}/labels`).map((label) => label.name);
    },
    async openPullRequests() {
      return getAll<{ number: number; user: { login: string } | null; body: string | null }>(
        "pulls?state=open",
      ).map((found): OpenPr => ({
        number: found.number,
        author: found.user?.login ?? "",
        body: found.body ?? "",
      }));
    },

    // #348
    async committedAt(commit) {
      const { commit: found } = get<{ commit: { committer: { date: string } | null } }>(
        `commits/${commit}`,
      );
      return found.committer ? new Date(found.committer.date) : null;
    },

    // #319: squashMessage decides what of each commit lands on main.
    async wording(pr) {
      const { title, body } = get<{ title: string; body: string | null }>(`pulls/${pr}`);
      const commits = getAll<{ commit: { message: string }; parents: unknown[] }>(
        `pulls/${pr}/commits`,
      ).map((c) => ({ message: c.commit.message, parents: c.parents.length }));
      return { title, body: body ?? "", commits };
    },

    // #377 (A2): a compare of the two commits; per_page=1 keeps its commit list
    // short, and the files come on the first page (at most 300, enough for a note).
    async changedBetween(base, head) {
      const { files } = get<{ files?: GhFile[] }>(`compare/${base}...${head}?per_page=1`);
      return (files ?? []).flatMap(bothNames);
    },

    // #377
    async fileAdditions(pr) {
      return getAll<{ filename: string; additions: number }>(`pulls/${pr}/files`).map((file) => ({
        path: file.filename,
        additions: file.additions,
      }));
    },
    async issueBody(issue) {
      try {
        return get<{ body: string | null }>(`issues/${issue}`).body;
      } catch (error) {
        if (error instanceof GithubError && error.notFound) return null;
        throw error;
      }
    },
  };
}

/** A comment as GitHub lists it, in a PR's conversation or on a line. */
type GhComment = {
  id: number;
  user: { login: string } | null;
  body: string | null;
  created_at: string;
  html_url: string;
  in_reply_to_id?: number;
};

function comment(c: GhComment): PrComment {
  return {
    id: c.id,
    author: c.user?.login ?? "",
    body: c.body ?? "",
    createdAt: c.created_at,
    url: c.html_url,
    inReplyTo: c.in_reply_to_id ?? null,
  };
}

/** A changed file as GitHub lists it; a renamed one also has its old name. */
type GhFile = { filename: string; previous_filename?: string };

/** A file under its new name and, when renamed, its old one too. */
const bothNames = (file: GhFile) =>
  file.previous_filename ? [file.previous_filename, file.filename] : [file.filename];

/** The most files GitHub's compare lists; a list this long may have left some out. */
const COMPARE_FILES_LIMIT = 300;

type GhCheckRun = {
  name: string;
  app: { slug: string } | null;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  output?: { title: string | null };
};
