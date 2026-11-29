import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Runs `npm run branches:prune` in a scratch repository with a branch of each class,
// against a stand-in gh, a stand-in T3 state database, and a git that can be made to fail
// a step or to move a branch just before the archive transaction.

const SCRIPT = resolve("src/tools/branch-prune.ts");
const TSX = resolve("node_modules/.bin/tsx");
const REAL_GIT = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const DAY = 24 * 60 * 60 * 1000;
// No settings from this machine, and a fixed author.
const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.com",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.com",
};
const ARCHIVED = ["t3/merged", "t3/squashed", "t3/squashed-behind"];

let root: string;
let host: string;
let origin: string;
let bin: string;
let state: string;
let prs: string;
let tips: Record<string, string>;

function git(...args: string[]): string {
  return execFileSync(REAL_GIT, args, {
    cwd: host,
    env: { ...process.env, ...GIT_ENV },
    encoding: "utf8",
  }).trim();
}

// Changes each path in one commit on the branch checked out, and returns the commit.
function commit(...paths: string[]): string {
  for (const path of paths) {
    mkdirSync(dirname(join(host, path)), { recursive: true });
    appendFileSync(join(host, path), "changed\n");
  }
  git("add", "--", ...paths);
  git("commit", "-qm", `change ${paths.join(" ")}`);
  return git("rev-parse", "HEAD");
}

function writeThreads(threads: { branch: string; daysAgo: number }[]): void {
  rmSync(state, { force: true });
  const db = new DatabaseSync(state);
  db.exec(`CREATE TABLE orchestration_v2_projection_threads (
    thread_id TEXT PRIMARY KEY, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL)`);
  const insert = db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?)");
  threads.forEach(({ branch, daysAgo }, index) => {
    const updatedAt = new Date(Date.now() - daysAgo * DAY).toISOString();
    insert.run(`thread-${index}`, updatedAt, JSON.stringify({ branch, updatedAt }));
  });
  db.close();
}

function dropThreads(): void {
  const db = new DatabaseSync(state);
  db.exec("DROP TABLE orchestration_v2_projection_threads");
  db.close();
}

function writeScript(name: string, body: string): void {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "branch-prune-test-"));
  origin = join(root, "origin.git");
  host = join(root, "host");
  bin = join(root, "bin");
  state = join(root, "t3", "userdata", "statev2.sqlite");
  prs = join(root, "prs.json");
  mkdirSync(bin);
  mkdirSync(dirname(state), { recursive: true });
  mkdirSync(host);
  git("init", "-q", "--bare", "-b", "main", origin);
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", origin);
  commit("README.md");
  commit("main.txt");
  git("push", "-q", "origin", "main");
  for (const name of ["t3/merged", "t3/active", "t3/checked-out", "feature/merged"]) {
    git("branch", name, "main");
  }
  git("worktree", "add", "-q", join(root, "worktree"), "t3/checked-out");

  git("checkout", "-qb", "t3/squashed", "main");
  const squashedHead = commit("squashed.txt");
  git("checkout", "-qb", "t3/squashed-behind", "main");
  const behind = commit("behind.txt");
  const behindHead = commit("behind.txt");
  git("reset", "-q", "--hard", behind);
  git("checkout", "-qb", "t3/ahead", "main");
  const aheadHead = commit("ahead.txt");
  commit("ahead.txt");
  git("push", "-q", "origin", "t3/ahead");
  git("checkout", "-qb", "t3/open", "main");
  const openHead = commit("open.txt");
  git("push", "-q", "origin", "t3/open");
  git("checkout", "-qb", "t3/unpushed", "main");
  const unpushedHead = commit("notes.md");
  git("checkout", "-qb", "t3/unpushed-ui", "main");
  commit("src/app/page.tsx");
  commit("notes.md");
  git("checkout", "-q", "main");

  writeFileSync(
    prs,
    JSON.stringify([
      { number: 1, state: "MERGED", headRefName: "t3/squashed", headRefOid: squashedHead },
      { number: 2, state: "MERGED", headRefName: "t3/squashed-behind", headRefOid: behindHead },
      { number: 3, state: "MERGED", headRefName: "t3/ahead", headRefOid: aheadHead },
      { number: 4, state: "OPEN", headRefName: "t3/open", headRefOid: openHead },
      { number: 5, state: "CLOSED", headRefName: "t3/unpushed", headRefOid: unpushedHead },
    ]),
  );
  writeScript("gh", `[ "$1 $2" = "pr list" ] || exit 1\nexec cat '${prs}'`);
  writeScript(
    "git",
    [
      'if [ -n "$FAIL_GIT" ]; then',
      `  case " $* " in *" $FAIL_GIT "*) echo "stand-in git: $FAIL_GIT failed" >&2; exit 1 ;; esac`,
      "fi",
      'if [ -n "$MOVE_REF" ] && [ "$1 $2" = "update-ref --stdin" ]; then',
      `  '${REAL_GIT}' update-ref "$MOVE_REF" "$MOVE_TO" || exit 1`,
      "fi",
      `exec '${REAL_GIT}' "$@"`,
    ].join("\n"),
  );
  writeThreads([
    { branch: "t3/active", daysAgo: 1 },
    { branch: "t3/checked-out", daysAgo: 1 },
    { branch: "t3/merged", daysAgo: 20 },
  ]);
  tips = Object.fromEntries(
    git("for-each-ref", "--format=%(refname:lstrip=2) %(objectname)", "refs/heads")
      .split("\n")
      .map((line) => line.split(" ")),
  );
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function prune(args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(TSX, [SCRIPT, ...args], {
    cwd: host,
    encoding: "utf8",
    env: {
      ...process.env,
      ...GIT_ENV,
      T3CODE_HOME: join(root, "t3"),
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      ...env,
    },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function counts(stdout: string): Record<string, number> {
  const rows = stdout.matchAll(/^ {2}([a-z-]+) +(\d+)$/gm);
  return Object.fromEntries([...rows].map(([, name, count]) => [name, Number(count)]));
}

// The command printed on the line after the one ending with `marker`.
function commandAfter(stdout: string, marker: string): string {
  const lines = stdout.split("\n");
  return lines[lines.findIndex((line) => line.endsWith(marker)) + 1]!.trim();
}

function refs(...prefixes: string[]): string {
  return git("for-each-ref", "--format=%(refname) %(objectname)", ...prefixes);
}

function today(): string {
  return new Date().toLocaleDateString("en-CA");
}

describe("npm run branches:prune", () => {
  it("sorts each t3 branch into the first class that fits, and changes no ref", () => {
    const before = refs();

    const { status, stdout } = prune([]);

    expect(status).toBe(0);
    expect(counts(stdout)).toEqual({
      "checked-out": 1,
      active: 1,
      "merged-ancestor": 1,
      "merged-squash": 2,
      "ahead-of-merged": 1,
      "pushed-open": 1,
      unpushed: 2,
    });
    expect(stdout).toContain("\nahead-of-merged: t3/ahead\npushed-open: t3/open\n");
    expect(stdout).toContain("Dry run: nothing changed.");
    expect(refs()).toBe(before);
  });

  it("lists the unpushed branches in a private file, with a command that backs them up", () => {
    const file = join(root, "unpushed.tsv");

    const { status, stdout } = prune(["--unpushed", file]);

    expect(status).toBe(0);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const date = expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
    expect(
      readFileSync(file, "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => line.split("\t")),
    ).toEqual([
      ["branch", "tip", "tip_date", "commits", "ui", "subject"],
      ["t3/unpushed", tips["t3/unpushed"], date, "1", "no", "change notes.md"],
      ["t3/unpushed-ui", tips["t3/unpushed-ui"], date, "2", "yes", "change notes.md"],
    ]);

    const backup = commandAfter(stdout, "under backup/:");
    execFileSync("sh", ["-c", backup], {
      env: { ...process.env, ...GIT_ENV },
      stdio: "ignore",
    });
    expect(
      execFileSync(REAL_GIT, ["--git-dir", origin, "for-each-ref", "refs/heads/backup"], {
        encoding: "utf8",
      }),
    ).toBe(
      `${tips["t3/unpushed"]} commit\trefs/heads/backup/t3/unpushed\n` +
        `${tips["t3/unpushed-ui"]} commit\trefs/heads/backup/t3/unpushed-ui\n`,
    );
  });

  it("archives only the merged branches, from a verified bundle, and restores them", () => {
    const heads = refs("refs/heads");
    const worktrees = git("worktree", "list", "--porcelain");
    const file = join(root, "branches.bundle");

    const { status, stdout } = prune(["--apply", "--bundle", file]);

    expect(status).toBe(0);
    expect(refs("refs/lcb-archive")).toBe(
      ARCHIVED.map((name) => `refs/lcb-archive/${today()}/${name} ${tips[name]}`).join("\n"),
    );
    const kept = heads
      .split("\n")
      .filter((line) => !ARCHIVED.some((name) => line.startsWith(`refs/heads/${name} `)));
    expect(refs("refs/heads")).toBe(kept.join("\n"));
    expect(git("worktree", "list", "--porcelain")).toBe(worktrees);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(git("bundle", "list-heads", file)).toBe(
      ARCHIVED.map((name) => `${tips[name]} refs/heads/${name}`).join("\n"),
    );

    execFileSync("sh", ["-c", commandAfter(stdout, "To restore them:")], {
      env: { ...process.env, ...GIT_ENV },
    });
    expect(refs("refs/heads")).toBe(heads);
  });

  it("changes nothing when a branch moves just before the archive transaction", () => {
    const before = refs();

    const { status, stderr } = prune(["--apply", "--bundle", join(root, "branches.bundle")], {
      MOVE_REF: "refs/heads/t3/squashed",
      MOVE_TO: tips["t3/open"]!,
    });

    expect(status).toBe(1);
    expect(stderr).toContain("git update-ref refused the transaction, so no ref changed");
    expect(refs()).toBe(
      before.replace(
        `refs/heads/t3/squashed ${tips["t3/squashed"]}`,
        `refs/heads/t3/squashed ${tips["t3/open"]}`,
      ),
    );
  });

  it.each([
    ["--apply with no bundle", ["--apply"]],
    ["a flag it doesn't know", ["--apply", "--bundle", "branches.bundle", "--include-unpushed"]],
  ])("refuses %s and changes nothing", (_, args) => {
    const before = refs();

    expect(prune(args).status).toBe(2);
    expect(refs()).toBe(before);
    expect(existsSync(join(host, "branches.bundle"))).toBe(false);
  });

  it.each(["bundle verify", "fetch"])("archives nothing when the bundle's %s fails", (step) => {
    const before = refs();

    const { status, stderr } = prune(["--apply", "--bundle", join(root, "branches.bundle")], {
      FAIL_GIT: step,
    });

    expect(status).toBe(1);
    expect(stderr).toContain(`stand-in git: ${step} failed`);
    expect(refs()).toBe(before);
  });

  it("won't write over a file already at the bundle's path", () => {
    const before = refs();
    const file = join(root, "branches.bundle");
    writeFileSync(file, "an earlier backup");

    expect(prune(["--apply", "--bundle", file]).status).toBe(1);
    expect(readFileSync(file, "utf8")).toBe("an earlier backup");
    expect(refs()).toBe(before);
  });

  it.each([
    ["is missing", () => rmSync(state)],
    ["isn't a database", () => writeFileSync(state, "not a database")],
    ["has no threads table", dropThreads],
    ["names no thread's branch", () => writeThreads([])],
  ])("keeps every branch when T3's state database %s", (_, spoil) => {
    spoil();
    const before = refs();
    const file = join(root, "branches.bundle");

    const { status, stdout } = prune(["--apply", "--bundle", file]);

    expect(status).toBe(0);
    expect(counts(stdout)).toMatchObject({ "checked-out": 1, active: 8 });
    expect(stdout).toContain("so every branch counts as active");
    expect(stdout).toContain("Nothing to archive.");
    expect(refs()).toBe(before);
    expect(existsSync(file)).toBe(false);
  });

  it("stops when gh can't list the PRs", () => {
    writeScript("gh", 'echo "gh: not logged in" >&2\nexit 1');
    const before = refs();

    const { status, stderr } = prune(["--apply", "--bundle", join(root, "branches.bundle")]);

    expect(status).toBe(1);
    expect(stderr).toContain("gh: not logged in");
    expect(refs()).toBe(before);
  });
});
