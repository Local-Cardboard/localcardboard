import { spawnSync } from "node:child_process";

// The API can be at the worktree root or in apps/api. Outside Git, use its own path.
export function worktreeRoot(directory: string): string {
  const git = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: directory,
    encoding: "utf8",
  });
  return git.status === 0 ? git.stdout.replace(/\n$/, "") : directory;
}

export function gitFixtureEnv(): NodeJS.ProcessEnv {
  // A hook can pass GIT_DIR or GIT_INDEX_FILE pointing at the developer's checkout.
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("GIT_")) delete env[name];
  return {
    ...env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.com",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.com",
  };
}
