// Prints the opening of a helper's brief, which the orchestrator typed by hand
// about forty times a milestone (#377). It reads git (and makes Hydrogen's
// review worktree, below) and starts no helper: paste what it prints into the
// helper's task and write the ticket's particulars under its last line. npm
// takes a --flag before `--` as its own, so the arguments go after it:
//
//   npm run pr:brief -- builder 359 --branch m14-359-pr-reply
//   npm run pr:brief -- tester 359 --worktree ~/.t3/worktrees/localcardboard/t3-…
//   npm run pr:brief -- sol 359 --worktree <path>
//   npm run pr:brief -- sol-fix 359 --worktree <path> --since <commit Sol last read>
//   npm run pr:brief -- hydrogen 359 --worktree <path>
//
// Each role's brief names its doc (docs/agents/models.md, "Starting a helper"),
// in the repository's folder (the main checkout, the first of `git worktree
// list`). Every role but the builder's, whose worktree T3 Code makes, names the
// worktree with its branch and last commit, the base (`git merge-base
// origin/main HEAD` there) and the diff command. Without --worktree it is the
// folder npm was run in (npm's INIT_CWD), which a relative path is read from too.
//
// Hydrogen can open only the repository's folder, so for a builder's worktree
// outside it pr:brief makes .claude/worktrees/review-<ticket> there, detached at
// the builder's last commit (one already there is moved to it), and names it,
// with the line that removes it after the review. Node finds the main
// checkout's node_modules from there; the brief says to run `npm ci` first when
// its package-lock.json differs from the main checkout's, or when it has a
// node_modules of its own from an earlier `npm ci` (Node would use that one).
//
// Exit codes: 0 printed, 1 git couldn't read the worktree, 2 a wrong argument.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { prNumber } from "./pr-check/report";

const USAGE =
  "Usage: npm run pr:brief -- <builder|tester|sol|sol-fix|hydrogen> <ticket> " +
  "[--worktree <path>] [--branch <name>] [--since <commit>]";

/** Runs git with these arguments in that folder; what it printed, trimmed. */
export type Git = (cwd: string, args: string[]) => string;

export const gitIn: Git = (cwd, args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export type PrBriefDeps = { git: Git; cwd: string; print: (line: string) => void };

const ROLES = ["builder", "tester", "sol", "sol-fix", "hydrogen"] as const;
type Role = (typeof ROLES)[number];

// CLAUDE.md, graphify: a Codex or Antigravity task opens with this paragraph,
// which .claude/hooks/brief-guard.mjs checks for.
const GRAPHIFY_LINE =
  'Run `graphify query "<task question>"` before any grep or file read (run `graphify update .` ' +
  "first if graphify-out/graph.json is missing), and run `graphify update .` after changing code.";

type Ask = { role: Role; ticket: number; worktree?: string; branch?: string; since?: string };

/** pr:brief itself: prints the brief's opening, returns the exit code. */
export async function runPrBrief(args: string[], deps: PrBriefDeps): Promise<number> {
  const ask = parseArgs(args);
  if (!ask) {
    deps.print(USAGE);
    return 2;
  }
  const from = ask.worktree ? resolve(deps.cwd, ask.worktree) : deps.cwd;
  let lines: string[];
  try {
    lines = brief(ask, from, deps.git);
  } catch (error) {
    const said = String((error as { stderr?: unknown }).stderr ?? "").trim();
    deps.print(`Couldn't read git in ${from}: ${said.split("\n")[0] || (error as Error).message}`);
    return 1;
  }
  for (const line of [...lines, "", "Particulars:"]) deps.print(line);
  return 0;
}

/** The arguments as an ask, or null when they aren't one. */
function parseArgs(args: string[]): Ask | null {
  const [role, ticketArg, ...rest] = args;
  if (!ROLES.includes(role as Role)) return null;
  const ticket = prNumber(ticketArg); // #375: a ticket's number is read as a PR's is
  if (ticket === null) return null;
  const options: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    const name = flag?.match(/^--(worktree|branch|since)$/)?.[1];
    if (!name || value === undefined || name in options) return null;
    options[name] = value;
  }
  const ask: Ask = { role: role as Role, ticket, ...options };
  // --worktree may be left out: the folder npm was run in is the worktree then.
  const needs = ask.role === "builder" ? ["branch"] : [];
  if (ask.role === "sol-fix") needs.push("since");
  return needs.every((name) => name in options) ? ask : null;
}

/** The brief's lines for the ask, read from git in `from`; git's failures throw. */
function brief(ask: Ask, from: string, git: Git): string[] {
  const main =
    git(from, ["worktree", "list", "--porcelain"]).match(/^worktree (.+)$/m)?.[1] ?? from;
  const origin = git(from, ["remote", "get-url", "origin"]);
  const repo = origin.match(/github\.com[:/](.+?)(\.git)?$/)?.[1] ?? origin;
  const about = `ticket #${ask.ticket} in ${repo}`;
  const doc = (path: string) => `Your brief is \`${path}\` in ${main}; read it first and follow`;
  const ticket = `- Ticket: \`gh issue view ${ask.ticket} --json title,body,comments\``;
  if (ask.role === "builder")
    return [
      `You are the builder for ${about}. ${doc("docs/agents/builder-brief.md")} it ` +
        "(your own worktree, test-first with the tdd skill, no pushing, no PR).",
      "",
      ticket,
      `- Your branch: make it, named \`${ask.branch}\``,
    ];

  const tree = git(from, ["rev-parse", "--show-toplevel"]);
  const branch = git(from, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const head = git(from, ["rev-parse", "HEAD"]);
  const base = git(from, ["merge-base", "origin/main", "HEAD"]);
  const place = [
    `- Worktree: ${tree}, branch \`${branch}\`, head ${head}`,
    `- Base: ${base}`,
    `- Base diff: \`git diff ${base}...${head}\``,
  ];
  if (ask.role === "hydrogen")
    return hydrogen(ask, about, doc, { main, tree, branch, base, head }, git);
  if (ask.role === "tester")
    return [
      `You are the tester for ${about} (role in \`docs/agents/models.md\`, "Roles": you ` +
        "didn't write the code; never edit code). Run the full suite and the ticket's own " +
        "examples for real, and report what you saw.",
      "",
      ...place,
      ticket,
      "",
      "Run each command as its own plain Bash call from there, in the foreground.",
    ];
  if (ask.role === "sol")
    return [
      GRAPHIFY_LINE,
      "",
      `You are Sol, reviewing ${about} before its PR opens. ` +
        `${doc("docs/agents/sol-review.md")} it, including its report form.`,
      "",
      ...place,
      ticket,
      "",
      "The spec sections to read are under Particulars.",
    ];
  const since = ask.since ?? "";
  return [
    GRAPHIFY_LINE,
    "",
    `You are Sol, reviewing a fix round of ${about}. ` +
      `${doc("docs/agents/sol-review.md")} its "A fix round", including its report form.`,
    "",
    ...place,
    `- Change since your last read (${since}): \`git diff ${since} ${head}\``,
    ticket,
    "",
    "The ledger, the findings turned down and the spec sections are under Particulars.",
  ];
}

type Place = { main: string; tree: string; branch: string; base: string; head: string };

/**
 * Hydrogen's brief. It can open only the repository's folder (docs/agents/
 * hydrogen-review.md), so a builder's worktree outside it is given as a review
 * worktree there, detached at the builder's last commit: made, or moved when it
 * is there from an earlier read.
 */
function hydrogen(ask: Ask, about: string, doc: (path: string) => string, at: Place, git: Git) {
  const lines = (tree: string, place: string, after: string[]) => [
    GRAPHIFY_LINE,
    "",
    `You are Hydrogen, reviewing ${about} once, beside Sol, before its PR opens. ` +
      `${doc("docs/agents/hydrogen-review.md")} it, including its report form, and read ` +
      "the worktree's `AGENTS.md` (Antigravity doesn't load it ahead of the task).",
    "",
    `- Worktree: ${tree}, ${place}`,
    `- Base: ${at.base}`,
    `- Base diff: \`git diff ${at.base}...${at.head}\``,
    `- Ticket: \`gh issue view ${ask.ticket} --json title,body,comments\``,
    "",
    ...after,
  ];
  const working = "Run every command with the worktree as its working folder";
  if (at.tree === at.main || at.tree.startsWith(`${at.main}/`))
    return lines(at.tree, `branch \`${at.branch}\`, head ${at.head}`, [`${working}.`]);

  const review = join(at.main, ".claude/worktrees", `review-${ask.ticket}`);
  const listed = git(at.main, ["worktree", "list", "--porcelain"]).split("\n");
  if (listed.includes(`worktree ${review}`)) git(review, ["checkout", "-q", "--detach", at.head]);
  else git(at.main, ["worktree", "add", "-q", "--detach", review, at.head]);
  const lockfile = (folder: string) => {
    try {
      return readFileSync(join(folder, "package-lock.json"), "utf8");
    } catch {
      return null;
    }
  };
  const differs = lockfile(review) !== lockfile(at.main);
  const builders = `(the builder's is ${at.tree}, branch \`${at.branch}\`)`;
  return lines(review, `detached at ${at.head} ${builders}`, [
    `${working}; \`npm test -- <file>\` runs there with the main checkout's node_modules.`,
    ...(differs
      ? ["Its package-lock.json differs from the main checkout's: run `npm ci` there first."]
      : existsSync(join(review, "node_modules"))
        ? [
            "It has a node_modules of its own, which Node uses before the main checkout's: " +
              "run `npm ci` there first.",
          ]
        : []),
    `When the review is done the session removes the worktree: \`git -C ${at.main} worktree ` +
      `remove ${review}\`.`,
  ]);
}

if (process.argv[1]?.endsWith("pr-brief.ts")) {
  process.exitCode = await runPrBrief(process.argv.slice(2), {
    git: gitIn,
    cwd: process.env.INIT_CWD ?? process.cwd(),
    print: (line) => console.log(line),
  });
}
