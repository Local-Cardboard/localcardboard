// How long CI's Test step took on recent runs, newest first, then the median: the
// baseline for a spec's limit on test time, taken before its first ticket, and the
// figure to compare its PR's first CI run against. CI skips a draft PR, so a branch
// has no CI time until its PR is marked ready; a test time from the server is not
// CI's (M17: +27 s on the server was +50 s on CI).
//   npm run ci:times          the last 20 runs that ran the tests
//   npm run ci:times -- 40    the last 40
// Only successful runs that ran the tests count. Docs-only runs skipped them until
// Nov 21, 2026 (decision 21), and GitHub's history still holds those.
import { execFileSync } from "node:child_process";

type Run = { id: number; head_branch: string; head_sha: string; created_at: string };
type Step = {
  name: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
};

// GitHub's largest page of runs.
const PAGE = 100;

function gh(path: string): unknown {
  const out = execFileSync("gh", ["api", `repos/{owner}/{repo}/actions/${path}`], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    // A page of 100 runs is a few megabytes, past Node's default of one.
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out);
}

// Seconds the Test step ran, or null when the run skipped it.
function testSeconds(run: Run): number | null {
  const { jobs } = gh(`runs/${run.id}/jobs`) as { jobs: { steps: Step[] }[] };
  const step = jobs.flatMap((job) => job.steps).find((found) => found.name === "Test");
  if (step?.conclusion !== "success" || !step.started_at || !step.completed_at) return null;
  return Math.round((Date.parse(step.completed_at) - Date.parse(step.started_at)) / 1000);
}

function times(args: string[]): number {
  const wanted = args.length === 0 ? 20 : Number(args[0]);
  if (args.length > 1 || !Number.isInteger(wanted) || wanted < 1 || wanted > 100) {
    console.log("Usage: npm run ci:times [-- <how many runs, 1 to 100>]");
    return 2;
  }
  try {
    const seconds: number[] = [];
    // Runs that skipped the tests thin a page out, so read on until enough runs are found or none are left.
    for (let page = 1; seconds.length < wanted; page++) {
      const { workflow_runs: runs } = gh(
        `workflows/ci.yml/runs?status=success&per_page=${PAGE}&page=${page}`,
      ) as { workflow_runs: Run[] };
      for (const run of runs) {
        if (seconds.length === wanted) break;
        const took = testSeconds(run);
        if (took === null) continue;
        seconds.push(took);
        const day = run.created_at.slice(0, 16).replace("T", " ");
        console.log(`${day} UTC  ${run.head_sha.slice(0, 7)}  ${took} s  ${run.head_branch}`);
      }
      if (runs.length < PAGE) break;
    }
    if (seconds.length === 0) {
      console.log("No recent successful CI run ran the tests.");
      return 1;
    }
    const sorted = [...seconds].sort((a, b) => a - b);
    const middle = sorted.length / 2;
    const median =
      sorted.length % 2 === 1
        ? sorted[Math.floor(middle)]!
        : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
    console.log(
      `Median of ${seconds.length}: ${median} s (${sorted[0]} to ${sorted[sorted.length - 1]} s)`,
    );
    return 0;
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? "").trim();
    console.log(`Couldn't read CI's runs: ${(stderr || (error as Error).message).split("\n")[0]}`);
    return 1;
  }
}
process.exitCode = times(process.argv.slice(2));
