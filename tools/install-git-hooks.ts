import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Every worktree shares one hooks folder. Commits from before this file install with
// simple-git-hooks, which writes to .git/hooks unless `git config --local core.hooksPath`
// names another folder. That lookup skips included files and Git's own does not, so
// setting the path in an included file keeps those installs away from the hooks Git runs.
const INCLUDE = "lcb-hooks/config";

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

// Another worktree can run a hook or install at the same moment, so never leave half a file.
function replace(path: string, content: string, mode: number): void {
  if (existsSync(path) && readFileSync(path, "utf8") === content) return;
  const next = `${path}.${process.pid}`;
  writeFileSync(next, content);
  chmodSync(next, mode);
  renameSync(next, path);
}

process.chdir(join(import.meta.dirname, ".."));
if (existsSync(".git")) {
  const folder = join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "lcb-hooks");
  mkdirSync(folder, { recursive: true });
  for (const hook of ["pre-commit", "pre-push"]) {
    replace(join(folder, hook), readFileSync(join("tools/git-hooks", hook), "utf8"), 0o755);
  }
  replace(join(folder, "config"), `[core]\n\thooksPath = ${JSON.stringify(folder)}\n`, 0o644);
  const included = spawnSync("git", ["config", "--local", "--get-all", "include.path"], {
    encoding: "utf8",
  });
  if (!included.stdout.split("\n").includes(INCLUDE)) {
    git("config", "--local", "--add", "include.path", INCLUDE);
  }
} else {
  console.log("Git hooks not installed: this folder is not the root of a Git checkout.");
}
