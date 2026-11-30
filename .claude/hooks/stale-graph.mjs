import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, realpathSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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

/** The repository holding `folder`: its git folder, the same for each of its worktrees. */
function repositoryOf(folder) {
  const git = ["-C", folder, "rev-parse", "--path-format=absolute", "--git-common-dir"];
  return realpathSync(execFileSync("git", git, quietly).trim());
}

export function updateStaleGraph(cwd, { graphify, cutoffMs, repo }) {
  // git status and graphify read a checkout's own settings and files, so they run only
  // in a checkout of the repository this hook came from, never wherever a call says.
  if (repositoryOf(cwd) !== repositoryOf(repo)) return;
  const top = execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], quietly).trim();
  const state = join(top, "graphify-out", "graph-update.state");
  const now = checkout(top);
  if (!stale(top, now, state)) return;
  const started = new Date();
  const ran = spawnSync(graphify, ["update", "."], {
    cwd: top,
    stdio: "ignore",
    timeout: cutoffMs,
    killSignal: "SIGKILL",
  });
  // The checkout as it was before the update, dated from its start: the next turn
  // doesn't run it again, unless the checkout or a listed file changed while it ran.
  if (ran.status === 0) {
    writeFileSync(state, now);
    utimesSync(state, started, started);
  }
}
