// npm run pr:merge <PR number>, only after Ronny says "merge" (spec #404).
// Reads CI on the PR's last commit; pins the squash merge to that same commit.
// Uses gh directly, as before. A raw shell merge remains denied in Claude's settings.
// GitHub supplies the squash message. No local branches or worktrees are removed.
// A package.json change pulls main and reinstalls its shared git hook afterwards;
// a failed refresh is reported separately from the successful merge.
import { execFileSync } from "node:child_process";
import { dirname } from "node:path";

function command(program: string, args: string[], cwd = process.cwd()): string {
  return execFileSync(program, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
const gh = (args: string[]) => command("gh", args);
type Check = {
  id: number;
  name: string;
  app: { slug: string } | null;
  status: string;
  conclusion: string | null;
};

function merge(args: string[]): number {
  if (args.length !== 1 || !/^[1-9]\d*$/.test(args[0]!)) {
    console.log("Usage: npm run pr:merge <PR number>");
    return 2;
  }
  const pr = args[0]!;
  try {
    const found = JSON.parse(gh(["api", `repos/{owner}/{repo}/pulls/${pr}`])) as {
      head: { sha: string };
      state: string;
    };
    if (found.state !== "open") throw new Error(`#${pr} is not open.`);
    const commit = found.head.sha;
    const pages = JSON.parse(
      gh([
        "api",
        `repos/{owner}/{repo}/commits/${commit}/check-runs?per_page=100`,
        "--paginate",
        "--slurp",
      ]),
    ) as { check_runs: Check[] }[];
    const checks = pages
      .flatMap((page) => page.check_runs)
      .filter((run) => run.name === "CI" && run.app?.slug === "github-actions");
    // A queued rerun has no start time yet; its newer check-run ID still wins.
    const latest = checks.sort((a, b) => b.id - a.id)[0];
    if (latest?.status !== "completed" || latest.conclusion !== "success") {
      console.log(`Not merged: CI has not passed on ${commit.slice(0, 7)}.`);
      return 1;
    }
    try {
      gh(["pr", "merge", pr, "--squash", "--match-head-commit", commit]);
    } catch (error) {
      // gh can lose its connection after GitHub merged. Don't claim it didn't.
      console.log(
        `Merge call failed: ${firstLine(error)}; check #${pr} on GitHub before retrying.`,
      );
      return 1;
    }
    console.log(`Merged #${pr} at ${commit.slice(0, 7)}.`);
    reinstallHook(pr);
    return 0;
  } catch (error) {
    console.log(`Not merged: ${firstLine(error)}`);
    return 1;
  }
}
function firstLine(error: unknown): string {
  const stderr = String((error as { stderr?: unknown }).stderr ?? "").trim();
  return (stderr || (error as Error).message).split("\n")[0]!;
}
// A failed local refresh cannot undo a merge; report it separately and keep exit 0.
function reinstallHook(pr: string): void {
  try {
    const pages = JSON.parse(
      gh(["api", `repos/{owner}/{repo}/pulls/${pr}/files?per_page=100`, "--paginate", "--slurp"]),
    ) as { filename: string }[][];
    if (!pages.flat().some((file) => file.filename === "package.json")) return;
    const main = dirname(
      command("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim(),
    );
    const branch = command("git", ["-C", main, "rev-parse", "--abbrev-ref", "HEAD"]).trim();
    if (branch !== "main") throw new Error(`${main} is on ${branch}, not main`);
    command("git", ["-C", main, "pull", "--ff-only", "--quiet"]);
    const output = execFileSync("npx", ["simple-git-hooks"], {
      cwd: main,
      env: { ...process.env, INIT_CWD: main },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const failed = output.match(/\[ERROR\].*/)?.[0];
    if (failed) throw new Error(failed);
    console.log(`Reinstalled the shared git hook in ${main}.`);
  } catch (error) {
    console.log(`Couldn't refresh main and its shared git hook: ${firstLine(error)}`);
  }
}
process.exitCode = merge(process.argv.slice(2));
