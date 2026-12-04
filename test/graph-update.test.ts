import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { updateStaleGraph } from "../.claude/hooks/stale-graph.mjs";

// The hook run as Claude Code runs a Stop hook (the session's details as JSON on
// stdin), against a temporary repository of its own, with a stand-in for graphify
// that records each call and the folder it ran in.
// Codex reads a repo's hooks only from `.codex/hooks.json`, and with none a Codex
// builder's graph went stale unless it remembered the update (#446).
const stopCommands = (file: string): string[] =>
  (JSON.parse(readFileSync(file, "utf8")).hooks.Stop as { hooks: { command: string }[] }[])
    .flatMap((group) => group.hooks)
    .map((hook) => hook.command);

describe("the graph-update hook's registration", () => {
  it("runs at the end of a turn for Claude and for Codex", () => {
    for (const file of [".claude/settings.json", ".codex/hooks.json"]) {
      expect(
        stopCommands(file).filter((command) => command.includes("graph-update.mjs")),
      ).toHaveLength(1);
    }
  });
});

describe("the graph-update hook", () => {
  const hook = resolve(".claude/hooks/graph-update.mjs");
  let home: string;
  let repo: string;
  let graphify: string;
  let calls: string;
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: "pipe" });
  const now = Date.now() / 1000;
  const graph = () => join(repo, "graphify-out", "graph.json");
  const state = () => join(repo, "graphify-out", "graph-update.state");
  /** Sets a file's modified time to `now` plus this many seconds. */
  const age = (file: string, seconds: number) => utimesSync(file, now + seconds, now + seconds);

  // Each case gets a repository of its own: one case moves and commits files the
  // others read, so a shared one made them depend on the order they ran in.
  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "graph-update-")));
    repo = join(home, "repo");
    calls = join(home, "calls.log");
    graphify = join(home, "graphify");
    writeFileSync(graphify, `#!/bin/sh\necho "$* in $(pwd)" >> '${calls}'\n`);
    chmodSync(graphify, 0o755);
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "test");
    writeFileSync(join(repo, ".gitignore"), "graphify-out/\n");
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");
    git("add", ".");
    // The commit is dated an hour ago, so a graph made since is newer than it.
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", "first"], {
      env: { ...process.env, GIT_COMMITTER_DATE: `${Math.floor(now - 3600)} +0000` },
    });
    mkdirSync(join(repo, "graphify-out"));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  /** Runs the hook as a turn ends in `cwd`; returns its exit code, its output and graphify's calls. */
  const stop = (cwd = repo, bin = graphify, cutoff = "", ownRepo = repo) => {
    rmSync(calls, { force: true });
    const input = JSON.stringify({ hook_event_name: "Stop", cwd, stop_hook_active: false });
    const ran = spawnSync("node", [hook], {
      input,
      encoding: "utf8",
      env: {
        ...process.env,
        LCB_GRAPHIFY: bin,
        LCB_GRAPHIFY_CUTOFF_MS: cutoff,
        LCB_GRAPH_REPO: ownRepo,
      },
    });
    const made = existsSync(calls) ? readFileSync(calls, "utf8") : "";
    return { code: ran.status, said: ran.stdout + ran.stderr, calls: made };
  };
  const quiet = { code: 0, said: "", calls: "" };

  const callsAfterUpdate = (cwd = repo, bin = graphify) => {
    rmSync(calls, { force: true });
    updateStaleGraph(cwd, { graphify: bin, cutoffMs: 50_000, repo });
    return existsSync(calls) ? readFileSync(calls, "utf8") : "";
  };
  const ranOnce = () => `update . in ${repo}\n`;

  it("updates a graph older than a changed file, from the top of the checkout, and leaves a current one alone", () => {
    // With no remembered checkout, the update runs once.
    writeFileSync(graph(), "{}");
    age(join(repo, "src", "a.ts"), -100);
    const updated = ranOnce();
    expect(callsAfterUpdate()).toBe(updated);
    expect(callsAfterUpdate()).toBe("");

    // An update that leaves the graph as it was (a doc edit) still counts: it runs once.
    writeFileSync(join(repo, "README.md"), "hello\n");
    expect(callsAfterUpdate()).toBe(updated);
    expect(callsAfterUpdate()).toBe("");

    // A changed file, then a new one, newer than the remembered checkout.
    writeFileSync(join(repo, "src", "a.ts"), "export const a = 2;\n");
    expect(callsAfterUpdate(join(repo, "src"))).toBe(updated);
    expect(callsAfterUpdate()).toBe("");
    writeFileSync(join(repo, "src", "b.ts"), "export const b = 1;\n");
    expect(callsAfterUpdate()).toBe(updated);

    // A listed file edited again: the list is the same, but the file is newer.
    age(state(), -100);
    writeFileSync(join(repo, "src", "b.ts"), "export const b = 2;\n");
    expect(callsAfterUpdate()).toBe(updated);
    expect(callsAfterUpdate()).toBe("");

    // Committed.
    git("add", ".");
    git("commit", "-q", "-m", "second");
    expect(callsAfterUpdate()).toBe(updated);
    expect(callsAfterUpdate()).toBe("");

    // A file edited while the update runs is still newer than the remembered
    // checkout: the next turn's end updates again, and the one after that does not.
    const editing = join(home, "editing");
    const edit = `[ -f '${home}/edited' ] || { sleep 0.1; echo late >> README.md; touch '${home}/edited'; }`;
    writeFileSync(editing, `#!/bin/sh\necho "$* in $(pwd)" >> '${calls}'\n${edit}\n`);
    chmodSync(editing, 0o755);
    writeFileSync(join(repo, "README.md"), "hello again\n");
    expect(callsAfterUpdate(repo, editing)).toBe(updated);
    expect(callsAfterUpdate(repo, editing)).toBe(updated);
    expect(callsAfterUpdate(repo, editing)).toBe("");
    git("commit", "-qam", "third");
    expect(callsAfterUpdate()).toBe(updated);
  });

  /** Brings the graph up to date with the checkout as it is, so the next turn's end is quiet. */
  const settle = () => {
    writeFileSync(graph(), "{}");
    callsAfterUpdate();
    expect(callsAfterUpdate()).toBe("");
  };

  it("updates once after an edit the last update covered is discarded", () => {
    settle();
    writeFileSync(join(repo, "src", "a.ts"), "export const a = 3;\n");
    expect(callsAfterUpdate()).toBe(ranOnce());
    git("checkout", "--", "src/a.ts");
    expect(callsAfterUpdate()).toBe(ranOnce());
    expect(callsAfterUpdate()).toBe("");
  });

  it("updates once after a file is moved and not edited", () => {
    settle();
    git("mv", "src/a.ts", "src/c.ts");
    age(join(repo, "src", "c.ts"), -1000);
    expect(callsAfterUpdate()).toBe(ranOnce());
    expect(callsAfterUpdate()).toBe("");
  });

  it("updates once after the checkout moves to a commit older than the graph", () => {
    writeFileSync(join(repo, "src", "b.ts"), "export const b = 1;\n");
    git("add", ".");
    git("commit", "-q", "-m", "second");
    settle();
    // The first commit, dated an hour ago.
    git("checkout", "-q", "--detach", git("rev-list", "--max-parents=0", "HEAD").trim());
    expect(callsAfterUpdate()).toBe(ranOnce());
    expect(callsAfterUpdate()).toBe("");
  });

  it("updates a worktree of the same repository, and nothing in another one", () => {
    rmSync(graph(), { force: true });
    const worktree = join(home, "worktree");
    git("worktree", "add", "-q", worktree);
    mkdirSync(join(worktree, "graphify-out"));
    expect(callsAfterUpdate(join(worktree, "src"))).toBe(`update . in ${worktree}\n`);

    const other = join(home, "other");
    execFileSync("git", ["init", "-q", "-b", "main", other]);
    expect(callsAfterUpdate(other)).toBe("");
    expect(stop(other)).toEqual(quiet);
    expect(stop(repo, graphify, "", "")).toEqual(quiet);
  });

  // Codex runs .codex/hooks.json's command in the session's folder: in a linked worktree,
  // git's common folder names the main checkout, and its copy of the hook runs.
  it("runs from .codex/hooks.json's own command in a linked worktree", () => {
    const hooks = join(repo, ".claude", "hooks");
    mkdirSync(hooks, { recursive: true });
    for (const file of ["graph-update.mjs", "call.mjs", "stale-graph.mjs"]) {
      copyFileSync(resolve(".claude/hooks", file), join(hooks, file));
    }
    git("add", ".");
    git("commit", "-q", "-m", "hooks");
    const worktree = join(home, "worktree");
    git("worktree", "add", "-q", worktree);
    rmSync(join(worktree, ".claude"), { recursive: true });
    mkdirSync(join(worktree, "graphify-out"));
    const cwd = join(worktree, "src");
    const [command] = stopCommands(".codex/hooks.json").filter((each) =>
      each.includes("graph-update.mjs"),
    );
    const ran = spawnSync("sh", ["-c", command!], {
      cwd,
      input: JSON.stringify({ hook_event_name: "Stop", cwd, stop_hook_active: false }),
      encoding: "utf8",
      env: { ...process.env, LCB_GRAPHIFY: graphify, LCB_GRAPH_REPO: "" },
    });
    expect({ code: ran.status, said: ran.stdout + ran.stderr }).toEqual({ code: 0, said: "" });
    expect(readFileSync(calls, "utf8")).toBe(`update . in ${worktree}\n`);
  });

  it("makes the graph when there is none", () => {
    rmSync(graph(), { force: true });
    expect(stop()).toEqual({ code: 0, said: "", calls: `update . in ${repo}\n` });
  });

  it("exits 0 and prints nothing with no graphify to run, one that fails, no checkout, or no state file to use", () => {
    rmSync(graph(), { force: true });
    expect(stop(repo, join(home, "missing"))).toEqual(quiet);
    const failing = join(home, "failing");
    writeFileSync(failing, "#!/bin/sh\necho 'graphify: broken' >&2\necho partial\nexit 1\n");
    chmodSync(failing, 0o755);
    expect(stop(repo, failing)).toEqual(quiet);
    expect(stop(home)).toEqual(quiet);

    // An update that ignores the signal to end is cut off all the same.
    const hanging = join(home, "hanging");
    writeFileSync(hanging, "#!/bin/sh\ntrap '' TERM\nsleep 4\n");
    chmodSync(hanging, 0o755);
    const before = Date.now();
    expect(stop(repo, hanging, "200")).toEqual(quiet);
    expect(Date.now() - before).toBeLessThan(2000);

    // A graph that can't be read (a link to itself): nothing runs.
    symlinkSync("graph.json", graph());
    expect(stop()).toEqual(quiet);
    rmSync(graph(), { force: true });

    // A remembered checkout that can't be read or written (a folder in its place):
    // the update runs, silently, at every turn's end.
    writeFileSync(graph(), "{}");
    rmSync(state(), { force: true });
    mkdirSync(state());
    const updated = { code: 0, said: "", calls: ranOnce() };
    expect(stop()).toEqual(updated);
    expect(stop()).toEqual(updated);
  });
});
