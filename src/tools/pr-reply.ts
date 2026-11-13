// Posts a session's replies to a PR in one command, so every outside finding
// gets its reply (docs/agents/pull-requests.md, "A ticket's PR") without a
// script of the session's own (#359; plan #352). It writes to GitHub through gh,
// so run it inside this repo's clone.
//
//   npm run pr:reply 346 replies.json
//
// The PR is 346 or #346 (#375: read by prNumber, src/tools/pr-check/report.ts).
//
// The file is a JSON list, posted in order:
//   [[4556107848, "Fixed in 1a2b3c4."], ["pr", "Both findings answered."]]
// A number is the id of a comment on a line (pr:findings prints it): the body
// goes in that comment's thread: GitHub takes a reply only to a thread's first
// comment, so a reply's id (a follow-up pr:findings --since printed) is first
// read for the comment it answers, and the body posted there; the printed line
// keeps the file's id. "pr" posts the body as a comment on the PR. A relative
// path is read from the folder npm was run in (npm's INIT_CWD).
//
// A post GitHub refuses, or whose read of the comment fails, is tried once more
// (read and post again); one that fails twice is left, and the rest are still
// posted. gh can fail after GitHub took a post (a dropped
// connection), so a retried post can show twice: check the PR before rerunning.
// Prints a line for each post, then how many were posted:
//   posted: reply to 4556107848
//   posted: PR comment (entry 2) (on the second try; the first: <gh's line>)
//   not posted: reply to 4556107999 (twice: <gh's line>)
//   Posted 2 of 3. Not posted: reply to 4556107999.
// To rerun, keep only the entries not posted in the file.
//
// Exit codes: 0 all posted, 1 some not posted, 2 a wrong argument or a file that
// can't be read or isn't such a list (nothing posted).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gh, ghFailure, GithubError, githubGets, type Gh } from "./pr-check/github";
import { prNumber } from "./pr-check/report"; // #375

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
  const pr = prNumber(prArg); // #375: refuses 0 and a number too long to hold exactly
  if (pr === null || file === undefined || rest.length > 0) {
    deps.print(USAGE);
    return 2;
  }
  const replies = parseReplies(deps.readFile, file);
  if (typeof replies === "string") {
    deps.print(replies);
    deps.print(USAGE);
    return 2;
  }
  const notPosted: string[] = [];
  for (const [index, entry] of replies.entries()) {
    const label = entry.to === "pr" ? `PR comment (entry ${index + 1})` : `reply to ${entry.to}`;
    const failed = await postTwice(deps.github, pr, entry);
    if (failed.length === 2) {
      notPosted.push(label);
      deps.print(`not posted: ${label} (twice: ${failed[1]?.message})`);
    } else {
      const retried = failed[0] ? ` (on the second try; the first: ${failed[0].message})` : "";
      deps.print(`posted: ${label}${retried}`);
    }
  }
  const posted = replies.length - notPosted.length;
  const missing = notPosted.join(", ");
  const left = notPosted.length === 0 ? "" : ` Not posted: ${missing}.`;
  deps.print(`Posted ${posted} of ${replies.length}.${left}`);
  return notPosted.length === 0 ? 0 : 1;
}

/** Posts an entry, once more if GitHub refused it; the errors of the tries that failed. */
async function postTwice(github: ReplyPoster, pr: number, entry: Reply): Promise<GithubError[]> {
  const failed: GithubError[] = [];
  while (failed.length < 2) {
    try {
      if (entry.to === "pr") await github.comment(pr, entry.body);
      else await github.reply(pr, entry.to, entry.body);
      break;
    } catch (error) {
      if (!(error instanceof GithubError)) throw error;
      failed.push(error);
    }
  }
  return failed;
}

/** The file's replies, or why it can't be read as such a list. */
function parseReplies(readFile: PrReplyDeps["readFile"], path: string): Reply[] | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFile(path));
  } catch (error) {
    return `Couldn't read ${path}: ${(error as Error).message}`;
  }
  const shape = `${path} isn't a list of [comment id or "pr", body] pairs`;
  if (!Array.isArray(parsed) || parsed.length === 0) return shape;
  const replies: Reply[] = [];
  for (const [index, entry] of parsed.entries()) {
    const [to, body] = Array.isArray(entry) && entry.length === 2 ? (entry as unknown[]) : [];
    const isId = typeof to === "number" && Number.isSafeInteger(to) && to > 0;
    if (!(isId || to === "pr") || typeof body !== "string" || body.trim() === "")
      return `${shape}: entry ${index + 1} isn't one`;
    replies.push({ to: to as number | "pr", body });
  }
  return replies;
}

const REPO = "repos/{owner}/{repo}"; // gh fills these in from the clone

/**
 * ReplyPoster over gh's REST calls; -f sends the body as text, never a file. A
 * reply goes to the first comment of the named comment's thread.
 */
export function githubPoster(run: Gh = gh): ReplyPoster {
  const { get } = githubGets(run);
  const postTo = (path: string, body: string) => {
    try {
      run(["api", "--method", "POST", `${REPO}/${path}`, "-f", `body=${body}`]);
    } catch (error) {
      throw ghFailure(error);
    }
  };
  return {
    async reply(pr, commentId, body) {
      const { in_reply_to_id } = get<{ in_reply_to_id?: number }>(`pulls/comments/${commentId}`);
      postTo(`pulls/${pr}/comments/${in_reply_to_id ?? commentId}/replies`, body);
    },
    async comment(pr, body) {
      postTo(`issues/${pr}/comments`, body);
    },
  };
}

if (process.argv[1]?.endsWith("pr-reply.ts")) {
  process.exitCode = await runPrReply(process.argv.slice(2), {
    github: githubPoster(),
    readFile: (path) => readFileSync(resolve(process.env.INIT_CWD ?? ".", path), "utf8"),
    print: (line) => console.log(line),
  });
}
