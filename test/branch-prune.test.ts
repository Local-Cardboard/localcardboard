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
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prune as runPrune } from "@/tools/branch-prune";

const SCRIPT = resolve("src/tools/branch-prune.ts");
const TSX = resolve("node_modules/.bin/tsx");
const REAL_GIT = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const DAY = 24 * 60 * 60 * 1000;
const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.com",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.com",
};
const ARCHIVED = ["t3/merged", "t3/squashed", "t3/squashed-behind"];

type PullRequest = { number: number; state: string; headRefName: string; headRefOid: string };
type Thread = { branch: unknown; daysAgo?: number; updatedAt?: string };

let root: string;
let host: string;
let origin: string;
let bin: string;
let state: string;
let prs: string;
let pullRequests: PullRequest[];
let tips: Record<string, string>;

function git(...args: string[]): string {
  return execFileSync(REAL_GIT, args, {
    cwd: host,
    env: { ...process.env, ...GIT_ENV },
    encoding: "utf8",
  }).trim();
}

function gitIn(dir: string, ...args: string[]) {
  return spawnSync(REAL_GIT, args, {
    cwd: dir,
    env: { ...process.env, ...GIT_ENV },
    encoding: "utf8",
  });
}

function sh(command: string, cwd = root): void {
  execFileSync("sh", ["-c", command], { cwd, env: { ...process.env, ...GIT_ENV }, stdio: "pipe" });
}

function commit(...paths: string[]): string {
  for (const path of paths) {
    mkdirSync(dirname(join(host, path)), { recursive: true });
    appendFileSync(join(host, path), "changed\n");
  }
  git("add", "--", ...paths);
  git("commit", "-qm", `change ${paths.join(" ")}`);
  return git("rev-parse", "HEAD");
}

function writePullRequests(list: PullRequest[]): void {
  writeFileSync(prs, JSON.stringify(list));
}

function writeThreads(threads: Thread[]): void {
  rmSync(state, { force: true });
  const db = new DatabaseSync(state);
  db.exec(`CREATE TABLE orchestration_v2_projection_threads (
    thread_id TEXT PRIMARY KEY, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL)`);
  const insert = db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?)");
  threads.forEach(({ branch, daysAgo = 0, updatedAt }, index) => {
    const at = updatedAt ?? new Date(Date.now() - daysAgo * DAY).toISOString();
    insert.run(`thread-${index}`, at, JSON.stringify({ branch, updatedAt: at }));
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
  commit("README.md", "src/app/layout.tsx");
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
  commit("src/app/café/page.tsx");
  commit("notes.md");
  git("checkout", "-q", "main");

  pullRequests = [
    { number: 1, state: "MERGED", headRefName: "t3/squashed", headRefOid: squashedHead },
    { number: 2, state: "MERGED", headRefName: "t3/squashed-behind", headRefOid: behindHead },
    { number: 3, state: "MERGED", headRefName: "t3/ahead", headRefOid: aheadHead },
    { number: 4, state: "OPEN", headRefName: "t3/open", headRefOid: openHead },
    { number: 5, state: "CLOSED", headRefName: "t3/unpushed", headRefOid: unpushedHead },
  ];
  writePullRequests(pullRequests);
  writeScript(
    "gh",
    `[ "$1 $2" = "pr list" ] || exit 1\n[ -z "$GH_THEN" ] || sh -c "$GH_THEN"\nexec cat '${prs}'`,
  );
  writeScript(
    "git",
    [
      'if [ -n "$FAIL_GIT" ]; then',
      `  case " $* " in *" $FAIL_GIT "*) echo "stand-in git: $FAIL_GIT failed" >&2; exit 1 ;; esac`,
      "fi",
      'if [ -n "$BEFORE" ]; then',
      `  case " $* " in *" $BEFORE "*) sh -c "$THEN" || exit 1 ;; esac`,
      "fi",
      'if [ -n "$BUNDLE_DROP" ] && [ "$1 $2" = "bundle create" ]; then',
      `  grep -vxF "$BUNDLE_DROP" | '${REAL_GIT}' "$@"; exit`,
      "fi",
      'if [ "$1 $2" = "update-ref --stdin" ]; then',
      '  case "$UPDATE_REF" in',
      "    killed) kill -TERM $$ ;;",
      `    partial) grep '^create ' | '${REAL_GIT}' update-ref --stdin && '${REAL_GIT}' update-ref -d refs/heads/t3/merged && kill -TERM $$ ;;`,
      `    quiet) '${REAL_GIT}' "$@" | grep -v '^commit: ok$'; exit ;;`,
      "  esac",
      "fi",
      `exec '${REAL_GIT}' "$@"`,
    ].join("\n"),
  );
  writeThreads([
    { branch: "t3/active", daysAgo: 1 },
    { branch: "t3/checked-out", daysAgo: 1 },
    { branch: "t3/merged", daysAgo: 20 },
    { branch: null, daysAgo: 1 },
  ]);
  tips = Object.fromEntries(
    git("for-each-ref", "--format=%(refname:lstrip=2) %(objectname)", "refs/heads")
      .split("\n")
      .map((line) => line.split(" ")),
  );
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function pruneEnv(env: Record<string, string>): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...GIT_ENV,
    T3CODE_HOME: join(root, "t3"),
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    ...env,
  };
}

// Runs prune in this process, as npm run branches:prune would from cwd. Starting the command
// costs about 0.4 s a call before any work.
function prune(args: string[], env: Record<string, string> = {}, cwd = host) {
  let stdout = "";
  let stderr = "";
  const status = runPrune(args, {
    cwd,
    env: pruneEnv(env),
    print: (line) => (stdout += `${line}\n`),
    printError: (line) => (stderr += `${line}\n`),
  });
  return { status, stdout, stderr };
}

function moveBefore(step: string, ref: string, to: string): Record<string, string> {
  return { BEFORE: step, THEN: `'${REAL_GIT}' update-ref ${ref} ${to}` };
}

function counts(stdout: string): Record<string, number> {
  const rows = stdout.matchAll(/^ {2}([a-z-]+) +(\d+)$/gm);
  return Object.fromEntries([...rows].map(([, name, count]) => [name, Number(count)]));
}

function commandAfter(output: string, marker: string): string {
  const lines = output.split("\n");
  return lines[lines.findIndex((line) => line.endsWith(marker)) + 1]!.trim();
}

function namespace(stdout: string): string {
  return /under (refs\/lcb-archive\/[^/\s]+)\/\./.exec(stdout)![1]!;
}

function refs(...prefixes: string[]): string {
  return git("for-each-ref", "--format=%(refname) %(objectname)", ...prefixes);
}

function archivedUnder(space: string): string {
  return ARCHIVED.map((name) => `${space}/${name} ${tips[name]}`).join("\n");
}

function backups(): string {
  const format = "--format=%(refname:lstrip=2) %(objectname)";
  return execFileSync(
    REAL_GIT,
    ["--git-dir", origin, "for-each-ref", format, "refs/heads/backup/"],
    {
      encoding: "utf8",
    },
  );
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
      "reflog-only": 0,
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

  it.each([
    ["its tip", () => tips["t3/merged"]!],
    ["a commit behind its tip", () => git("rev-parse", "main~1")],
  ])(
    "sorts a branch origin/main contains as merged-ancestor when a merged PR's head is %s",
    (_, head) => {
      writePullRequests([
        ...pullRequests,
        { number: 6, state: "MERGED", headRefName: "t3/merged", headRefOid: head() },
      ]);

      expect(counts(prune([]).stdout)).toMatchObject({
        "merged-ancestor": 1,
        "merged-squash": 2,
        "ahead-of-merged": 1,
      });
    },
  );

  it("counts a pushed branch with later local commits as unpushed", () => {
    git("checkout", "-q", "t3/open");
    commit("open.txt");
    git("checkout", "-q", "main");

    expect(counts(prune([]).stdout)).toMatchObject({ "pushed-open": 0, unpushed: 3 });
  });

  it("lists the unpushed branches in a private file, with a command that backs them up", () => {
    git("checkout", "-qb", `t3/it's-"quoted"`, "main");
    const quotedTip = commit("quoted.md");
    git("checkout", "-q", "main");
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
      [`t3/it's-"quoted"`, quotedTip, date, "1", "no", "change quoted.md"],
      ["t3/unpushed", tips["t3/unpushed"], date, "1", "no", "change notes.md"],
      ["t3/unpushed-ui", tips["t3/unpushed-ui"], date, "2", "yes", "change notes.md"],
    ]);

    sh(commandAfter(stdout, "under backup/:"));
    expect(backups()).toBe(
      `backup/t3/it's-"quoted" ${quotedTip}\n` +
        `backup/t3/unpushed ${tips["t3/unpushed"]}\n` +
        `backup/t3/unpushed-ui ${tips["t3/unpushed-ui"]}\n`,
    );
  });

  it("archives only the merged branches, from a verified bundle, and restores them", () => {
    const heads = refs("refs/heads");
    const worktrees = git("worktree", "list", "--porcelain");
    const file = join(root, "branches.bundle");

    const { status, stdout } = prune(["--apply", "--bundle", file]);

    expect(status).toBe(0);
    const space = namespace(stdout);
    expect(space).toMatch(new RegExp(`^refs/lcb-archive/${today()}T\\d{6}\\.\\d{3}$`));
    expect(refs("refs/lcb-archive")).toBe(archivedUnder(space));
    const kept = heads
      .split("\n")
      .filter((line) => !ARCHIVED.some((name) => line.startsWith(`refs/heads/${name} `)));
    expect(refs("refs/heads")).toBe(kept.join("\n"));
    expect(git("worktree", "list", "--porcelain")).toBe(worktrees);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(git("bundle", "list-heads", file)).toBe(
      ARCHIVED.map((name) => `${tips[name]} refs/heads/${name}`).join("\n"),
    );

    sh(commandAfter(stdout, "To restore them:"));
    expect(refs("refs/heads")).toBe(heads);
  });

  it("takes relative paths, and prints commands that work from any folder", () => {
    const heads = refs("refs/heads");

    const { status, stdout } = prune([
      "--apply",
      "--bundle",
      "../branches.bundle",
      "--unpushed",
      "../unpushed.tsv",
    ]);

    expect(status).toBe(0);
    expect(stdout).toContain(`branches into ${join(root, "branches.bundle")}, verified`);
    expect(stdout).toContain(`branches in ${join(root, "unpushed.tsv")}.`);
    sh(commandAfter(stdout, "under backup/:"));
    expect(backups()).toContain(`backup/t3/unpushed ${tips["t3/unpushed"]}\n`);
    sh(commandAfter(stdout, "To restore them:"));
    expect(refs("refs/heads")).toBe(heads);
  });

  it.each([
    ["--bundle", "in the repository", () => join(host, "branches.bundle")],
    ["--unpushed", "in a folder of it, given relative", () => "src/unpushed.tsv"],
    ["--bundle", "in a worktree", () => join(root, "worktree", "branches.bundle")],
    [
      "--unpushed",
      "through a link to the repository",
      () => {
        symlinkSync(host, join(root, "link"));
        return join(root, "link", "new", "unpushed.tsv");
      },
    ],
  ])("refuses a %s file %s, and changes nothing", (flag, _, path) => {
    const before = refs();
    const given = path();
    const args = flag === "--bundle" ? ["--apply", flag, given] : [flag, given];

    const { status, stdout, stderr } = prune(args);

    expect(status).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toMatch(new RegExp(`^${flag} \\S+ is inside the checkout /`));
    expect(stderr).toContain("outside the repository and its worktrees");
    expect(existsSync(resolve(host, given))).toBe(false);
    expect(refs()).toBe(before);
  });

  it("takes a file beside the repository whose folder's name starts with the repository's", () => {
    mkdirSync(`${host}-private`);
    const file = `${host}-private/unpushed.tsv`;

    expect(prune(["--unpushed", file]).status).toBe(0);
    expect(existsSync(file)).toBe(true);
  });

  it("gives each run its own namespace, so a rerun the same day restores only its own", () => {
    const heads = refs("refs/heads");
    const first = prune(["--apply", "--bundle", join(root, "first.bundle")]);
    sh(commandAfter(first.stdout, "To restore them:"));

    const second = prune(["--apply", "--bundle", join(root, "second.bundle")]);

    expect(second.status).toBe(0);
    const [earlier, later] = [namespace(first.stdout), namespace(second.stdout)];
    expect(later).not.toBe(earlier);
    expect(refs("refs/lcb-archive")).toBe(`${archivedUnder(earlier)}\n${archivedUnder(later)}`);
    sh(commandAfter(second.stdout, "To restore them:"));
    expect(refs("refs/heads")).toBe(heads);
  });

  it.each([
    ["as an entry's new side", false],
    ["only as an entry's old side, once git expired the entry that made it", true],
  ])("keeps a merged branch whose reflog holds a commit nothing else does %s", (_, expired) => {
    git("checkout", "-qb", "t3/rewound", "main");
    const lost = commit("lost.txt");
    if (expired) git("reflog", "expire", "--expire=all", "refs/heads/t3/rewound");
    git("reset", "-q", "--hard", "main");
    git("checkout", "-q", "main");
    const newSides = git("log", "--walk-reflogs", "--format=%H", "refs/heads/t3/rewound", "--");
    expect(newSides.includes(lost)).toBe(!expired);

    const { status, stdout } = prune(["--apply", "--bundle", join(root, "branches.bundle")]);

    expect(status).toBe(0);
    expect(counts(stdout)).toMatchObject({ "reflog-only": 1, "merged-ancestor": 1 });
    expect(stdout).toContain("\nreflog-only: t3/rewound\n");
    expect(git("rev-parse", "refs/heads/t3/rewound")).toBe(tips.main);
  });

  it("keeps a merged branch as reflog-only when its reflog isn't a file it can read", () => {
    const repo = join(root, "reftable");
    gitIn(root, "init", "-q", "-b", "main", "--ref-format=reftable", repo);
    writeFileSync(join(repo, "README.md"), "x\n");
    gitIn(repo, "add", "README.md");
    gitIn(repo, "commit", "-qm", "x");
    gitIn(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    gitIn(repo, "branch", "t3/merged");

    const { stdout } = prune([], {}, repo);

    expect(counts(stdout)).toMatchObject({ "reflog-only": 1, "merged-ancestor": 0 });
  });

  it.each([
    [
      "rebasing it",
      (busy: string) => gitIn(busy, "rebase", "-q", "--force-rebase", "-x", "false", "main~1"),
    ],
    [
      "rebasing it with the apply backend",
      (busy: string) => {
        gitIn(busy, "checkout", "-q", "--detach", "main~1");
        writeFileSync(join(busy, "main.txt"), "other\n");
        gitIn(busy, "add", "main.txt");
        gitIn(busy, "commit", "-qm", "conflict");
        const conflict = gitIn(busy, "rev-parse", "HEAD").stdout.trim();
        gitIn(busy, "checkout", "-q", "t3/merged");
        return gitIn(busy, "rebase", "-q", "--apply", "--onto", conflict, "main~1");
      },
    ],
    [
      "bisecting it",
      (busy: string) => gitIn(busy, "bisect", "start", tips["t3/unpushed-ui"]!, "main"),
    ],
  ])("counts a branch as checked out while a worktree is %s", (_, start) => {
    const busy = join(root, "busy");
    git("worktree", "add", "-q", busy, "t3/merged");
    start(busy);
    expect(gitIn(busy, "symbolic-ref", "-q", "HEAD").status).toBe(1);

    const { status, stdout } = prune(["--apply", "--bundle", join(root, "branches.bundle")]);

    expect(status).toBe(0);
    expect(counts(stdout)).toMatchObject({ "checked-out": 2, "merged-ancestor": 0 });
    expect(git("rev-parse", "refs/heads/t3/merged")).toBe(tips["t3/merged"]);
  });

  it("counts a branch as checked out while a rebase --update-refs will move it", () => {
    const busy = join(root, "busy");
    git("worktree", "add", "-q", "-b", "feature/stack", busy, "main");
    writeFileSync(join(busy, "stack.txt"), "stack\n");
    gitIn(busy, "add", "stack.txt");
    gitIn(busy, "commit", "-qm", "stack");
    gitIn(busy, "rebase", "-q", "--force-rebase", "--update-refs", "-x", "false", "main~1");
    expect(
      readFileSync(join(host, ".git/worktrees/busy/rebase-merge/update-refs"), "utf8"),
    ).toContain("refs/heads/t3/merged\n");

    const { status, stdout } = prune(["--apply", "--bundle", join(root, "branches.bundle")]);

    expect(status).toBe(0);
    expect(counts(stdout)).toMatchObject({ "checked-out": 3, active: 0, "merged-ancestor": 0 });
    expect(git("rev-parse", "refs/heads/t3/merged")).toBe(tips["t3/merged"]);
  });

  it("reads the worktrees after listing the PRs, so a checkout meanwhile keeps its branch", () => {
    const late = join(root, "late");

    const { stdout } = prune([], { GH_THEN: `'${REAL_GIT}' worktree add -q '${late}' t3/merged` });

    expect(counts(stdout)).toMatchObject({ "checked-out": 2, "merged-ancestor": 0 });
  });

  it("changes nothing when a branch moves just before the archive transaction", () => {
    const before = refs();
    const file = join(root, "branches.bundle");

    const { status, stderr } = prune(
      ["--apply", "--bundle", file],
      moveBefore("update-ref --stdin", "refs/heads/t3/squashed", tips["t3/open"]!),
    );

    expect(status).toBe(1);
    expect(stderr).toContain("git update-ref refused the transaction, so no ref changed");
    expect(refs()).toBe(
      before.replace(
        `refs/heads/t3/squashed ${tips["t3/squashed"]}`,
        `refs/heads/t3/squashed ${tips["t3/open"]}`,
      ),
    );
    expect(existsSync(file)).toBe(false);
  });

  it("keeps a branch checked out just before the archive transaction", () => {
    const late = join(root, "late");
    const branch = "t3/squashed";
    const others = ARCHIVED.filter((name) => name !== branch);

    const { status, stdout, stderr } = prune(
      ["--apply", "--bundle", join(root, "branches.bundle")],
      {
        BEFORE: "update-ref --stdin",
        THEN: `'${REAL_GIT}' worktree add -q '${late}' ${branch}`,
      },
    );

    expect(status, stderr).toBe(0);
    expect(git("-C", late, "symbolic-ref", "HEAD")).toBe(`refs/heads/${branch}`);
    const head = gitIn(late, "rev-parse", "--verify", "HEAD^{commit}");
    expect(head.status, head.stderr).toBe(0);
    expect(head.stdout.trim()).toBe(tips[branch]);
    expect(stdout).toContain(`Restored ${branch}`);
    expect(stdout).toContain(`Archived ${others.length} branches`);
    expect(stdout).toContain(
      `The archive holds snapshots of all ${ARCHIVED.length} bundled branches`,
    );
    expect(refs("refs/lcb-archive")).toBe(archivedUnder(namespace(stdout)));
    expect(refs(...others.map((name) => `refs/heads/${name}`))).toBe("");
  });

  it("archives nothing when a branch is checked out after the bundle is proven", () => {
    const file = join(root, "branches.bundle");

    const { status, stderr } = prune(["--apply", "--bundle", file], {
      BEFORE: "clone",
      THEN: `'${REAL_GIT}' worktree add -q '${join(root, "late")}' t3/merged`,
    });

    expect(status).toBe(1);
    expect(stderr).toContain("Branches changed while the bundle was made, so nothing was archived");
    expect(refs("refs/lcb-archive")).toBe("");
    expect(git("rev-parse", "refs/heads/t3/merged")).toBe(tips["t3/merged"]);
    expect(existsSync(file)).toBe(false);
  });

  it.each([
    ["leaves a branch out", () => ({ BUNDLE_DROP: "refs/heads/t3/squashed" })],
    [
      "holds a branch at another tip",
      () => moveBefore("bundle create", "refs/heads/t3/squashed", tips["t3/open"]!),
    ],
  ])("archives nothing and deletes the bundle when it %s", (_, env) => {
    const file = join(root, "branches.bundle");

    const { status, stderr } = prune(["--apply", "--bundle", file], env());

    expect(status).toBe(1);
    expect(stderr).toContain(`${file} didn't restore every branch at its tip.`);
    expect(refs("refs/lcb-archive")).toBe("");
    expect(git("rev-parse", "refs/heads/t3/merged")).toBe(tips["t3/merged"]);
    expect(existsSync(file)).toBe(false);
  });

  it.each([
    ["killed", "killed by SIGTERM"],
    ["quiet", 'exit 0 with no "commit: ok"'],
  ])(
    "says the transaction was interrupted when update-ref is %s, and keeps the bundle",
    (mode, how) => {
      const heads = refs("refs/heads");
      const file = join(root, "branches.bundle");

      const { status, stderr } = prune(["--apply", "--bundle", file], { UPDATE_REF: mode });

      expect(status).toBe(1);
      expect(stderr).toContain(`git update-ref was interrupted (${how})`);
      expect(stderr).not.toContain("no ref changed");
      expect(existsSync(file)).toBe(true);
      sh(commandAfter(stderr, "To see which moved:"));
      sh(commandAfter(stderr, "To list them:"));
      expect(stderr).toContain("Remove one only once no git process is running.");
      sh(commandAfter(stderr, "To restore them:"));
      expect(refs("refs/heads")).toBe(heads);
    },
  );

  it("prints a restore that brings back whichever heads an interrupted transaction deleted", () => {
    const heads = refs("refs/heads");

    const { status, stderr } = prune(["--apply", "--bundle", join(root, "branches.bundle")], {
      UPDATE_REF: "partial",
    });

    expect(status).toBe(1);
    expect(refs("refs/lcb-archive").split("\n")).toHaveLength(ARCHIVED.length);
    expect(refs("refs/heads/t3/merged")).toBe("");
    expect(refs("refs/heads/t3/squashed")).not.toBe("");
    sh(commandAfter(stderr, "To restore them:"));
    expect(refs("refs/heads")).toBe(heads);
  });

  it.each([
    ["adds a path git quotes", () => commit('src/app/we"ird\tname.tsx')],
    [
      "moves a file out of src/app",
      () => {
        git("mv", "src/app/layout.tsx", "layout.txt");
        git("commit", "-qm", "move the layout out");
      },
    ],
  ])("flags an unpushed branch as touching the UI when it %s", (_, change) => {
    git("checkout", "-qb", "t3/ui-change", "main");
    change();
    git("checkout", "-q", "main");
    const file = join(root, "unpushed.tsv");

    expect(prune(["--unpushed", file]).status).toBe(0);

    const row = readFileSync(file, "utf8")
      .split("\n")
      .find((line) => line.startsWith("t3/ui-change\t"));
    expect(row?.split("\t")[4]).toBe("yes");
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

  it.each(["bundle verify", "clone"])(
    "archives nothing when the bundle's %s fails, and deletes the bundle for a retry",
    (step) => {
      const before = refs();
      const file = join(root, "branches.bundle");

      const { status, stderr } = prune(["--apply", "--bundle", file], { FAIL_GIT: step });

      expect(status).toBe(1);
      expect(stderr).toContain(`stand-in git: ${step} failed`);
      expect(stderr).toContain(`Deleted ${file}, so the same path works again.`);
      expect(refs()).toBe(before);
      expect(existsSync(file)).toBe(false);
      expect(prune(["--apply", "--bundle", file]).status).toBe(0);
    },
  );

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
    [
      "names a branch that isn't a string",
      () =>
        writeThreads([
          { branch: "t3/active", daysAgo: 1 },
          { branch: 42, daysAgo: 1 },
        ]),
    ],
    [
      "names a branch that is an object",
      () => writeThreads([{ branch: "t3/active", daysAgo: 1 }, { branch: { name: "t3/merged" } }]),
    ],
  ])("keeps every branch when T3's state database %s", (_, spoil) => {
    spoil();
    const before = refs();
    const file = join(root, "branches.bundle");

    const { status, stdout } = prune(["--apply", "--bundle", file]);

    expect(status).toBe(0);
    expect(counts(stdout)).toMatchObject({ "checked-out": 1, active: 8 });
    expect(stdout).toContain("so every branch not checked out counts as active");
    expect(stdout).toContain("Nothing to archive.");
    expect(refs()).toBe(before);
    expect(existsSync(file)).toBe(false);
  });

  it.each([
    ["an updated_at it can't read", { branch: "t3/merged", updatedAt: "not a date" }],
    ["a refs/heads/ prefix on its branch", { branch: "refs/heads/t3/merged", daysAgo: 1 }],
  ])("counts a branch as active when its thread has %s", (_, thread) => {
    writeThreads([{ branch: "t3/active", daysAgo: 1 }, thread]);

    expect(counts(prune([]).stdout)).toMatchObject({ active: 2, "merged-ancestor": 0 });
  });

  it("stops when gh can't list the PRs", () => {
    writeScript("gh", 'echo "gh: not logged in" >&2\nexit 1');
    const before = refs();

    const { status, stderr } = prune(["--apply", "--bundle", join(root, "branches.bundle")]);

    expect(status).toBe(1);
    expect(stderr).toContain("gh: not logged in");
    expect(refs()).toBe(before);
  });

  it.each([
    ["a dry run", []],
    ["a refusal", ["--apply"]],
  ])("prints and exits as prune does on %s when started as a command", (_, args) => {
    const started = spawnSync(TSX, [SCRIPT, ...args], {
      cwd: host,
      encoding: "utf8",
      env: pruneEnv({}),
    });

    expect({ status: started.status, stdout: started.stdout, stderr: started.stderr }).toEqual(
      prune(args),
    );
  });
});
