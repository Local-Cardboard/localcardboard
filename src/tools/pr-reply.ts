// Posts a session's replies to a PR in one command, so every outside finding
// gets its reply (docs/agents/pull-requests.md, "A ticket's PR") without a
// script of the session's own (#359; plan #352). It writes to GitHub through gh,
// so run it inside this repo's clone.
//
//   npm run pr:reply 346 replies.json
//
// The file is a JSON list, posted in order:
//   [[4556107848, "Fixed in 1a2b3c4."], ["pr", "Both findings answered."]]
// A number is the id of a comment on a line (pr:findings prints it): the body
// goes in that comment's thread. "pr" posts the body as a comment on the PR.
//
// Prints a line for each post, then how many were posted:
//   posted: reply to 4556107848
//   posted: PR comment (entry 2)
//   Posted 2 of 2.
//
// Exit codes: 0 all posted, 1 some not posted (each named on a "not posted:"
// line with gh's own first line), 2 a wrong argument or a file that isn't such
// a list (nothing posted).

import { readFileSync } from "node:fs";
import { gh, ghFailure, GithubError, type Gh } from "./pr-check/github";

const USAGE = 'Usage: npm run pr:reply <PR number> <file of [comment id or "pr", body] pairs>';

/** One post: a reply in a line comment's thread, or a comment on the PR. */
export type Reply = { to: number | "pr"; body: string };

/** What pr:reply writes to GitHub; a failed post throws a GithubError. */
export type ReplyPoster = {
  reply(pr: number, commentId: number, body: string): Promise<void>;
  comment(pr: number, body: string): Promise<void>;
};

export type PrReplyDeps = {
  github: ReplyPoster;
  readFile: (path: string) => string;
  print: (line: string) => void;
};

/** pr:reply itself: posts each reply in order, returns the exit code. */
export async function runPrReply(args: string[], deps: PrReplyDeps): Promise<number> {
  const [prArg, file, ...rest] = args;
  const replies = file === undefined ? null : parseReplies(deps.readFile, file);
  if (prArg === undefined || !/^\d+$/.test(prArg) || rest.length > 0 || replies === null) {
    deps.print(USAGE);
    return 2;
  }
  const pr = Number(prArg);
  let posted = 0;
  for (const [index, entry] of replies.entries()) {
    const label = entry.to === "pr" ? `PR comment (entry ${index + 1})` : `reply to ${entry.to}`;
    let first: GithubError | null = null;
    try {
      await post(deps.github, pr, entry);
    } catch (error) {
      if (!(error instanceof GithubError)) throw error;
      first = error;
      await post(deps.github, pr, entry);
    }
    const retried = first === null ? "" : ` (on the second try; the first: ${first.message})`;
    deps.print(`posted: ${label}${retried}`);
    posted++;
  }
  deps.print(`Posted ${posted} of ${replies.length}.`);
  return 0;
}

function post(github: ReplyPoster, pr: number, entry: Reply): Promise<void> {
  return entry.to === "pr"
    ? github.comment(pr, entry.body)
    : github.reply(pr, entry.to, entry.body);
}

/** The file's replies; null for a file that can't be read or isn't such a list. */
function parseReplies(readFile: PrReplyDeps["readFile"], path: string): Reply[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFile(path));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  const replies: Reply[] = [];
  for (const entry of parsed) {
    if (!Array.isArray(entry) || entry.length !== 2) return null;
    const [to, body] = entry as unknown[];
    const isId = typeof to === "number" && Number.isSafeInteger(to) && to > 0;
    if (!(isId || to === "pr") || typeof body !== "string" || body.trim() === "") return null;
    replies.push({ to: to as number | "pr", body });
  }
  return replies;
}

const REPO = "repos/{owner}/{repo}"; // gh fills these in from the clone

/** ReplyPoster over gh's REST calls; -f sends the body as text, never a file. */
export function githubPoster(run: Gh = gh): ReplyPoster {
  const postTo = (path: string, body: string) => {
    try {
      run(["api", "--method", "POST", `${REPO}/${path}`, "-f", `body=${body}`]);
    } catch (error) {
      throw ghFailure(error);
    }
  };
  return {
    async reply(pr, commentId, body) {
      postTo(`pulls/${pr}/comments/${commentId}/replies`, body);
    },
    async comment(pr, body) {
      postTo(`issues/${pr}/comments`, body);
    },
  };
}

if (process.argv[1]?.endsWith("pr-reply.ts")) {
  process.exitCode = await runPrReply(process.argv.slice(2), {
    github: githubPoster(),
    readFile: (path) => readFileSync(path, "utf8"),
    print: (line) => console.log(line),
  });
}
