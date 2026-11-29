import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { onTestFinished } from "vitest";
import type { FakeMtgjsonState } from "./mtgjson-fixtures";
import type { FakeScryfallState } from "./scryfall-fixtures";
import type { FakeTagFiles } from "./tag-fixtures";

export interface Ran {
  status: number;
  stdout: string;
  stderr: string;
}

// What test/fake-downloads.ts changes in each fake's answers.
export interface FakeDownloads {
  scryfall?: Partial<FakeScryfallState>;
  tags?: Partial<FakeTagFiles>;
  mtgjson?: Partial<FakeMtgjsonState>;
}

// Runs `tsx <script> <args>` from this checkout, as its npm script does, against the
// worker's database (DATABASE_URL), and gives back its exit code and output. With
// `downloads`, test/fake-downloads.ts answers its Scryfall and MTGJSON requests from the
// test fixtures, changed as `downloads` says, through a file: a card file is too long
// for an environment variable. `env` adds to or changes its environment variables.
export async function runCommand(
  script: string,
  args: string[] = [],
  { downloads, env = {} }: { downloads?: FakeDownloads; env?: Record<string, string> } = {},
): Promise<Ran> {
  if (!downloads) return tsx([resolve(script), ...args], { ...process.env, ...env });
  const folder = await mkdtemp(join(tmpdir(), "lcb-downloads-"));
  try {
    const file = join(folder, "downloads.json");
    await writeFile(file, JSON.stringify(downloads));
    const preload = ["--import", resolve("test/fake-downloads.ts")];
    return await tsx([...preload, resolve(script), ...args], {
      ...process.env,
      ...env,
      FAKE_DOWNLOADS: file,
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

// How test/damaged-download.ts spoils a downloaded file: deleted, or cut to half its
// bytes, a gzip with no end. And when: once saved, before it is read, or once read,
// before it is read again.
export type Damage = "missing" | "truncated";
export type DamageWhen = "saved" | "read once";
export type DamagedImport = "scryfall" | "function tags" | "prices";

// One run of `importName` in its own process (test/damaged-download.ts), its downloads
// answered by the fakes as `downloads` says and, with `damage`, each .gz file spoiled
// as `when` says. Gives back the run's outcome and the download folders it left in its
// temporary folder, which it shares only with tsx's cache.
export async function runDamagedImport(
  importName: DamagedImport,
  damage: Damage | undefined,
  downloads: FakeDownloads,
  when: DamageWhen = "saved",
): Promise<{ outcome: { status: string; error?: string }; leftovers: string[] }> {
  const temporary = await mkdtemp(join(tmpdir(), "lcb-damaged-"));
  try {
    const env = {
      IMPORT: importName,
      DAMAGE: damage ?? "",
      DAMAGE_WHEN: when,
      TMPDIR: temporary,
    };
    const ran = await runCommand("test/damaged-download.ts", [], { downloads, env });
    if (ran.status !== 0) throw new Error(`exited ${ran.status}: ${ran.stderr}`);
    const left = await readdir(temporary);
    return {
      outcome: JSON.parse(ran.stdout),
      leftovers: left.filter((name) => name.startsWith("localcardboard-")),
    };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

// A command killed by a signal, or that never started, has no exit code to give.
function tsx(args: string[], env: NodeJS.ProcessEnv): Promise<Ran> {
  return new Promise((done, fail) => {
    const child = execFile(
      resolve("node_modules/.bin/tsx"),
      args,
      { env },
      (failure, stdout, stderr) => {
        const status = failure ? failure.code : 0;
        if (typeof status === "number") done({ status, stdout, stderr });
        else fail(failure);
      },
    );
    // A command still running when its test ends, as on a timeout, would go on writing
    // to the worker's database under the next test: stop it, and wait until it has.
    onTestFinished(async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, "exit");
      child.kill();
      await exited;
    });
  });
}

// An import's output with its peak memory, which changes from run to run, as N.
export function steadyOutput(output: string): string {
  return output.replace(/(peak memory +)\d+ MB/g, "$1N MB");
}
