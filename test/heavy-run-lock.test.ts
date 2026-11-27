import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { acquireMachineLock, isFlockAvailable } from "../src/tools/machine-lock";

const hasFlock = isFlockAvailable();

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "heavy-run-lock-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A process of the test's own, on a lock file of the test's own, never the one real runs
// share. Each is killed by its pid when the test ends.
function start(args: string[], lockFile: string, detached = false) {
  const child = spawn(process.execPath, args, {
    env: { ...process.env, HEAVY_RUN_LOCK_FILE: lockFile, TMPDIR: scratchDir() },
    stdio: ["pipe", "pipe", "pipe"],
    detached,
  });
  const out = { stdout: "", stderr: "" };
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out.stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (out.stderr += chunk));
  const exited = new Promise<number | NodeJS.Signals | null>((resolve) =>
    child.once("exit", (code, signal) => resolve(signal ?? code)),
  );
  cleanups.push(() => {
    child.kill("SIGKILL");
    return exited;
  });
  return { child, out, exited };
}

const lockModule = pathToFileURL(resolve("src/tools/machine-lock.ts")).href;

// A heavy run that takes the lock, prints "started", and runs on while `stay` holds.
function heavyRun(name: string, lockFile: string, stay = true) {
  const script = `
    const { holdHeavyRunLock } = await import(${JSON.stringify(lockModule)});
    await holdHeavyRunLock(${JSON.stringify(name)});
    console.log("started");
    ${stay ? "setInterval(() => {}, 1000);" : ""}`;
  return start(["--input-type=module", "-e", script], lockFile);
}

// Each test starts Node a few times, which a busy machine can make slow.
const slow = { timeout: 30_000 };
const poll = { timeout: 10_000 };

describe.skipIf(!hasFlock)("holdHeavyRunLock", slow, () => {
  it("makes a second heavy run wait, naming the first, until the first is killed", async () => {
    const lockFile = join(scratchDir(), "heavy-run.lock");
    const first = heavyRun("first run", lockFile);
    await expect.poll(() => first.out.stdout, poll).toBe("started\n");

    const second = heavyRun("second run", lockFile);
    await expect
      .poll(() => second.out.stderr, poll)
      .toMatch(
        /^second run waits for another heavy run on this machine to finish: first run in \/.+, since \d{1,2}:\d\d [AP]M \(.+heavy-run\.lock\)\n$/,
      );
    expect(second.out.stdout).toBe("");

    first.child.kill("SIGKILL");
    expect(await first.exited).toBe("SIGKILL");
    await expect.poll(() => second.out.stdout, poll).toBe("started\n");
    // stderr is a pipe of its own, so its last line can come after stdout's.
    await expect
      .poll(() => second.out.stderr, poll)
      .toMatch(/\nsecond run starts, after \d+ s waiting\n$/);
    expect(readFileSync(lockFile, "utf8")).toMatch(/^second run in \//);
  });

  it("keeps the lock while its holder cleans up after a SIGINT to its whole process group", async () => {
    const lockFile = join(scratchDir(), "heavy-run.lock");
    // As bench:suggest stops its server on a Ctrl+C: this one exits once its stdin closes.
    const script = `
      const { holdHeavyRunLock } = await import(${JSON.stringify(lockModule)});
      await holdHeavyRunLock("first run");
      process.once("SIGINT", () => {
        console.log("cleaning up");
        process.stdin.once("end", () => process.exit(130)).resume();
      });
      console.log("started");
      setInterval(() => {}, 1000);`;
    const first = start(["--input-type=module", "-e", script], lockFile, true);
    await expect.poll(() => first.out.stdout, poll).toBe("started\n");
    const second = heavyRun("second run", lockFile);
    await expect.poll(() => second.out.stderr, poll).toMatch(/^second run waits/);

    process.kill(-first.child.pid!, "SIGINT");
    await expect.poll(() => first.out.stdout, poll).toBe("started\ncleaning up\n");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(second.out.stdout).toBe("");

    first.child.stdin.end();
    expect(await first.exited).toBe(130);
    await expect.poll(() => second.out.stdout, poll).toBe("started\n");
  });

  it("holds the lock until its process ends, without keeping the process running", async () => {
    const lockFile = join(scratchDir(), "heavy-run.lock");
    const run = heavyRun("short run", lockFile, false);
    expect(await run.exited).toBe(0);
    expect(run.out).toEqual({ stdout: "started\n", stderr: "" });

    let waited = false;
    const lock = await acquireMachineLock({ lockPath: lockFile, onWait: () => (waited = true) });
    await lock.release();
    expect(waited).toBe(false);
  });
});

describe.skipIf(!hasFlock)("prove:search-text and the heavy-run lock", slow, () => {
  const prover = "src/tools/prove-search-text.mjs";

  async function holdLock() {
    const lockFile = join(scratchDir(), "heavy-run.lock");
    const lock = await acquireMachineLock({ lockPath: lockFile, onWait: () => {} });
    cleanups.push(() => lock.release());
    return { lockFile, lock };
  }

  it("makes a deep proof wait while another heavy run holds the lock, and start once it is free", async () => {
    const { lockFile, lock } = await holdLock();
    const proof = start([prover, "--deep", "--workers", "1"], lockFile);
    await expect
      .poll(() => proof.out.stderr, poll)
      .toMatch(/^prove:search-text --deep waits for another heavy run on this machine to finish/);
    expect(readFileSync(lockFile, "utf8")).toBe("");

    await lock.release();
    await expect
      .poll(() => readFileSync(lockFile, "utf8"), poll)
      .toMatch(/^prove:search-text --deep in \//);
    // The holder writes the lock file before it says on stderr that it starts.
    await expect
      .poll(() => proof.out.stderr, poll)
      .toMatch(/\nprove:search-text --deep starts, after/);
    proof.child.kill("SIGINT");
    expect(await proof.exited).toBe("SIGINT");
  });

  it("reports an invalid deep flag while another run holds the lock", async () => {
    const { lockFile } = await holdLock();
    const run = start([prover, "--deep", "--wokers", "1"], lockFile);
    expect(await run.exited).toBe(1);
    expect(run.out).toEqual({
      stdout: "",
      stderr: "prove:search-text: Unknown option '--wokers'\n",
    });
  });

  it.each([
    ["--check-record --deep", ["--check-record", "--deep", "--record-file", "missing.json"], 1],
    ["--inputs-hash --deep", ["--inputs-hash", "--deep"], 0],
    ["--deep --text", ["--deep", "--text", "a"], 0],
  ])("runs %s without waiting for the lock", async (_, args, code) => {
    const { lockFile } = await holdLock();
    const run = start([prover, ...args], lockFile);
    expect(await run.exited).toBe(code);
    expect(run.out.stderr).not.toContain("waits for another heavy run");
  });
});
