import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkPullRequest, DECLARATION, memorySearch } from "../src/tools/memory-search";

const SCRIPT = fileURLToPath(new URL("../src/tools/memory-search.ts", import.meta.url));
const CLAUDE_SEARCH = "mcp__notion__notion-memory-search";

// T3's tables as its live record declares them.
const THREADS =
  "CREATE TABLE orchestration_v2_projection_threads ( thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, default_provider TEXT NOT NULL, runtime_mode TEXT NOT NULL, interaction_mode TEXT NOT NULL, active_provider_thread_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL , provider_instance_id TEXT, fork_run_ids_json TEXT)";
const TURN_ITEMS =
  "CREATE TABLE orchestration_v2_projection_turn_items ( turn_item_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, node_id TEXT, provider_thread_id TEXT, provider_turn_id TEXT, parent_item_id TEXT, ordinal INTEGER NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL , inline_work_output INTEGER NOT NULL DEFAULT 0)";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 26, 10, minute)).toISOString();

// A T3 record under `home`, as T3CODE_HOME would point at it.
function t3Record(home: string) {
  const file = join(home, "userdata", "statev2.sqlite");
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(THREADS);
  db.exec(TURN_ITEMS);
  let ordinal = 0;
  const turnItem = (thread: string, type: string, status: string, payload: object) => {
    ordinal += 1;
    db.prepare(
      `INSERT INTO orchestration_v2_projection_turn_items
         (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(`item-${ordinal}`, thread, ordinal, type, status, at(59), JSON.stringify(payload));
  };
  return {
    file,
    thread(
      id: string,
      {
        worktree,
        root = id,
        createdAt = at(0),
      }: { worktree: string | null; root?: string; createdAt?: string },
    ) {
      const payload = { worktreePath: worktree, lineage: { rootThreadId: root } };
      db.prepare(
        `INSERT INTO orchestration_v2_projection_threads
           (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, payload_json)
         VALUES (?, 'localcardboard', ?, 'claudeAgent', 'full-access', 'default', ?, ?, ?)`,
      ).run(id, id, createdAt, createdAt, JSON.stringify(payload));
    },
    search(
      thread: string,
      startedAt: string,
      { status = "completed", toolName = CLAUDE_SEARCH } = {},
    ) {
      turnItem(thread, "dynamic_tool", status, { toolName, startedAt });
    },
    edit(
      thread: string,
      startedAt: string,
      files: { fileName?: string; changes?: { path: string }[] },
    ) {
      turnItem(thread, "file_change", "completed", { ...files, startedAt });
    },
    raw: (sql: string) => db.exec(sql),
    close: () => db.close(),
  };
}

let home: string;
let record: ReturnType<typeof t3Record>;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "lcb-memory-search-")));
  record = t3Record(home);
});
afterEach(() => {
  record.close();
  rmSync(home, { recursive: true, force: true });
});

describe("memorySearch", () => {
  const checkout = "/work/lcb";
  const verdict = (now = at(30), caller?: string) =>
    memorySearch(checkout, record.file, { now: new Date(now), caller });

  it("says searched when a memory search started before the first edit", () => {
    record.thread("A", { worktree: checkout });
    record.search("A", at(1));
    record.edit("A", at(2), { fileName: `${checkout}/src/a.ts` });
    record.edit("A", at(3), { fileName: `${checkout}/src/b.ts` });
    expect(verdict()).toEqual({ kind: "searched", thread: "A", searchedAt: at(1) });
  });

  it("says skipped, naming the file, when an edit came before any search", () => {
    record.thread("A", { worktree: checkout });
    record.edit("A", at(2), { fileName: `${checkout}/src/b.ts` });
    record.edit("A", at(1), { fileName: `${checkout}/src/a.ts` });
    record.search("A", at(3));
    expect(verdict()).toEqual({ kind: "skipped", thread: "A", editedAt: at(1), file: "src/a.ts" });
  });

  it("counts a parent's search before the edit of a delegate it briefed", () => {
    record.thread("parent", { worktree: null });
    record.thread("delegate", { worktree: checkout, root: "parent" });
    record.search("parent", at(1));
    record.edit("delegate", at(2), { fileName: `${checkout}/src/a.ts` });
    expect(verdict()).toEqual({ kind: "searched", thread: "parent", searchedAt: at(1) });
  });

  it("counts a search by a sibling delegate in a worktree of its own", () => {
    record.thread("parent", { worktree: null });
    record.thread("sibling", { worktree: "/work/sibling", root: "parent" });
    record.thread("delegate", { worktree: checkout, root: "parent" });
    record.search("sibling", at(1));
    record.edit("delegate", at(2), { fileName: `${checkout}/src/a.ts` });
    expect(verdict()).toEqual({ kind: "searched", thread: "sibling", searchedAt: at(1) });
  });

  it("names the delegate whose edit came before its family's first search", () => {
    record.thread("parent", { worktree: null });
    record.thread("delegate", { worktree: checkout, root: "parent" });
    record.edit("delegate", at(1), { fileName: `${checkout}/src/a.ts` });
    record.search("parent", at(2));
    expect(verdict()).toEqual({
      kind: "skipped",
      thread: "delegate",
      editedAt: at(1),
      file: "src/a.ts",
    });
  });

  it("leaves out a search by a thread of another family", () => {
    record.thread("A", { worktree: checkout });
    record.thread("other", { worktree: "/work/elsewhere" });
    record.search("other", at(1));
    record.edit("A", at(2), { fileName: `${checkout}/src/a.ts` });
    expect(verdict()).toMatchObject({ kind: "skipped", thread: "A", file: "src/a.ts" });
  });

  it("judges the committing thread's family when two families work in the checkout", () => {
    record.thread("searcher", { worktree: checkout });
    record.thread("delegate", { worktree: checkout, root: "searcher" });
    record.thread("editor", { worktree: checkout });
    record.search("searcher", at(1));
    record.edit("editor", at(2), { fileName: `${checkout}/src/a.ts` });
    record.edit("delegate", at(3), { fileName: `${checkout}/src/b.ts` });
    expect(verdict(at(30), "delegate")).toEqual({
      kind: "searched",
      thread: "searcher",
      searchedAt: at(1),
    });
    expect(verdict(at(30), "editor")).toEqual({
      kind: "skipped",
      thread: "editor",
      editedAt: at(2),
      file: "src/a.ts",
    });
    const unnamed = {
      kind: "unknown",
      reason:
        "threads of 2 families work in this checkout, and T3CODE_THREAD_ID names none of them",
    };
    expect(verdict()).toEqual(unnamed);
    expect(verdict(at(30), "a-thread-elsewhere")).toEqual(unnamed);
  });

  it("leaves out edits outside the checkout, a sibling folder sharing its name included", () => {
    record.thread("A", { worktree: checkout });
    record.edit("A", at(1), { fileName: "/tmp/scratch.md" });
    record.edit("A", at(2), { fileName: `${checkout}-other/src/a.ts` });
    record.search("A", at(3));
    record.edit("A", at(4), { fileName: `${checkout}/src/a.ts` });
    expect(verdict()).toEqual({ kind: "searched", thread: "A", searchedAt: at(3) });
  });

  it("counts only a completed memory search", () => {
    record.thread("A", { worktree: checkout });
    record.search("A", at(1), { status: "failed" });
    record.search("A", at(1), { toolName: "mcp__notion__notion-search" });
    record.edit("A", at(2), { fileName: `${checkout}/src/a.ts` });
    expect(verdict()).toMatchObject({ kind: "skipped", editedAt: at(2) });
  });

  it.each([CLAUDE_SEARCH, "notion.notion-memory-search"])(
    "counts a search recorded as %s",
    (toolName) => {
      record.thread("A", { worktree: checkout });
      record.search("A", at(1), { toolName });
      record.edit("A", at(2), { fileName: `${checkout}/src/a.ts` });
      expect(verdict()).toMatchObject({ kind: "searched" });
    },
  );

  it("reads an edit Codex lists only in its changes", () => {
    record.thread("A", { worktree: checkout });
    record.edit("A", at(1), { changes: [{ path: "/tmp/x" }, { path: `${checkout}/src/c.ts` }] });
    record.search("A", at(2));
    expect(verdict()).toMatchObject({ kind: "skipped", file: "src/c.ts" });
  });

  it("takes the commit as the first edit when T3 recorded none", () => {
    record.thread("late", { worktree: checkout, root: "early", createdAt: at(5) });
    record.thread("early", { worktree: checkout, createdAt: at(4) });
    record.edit("early", at(1), { fileName: "/tmp/scratch.md" });
    expect(verdict(at(30))).toEqual({ kind: "skipped", thread: "early", editedAt: at(30) });
    record.search("late", at(6));
    expect(verdict(at(30))).toEqual({ kind: "searched", thread: "late", searchedAt: at(6) });
  });

  it("says unknown when no thread works in the checkout", () => {
    record.thread("A", { worktree: "/work/elsewhere" });
    expect(verdict()).toEqual({ kind: "unknown", reason: "no T3 thread works in this checkout" });
  });

  it("says unknown when the record is missing, lacks T3's tables or holds bad JSON", () => {
    const unreadable = {
      kind: "unknown",
      reason: expect.stringMatching(/^T3's record could not be read: \S/),
    };
    expect(memorySearch(checkout, join(home, "missing.sqlite"))).toEqual(unreadable);
    const empty = new DatabaseSync(join(home, "empty.sqlite"));
    empty.close();
    expect(memorySearch(checkout, join(home, "empty.sqlite"))).toEqual(unreadable);
    record.thread("A", { worktree: checkout });
    record.raw(
      "INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json) VALUES ('bad', 'A', 99, 'file_change', 'completed', 'x', '{not json')",
    );
    expect(verdict()).toEqual(unreadable);
  });

  it("says unknown rather than guess when a thread has no root, as a change to T3's record might leave it", () => {
    record.raw(
      `INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json) VALUES ('A', 'p', 'A', 'codex', 'full-access', 'default', '${at(0)}', '${at(0)}', '{"worktreePath": "${checkout}"}')`,
    );
    expect(verdict()).toEqual({
      kind: "unknown",
      reason: expect.stringMatching(/^T3's record could not be read: \S/),
    });
  });
});

// A git repository to commit in, with git's settings and a hook's GIT_* variables kept out.
function fixtureRepo(path: string): { env: NodeJS.ProcessEnv; git: (...args: string[]) => string } {
  const env: NodeJS.ProcessEnv = { ...process.env, T3CODE_HOME: home };
  for (const name of Object.keys(env)) if (name.startsWith("GIT_")) delete env[name];
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_NOSYSTEM = "1";
  mkdirSync(path, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", ...args],
      {
        cwd: path,
        env,
        encoding: "utf8",
      },
    ).trim();
  git("init", "-q", "--template=");
  return { env, git };
}

describe("the command and the hook", () => {
  let checkout: string;
  let repo: ReturnType<typeof fixtureRepo>;
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd: checkout,
      env: repo.env,
      encoding: "utf8",
    });
  const trailers = (text: string) =>
    text.split("\n").filter((line) => line.startsWith("Memory-search:"));

  beforeEach(() => {
    checkout = join(home, "checkout");
    repo = fixtureRepo(checkout);
    record.thread("A", { worktree: checkout });
  });

  it("prints the trailer for the checkout it is given, or for the one it runs in", () => {
    record.search("A", at(1));
    record.edit("A", at(2), { fileName: `${checkout}/src/a.ts` });
    const line = `Memory-search: searched at ${at(1)} in A, before the first edit\n`;
    expect(
      spawnSync(process.execPath, [SCRIPT, `${checkout}/`], { env: repo.env, encoding: "utf8" })
        .stdout,
    ).toBe(line);
    expect(run().stdout).toBe(line);
  });

  it("stamps one trailer and says why on a skip", () => {
    record.edit("A", at(2), { fileName: `${checkout}/src/a.ts` });
    const message = join(home, "COMMIT_EDITMSG");
    writeFileSync(
      message,
      "feat: a\n\nCo-Authored-By: Fixture <fixture@example.com>\n# a comment\n",
    );
    const skipped = run("--stamp", message);
    expect(skipped.status).toBe(0);
    expect(skipped.stderr).toContain(`"${DECLARATION}"`);
    expect(skipped.stderr).toContain("docs/agents/memory.md");
    expect(trailers(readFileSync(message, "utf8"))).toEqual([
      `Memory-search: skipped, A edited src/a.ts at ${at(2)} with no search before it`,
    ]);
  });

  it("keeps a skip through an amend after a later search, as the only trailer", () => {
    const skip = `Memory-search: skipped, A committed at ${at(2)} with no search before it`;
    const message = join(home, "COMMIT_EDITMSG");
    writeFileSync(
      message,
      `feat: a\n\n${skip}\nMemory-search: searched at ${at(1)} in A, before the first edit\n`,
    );
    record.search("A", at(3));
    expect(run("--stamp", message).stderr).toContain(`"${DECLARATION}"`);
    expect(trailers(readFileSync(message, "utf8"))).toEqual([skip]);
  });

  it("replaces every earlier verdict that isn't a skip with one fresh trailer", () => {
    record.search("A", at(1));
    const message = join(home, "COMMIT_EDITMSG");
    writeFileSync(
      message,
      "feat: a\n\nMemory-search: unknown, no T3 thread works in this checkout\nMemory-search: unknown, again\n",
    );
    expect(run("--stamp", message).stderr).toBe("");
    expect(trailers(readFileSync(message, "utf8"))).toEqual([
      `Memory-search: searched at ${at(1)} in A, before the first edit`,
    ]);
  });

  it("writes unknown and lets the commit go on when the record can't be read", () => {
    rmSync(record.file);
    const message = join(home, "COMMIT_EDITMSG");
    writeFileSync(message, "fix: b\n");
    expect(run("--stamp", message).status).toBe(0);
    expect(trailers(readFileSync(message, "utf8"))).toEqual([
      expect.stringMatching(/^Memory-search: unknown, T3's record could not be read: \S/),
    ]);
  });

  it("leaves a message of nothing but comments alone, so git still aborts it", () => {
    const message = join(home, "COMMIT_EDITMSG");
    const comments =
      "\n# Please enter the commit message\n# ------------------------ >8 ------------------------\ndiff\n";
    writeFileSync(message, comments);
    expect(run("--stamp", message).status).toBe(0);
    expect(readFileSync(message, "utf8")).toBe(comments);
  });

  it("stamps a real commit through package.json's prepare-commit-msg hook, --no-verify too", () => {
    record.search("A", at(1));
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
      "simple-git-hooks": Record<string, string>;
    };
    const hooks = join(home, "hooks");
    mkdirSync(hooks);
    writeFileSync(
      join(hooks, "prepare-commit-msg"),
      `#!/bin/sh\n${pkg["simple-git-hooks"]["prepare-commit-msg"]}\n`,
    );
    chmodSync(join(hooks, "prepare-commit-msg"), 0o755);
    mkdirSync(join(checkout, "src/tools"), { recursive: true });
    copyFileSync(SCRIPT, join(checkout, "src/tools/memory-search.ts"));
    repo.git("add", "-A");
    repo.git("-c", `core.hooksPath=${hooks}`, "commit", "-q", "--no-verify", "-m", "feat: c");
    expect(repo.git("log", "-1", "--format=%(trailers:key=Memory-search,valueonly)")).toMatch(
      /^searched at /,
    );
    // Node failing before the script runs, as a NODE_OPTIONS that refuses node:sqlite makes it.
    const failing = spawnSync(
      "git",
      [
        ...["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com"],
        ...["-c", `core.hooksPath=${hooks}`, "commit", "-q", "--allow-empty", "-m", "feat: d"],
      ],
      {
        cwd: checkout,
        env: { ...repo.env, NODE_OPTIONS: "--no-experimental-sqlite" },
        encoding: "utf8",
      },
    );
    expect(failing.status).toBe(0);
    expect(failing.stderr).toContain("no Memory-search trailer");
    expect(repo.git("log", "-1", "--format=%s|%(trailers:key=Memory-search,valueonly)")).toBe(
      "feat: d|",
    );
  });
});

describe("checkPullRequest", () => {
  let repo: ReturnType<typeof fixtureRepo>;
  let cwd: string;
  let base: string;
  const commit = (message: string) => {
    repo.git("commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", message);
    return repo.git("rev-parse", "--short", "HEAD");
  };
  const check = (prBody?: string) =>
    checkPullRequest({ base, head: "HEAD", prBody, cwd, env: repo.env });
  const SKIPPED = `skipped, A edited src/a.ts at ${at(1)} with no search before it`;

  beforeEach(() => {
    cwd = join(home, "pr");
    repo = fixtureRepo(cwd);
    base = commit(`start\n\nMemory-search: ${SKIPPED}`);
  });

  it("passes when no commit since the base says skipped, commits without the trailer included", () => {
    commit("feat: a\n\nMemory-search: searched at x in A, before the first edit");
    commit("feat: b\n\nMemory-search: unknown, no T3 thread works in this checkout");
    commit("feat: c");
    expect(check()).toEqual({ kind: "no-skip" });
  });

  it("fails each commit that says skipped unless the PR body says why", () => {
    commit("feat: a");
    const sha = commit(
      `feat: b\n\nCo-Authored-By: Fixture <fixture@example.com>\nMemory-search: ${SKIPPED}`,
    );
    const commits = [{ sha, trailer: SKIPPED }];
    expect(check()).toEqual({ kind: "undeclared", commits });
    expect(check("Memory search skipped:")).toEqual({ kind: "undeclared", commits });
    expect(check("Says nothing. Memory search skipped: no Notion tools")).toEqual({
      kind: "undeclared",
      commits,
    });
    expect(check("## Why\r\nMemory search skipped: the session had no Notion tools\r\n")).toEqual({
      kind: "declared",
      reason: "the session had no Notion tools",
      commits,
    });
  });

  it("reads a merge commit the branch made", () => {
    const branch = repo.git("branch", "--show-current");
    repo.git("checkout", "-q", "-b", "side");
    commit("feat: side");
    repo.git("checkout", "-q", branch);
    commit("feat: main");
    repo.git("merge", "-q", "--no-ff", "side", "-m", `Merge side\n\nMemory-search: ${SKIPPED}`);
    const sha = repo.git("rev-parse", "--short", "HEAD");
    expect(check()).toEqual({ kind: "undeclared", commits: [{ sha, trailer: SKIPPED }] });
  });
});

// The check on this change itself: on a PR, the commits it adds, from main to its head as
// the parents of CI's merge commit name them, which leaves out that merge itself; on a
// checkout, the commits since it left main. A push to main is a PR already checked, and a
// squash merge keeps no PR body to read.
function thisChange(): { base: string; head: string; prBody?: string } | undefined {
  const prBody = process.env.PR_BODY;
  if (process.env.GITHUB_EVENT_NAME === "pull_request")
    return { base: "HEAD^1", head: "HEAD^2", prBody };
  for (const trunk of ["origin/main", "main"]) {
    const forkPoint = spawnSync("git", ["merge-base", "HEAD", trunk], { encoding: "utf8" });
    if (forkPoint.status === 0) return { base: forkPoint.stdout.trim(), head: "HEAD", prBody };
  }
}

describe("this change", () => {
  it.skipIf(process.env.GITHUB_EVENT_NAME === "push")(
    "searched the shared memory before its first edit, or its PR body says why not (decision 133)",
    ({ skip }) => {
      const comparison = thisChange();
      if (!comparison) return skip("no main to compare with");
      const result = checkPullRequest(comparison);
      const skipped =
        result.kind === "undeclared"
          ? result.commits.map(({ sha, trailer }) => `${sha} (${trailer})`).join(", ")
          : "";
      const advice = `${skipped}: put a line starting "${DECLARATION}" and the reason in the PR body (docs/agents/memory.md)`;
      expect(result.kind, advice).not.toBe("undeclared");
    },
  );
});
