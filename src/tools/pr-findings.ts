// A PR's review findings in one command, so a session doesn't write its own
// script to read them (#358; plan #352). It only reads GitHub, through gh, so
// run it inside this repo's clone.
//
//   npm run pr:findings 346
//   npm run pr:findings 346 --since 2026-11-12T21:00:00Z
//
// The PR is 346 or #346 (#375: read by prNumber, src/tools/pr-check/report.ts).
//
// --since takes an ISO time (2026-11-12, 2026-11-12T21:00Z, ...) and keeps only
// what was posted after it. npm takes --since as its own option and passes just
// the time on; the script sees that from npm's npm_config_since, as it does
// `--since=<time>`, which npm takes whole. After npm's `--` the flag reaches the
// script itself, which works too.
//
// Prints each comment on a line of the PR's diff, each review's own body (empty
// ones left out) and (#377) each comment on the PR's conversation, a reviewer's
// summary among them, oldest first, a blank line after each:
//   comment <id> by <author> on <file>:<line>[, reply to <id>,] at <time>
//   review <id> by <author> (<state>) at <time>
//   conversation comment <id> by <author> at <time>
// then the body, each of its lines indented two spaces. A comment GitHub has
// marked outdated shows the line it was first written on.
//
// Exit codes: 0 printed (or nothing to print), 2 a wrong argument, 4 GitHub
// couldn't be read (gh's own first line follows).

import { GithubError, githubGets } from "./pr-check/github";
import { prNumber } from "./pr-check/report"; // #375

const USAGE = "Usage: npm run pr:findings <PR number> [--since <ISO time>]";

/** A comment on a line of the PR's diff. */
export type ThreadComment = {
  id: number;
  author: string;
  path: string;
  line: number | null;
  /** The comment it answers; null for the thread's first. */
  inReplyTo: number | null;
  createdAt: string;
  body: string;
};

/** A submitted review and its own body. */
export type Review = {
  id: number;
  author: string;
  state: string;
  submittedAt: string;
  body: string;
};

/** #377 (A3): a comment on the PR's conversation, not on a line. */
export type ConversationComment = { id: number; author: string; createdAt: string; body: string };

/** What pr:findings reads from GitHub. */
export type FindingsReader = {
  threadComments(pr: number): Promise<ThreadComment[]>;
  reviews(pr: number): Promise<Review[]>;
  conversationComments(pr: number): Promise<ConversationComment[]>; // #377 (A3)
};

export type PrFindingsDeps = {
  github: FindingsReader;
  /** The environment npm ran the script in. */
  env: Record<string, string | undefined>;
  print: (line: string) => void;
};

/** pr:findings itself: reads GitHub, prints the findings, returns the exit code. */
export async function runPrFindings(args: string[], deps: PrFindingsDeps): Promise<number> {
  const asked = parseArgs(args, deps.env);
  if (asked === null) {
    deps.print(USAGE);
    return 2;
  }
  const { pr, since } = asked;
  let entries: { at: string; header: string; body: string }[];
  try {
    const comments = (await deps.github.threadComments(pr)).map((c) => ({
      at: c.createdAt,
      header: commentHeader(c),
      body: c.body,
    }));
    const reviews = (await deps.github.reviews(pr))
      .filter((r) => r.body.trim() !== "")
      .map((r) => ({
        at: r.submittedAt,
        header: `review ${r.id} by ${r.author} (${r.state}) at ${r.submittedAt}`,
        body: r.body,
      }));
    const conversation = (await deps.github.conversationComments(pr)).map((c) => ({
      at: c.createdAt,
      header: `conversation comment ${c.id} by ${c.author} at ${c.createdAt}`,
      body: c.body,
    }));
    entries = [...comments, ...reviews, ...conversation].filter(
      (e) => since === null || Date.parse(e.at) > since,
    );
  } catch (error) {
    if (!(error instanceof GithubError)) throw error;
    deps.print(`Couldn't read GitHub: ${error.message}`);
    return 4;
  }
  entries.sort((a, b) => a.at.localeCompare(b.at));
  for (const entry of entries) {
    deps.print(entry.header);
    for (const line of entry.body.split(/\r?\n/)) deps.print(`  ${line}`);
    deps.print("");
  }
  return 0;
}

/** The PR and the --since time (ms) asked for; null for a wrong argument. */
function parseArgs(
  args: string[],
  env: PrFindingsDeps["env"],
): { pr: number; since: number | null } | null {
  const [prArg, ...rest] = args;
  let sinceArg: string | undefined;
  // npm takes `--since=<time>` whole and passes nothing on; `--since <time>`
  // it takes as a switch ("true") and passes the time on.
  const fromNpm = env.npm_config_since;
  if (rest[0] === "--since" && rest.length === 2) sinceArg = rest[1];
  else if (fromNpm === "true" && rest.length === 1) sinceArg = rest[0];
  else if (fromNpm !== undefined && fromNpm !== "true" && rest.length === 0) sinceArg = fromNpm;
  else if (rest.length > 0 || fromNpm !== undefined) return null;
  const pr = prNumber(prArg);
  if (pr === null) return null;
  if (sinceArg === undefined) return { pr, since: null };
  // An ISO time only: Date.parse reads other shapes ("Nov 12") its own way.
  const since = ISO_TIME.test(sinceArg) ? Date.parse(sinceArg) : NaN;
  return Number.isNaN(since) ? null : { pr, since };
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

function commentHeader(c: ThreadComment): string {
  const where = c.line === null ? c.path : `${c.path}:${c.line}`;
  const reply = c.inReplyTo === null ? "" : `, reply to ${c.inReplyTo},`;
  return `comment ${c.id} by ${c.author} on ${where}${reply} at ${c.createdAt}`;
}

/** FindingsReader over gh's REST calls, each a plain GET (githubGets). */
export function githubFindingsReader(): FindingsReader {
  const { getAll } = githubGets();
  return {
    async threadComments(pr) {
      return getAll<GhReviewComment>(`pulls/${pr}/comments`).map((c) => ({
        id: c.id,
        author: c.user?.login ?? "",
        path: c.path,
        line: c.line ?? c.original_line ?? null,
        inReplyTo: c.in_reply_to_id ?? null,
        createdAt: c.created_at,
        body: c.body ?? "",
      }));
    },
    async reviews(pr) {
      return getAll<GhReview>(`pulls/${pr}/reviews`).map((r) => ({
        id: r.id,
        author: r.user?.login ?? "",
        state: r.state,
        submittedAt: r.submitted_at ?? "",
        body: r.body ?? "",
      }));
    },
    // #377 (A3)
    async conversationComments(pr) {
      return getAll<GhIssueComment>(`issues/${pr}/comments`).map((c) => ({
        id: c.id,
        author: c.user?.login ?? "",
        createdAt: c.created_at,
        body: c.body ?? "",
      }));
    },
  };
}

type GhIssueComment = {
  id: number;
  user: { login: string } | null;
  created_at: string;
  body: string | null;
};

type GhReviewComment = {
  id: number;
  user: { login: string } | null;
  path: string;
  line?: number | null;
  original_line?: number | null;
  in_reply_to_id?: number | null;
  created_at: string;
  body: string | null;
};

type GhReview = {
  id: number;
  user: { login: string } | null;
  state: string;
  submitted_at?: string | null;
  body: string | null;
};

if (process.argv[1]?.endsWith("pr-findings.ts")) {
  process.exitCode = await runPrFindings(process.argv.slice(2), {
    github: githubFindingsReader(),
    env: process.env,
    print: (line) => console.log(line),
  });
}
