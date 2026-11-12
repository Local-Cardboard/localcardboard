// Says whether a PR can merge: prints "ready", or everything it still waits for,
// all checked against the PR's last commit (spec #311, "The check-and-merge
// script"). It only reads; it never merges, comments, labels or pushes.
//
//   npm run pr:ready 329
//
// It exits 0 when ready, 1 when the PR waits for something, 2 on a wrong argument.
// GitHub is read through gh, so run it inside this repo's clone.
//
// Adding a condition: write src/tools/pr-check/conditions/<name>.ts exporting a
// Condition (src/tools/pr-check/types.ts) whose waits() returns one line per thing
// still missing, add its test file in test/pr-check/, and add it to the list in
// src/tools/pr-check/conditions.ts. A fact it needs from GitHub or git is a new
// read on PrReader (types.ts), answered in github.ts and in the tests' stand-in.

import { checkPr } from "./pr-check/check";
import { githubReader } from "./pr-check/github";
import type { Condition, PrReader } from "./pr-check/types";

const USAGE = "Usage: npm run pr:ready <PR number>";

export type PrReadyDeps = {
  github: PrReader;
  now: Date;
  print: (line: string) => void;
  conditions?: Condition[];
};

/** pr:ready itself: reads the PR, prints the verdict, returns the exit code. */
export async function runPrReady(args: string[], deps: PrReadyDeps): Promise<number> {
  const [arg, ...rest] = args;
  const pr = /^#?(\d+)$/.exec(arg ?? "")?.[1];
  if (!pr || rest.length > 0) {
    deps.print(USAGE);
    return 2;
  }
  const verdict = await checkPr(Number(pr), deps.github, deps.now, deps.conditions);
  const at = `#${verdict.pr} at ${verdict.commit.slice(0, 7)}`;
  if (verdict.waits.length === 0) {
    deps.print(`${at}: ready`);
    return 0;
  }
  deps.print(`${at} waits for:`);
  for (const wait of verdict.waits) deps.print(`- ${wait}`);
  return 1;
}

if (process.argv[1]?.endsWith("pr-ready.ts")) {
  process.exitCode = await runPrReady(process.argv.slice(2), {
    github: githubReader(),
    now: new Date(),
    print: (line) => console.log(line),
  });
}
