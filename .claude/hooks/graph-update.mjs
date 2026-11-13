#!/usr/bin/env node
// Stop hook (.claude/settings.json): when a turn ends with the code graph older
// than the code, runs `graphify update .` at the top of the checkout the session
// is in. CLAUDE.md, graphify: "After modifying code, run `graphify update .`";
// Graphify's own git hooks skip linked worktrees, where every ticket is built.
//
// The graph is older than the code when graphify-out/graph.json is missing, or
// older than a file git lists as changed or new, or than the last commit.
// After an update that worked, the graph's date is the time that update started,
// changed or not, so a file edited while it ran is still newer than the graph.
// It never keeps a turn from ending and never prints: it exits 0 whatever
// happens, and an update that can't run or fails is left alone.
// An update still running after 50 seconds is killed, whatever signals it handles.
// LCB_GRAPHIFY names another graphify binary and LCB_GRAPHIFY_CUTOFF_MS another
// cutoff (the tests' stand-ins).
import { execFileSync, spawnSync } from "node:child_process";
import { statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { readCall } from "./call.mjs";

const graphify = process.env.LCB_GRAPHIFY || "/home/lcb-claude/.local/bin/graphify";

// Git's errors stay out of the turn, as everything else here does.
const quietly = { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] };

/** The file's modified time in milliseconds, or undefined when it isn't there. */
const modified = (file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs;

/** Whether the checkout at `top` has code newer than its graph. */
function stale(top) {
  const graph = modified(join(top, "graphify-out", "graph.json"));
  if (graph === undefined) return true;
  const git = (...args) => execFileSync("git", ["-C", top, ...args], quietly);
  if (Number(git("log", "-1", "--format=%ct")) * 1000 > graph) return true;
  // Changed and new files, NUL-separated: `XY path`, a rename followed by its old path.
  const entries = git("status", "--porcelain=v1", "-z", "--untracked-files=all").split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    if (entry[0] === "R" || entry[0] === "C") i++;
    // A deleted file has no time to compare; graphify-out/ is the graph itself.
    const path = entry.slice(3);
    if (path.startsWith("graphify-out/")) continue;
    if ((modified(join(top, path)) ?? 0) > graph) return true;
  }
  return false;
}

try {
  const call = await readCall();
  const top = execFileSync("git", ["-C", call.cwd, "rev-parse", "--show-toplevel"], quietly).trim();
  if (stale(top)) {
    const started = new Date();
    const ran = spawnSync(graphify, ["update", "."], {
      cwd: top,
      stdio: "ignore",
      timeout: Number(process.env.LCB_GRAPHIFY_CUTOFF_MS) || 50_000,
      killSignal: "SIGKILL",
    });
    // An update that found nothing to change leaves graph.json as it was (a doc
    // edit, say), so its date is moved to the update's start: the next turn doesn't
    // run it again, unless a file changed while it ran.
    if (ran.status === 0) utimesSync(join(top, "graphify-out", "graph.json"), started, started);
  }
} catch {}
process.exit(0);
