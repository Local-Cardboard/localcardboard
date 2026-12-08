import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SKILL = ".agents/skills/verify-search-fallback";
const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.com",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.com",
};

let folder: string;
let origin: string;
let java: string;
let cache: string;

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: dir,
    env: { ...process.env, ...GIT_ENV },
    encoding: "utf8",
  }).trim();
}

function commit(dir: string, message: string, path = "src/covered.ts"): string {
  appendFileSync(join(dir, path), "// changed\n");
  git(dir, "commit", "-qam", message);
  return git(dir, "rev-parse", "HEAD");
}

function sync(dir: string, message: string): string {
  const skill = join(dir, SKILL, "SKILL.md");
  const text = readFileSync(skill, "utf8");
  expect(text.match(/^- Synced: .*$/gm)).toHaveLength(1);
  writeFileSync(skill, text.replace(/^- Synced: .*$/m, `- Synced: ${message}.`));
  git(dir, "commit", "-qam", message);
  return git(dir, "rev-parse", "HEAD");
}

function check(dir: string) {
  const ran = spawnSync("bash", [join(dir, SKILL, "check.sh")], {
    env: { ...process.env, ...GIT_ENV, JAVA: java, LCB_VERIFY_CACHE: cache },
    encoding: "utf8",
    timeout: 30_000,
  });
  return { code: ran.status, stdout: ran.stdout };
}

// main holds one covered code change merged with its sync as one squash commit, the way
// Local Cardboard merges a PR. The branch is deleted, so a clone of main never sees its commits.
function squashMerge() {
  git(origin, "checkout", "-qb", "feature");
  commit(origin, "change covered code");
  const branchSync = sync(origin, "sync on the branch");
  git(origin, "checkout", "-q", "main");
  git(origin, "merge", "--squash", "-q", "feature");
  git(origin, "commit", "-qm", "squash-merged PR (#1)");
  git(origin, "branch", "-qD", "feature");
  return { squash: git(origin, "rev-parse", "HEAD"), branchSync };
}

function clone(name: string, ...options: string[]): string {
  const dir = join(folder, name);
  git(folder, "clone", "-q", ...options, `file://${origin}`, dir);
  return dir;
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "verify-search-fallback-"));
  // A Java that passes every config at once, so a run shows only what check.sh says about Git.
  java = join(folder, "java");
  writeFileSync(java, '#!/bin/sh\necho "Model checking completed. No error has been found."\n', {
    mode: 0o755,
  });
  cache = join(folder, "cache");
  mkdirSync(cache);
  const version = readFileSync(resolve(SKILL, "check.sh"), "utf8").match(
    /^TLA_VERSION=(\S+)$/m,
  )?.[1];
  if (!version) throw new Error("Read TLA_VERSION from check.sh");
  writeFileSync(join(cache, `tla2tools-${version}.jar`), "");

  origin = join(folder, "origin");
  mkdirSync(join(origin, SKILL), { recursive: true });
  for (const file of readdirSync(resolve(SKILL))) {
    copyFileSync(resolve(SKILL, file), join(origin, SKILL, file));
  }
  writeFileSync(
    join(origin, SKILL, "code-facts.tsv"),
    "Fact\tsrc/covered.ts\tconst covered = 1;\n",
  );
  mkdirSync(join(origin, "src"));
  writeFileSync(join(origin, "src/covered.ts"), "const covered = 1;\n");
  git(origin, "init", "-qb", "main");
  git(origin, "add", "-A");
  git(origin, "commit", "-qm", "add the skill");
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("check.sh's sync commit", () => {
  it("is the squash commit in a clone of main that lacks the branch's commits", () => {
    const { squash, branchSync } = squashMerge();
    const fresh = clone("fresh");
    expect(spawnSync("git", ["cat-file", "-e", branchSync], { cwd: fresh }).status).not.toBe(0);

    const { code, stdout } = check(fresh);
    expect(stdout).toContain(
      `Sync commit: ${squash.slice(0, 12)}. No commit since changed a covered file.`,
    );
    expect(code).toBe(0);
  });

  it("lists a later commit and an uncommitted edit to a covered file", () => {
    const { squash } = squashMerge();
    const fresh = clone("fresh");
    const later = commit(fresh, "later covered change");
    appendFileSync(join(fresh, "src/covered.ts"), "// uncommitted\n");

    const { stdout } = check(fresh);
    expect(stdout).toContain(
      [
        `Sync commit: ${squash.slice(0, 12)}. Commits since that changed covered files:`,
        `  ${later.slice(0, 7)} later covered change`,
        "Uncommitted changes to covered files:",
        "   M src/covered.ts",
      ].join("\n"),
    );
  });

  it("stays put when a commit changes the skill but not its Synced line", () => {
    const { squash } = squashMerge();
    commit(origin, "later covered change");
    commit(origin, "fix a typo", `${SKILL}/SKILL.md`);
    commit(origin, "change check.sh", `${SKILL}/check.sh`);
    commit(origin, "change a mutant", `${SKILL}/mutants.tsv`);

    const { stdout } = check(origin);
    expect(stdout).toContain(`Sync commit: ${squash.slice(0, 12)}. Commits since that`);
    expect(stdout).toContain("later covered change");
  });

  it("is unknown in a shallow clone, which still lists uncommitted edits", () => {
    squashMerge();
    commit(origin, "later covered change");
    const shallow = clone("shallow", "--depth", "1");
    appendFileSync(join(shallow, "src/covered.ts"), "// uncommitted\n");

    const { stdout } = check(shallow);
    expect(stdout).toContain("Sync commit: unknown, because this clone is shallow.");
    expect(stdout).toContain("Uncommitted changes to covered files:\n   M src/covered.ts");

    git(shallow, "fetch", "-q", "--unshallow");
    expect(check(shallow).stdout).toContain("later covered change");
  });
});
