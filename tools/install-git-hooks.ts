import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

// Every worktree shares one hooks folder. Commits from before this file install with
// simple-git-hooks, which writes to .git/hooks unless `git config --local core.hooksPath`
// names another folder. That lookup skips included files and Git's own does not, so
// setting the path in an included file keeps those installs away from the hooks Git runs.
const INCLUDE = "lcb-hooks/config";
const HOOKS = ["pre-commit", "pre-push"];

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

// Another worktree can run a hook or install at the same moment, so never leave half a file.
function replace(path: string, content: string, mode: number): void {
  if (existsSync(path) && readFileSync(path, "utf8") === content) {
    // Git skips a hook that isn't executable, so a copy that lost its mode would check nothing.
    chmodSync(path, mode);
    return;
  }
  const next = `${path}.${process.pid}`;
  writeFileSync(next, content);
  chmodSync(next, mode);
  renameSync(next, path);
}

// Git runs one hooks folder. Hooks of your own in the folder it ran until now are about to stop.
// That folder can be a file, which is how hooks get turned off, and can hold a broken link.
// Every hook simple-git-hooks wrote there, for older commits, names its skip variable.
function otherHooks(folder: string): string[] {
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(folder).filter((name) => {
    const file = statSync(join(folder, name), { throwIfNoEntry: false });
    return (
      !name.endsWith(".sample") &&
      file?.isFile() === true &&
      (file.mode & 0o111) !== 0 &&
      !readFileSync(join(folder, name), "utf8").includes("SKIP_SIMPLE_GIT_HOOKS")
    );
  });
}

process.chdir(join(import.meta.dirname, ".."));
if (existsSync(".git")) {
  const folder = join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "lcb-hooks");
  const before = git("rev-parse", "--path-format=absolute", "--git-path", "hooks");
  const stopping = before === folder ? [] : otherHooks(before);
  if (stopping.length > 0) {
    console.warn(
      `Git now runs hooks from ${folder} only. These in ${before} stop: ${stopping.join(", ")}\n` +
        `To keep one, copy it into lcb-hooks. Every install replaces ${HOOKS.join(" and ")} there, so add your own of those to Git's config instead (git help hook). That needs Git 2.54 or newer: an older Git ignores them.`,
    );
  }
  mkdirSync(folder, { recursive: true });
  for (const hook of HOOKS) {
    replace(join(folder, hook), readFileSync(join("tools/git-hooks", hook), "utf8"), 0o755);
  }
  // Existing installations may have a personal commit-msg. Publish only the dispatcher once.
  const subject = join("tools/git-hooks", "commit-msg");
  if (existsSync(subject)) {
    const target = join(folder, "commit-msg");
    const next = `${target}.${process.pid}`;
    writeFileSync(next, readFileSync(subject), { mode: 0o755, flag: "wx" });
    try {
      linkSync(next, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    } finally {
      unlinkSync(next);
    }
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
