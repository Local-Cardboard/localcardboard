import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The API can be at the worktree root or in apps/api. Outside Git, use its own path.
export function worktreeRoot(directory: string): string {
  const git = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: directory,
    encoding: "utf8",
  });
  return git.status === 0 ? git.stdout.replace(/\n$/, "") : directory;
}

// Turns off the maintenance that Git starts in the background, which could outlive a test's
// repository (#1166). It is a file because a push to a local repository drops settings given in
// GIT_CONFIG_COUNT.
const CONFIG = fileURLToPath(new URL("./git-fixture.gitconfig", import.meta.url));

/** For Git repositories a test makes. */
export function gitFixtureEnv(): NodeJS.ProcessEnv {
  // A hook can pass GIT_DIR or GIT_INDEX_FILE pointing at the developer's checkout.
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("GIT_")) delete env[name];
  return {
    ...env,
    GIT_CONFIG_GLOBAL: CONFIG,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.com",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.com",
  };
}
