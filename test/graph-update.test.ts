import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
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
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The hook run as Claude Code runs a Stop hook (the session's details as JSON on
// stdin), against a temporary repository of its own, with a stand-in for graphify
// that records each call and the folder it ran in.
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
  /** Sets a file's modified time to `now` plus this many seconds. */
  const age = (file: string, seconds: number) => utimesSync(file, now + seconds, now + seconds);

  beforeAll(() => {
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
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  /** Runs the hook as a turn ends in `cwd`; returns its exit code, its output and graphify's calls. */
  const stop = (cwd = repo, bin = graphify, cutoff = "") => {
    rmSync(calls, { force: true });
    const input = JSON.stringify({ hook_event_name: "Stop", cwd, stop_hook_active: false });
    const ran = spawnSync("node", [hook], {
      input,
      encoding: "utf8",
      env: { ...process.env, LCB_GRAPHIFY: bin, LCB_GRAPHIFY_CUTOFF_MS: cutoff },
    });
    const made = existsSync(calls) ? readFileSync(calls, "utf8") : "";
    return { code: ran.status, said: ran.stdout + ran.stderr, calls: made };
  };
  const quiet = { code: 0, said: "", calls: "" };

  it("updates a graph older than a changed file, from the top of the checkout, and leaves a current one alone", () => {
    writeFileSync(graph(), "{}");
    age(join(repo, "src", "a.ts"), -100);
    expect(stop()).toEqual(quiet);

    // An update that leaves the graph as it was (a doc edit) still counts: it runs once.
    age(graph(), -100);
    writeFileSync(join(repo, "README.md"), "hello\n");
    age(join(repo, "README.md"), -50);
    expect(stop()).toEqual({ code: 0, said: "", calls: `update . in ${repo}\n` });
    expect(stop()).toEqual(quiet);

    // A changed file, then a new one, newer than the graph.
    writeFileSync(join(repo, "src", "a.ts"), "export const a = 2;\n");
    age(join(repo, "src", "a.ts"), 100);
    const updated = { code: 0, said: "", calls: `update . in ${repo}\n` };
    expect(stop(join(repo, "src"))).toEqual(updated);
    age(graph(), 200);
    expect(stop()).toEqual(quiet);
    writeFileSync(join(repo, "src", "b.ts"), "export const b = 1;\n");
    age(join(repo, "src", "b.ts"), 300);
    expect(stop()).toEqual(updated);

    // Committed, with the graph older than the commit.
    git("add", ".");
    git("commit", "-q", "-m", "second");
    age(graph(), -1800);
    age(join(repo, "src", "a.ts"), -1900);
    age(join(repo, "src", "b.ts"), -1900);
    expect(stop()).toEqual(updated);
    age(graph(), 400);
    expect(stop()).toEqual(quiet);

    // A file edited while the update runs is still newer than the graph: the next
    // turn's end updates again, and the one after that does not.
    const editing = join(home, "editing");
    const edit = `[ -f '${home}/edited' ] || { sleep 0.1; echo late >> README.md; touch '${home}/edited'; }`;
    writeFileSync(editing, `#!/bin/sh\necho "$* in $(pwd)" >> '${calls}'\n${edit}\n`);
    chmodSync(editing, 0o755);
    age(graph(), -100);
    expect(stop(repo, editing)).toEqual(updated);
    expect(stop(repo, editing)).toEqual(updated);
    expect(stop(repo, editing)).toEqual(quiet);
  });

  it("makes the graph when there is none", () => {
    rmSync(graph(), { force: true });
    expect(stop()).toEqual({ code: 0, said: "", calls: `update . in ${repo}\n` });
  });

  it("exits 0 and prints nothing with no graphify to run, one that fails, or no checkout", () => {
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
  });
});
