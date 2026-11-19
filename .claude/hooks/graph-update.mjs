#!/usr/bin/env node
// Graphify's git hooks skip linked worktrees. At turn end, refresh the session's checkout
// if its graph is stale. Codex runs this hook from the main checkout.
// A failed or timed-out update lets the turn end silently and leaves the state for a retry.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readCall } from "./call.mjs";

const graphify = process.env.LCB_GRAPHIFY || "/home/lcb-claude/.local/bin/graphify";

const quietly = { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] };

/** The file's modified time in milliseconds, or undefined when it isn't there. */
const modified = (file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs;

/** The checkout at `top` as git sees it: HEAD's commit, then `git status` outside the graph. */
function checkout(top) {
  const git = (...args) => execFileSync("git", ["-C", top, ...args], quietly);
  const head = git("rev-parse", "--verify", "-q", "HEAD").trim();
  // Changed and new files, NUL-separated: `XY path`, a rename followed by its old path.
  const status = git(
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--",
    ".",
    ":(exclude)graphify-out",
  );
  return `${head}\n${status}`;
}

/** Whether `now`, the checkout at `top`, has code its graph doesn't cover. */
function stale(top, now, state) {
  if (modified(join(top, "graphify-out", "graph.json")) === undefined) return true;
  let remembered, date;
  try {
    remembered = readFileSync(state, "utf8");
    date = statSync(state).mtimeMs;
  } catch {
    return true;
  }
  if (remembered !== now) return true;
  const entries = now.slice(now.indexOf("\n") + 1).split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    if (entry[0] === "R" || entry[0] === "C") i++;
    // A deleted file has no time to compare.
    if ((modified(join(top, entry.slice(3))) ?? 0) > date) return true;
  }
  return false;
}

try {
  const call = await readCall();
  const top = execFileSync("git", ["-C", call.cwd, "rev-parse", "--show-toplevel"], quietly).trim();
  const state = join(top, "graphify-out", "graph-update.state");
  const now = checkout(top);
  if (stale(top, now, state)) {
    const started = new Date();
    const ran = spawnSync(graphify, ["update", "."], {
      cwd: top,
      stdio: "ignore",
      timeout: Number(process.env.LCB_GRAPHIFY_CUTOFF_MS) || 50_000,
      killSignal: "SIGKILL",
    });
    // The checkout as it was before the update, dated from its start: the next turn
    // doesn't run it again, unless the checkout or a listed file changed while it ran.
    if (ran.status === 0) {
      writeFileSync(state, now);
      utimesSync(state, started, started);
    }
  }
} catch {}
process.exit(0);
