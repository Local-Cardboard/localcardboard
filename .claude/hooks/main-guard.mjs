#!/usr/bin/env node
// PreToolUse hook for Edit, Write and Bash (.claude/settings.json): the shared
// folder, the main checkout every session works in, stays on `main`, and `main`
// is reached only through a PR (AGENTS.md, "Every change"; CLAUDE.local.md, GitHub).
// It stops, with one line on stderr saying what to do instead (exit 2):
//   - an edit there of a file git tracks or doesn't ignore, while it is on main;
//   - a git commit run there while it is on main, and a switch from there to
//     another branch, unless LCB_RONNY_NAMED_BRANCH=1 is in front of it;
//   - a git push whose target is main, from any folder.
// The main checkout is the first entry of `git worktree list`. A worktree that
// the same command line makes with `git worktree add` counts as a worktree,
// though its folder doesn't exist yet when the guard reads the line.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";
import { commandsOf, readCall } from "./call.mjs";

const say = {
  edit: "Make this change in a worktree (git worktree add .claude/worktrees/<name> -b <branch> origin/main), not in the shared folder on main.",
  commit:
    "Commit in your worktree (cd <worktree> && git commit, or git -C <worktree> commit), not in the shared folder on main.",
  branch:
    "The shared folder stays on main: build in a worktree (git worktree add .claude/worktrees/<name> -b <branch> origin/main); if Ronny named this branch for it, run: LCB_RONNY_NAMED_BRANCH=1 git switch <branch>",
  push: "Never push to main: push your branch (git push -u origin <branch>) and merge its PR with npm run pr:merge <n>.",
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
  // check-ignore answers 1 for a file git tracks or doesn't ignore (0 ignored, 128 failed).
  if (shared(dir)?.branch === "main" && run(dir, "check-ignore", "-q", file).status === 1)
    stop(say.edit);
}

// The folder a `cd` or `-C` leads to from `cwd`, or null when it can't be known:
// call.mjs empties a quoted path, and a variable's value isn't in the call. A
// command in an unknown folder is let through, not taken for the shared folder.
function into(cwd, path) {
  if (/["'$`]/.test(path)) return null;
  const to = path.replace(/^~(?=\/|$)/, homedir());
  return cwd === null && !isAbsolute(to) ? null : resolve(cwd ?? "", to);
}

// A git command's words: the folder it runs in (after any -C), its VAR=x
// prefixes, its subcommand and that subcommand's own words.
function gitCommand(command, cwd) {
  const words = command.split(/\s+/);
  const vars = [];
  while (/^\w+=/.test(words[0])) vars.push(words.shift());
  if (words.shift() !== "git") return null;
  let dir = cwd;
  while (words[0]?.startsWith("-")) {
    const option = words.shift();
    if (option === "-C") dir = into(dir, words.shift() ?? "");
    else if (option === "-c") words.shift();
  }
  return { vars, dir, sub: words.shift(), args: words };
}

// Whether a switch or checkout moves its folder to a branch other than main.
function leavesMain({ sub, args, dir }) {
  const named = args.filter((word) => !word.startsWith("-"));
  if (sub === "switch")
    return (
      named[0] !== "main" || args.some((word) => /^-[cCd]|^--(create|orphan|detach)/.test(word))
    );
  if (args.some((word) => /^-[bB]|^--(orphan|detach)$/.test(word))) return true;
  // A checkout of files (`--`, or a path that isn't a commit) stays on its branch.
  if (args.includes("--")) return false;
  // `-` is the branch the folder was on before.
  if (args.includes("-")) return git(dir, "rev-parse", "--abbrev-ref", "@{-1}") !== "main";
  if (!named[0] || named[0] === "main") return false;
  // A name only a remote has is a branch too: git makes the local one from it.
  return (
    git(dir, "rev-parse", "--verify", "--quiet", `${named[0]}^{commit}`) !== null ||
    !!git(dir, "for-each-ref", "--count=1", `refs/remotes/*/${named[0]}`)
  );
}

// Whether a push's target is main: a refspec whose destination is main
// (`main`, `HEAD:main`, `+x:refs/heads/main`), or no refspec from a folder on main.
function pushesMain({ args, dir }) {
  const named = [];
  for (let i = 0; i < args.length; i++) {
    if (/^(-o|--(push-option|receive-pack|exec))$/.test(args[i])) i++;
    else if (!args[i].startsWith("-")) named.push(args[i]);
  }
  const refspecs = named.slice(1);
  const onMain = () =>
    dir !== null && git(dir, "symbolic-ref", "--quiet", "--short", "HEAD") === "main";
  // Every branch at once takes main with it.
  if (args.some((word) => /^--(all|mirror|branches)$/.test(word))) return true;
  // Tags alone push no branch.
  if (!refspecs.length && args.includes("--tags")) return false;
  if (!refspecs.length) return onMain();
  // `HEAD` with no destination pushes the branch its folder is on.
  return refspecs.some((refspec) => {
    const to = refspec.replace(/^\+/, "").split(":").pop();
    return /^(refs\/heads\/)?main$/.test(to) || (to === "HEAD" && onMain());
  });
}

// The folder a `git worktree add` will make: its first word that isn't an option
// or an option's value (`-b x`, and grouped as in `-qb x`). `unknown` when the
// line doesn't show it (a quoted or variable path); nothing for a folder that is
// already there with files in it, which git refuses to add and the guard still covers.
function worktreeMade({ args, dir }) {
  if (args[0] !== "add") return {};
  for (let i = 1; i < args.length; i++) {
    if (/^(-[a-zA-Z]*[bB]|--reason)$/.test(args[i])) i++;
    else if (!args[i].startsWith("-")) {
      const path = dir === null ? null : into(dir, args[i]);
      if (path === null) return { unknown: true };
      return existsSync(path) && readdirSync(path).length ? {} : { path };
    }
  }
  return {};
}

if (call.tool_name === "Bash" && typeof call.cwd === "string") {
  let cwd = call.cwd;
  // Worktrees this command line makes before it uses them. Their folders don't
  // exist yet, so `existing` would take them for the shared folder they sit in.
  // One whose path the line doesn't show stands for any folder that isn't there yet.
  const made = [];
  let madeUnknown = false;
  const inMade = (dir) =>
    made.some((path) => dir === path || dir.startsWith(path + "/")) ||
    (madeUnknown && !existsSync(dir));
  for (const command of commandsOf(call.tool_input?.command)) {
    const cd = /^cd(?:\s+(\S+))?$/.exec(command);
    if (cd) {
      if (cd[1] !== "-") cwd = into(cwd, cd[1] ?? "~");
      continue;
    }
    const found = gitCommand(command, cwd);
    if (found?.sub === "push" && pushesMain(found)) stop(say.push);
    if (found?.sub === "worktree") {
      const { path, unknown } = worktreeMade(found);
      if (path) made.push(path);
      if (unknown) madeUnknown = true;
    }
    if (!found?.dir || !["commit", "switch", "checkout"].includes(found.sub)) continue;
    if (inMade(found.dir)) continue;
    const there = shared(existing(found.dir));
    if (!there) continue;
    if (found.sub === "commit" && there.branch === "main") stop(say.commit);
    const named = found.vars.includes("LCB_RONNY_NAMED_BRANCH=1");
    if (found.sub !== "commit" && !named && leavesMain(found)) stop(say.branch);
  }
}
