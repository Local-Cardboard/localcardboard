import { execFile, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const WAIT_PID = join(import.meta.dirname, "../../../tools/wait-pid.sh");

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
  elapsedMs: number;
}

function runWaitPid(args: string[]): Promise<RunResult> {
  const started = performance.now();
  return new Promise((resolve) => {
    const child = execFile(WAIT_PID, args, { encoding: "utf8" }, (_error, stdout, stderr) => {
      resolve({
        status: child.exitCode ?? -1,
        stdout,
        stderr,
        elapsedMs: performance.now() - started,
      });
    });
  });
}

describe("tools/wait-pid.sh", () => {
  let folder: string;

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "lcb-wait-pid-"));
  });

  afterAll(() => {
    rmSync(folder, { force: true, recursive: true });
  });

  it("wakes quickly when a single background process exits and prints log tail", async () => {
    const log = join(folder, "fast.log");
    writeFileSync(log, "line 1\nline 2\nline 3\n");
    const job = spawn("sleep", ["0.12"], { stdio: "ignore" });
    try {
      const result = await runWaitPid(["--log", log, "--tail", "2", String(job.pid)]);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain(`wait-pid: pid ${job.pid} exited`);
      expect(result.stdout).toContain("line 2\nline 3");
      expect(result.stdout).not.toContain("line 1");
      // Proves wakeup doesn't sleep for GNU tail's 1 s default interval.
      expect(result.elapsedMs).toBeLessThan(900);
    } finally {
      job.kill("SIGKILL");
    }
  });

  it("waits for all PIDs by default and for the first PID with --any", async () => {
    const fast = spawn("sleep", ["0.08"], { stdio: "ignore" });
    const slower = spawn("sleep", ["0.22"], { stdio: "ignore" });
    try {
      const all = await runWaitPid([String(fast.pid), String(slower.pid)]);
      expect(all.status).toBe(0);
      expect(all.stderr).toBe("");
      expect(all.stdout).toContain(`pid ${fast.pid} exited`);
      expect(all.stdout).toContain(`pid ${slower.pid} exited`);
      expect(all.elapsedMs).toBeGreaterThanOrEqual(180);
    } finally {
      fast.kill("SIGKILL");
      slower.kill("SIGKILL");
    }

    const quick = spawn("sleep", ["0.08"], { stdio: "ignore" });
    const long = spawn("sleep", ["10"], { stdio: "ignore" });
    try {
      const any = await runWaitPid(["--any", String(quick.pid), String(long.pid)]);
      expect(any.status).toBe(0);
      expect(any.stderr).toBe("");
      expect(any.stdout).toContain(`pid ${quick.pid} exited`);
      expect(any.stdout).not.toContain(`pid ${long.pid} exited`);
      expect(any.elapsedMs).toBeLessThan(2000);
      expect(long.exitCode).toBeNull();
    } finally {
      quick.kill("SIGKILL");
      long.kill("SIGKILL");
    }
  });

  it("returns immediately for an already-exited PID", async () => {
    const done = spawnSync("true");
    const pid = done.pid;
    const result = await runWaitPid([String(pid)]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(`wait-pid: pid ${pid} already-exited`);
  });

  it("does not hang when a background child exits before its parent reaps it", async () => {
    const result = spawnSync(
      "bash",
      [
        "-euo",
        "pipefail",
        "-c",
        `sleep 0.08 &
pid=$!
"${WAIT_PID}" --timeout 2 "$pid"
wait "$pid"`,
      ],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toMatch(/wait-pid: pid \d+ (?:exited|already-exited)/);
  });

  it("exits 124 on --timeout, names still-running PIDs, and prints log tails", async () => {
    const log = join(folder, "timeout.log");
    const missing = join(folder, "no-such.log");
    writeFileSync(log, "a\nb\nc\n");
    const slow = spawn("sleep", ["10"], { stdio: "ignore" });
    try {
      const result = await runWaitPid([
        "--timeout",
        "0.18",
        "--log",
        log,
        "--log",
        missing,
        "--tail",
        "2",
        String(slow.pid),
      ]);
      expect(result.status).toBe(124);
      expect(result.stderr).toContain("timed out");
      expect(result.stderr).toContain(String(slow.pid));
      expect(result.stdout).toContain("b\nc");
      expect(result.stdout).not.toContain("a\n");
      expect(result.stdout).toContain("(missing)");
    } finally {
      slow.kill("SIGKILL");
    }
  });

  it("refuses invalid arguments with exit 2", async () => {
    for (const args of [[], ["0"], ["abc"], ["--timeout", "0", "1"], ["--nope", "1"]]) {
      const result = await runWaitPid(args);
      expect(result.status, args.join(" ")).toBe(2);
      expect(result.stderr, args.join(" ")).toMatch(/^wait-pid: /);
    }
  });
});
