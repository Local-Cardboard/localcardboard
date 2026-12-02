import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acquireMachineLock,
  isFlockAvailable,
  progressNote,
  runningProcesses,
  takeHeavyRunLock,
  unlockedHeavyRuns,
  type RunningProcess,
} from "../src/tools/machine-lock";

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

// A run's processes as /proc lists them: each [pid, parent's pid, command line].
function processes(...rows: [number, number, string][]): RunningProcess[] {
  return rows.map(([pid, ppid, command]) => ({ pid, ppid, command }));
}

const HOLDER = "flock /home/me/.cache/localcardboard/heavy-run.lock sh -c echo ready; read -r _";
const DEEP = "node --enable-source-maps src/tools/prove-search-text.mjs --deep --write-record";
const BENCH = "node /c/node_modules/tsx/dist/cli.mjs src/tools/suggest-bench.ts";
// Above Linux's largest pid.
const NO_SUCH_PID = 2_147_483_647;

describe("heavy-run", slow, () => {
  const idle = "Heavy-run lock idle.\n";

  function status(lockFile: string, path = process.env.PATH) {
    const result = spawnSync(process.execPath, ["--import", "tsx", "src/tools/heavy-run.ts"], {
      env: { ...process.env, HEAVY_RUN_LOCK_FILE: lockFile, PATH: path },
      encoding: "utf8",
      timeout: 5_000,
    });
    if (result.error) throw result.error;
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  it("reports a missing lock as idle without creating the file", () => {
    const lockFile = join(scratchDir(), "heavy-run.lock");
    expect(status(lockFile)).toEqual({ code: 0, stdout: idle, stderr: "" });
    expect(existsSync(lockFile)).toBe(false);
  });

  it.skipIf(!hasFlock)("reports idle while another status check holds a shared lock", () => {
    const lockFile = join(scratchDir(), "heavy-run.lock");
    writeFileSync(lockFile, "stale note\n");
    const result = spawnSync(
      "flock",
      ["-s", lockFile, process.execPath, "--import", "tsx", "src/tools/heavy-run.ts"],
      {
        env: { ...process.env, HEAVY_RUN_LOCK_FILE: lockFile },
        encoding: "utf8",
        timeout: 5_000,
      },
    );
    if (result.error) throw result.error;
    expect({ code: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
      code: 0,
      stdout: idle,
      stderr: "",
    });
  });

  it.skipIf(!hasFlock)(
    "reports progress while the lock is held, then ignores the stale note",
    async () => {
      const lockFile = join(scratchDir(), "heavy-run.lock");
      const lock = await acquireMachineLock({ lockPath: lockFile, onWait: () => {} });
      cleanups.push(() => lock.release());
      const note = "Fixture proof, 2 of 5 units of work done, ends about 4:10 PM\n";
      writeFileSync(lockFile, note);

      expect(status(lockFile)).toEqual({
        code: 0,
        stdout: `Heavy-run lock held: ${note}`,
        stderr: "",
      });
      await lock.release();
      expect(status(lockFile)).toEqual({ code: 0, stdout: idle, stderr: "" });
      expect(readFileSync(lockFile, "utf8")).toBe(note);
    },
  );

  it("reports a missing flock as an error when it cannot check an existing lock file", () => {
    const lockFile = join(scratchDir(), "heavy-run.lock");
    writeFileSync(lockFile, "stale note\n");
    expect(status(lockFile, scratchDir())).toEqual({
      code: 1,
      stdout: "",
      stderr: expect.stringMatching(/^heavy-run: could not check .*spawnSync flock ENOENT\n$/),
    });
  });

  it("lists an older run separately from the idle lock", async () => {
    const lockFile = join(scratchDir(), "heavy-run.lock");
    vi.stubEnv("HEAVY_RUN_LOCK_FILE", undefined);
    vi.doMock("../src/tools/machine-lock", async (original) => ({
      ...(await original<typeof import("../src/tools/machine-lock")>()),
      heavyRunLockPath: () => lockFile,
      runningProcesses: () => processes([NO_SUCH_PID, 1, DEEP]),
    }));
    const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      await import("../src/tools/heavy-run");
      expect(output.mock.calls).toEqual([
        [idle],
        [`Legacy heavy run without the lock: pid ${NO_SUCH_PID}, ${DEEP}\n`],
      ]);
    } finally {
      output.mockRestore();
      vi.doUnmock("../src/tools/machine-lock");
      vi.unstubAllEnvs();
    }
  });
});

describe("unlockedHeavyRuns", () => {
  it("lists a deep proof and a bench:suggest of older code, each by its first process", () => {
    const running = processes(
      [10, 1, "npm run prove:search-text -- --deep --write-record"],
      [11, 10, `sh -c ${DEEP}`],
      [12, 11, DEEP],
      [20, 1, "npm run bench:suggest"],
      [21, 20, "sh -c tsx src/tools/suggest-bench.ts"],
      [22, 21, BENCH],
      [23, 22, "node --require /c/node_modules/tsx/dist/preflight.cjs src/tools/suggest-bench.ts"],
      [30, 1, "node /c/node_modules/tsx/dist/cli.mjs src/tools/prove-search-text.ts --deep"],
    );
    expect(unlockedHeavyRuns(running, 99).map(({ pid }) => pid)).toEqual([11, 21, 30]);
  });

  it("leaves out a run with a flock on a heavy-run lock below it, held or waited in", () => {
    const running = processes(
      [10, 1, `sh -c ${DEEP}`],
      [11, 10, DEEP],
      [12, 11, HOLDER],
      [20, 1, BENCH],
      [21, 20, "node src/tools/suggest-bench.ts"],
      [22, 21, HOLDER.replace("/home/me/.cache/localcardboard/", "/tmp/test-dir/")],
    );
    expect(unlockedHeavyRuns(running, 99)).toEqual([]);
  });

  it("leaves out a proof that takes no lock, other work, and the asking process and those above it", () => {
    const running = processes(
      [10, 1, "node src/tools/prove-search-text.mjs --deep --check-record"],
      [11, 1, "node src/tools/prove-search-text.mjs --inputs-hash --deep"],
      [12, 1, "node src/tools/prove-search-text.mjs --deep --text a"],
      [13, 1, "node src/tools/prove-search-text.mjs --write-record"],
      [14, 1, "node node_modules/vitest/vitest.mjs run"],
      [20, 1, `sh -c ${DEEP}`],
      [21, 20, DEEP],
    );
    expect(unlockedHeavyRuns(running, 21)).toEqual([]);
  });
});

describe("runningProcesses", () => {
  it("lists this process with its parent and its command line", () => {
    expect(runningProcesses()).toContainEqual({
      pid: process.pid,
      ppid: process.ppid,
      command: [process.argv0, ...process.execArgv, ...process.argv.slice(1)].join(" "),
    });
  });
});

describe.skipIf(!hasFlock)("takeHeavyRunLock and older code's heavy runs", slow, () => {
  it("holds the lock while it waits for a heavy run of older code to end, naming it", async () => {
    const lockFile = join(scratchDir(), "heavy-run.lock");
    vi.stubEnv("HEAVY_RUN_LOCK_FILE", lockFile);
    cleanups.push(() => vi.unstubAllEnvs());
    const said = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    cleanups.push(() => said.mockRestore());
    // No process has this pid, so the line names no folder it runs in.
    let older = processes([NO_SUCH_PID, 1, DEEP]);

    const taking = takeHeavyRunLock("new run", { olderRuns: () => older, pollMs: 10 });
    await expect
      .poll(() => readFileSync(lockFile, "utf8"), poll)
      .toMatch(/^new run in \/.+, since .+, waiting for older code's heavy run, pid 2147483647\n$/);
    let otherWaited = false;
    const other = acquireMachineLock({
      lockPath: lockFile,
      notifyAfterMs: 100,
      onWait: () => (otherWaited = true),
    });
    await expect.poll(() => otherWaited, poll).toBe(true);

    older = [];
    const lock = await taking;
    expect(readFileSync(lockFile, "utf8")).toMatch(/^new run in \/.+, since \d{1,2}:\d\d [AP]M\n$/);
    expect(said.mock.calls.map(([line]) => String(line))).toEqual([
      `new run waits for a heavy run of older code, which takes no heavy-run lock, to finish: pid ${NO_SUCH_PID}, ${DEEP}\n`,
      expect.stringMatching(/^new run starts, after \d+ s waiting\n$/),
    ]);
    await lock.release();
    await (await other).release();
  });
});

describe("progressNote", () => {
  it("says how far a run is, and when it ends at its pace so far", () => {
    const startedAt = Date.parse("2026-11-27T15:00:00");
    const now = startedAt + 10 * 60_000;
    const ends = new Date(now + 30 * 60_000).toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
    });
    expect(progressNote(400, 1600, "units of work", startedAt, now)).toBe(
      `400 of 1,600 units of work done, ends about ${ends}`,
    );
    expect(progressNote(0, 5, "runs", startedAt, now)).toBe("0 of 5 runs done");
  });
});

describe.skipIf(!hasFlock)("the holder's progress in the lock file", slow, () => {
  it("is what a run waiting for the lock prints", async () => {
    const lockFile = join(scratchDir(), "heavy-run.lock");
    const script = `
      const { holdHeavyRunLock } = await import(${JSON.stringify(lockModule)});
      const note = await holdHeavyRunLock("bench:suggest");
      note("2 of 5 runs done, ends about 4:10 PM");
      console.log("noted");
      setInterval(() => {}, 1000);`;
    const holder = start(["--input-type=module", "-e", script], lockFile);
    await expect.poll(() => holder.out.stdout, poll).toBe("noted\n");
    const line =
      /bench:suggest in \/.+, since \d{1,2}:\d\d [AP]M, 2 of 5 runs done, ends about 4:10 PM/;
    expect(readFileSync(lockFile, "utf8")).toMatch(new RegExp(`^${line.source}\\n$`));

    const waiting = heavyRun("second run", lockFile);
    await expect
      .poll(() => waiting.out.stderr, poll)
      .toMatch(
        new RegExp(
          `^second run waits for another heavy run on this machine to finish: ${line.source} \\(`,
        ),
      );
  });

  it("is left alone once the lock is let go, as the file is the next holder's", async () => {
    const lockFile = join(scratchDir(), "heavy-run.lock");
    vi.stubEnv("HEAVY_RUN_LOCK_FILE", lockFile);
    cleanups.push(() => vi.unstubAllEnvs());
    const lock = await takeHeavyRunLock("new run");
    lock.note("1 of 5 runs done");
    expect(readFileSync(lockFile, "utf8")).toMatch(/, 1 of 5 runs done\n$/);
    await lock.release();
    lock.note("2 of 5 runs done");
    expect(readFileSync(lockFile, "utf8")).toMatch(/, 1 of 5 runs done\n$/);
  });
});
