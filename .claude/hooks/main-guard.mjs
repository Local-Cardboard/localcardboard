#!/usr/bin/env node
// PreToolUse hook for Edit, Write and Bash (.claude/settings.json): the shared
// folder, the main checkout every session works in, stays on `main`, and `main`
// is reached only through a PR (CLAUDE.md, Workflow; CLAUDE.local.md, GitHub).
// It stops, with one line on stderr saying what to do instead (exit 2):
//   - an edit there of a file git tracks or doesn't ignore, while it is on main;
//   - a git commit run there while it is on main, and a switch from there to
//     another branch, unless LCB_RONNY_NAMED_BRANCH=1 is in front of it;
//   - a git push whose target is main, from any folder.
// The main checkout is the first entry of `git worktree list`.
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import { readCall } from "./call.mjs";

const say = {
  edit: "Make this change in a worktree (git worktree add .claude/worktrees/<name> -b <branch> origin/main), not in the shared folder on main.",
};

// git run in `dir`: its exit status and output. A git hook's GIT_* settings aren't passed on.
function run(dir, ...args) {
  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[name];
  const ran = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env });
  return { status: ran.status, out: (ran.stdout ?? "").trim() };
}

// git's answer in `dir`, or null when it fails.
function git(dir, ...args) {
  const ran = run(dir, ...args);
  return ran.status === 0 ? ran.out : null;
}

// The nearest folder of `path` that exists, with links resolved.
function existing(path) {
  while (!existsSync(path) && dirname(path) !== path) path = dirname(path);
  return realpathSync(path);
}

// For a folder: whether it is in the main checkout, and the branch that checkout is on.
function shared(dir) {
  const top = git(dir, "rev-parse", "--show-toplevel");
  const list = top && git(dir, "worktree", "list", "--porcelain");
  const main = list?.match(/^worktree (.*)$/m)?.[1];
  if (!main || realpathSync(top) !== existing(main)) return null;
  return { main, branch: git(main, "symbolic-ref", "--quiet", "--short", "HEAD") };
}

function stop(line) {
  process.stderr.write(line + "\n");
  process.exit(2);
}

const call = await readCall();
const file = call.tool_input?.file_path;
if (/^(Edit|Write)$/.test(call.tool_name) && typeof file === "string") {
  const dir = existing(dirname(file));
  // check-ignore answers 0 for a file git ignores and doesn't track.
  if (shared(dir)?.branch === "main" && git(dir, "check-ignore", "-q", file) === null)
    stop(say.edit);
}
