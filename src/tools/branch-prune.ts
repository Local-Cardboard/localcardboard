import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { z } from "zod";

const TRUNK = "refs/remotes/origin/main";
const ARCHIVE = "refs/lcb-archive";
const ACTIVE_MS = 14 * 24 * 60 * 60 * 1000;
const PR_LIMIT = 10_000;
const UI_PATH = /^(src\/app\/|src\/components\/|DESIGN\.md$)/;
const IN_PROGRESS = ["rebase-merge/head-name", "rebase-apply/head-name", "BISECT_START"];
const UPDATE_REFS = "rebase-merge/update-refs";
const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const NO_COMMIT = /^0+$/;
const USAGE =
  "Usage: npm run branches:prune [-- [--unpushed <file>] [--bundle <file>] [--apply --bundle <file>]]";

type Branch = { name: string; tip: string; date: string; subject: string };
type Threads = { read: true; active: Set<string> } | { read: false; reason: string };

type Facts = {
  checkedOut: Set<string>;
  threads: Threads;
  merged: Set<string>;
  mergedHeads: Map<string, string[]>;
  remote: Map<string, string>;
  reflogs: string | undefined;
};

type Rule = (branch: Branch, facts: Facts) => boolean;

const mergedAncestor: Rule = ({ name }, { merged }) => merged.has(name);
const mergedSquash: Rule = ({ name, tip }, { mergedHeads }) =>
  (mergedHeads.get(name) ?? []).some((head) => knownToContain(head, tip));

const RULES = [
  ["checked-out", ({ name }, { checkedOut }) => checkedOut.has(name)],
  ["active", ({ name }, { threads }) => !threads.read || threads.active.has(name)],
  [
    "reflog-only",
    (branch, facts) =>
      (mergedAncestor(branch, facts) || mergedSquash(branch, facts)) &&
      hasReflogOnlyCommit(branch, facts),
  ],
  ["merged-ancestor", mergedAncestor],
  ["merged-squash", mergedSquash],
  ["ahead-of-merged", ({ name }, { mergedHeads }) => mergedHeads.has(name)],
  [
    "pushed-open",
    ({ name, tip }, { remote }) => remote.has(name) && knownToContain(remote.get(name)!, tip),
  ],
] as const satisfies readonly (readonly [string, Rule])[];
type BranchClass = (typeof RULES)[number][0] | "unpushed";
const CLASSES: readonly BranchClass[] = [...RULES.map(([name]) => name), "unpushed"];
const ARCHIVED: readonly BranchClass[] = ["merged-ancestor", "merged-squash"];
const NAMED: readonly BranchClass[] = ["reflog-only", "ahead-of-merged", "pushed-open"];
type Sorted = Branch & { class: BranchClass };

class KeepBundle extends Error {}

const PullRequests = z.array(
  z.object({ state: z.string(), headRefName: z.string(), headRefOid: z.string() }),
);

// The folder a run works in, its environment, and where it prints. The command passes its
// own process's. A test passes its own, so it runs prune without starting a process.
export interface PruneIo {
  cwd: string;
  env: NodeJS.ProcessEnv;
  print: (line: string) => void;
  printError: (line: string) => void;
}

// Set at the start of each prune. prune is synchronous, so two runs never share it.
let io: PruneIo;
const here = () => ({ cwd: io.cwd, env: io.env });

function git(args: string[], input?: string): string {
  return execFileSync("git", args, { ...here(), encoding: "utf8", input, stdio: "pipe" });
}

function lines(text: string): string[] {
  return text.split("\n").filter(Boolean);
}

function knownToContain(commit: string, tip: string): boolean {
  return spawnSync("git", ["merge-base", "--is-ancestor", tip, commit], here()).status === 0;
}

function reflogSides(name: string, reflogs: string | undefined): string[] | undefined {
  if (!reflogs) return undefined;
  const sides = readLines(join(reflogs, "refs", "heads", name)).flatMap((entry) =>
    entry.split(" ", 2),
  );
  if (!sides.every((oid) => OID.test(oid))) return undefined;
  return sides.filter((oid) => !NO_COMMIT.test(oid));
}

function hasReflogOnlyCommit({ name, tip }: Branch, { mergedHeads, reflogs }: Facts): boolean {
  const logged = reflogSides(name, reflogs);
  if (!logged) return true;
  const kept = [tip, TRUNK, ...(mergedHeads.get(name) ?? [])];
  const input = [...logged, "--not", ...kept, ""].join("\n");
  return git(["rev-list", "--ignore-missing", "--max-count=1", "--stdin"], input) !== "";
}

function shortBranch(ref: string): string {
  return ref.replace(/^refs\/heads\//, "");
}

function branches(): Branch[] {
  const format = "%(refname:lstrip=2)%00%(objectname)%00%(committerdate:iso-strict)%00%(subject)";
  return lines(git(["for-each-ref", `--format=${format}`, "refs/heads/t3/"])).map((line) => {
    const [name = "", tip = "", date = "", subject = ""] = line.split("\0");
    return { name, tip, date, subject };
  });
}

function worktreeLines(): string[] {
  return lines(git(["worktree", "list", "--porcelain"]));
}

function checkouts(): string[] {
  const prefix = "worktree ";
  return worktreeLines()
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length));
}

function realPath(path: string): string {
  const missing: string[] = [];
  let found = path;
  while (!existsSync(found)) {
    missing.unshift(basename(found));
    found = dirname(found);
  }
  return join(realpathSync(found), ...missing);
}

function isInside(path: string, folder: string): boolean {
  const way = relative(realPath(folder), realPath(path));
  return way === "" || (way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way));
}

function commonDir(): string {
  return git(["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
}

function readLines(path: string): string[] {
  return existsSync(path) ? lines(readFileSync(path, "utf8")) : [];
}

function rebasingOrBisecting(): string[] {
  const common = commonDir();
  const linked = join(common, "worktrees");
  const gitDirs = [
    common,
    ...(existsSync(linked) ? readdirSync(linked).map((id) => join(linked, id)) : []),
  ];
  return gitDirs
    .flatMap((dir) => [
      ...IN_PROGRESS.flatMap((file) => readLines(join(dir, file)).slice(0, 1)),
      ...readLines(join(dir, UPDATE_REFS)).filter((_, index) => index % 3 === 0),
    ])
    .map(shortBranch);
}

function checkedOut(): Set<string> {
  const prefix = "branch refs/heads/";
  const onBranch = worktreeLines()
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length));
  return new Set([...onBranch, ...rebasingOrBisecting()]);
}

function readThreads(now: number): Threads {
  const home = io.env.T3CODE_HOME ?? join(io.env.HOME ?? homedir(), ".t3");
  const path = join(home, "userdata", "statev2.sqlite");
  let rows: Record<string, unknown>[];
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      rows = db
        .prepare(
          `SELECT json_type(payload_json, '$.branch') AS type,
             json_extract(payload_json, '$.branch') AS branch, updated_at AS updatedAt
           FROM orchestration_v2_projection_threads
           WHERE json_type(payload_json, '$.branch') <> 'null'`,
        )
        .all();
    } finally {
      db.close();
    }
  } catch (error) {
    return { read: false, reason: `${path}: ${(error as Error).message}` };
  }
  if (rows.length === 0) return { read: false, reason: `${path} names no thread's branch` };
  const odd = rows.find(({ type }) => type !== "text");
  if (odd) {
    return {
      read: false,
      reason: `${path} has a thread whose branch is JSON ${String(odd.type)}, not a string`,
    };
  }
  const active = new Set<string>();
  for (const { branch, updatedAt } of rows) {
    const at = Date.parse(String(updatedAt));
    if (Number.isNaN(at) || at >= now - ACTIVE_MS) active.add(shortBranch(String(branch)));
  }
  return { read: true, active };
}

function mergedHeads(): Map<string, string[]> {
  const out = execFileSync(
    "gh",
    [
      "pr",
      "list",
      "--state",
      "all",
      "--limit",
      String(PR_LIMIT),
      "--json",
      "number,state,headRefName,headRefOid",
    ],
    { ...here(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 },
  );
  const prs = PullRequests.parse(JSON.parse(out));
  if (prs.length >= PR_LIMIT) {
    throw new Error(
      `gh listed ${prs.length} PRs, as many as --limit allows, so some may be missing.`,
    );
  }
  const heads = new Map<string, string[]>();
  for (const pr of prs) {
    if (pr.state !== "MERGED") continue;
    heads.set(pr.headRefName, [...(heads.get(pr.headRefName) ?? []), pr.headRefOid]);
  }
  return heads;
}

function gatherFacts(): Facts {
  if (spawnSync("git", ["rev-parse", "--verify", "-q", TRUNK], here()).status !== 0) {
    throw new Error("origin/main is missing: run git fetch origin first.");
  }
  const heads = mergedHeads();
  const merged = git([
    "for-each-ref",
    `--merged=${TRUNK}`,
    "--format=%(refname:lstrip=2)",
    "refs/heads/t3/",
  ]);
  const remote = git([
    "for-each-ref",
    "--format=%(refname:lstrip=3) %(objectname)",
    "refs/remotes/origin/t3/",
  ]);
  return {
    mergedHeads: heads,
    merged: new Set(lines(merged)),
    remote: new Map(lines(remote).map((line) => line.split(" ") as [string, string])),
    reflogs:
      git(["rev-parse", "--show-ref-format"]).trim() === "files"
        ? join(commonDir(), "logs")
        : undefined,
    checkedOut: checkedOut(),
    threads: readThreads(Date.now()),
  };
}

function sortBranches(facts: Facts): Sorted[] {
  return branches().map((branch) => ({
    ...branch,
    class: RULES.find(([, fits]) => fits(branch, facts))?.[0] ?? "unpushed",
  }));
}

function toArchive(sorted: Sorted[]): Sorted[] {
  return sorted.filter((branch) => ARCHIVED.includes(branch.class));
}

function quote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

function listUnpushed(file: string, unpushed: Sorted[], repo: string): void {
  if (unpushed.length === 0) {
    io.print("No unpushed branches to list.");
    return;
  }
  const rows = unpushed.map(({ name, tip, date, subject }) => {
    const commits = git(["rev-list", "--count", `${TRUNK}..${tip}`]).trim();
    const log = ["log", "-z", "--no-renames", "--format=", "--name-only", `${TRUNK}..${tip}`];
    const paths = git(log).split("\0");
    const ui = paths.some((path) => UI_PATH.test(path)) ? "yes" : "no";
    return [name, tip, date, commits, ui, subject.replaceAll("\t", " ")].join("\t");
  });
  const header = "branch\ttip\ttip_date\tcommits\tui\tsubject";
  writeFileSync(file, [header, ...rows].join("\n") + "\n", { mode: 0o600, flag: "wx" });
  io.print(
    `Listed the ${unpushed.length} unpushed branches in ${file}. To back them up to origin under backup/:`,
  );
  io.print(
    `  tail -n +2 ${quote(file)} | cut -f1 | sed 's|.*|refs/heads/&:refs/heads/backup/&|' | xargs -d '\\n' git -C ${quote(repo)} push --no-verify origin`,
  );
}

function createBundle(file: string, branches: Sorted[]): void {
  if (existsSync(file)) throw new Error(`${file} exists already: give a new file.`);
  const refs = branches.map(({ name }) => `refs/heads/${name}\n`).join("");
  const umask = process.umask(0o077);
  try {
    git(["bundle", "create", "-q", file, "--stdin"], refs);
  } finally {
    process.umask(umask);
  }
}

function proveBundle(file: string, branches: Sorted[]): void {
  git(["bundle", "verify", "-q", file]);
  const scratch = mkdtempSync(join(tmpdir(), "branch-prune-"));
  try {
    git(["clone", "-q", "--bare", file, scratch]);
    const restored = git([
      "-C",
      scratch,
      "for-each-ref",
      "--format=%(refname:lstrip=2) %(objectname)",
    ]);
    const expected = branches.map(({ name, tip }) => `${name} ${tip}`);
    if (lines(restored).sort().join("\n") !== expected.sort().join("\n")) {
      throw new Error(`${file} didn't restore every branch at its tip.`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  io.print(
    `Bundled ${branches.length} branches into ${file}, verified and restored in a throwaway repository.`,
  );
}

function stopIfChanged(candidates: Sorted[]): void {
  const key = (branches: Sorted[]) => branches.map(({ name, tip }) => `${name} ${tip}`).join("\n");
  if (key(toArchive(sortBranches(gatherFacts()))) !== key(candidates)) {
    throw new Error(
      "Branches changed while the bundle was made, so nothing was archived: run it again.",
    );
  }
}

function stamp(): string {
  const now = new Date();
  const pad = (part: number, width = 2) => String(part).padStart(width, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${date}T${time}.${pad(now.getMilliseconds(), 3)}`;
}

function restoreCheckedOut(branches: Sorted[]): void {
  const inUse = checkedOut();
  const failures: string[] = [];
  for (const { name, tip } of branches) {
    if (!inUse.has(name)) continue;
    const ref = `refs/heads/${name}`;
    try {
      // An empty old value requires the ref to be absent.
      git(["update-ref", "--no-deref", ref, tip, ""]);
    } catch (error) {
      if (spawnSync("git", ["show-ref", "--verify", "--quiet", ref], here()).status === 0) {
        io.print(`Kept ${name} at its current tip because a worktree is using it.`);
      } else {
        failures.push(error instanceof Error ? error.message : String(error));
      }
      continue;
    }
    io.print(`Restored ${name} because a worktree started using it during archiving.`);
  }
  if (failures.length > 0) throw new Error(failures.join("\n"));
}

function archive(branches: Sorted[], repo: string, bundle: string): void {
  const space = `${ARCHIVE}/${stamp()}`;
  const commands = branches.flatMap(({ name, tip }) => [
    `create ${space}/${name} ${tip}`,
    `delete refs/heads/${name} ${tip}`,
  ]);
  const input = ["start", ...commands, "prepare", "commit", ""].join("\n");
  const result = spawnSync("git", ["update-ref", "--stdin"], {
    ...here(),
    input,
    encoding: "utf8",
  });
  const inRepo = `git -C ${quote(repo)}`;
  const missing = `${inRepo} rev-parse -q --verify "refs/heads/$name" >/dev/null || echo "create refs/heads/$name $oid"`;
  const restore = `  ${inRepo} for-each-ref ${space}/ --format='%(refname:lstrip=3) %(objectname)' | while read -r name oid; do ${missing}; done | ${inRepo} update-ref --stdin`;
  if (result.status === 0 && result.stdout.includes("commit: ok")) {
    let archived: number;
    try {
      restoreCheckedOut(branches);
      const heads = new Set(
        lines(git(["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/t3/"])),
      );
      archived = branches.filter(({ name }) => !heads.has(name)).length;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new KeepBundle(
        `Could not check or restore all branches after archiving under ${space}/. ${bundle} holds them all.\n${message}\nTo restore them:\n${restore}`,
      );
    }
    if (archived < branches.length) {
      io.print(
        `The archive holds snapshots of all ${branches.length} bundled branches, including kept branches. The restore command recreates any of those heads that are missing when you run it.`,
      );
    }
    io.print(
      `Archived ${archived} ${archived === 1 ? "branch" : "branches"} under ${space}/. To restore them:`,
    );
    io.print(restore);
    return;
  }
  if (result.signal === null && result.status !== 0 && !result.stdout.includes("prepare: ok")) {
    throw new Error(
      `git update-ref refused the transaction, so no ref changed: ${result.stderr.trim()}`,
    );
  }
  const how = result.signal
    ? `killed by ${result.signal}`
    : `exit ${result.status} with no "commit: ok"`;
  throw new KeepBundle(
    [
      `git update-ref was interrupted (${how}), so any of the ${branches.length} branches may have moved to ${space}/; ${bundle} holds them all. To see which moved:`,
      `  ${inRepo} for-each-ref ${space}/`,
      "To restore them:",
      restore,
      "A killed git can leave .lock files that stop later updates of those refs. To list them:",
      `  find ${quote(commonDir())} -name '*.lock' -path '*refs*'`,
      "Remove one only once no git process is running.",
    ].join("\n"),
  );
}

function bundleThenArchive(file: string, candidates: Sorted[], repo: string, apply: boolean): void {
  createBundle(file, candidates);
  try {
    proveBundle(file, candidates);
    if (apply) {
      stopIfChanged(candidates);
      archive(candidates, repo, file);
    }
  } catch (error) {
    if (error instanceof KeepBundle) throw error;
    rmSync(file, { force: true });
    throw new Error(`${(error as Error).message}\nDeleted ${file}, so the same path works again.`);
  }
}

function report(sorted: Sorted[], threads: Threads): void {
  const trunk = git(["rev-parse", "--short", TRUNK]).trim();
  io.print(`${sorted.length} t3/* branches, against origin/main at ${trunk}:`);
  for (const name of CLASSES) {
    const count = sorted.filter((branch) => branch.class === name).length;
    io.print(`  ${name.padEnd(16)} ${String(count).padStart(4)}`);
  }
  for (const name of NAMED) {
    for (const branch of sorted.filter((found) => found.class === name)) {
      io.print(`${name}: ${branch.name}`);
    }
  }
  if (sorted.some((branch) => branch.class === "reflog-only")) {
    io.print(
      "A reflog-only branch is merged, but only its reflog keeps one of its commits, or its reflog couldn't be read, and archiving drops the reflog: see git reflog <branch>.",
    );
  }
  if (!threads.read) {
    io.print(
      `T3's threads couldn't be read (${threads.reason}), so every branch not checked out counts as active.`,
    );
  }
}

export function prune(argv: string[], runIo: PruneIo): number {
  io = runIo;
  let options: { apply?: boolean; bundle?: string; unpushed?: string };
  try {
    ({ values: options } = parseArgs({
      args: argv,
      options: {
        apply: { type: "boolean" },
        bundle: { type: "string" },
        unpushed: { type: "string" },
      },
    }));
  } catch (error) {
    io.printError(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  if (options.apply && !options.bundle) {
    io.printError(
      `--apply archives only what a verified bundle holds: add --bundle <file>.\n${USAGE}`,
    );
    return 2;
  }
  const bundle = options.bundle && resolve(io.cwd, options.bundle);
  const unpushedFile = options.unpushed && resolve(io.cwd, options.unpushed);
  try {
    const trees = checkouts();
    for (const [flag, file] of [
      ["--bundle", bundle],
      ["--unpushed", unpushedFile],
    ] as const) {
      const tree = file && trees.find((folder) => isInside(file, folder));
      if (tree) {
        io.printError(
          `${flag} ${file} is inside the checkout ${tree}: give a file outside the repository and its worktrees, as a branch's commits can name private work.\n${USAGE}`,
        );
        return 2;
      }
    }
    const repo = trees[0]!;
    const facts = gatherFacts();
    const sorted = sortBranches(facts);
    report(sorted, facts.threads);
    if (unpushedFile) {
      const unpushed = sorted.filter((branch) => branch.class === "unpushed");
      listUnpushed(unpushedFile, unpushed, repo);
    }
    const candidates = toArchive(sorted);
    if (candidates.length === 0) {
      io.print("Nothing to archive.");
      return 0;
    }
    if (bundle) bundleThenArchive(bundle, candidates, repo, options.apply === true);
    if (!options.apply) {
      io.print(
        `Dry run: nothing changed. --apply --bundle <file> archives the ${candidates.length} branches.`,
      );
    }
    return 0;
  } catch (error) {
    io.printError((error as Error).message);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = prune(process.argv.slice(2), {
    cwd: process.cwd(),
    env: process.env,
    print: (line) => console.log(line),
    printError: (line) => console.error(line),
  });
}
