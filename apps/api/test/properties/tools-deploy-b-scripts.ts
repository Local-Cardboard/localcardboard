import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitFixtureEnv } from "../git-fixture";

/** The repository's root, whose scripts and guides these tests run as they are. */
export const REPO = join(import.meta.dirname, "../../../..");

export const repoFile = (path: string) => readFileSync(join(REPO, path), "utf8");

/** For Git repositories a test makes. A commit starts no work that outlives it (#1166). */
export const gitEnv = (): NodeJS.ProcessEnv => ({
  ...gitFixtureEnv(),
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "maintenance.auto",
  GIT_CONFIG_VALUE_0: "false",
});

/** Runs Bash and gives its exit status and everything it printed. */
export function bash(
  script: string,
  {
    env,
    cwd,
    name = "bash",
    input = "",
  }: { env: object; cwd: string; name?: string; input?: string },
) {
  return new Promise<{ status: number | null; out: string }>((resolve, reject) => {
    // A process group of its own, as a systemd unit has, so a kill reaches the whole run.
    const child = spawn("bash", ["-c", script, name], {
      env: { ...env } as NodeJS.ProcessEnv,
      cwd,
      detached: true,
    });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk));
    child.stderr.on("data", (chunk: Buffer) => (out += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, out }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/** A script's own text from one line up to another, so a test runs that step and not a copy. */
export function cut(script: string, from: string, to: string): string {
  const start = script.indexOf(from);
  const end = script.indexOf(to, start + from.length);
  if (start < 0 || end < 0) throw new Error(`Nothing runs from ${from} to ${to}`);
  return script.slice(start, end);
}

/**
 * Runs one step for many cases from a single Bash, as starting one for each takes longer than the
 * step. A case gets a folder of its own and the commands `prepare` returns first.
 */
export async function eachCase<T>(
  dir: string,
  cases: T[],
  step: string,
  prepare: (folder: string, one: T) => string,
) {
  const root = mkdtempSync(join(dir, "cases-"));
  for (const [i, one] of cases.entries()) {
    const folder = join(root, String(i));
    mkdirSync(folder);
    writeFileSync(`${folder}.sh`, `set -Eeuo pipefail\n${prepare(folder, one)}\n${step}`);
  }
  const { out } = await bash(
    `for ((i = 0; i < ${cases.length}; i++)); do
       cd "${root}/$i"
       (. "../$i.sh") >../$i.out 2>../$i.err; echo $? >../$i.status
     done`,
    { env: { PATH: process.env.PATH, HOME: root }, cwd: root },
  );
  if (out) throw new Error(out);
  const read = (name: string) => readFileSync(join(root, name), "utf8");
  return cases.map((one, i) => ({
    one,
    folder: join(root, String(i)),
    status: Number(read(`${i}.status`)),
    out: read(`${i}.out`),
    err: read(`${i}.err`),
  }));
}
