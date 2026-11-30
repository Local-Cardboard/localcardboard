import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { RELEASE_FILES } from "../src/tools/agent-guard-install";

// The fixture's own git, free of a hook's GIT_DIR and of this host's settings.
const gitEnv: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
for (const name of Object.keys(gitEnv)) {
  if (name.startsWith("GIT_") && !name.startsWith("GIT_CONFIG_")) delete gitEnv[name];
}
export const git = (repo: string, ...args: string[]) =>
  execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: gitEnv,
  });

export const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"));
export const writeJson = (file: string, value: unknown) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
};
export const KILL_CASE: string = readJson("test/fixtures/agent-guard/rules.json").deny.K1[0];

/** Commits all of `repo`, pushes it to origin's main, and gives the commit's SHA. */
export function commit(repo: string, message: string): string {
  git(repo, "add", "-A");
  git(
    repo,
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--no-gpg-sign",
    "-q",
    "--allow-empty",
    "-m",
    message,
  );
  git(repo, "push", "-q", "origin", "main");
  return git(repo, "rev-parse", "HEAD").trim();
}

// A table of one deny case and one near miss, for a test whose releases only need to pass
// their self-test: the full table takes about 0.4 s a run.
const SMALL_TABLE = {
  "test/fixtures/agent-guard/rules.json": { deny: { K1: [KILL_CASE] }, allow: ["git status"] },
  "test/fixtures/agent-guard/real-commands.json": { claudeAgent: [], codex: [], antigravity: [] },
};

/**
 * `root`/repo, holding this checkout's guard files and pushed to a bare `root`/origin.git,
 * for guard:install to install from, and its commit's SHA.
 */
export function guardRepo(root: string, { smallTable = false } = {}) {
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  git(root, "init", "-q", "--template=", "--bare", "-b", "main", origin);
  git(root, "init", "-q", "--template=", "-b", "main", repo);
  for (const source of Object.values(RELEASE_FILES)) {
    mkdirSync(dirname(join(repo, source)), { recursive: true });
    writeFileSync(join(repo, source), readFileSync(source));
  }
  if (smallTable) {
    for (const [source, table] of Object.entries(SMALL_TABLE)) writeJson(join(repo, source), table);
  }
  git(repo, "remote", "add", "origin", origin);
  return { repo, sha: commit(repo, "the guard") };
}
