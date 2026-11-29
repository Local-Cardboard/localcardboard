// Archives the merged t3/* branches of the repository it runs in, and keeps every other
// one (decision 148). It reads origin/main and origin/t3/* as they are, so fetch first:
//   git fetch origin
//   npm run branches:prune                        sort every t3/* branch; changes nothing
//   npm run branches:prune -- --unpushed <file>   also list the unpushed ones in <file>
//   npm run branches:prune -- --bundle <file>     also bundle the branches it would archive
//                                                 into <file>, then prove the bundle restores
//   npm run branches:prune -- --apply --bundle <file>   bundle them, then archive them
// Each branch takes the first class that fits it:
//   checked-out      a worktree has it checked out                        kept
//   active           a T3 thread on it was updated in the last 14 days    kept
//   merged-ancestor  origin/main contains its tip                         archived
//   merged-squash    a merged PR's last head is its tip or contains it    archived
//   ahead-of-merged  a PR from it merged, but its tip is past that head   kept and named
//   pushed-open      origin/<branch> is its tip or contains it            kept and named
//   unpushed         anything else                                        kept, always
// T3's threads come from $T3CODE_HOME/userdata/statev2.sqlite (~/.t3 without it), opened
// read-only. When it can't be read, every branch counts as active, so none is archived.
// The PRs come from `gh pr list`; when gh fails, the run stops.
// The bundle file must not exist yet. It is written mode 0600, checked with
// `git bundle verify`, and fetched whole into a throwaway repository, where every branch
// must come back at its tip; --apply stops before changing anything otherwise.
// --apply sorts the branches again, then moves each one from refs/heads/<branch> to
// refs/lcb-archive/<date>/<branch> in one `git update-ref` transaction, each side
// checked against the tip it was sorted at, so a branch that moves in between stops the
// whole transaction and nothing changes. It never touches a worktree, fetches or pushes.
// It prints the command that restores what it archived, and --unpushed prints the
// command that backs the unpushed branches up to origin under backup/, to run by hand.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { z } from "zod";

const TRUNK = "refs/remotes/origin/main";
const ACTIVE_MS = 14 * 24 * 60 * 60 * 1000;
// gh pages through the PRs up to this many; a list this long may have missed some.
const PR_LIMIT = 10_000;
const UI_PATH = /^(src\/app\/|src\/components\/|DESIGN\.md$)/;
const USAGE =
  "Usage: npm run branches:prune [-- [--unpushed <file>] [--bundle <file>] [--apply --bundle <file>]]";

// In the order a branch is tried against them.
const CLASSES = [
  "checked-out",
  "active",
  "merged-ancestor",
  "merged-squash",
  "ahead-of-merged",
  "pushed-open",
  "unpushed",
] as const;
type BranchClass = (typeof CLASSES)[number];
const ARCHIVED: readonly BranchClass[] = ["merged-ancestor", "merged-squash"];
const NAMED: readonly BranchClass[] = ["ahead-of-merged", "pushed-open"];

type Branch = { name: string; tip: string; date: string; subject: string };
type Sorted = Branch & { class: BranchClass };

// Which branches T3's threads were on lately, or why they couldn't be read.
type Threads = { read: true; active: Set<string> } | { read: false; reason: string };

type Facts = {
  checkedOut: Set<string>;
  threads: Threads;
  merged: Set<string>;
  mergedHeads: Map<string, string[]>;
  remote: Map<string, string>;
};

const PullRequests = z.array(
  z.object({ state: z.string(), headRefName: z.string(), headRefOid: z.string() }),
);

function git(args: string[], input?: string): string {
  return execFileSync("git", args, {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

function lines(text: string): string[] {
  return text.split("\n").filter(Boolean);
}

// False also when either commit is missing here, as a PR's head can be.
function contains(commit: string, tip: string): boolean {
  return spawnSync("git", ["merge-base", "--is-ancestor", tip, commit]).status === 0;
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

function checkedOut(): Set<string> {
  const prefix = "branch refs/heads/";
  return new Set(
    worktreeLines()
      .filter((line) => line.startsWith(prefix))
      .map((line) => line.slice(prefix.length)),
  );
}

function readThreads(now: number): Threads {
  const path = join(
    process.env.T3CODE_HOME ?? join(homedir(), ".t3"),
    "userdata",
    "statev2.sqlite",
  );
  let rows: Record<string, unknown>[];
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      rows = db
        .prepare(
          `SELECT json_extract(payload_json, '$.branch') AS branch, updated_at AS updatedAt
           FROM orchestration_v2_projection_threads
           WHERE json_extract(payload_json, '$.branch') IS NOT NULL`,
        )
        .all();
    } finally {
      db.close();
    }
  } catch (error) {
    return { read: false, reason: `${path}: ${(error as Error).message}` };
  }
  if (rows.length === 0) return { read: false, reason: `${path} names no thread's branch` };
  const active = new Set<string>();
  for (const { branch, updatedAt } of rows) {
    // A date that doesn't parse counts as recent.
    if (!(Date.parse(String(updatedAt)) < now - ACTIVE_MS)) active.add(String(branch));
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
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 },
  );
  const prs = PullRequests.parse(JSON.parse(out));
  if (prs.length >= PR_LIMIT) throw new Error(`gh listed ${prs.length} PRs, its limit here.`);
  const heads = new Map<string, string[]>();
  for (const pr of prs) {
    if (pr.state !== "MERGED") continue;
    heads.set(pr.headRefName, [...(heads.get(pr.headRefName) ?? []), pr.headRefOid]);
  }
  return heads;
}

function gatherFacts(): Facts {
  if (spawnSync("git", ["rev-parse", "--verify", "-q", TRUNK]).status !== 0) {
    throw new Error("origin/main is missing: run git fetch origin first.");
  }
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
    checkedOut: checkedOut(),
    threads: readThreads(Date.now()),
    merged: new Set(lines(merged)),
    mergedHeads: mergedHeads(),
    remote: new Map(lines(remote).map((line) => line.split(" ") as [string, string])),
  };
}

// Each class but unpushed, with the test a branch must pass to take it.
const RULES: [BranchClass, (branch: Branch, facts: Facts) => boolean][] = [
  ["checked-out", ({ name }, { checkedOut }) => checkedOut.has(name)],
  ["active", ({ name }, { threads }) => !threads.read || threads.active.has(name)],
  ["merged-ancestor", ({ name }, { merged }) => merged.has(name)],
  [
    "merged-squash",
    ({ name, tip }, { mergedHeads }) =>
      (mergedHeads.get(name) ?? []).some((head) => contains(head, tip)),
  ],
  ["ahead-of-merged", ({ name }, { mergedHeads }) => mergedHeads.has(name)],
  [
    "pushed-open",
    ({ name, tip }, { remote }) => remote.has(name) && contains(remote.get(name)!, tip),
  ],
];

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

function writeUnpushed(file: string, unpushed: Sorted[]): void {
  const rows = unpushed.map(({ name, tip, date, subject }) => {
    const commits = git(["rev-list", "--count", `${TRUNK}..${tip}`]).trim();
    const paths = lines(git(["log", "--format=", "--name-only", `${TRUNK}..${tip}`]));
    const ui = paths.some((path) => UI_PATH.test(path)) ? "yes" : "no";
    return [name, tip, date, commits, ui, subject.replaceAll("\t", " ")].join("\t");
  });
  const header = "branch\ttip\ttip_date\tcommits\tui\tsubject";
  writeFileSync(file, [header, ...rows].join("\n") + "\n", { mode: 0o600, flag: "wx" });
}

// Writes the bundle, then proves it holds every branch at its tip.
function bundle(file: string, branches: Sorted[]): void {
  if (existsSync(file)) throw new Error(`${file} exists already: give a new file.`);
  const refs = branches.map(({ name }) => `refs/heads/${name}\n`).join("");
  const umask = process.umask(0o077);
  try {
    git(["bundle", "create", "-q", file, "--stdin"], refs);
  } finally {
    process.umask(umask);
  }
  git(["bundle", "verify", "-q", file]);
  const scratch = mkdtempSync(join(tmpdir(), "branch-prune-"));
  try {
    git(["init", "-q", "--bare", scratch]);
    git(["-C", scratch, "fetch", "-q", file, "refs/heads/*:refs/heads/*"]);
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
  console.log(
    `Bundled ${branches.length} branches into ${file}, verified and restored in a throwaway repository.`,
  );
}

function today(): string {
  const now = new Date();
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function archive(branches: Sorted[], repo: string): void {
  const date = today();
  const commands = branches.flatMap(({ name, tip }) => [
    `create refs/lcb-archive/${date}/${name} ${tip}`,
    `delete refs/heads/${name} ${tip}`,
  ]);
  const input = ["start", ...commands, "prepare", "commit", ""].join("\n");
  const result = spawnSync("git", ["update-ref", "--stdin"], { input, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(
      `git update-ref refused the transaction, so no ref changed: ${result.stderr.trim()}`,
    );
  }
  const inRepo = `git -C ${quote(repo)}`;
  console.log(
    `Archived ${branches.length} branches under refs/lcb-archive/${date}/. To restore them:`,
  );
  console.log(
    `  ${inRepo} for-each-ref refs/lcb-archive/${date} --format='create refs/heads/%(refname:lstrip=3) %(objectname)' | ${inRepo} update-ref --stdin`,
  );
}

function report(sorted: Sorted[], threads: Threads): void {
  const trunk = git(["rev-parse", "--short", TRUNK]).trim();
  console.log(`${sorted.length} t3/* branches, against origin/main at ${trunk}:`);
  for (const name of CLASSES) {
    const count = sorted.filter((branch) => branch.class === name).length;
    console.log(`  ${name.padEnd(16)} ${String(count).padStart(4)}`);
  }
  for (const name of NAMED) {
    for (const branch of sorted.filter((found) => found.class === name)) {
      console.log(`${name}: ${branch.name}`);
    }
  }
  if (!threads.read) {
    console.log(
      `T3's threads couldn't be read (${threads.reason}), so every branch counts as active.`,
    );
  }
}

function prune(argv: string[]): number {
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
    console.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  if (options.apply && !options.bundle) {
    console.error(
      `--apply archives only what a verified bundle holds: add --bundle <file>.\n${USAGE}`,
    );
    return 2;
  }
  try {
    const repo = worktreeLines()[0]!.slice("worktree ".length);
    const facts = gatherFacts();
    const sorted = sortBranches(facts);
    report(sorted, facts.threads);
    const unpushed = sorted.filter((branch) => branch.class === "unpushed");
    if (options.unpushed && unpushed.length === 0) console.log("No unpushed branches to list.");
    if (options.unpushed && unpushed.length > 0) {
      writeUnpushed(options.unpushed, unpushed);
      console.log(
        `Listed the ${unpushed.length} unpushed branches in ${options.unpushed}. To back them up to origin under backup/:`,
      );
      console.log(
        `  tail -n +2 ${quote(options.unpushed)} | cut -f1 | sed 's|.*|refs/heads/&:refs/heads/backup/&|' | xargs git -C ${quote(repo)} push --no-verify origin`,
      );
    }
    const candidates = toArchive(sorted);
    if (candidates.length === 0) {
      console.log("Nothing to archive.");
      return 0;
    }
    if (options.bundle) bundle(options.bundle, candidates);
    if (!options.apply) {
      console.log(
        `Dry run: nothing changed. --apply --bundle <file> archives the ${candidates.length} branches.`,
      );
      return 0;
    }
    const now = toArchive(sortBranches(gatherFacts()));
    const key = (branches: Sorted[]) =>
      branches.map(({ name, tip }) => `${name} ${tip}`).join("\n");
    if (key(now) !== key(candidates)) {
      throw new Error(
        "Branches changed while the bundle was made, so nothing was archived: run it again.",
      );
    }
    archive(candidates, repo);
    return 0;
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }
}

process.exitCode = prune(process.argv.slice(2));
