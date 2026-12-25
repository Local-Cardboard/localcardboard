import { execFile, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const WAIT_PID = join(import.meta.dirname, "../../../tools/wait-pid.py");
const canWait =
  process.platform === "linux" &&
  spawnSync("python3", ["-c", "import os, select; assert hasattr(os, 'pidfd_open')"]).status === 0;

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

describe.runIf(canWait)("tools/wait-pid.py", () => {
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
    const job = spawn("sleep", ["10"], { stdio: "ignore" });
    try {
      const waiting = runWaitPid(["--log", log, "--tail", "2", String(job.pid)]);
      await delay(120);
      const killedAt = performance.now();
      job.kill("SIGTERM");
      const result = await waiting;
      const wakeupMs = performance.now() - killedAt;
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain(`wait-pid: pid ${job.pid} exited`);
      expect(result.stdout).toContain("line 2\nline 3");
      expect(result.stdout).not.toContain("line 1");
      // Proves wakeup doesn't sleep for GNU tail's 1 s default interval.
      expect(wakeupMs).toBeLessThan(800);
    } finally {
      job.kill("SIGKILL");
    }
  });

  it("waits for all PIDs by default and for the first PID with --any", async () => {
    const first = spawn("sleep", ["10"], { stdio: "ignore" });
    const second = spawn("sleep", ["10"], { stdio: "ignore" });
    try {
      let settled = false;
      const all = runWaitPid([String(first.pid), String(second.pid)]).then((result) => {
        settled = true;
        return result;
      });
      await delay(100);
      first.kill("SIGTERM");
      await delay(80);
      expect(settled).toBe(false);
      second.kill("SIGTERM");
      const result = await all;
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain(`pid ${first.pid} exited`);
      expect(result.stdout).toContain(`pid ${second.pid} exited`);
    } finally {
      first.kill("SIGKILL");
      second.kill("SIGKILL");
    }

    const quick = spawn("sleep", ["10"], { stdio: "ignore" });
    const long = spawn("sleep", ["10"], { stdio: "ignore" });
    try {
      const any = runWaitPid(["--any", String(quick.pid), String(long.pid)]);
      await delay(100);
      const killedAt = performance.now();
      quick.kill("SIGTERM");
      const result = await any;
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain(`pid ${quick.pid} exited`);
      expect(result.stdout).not.toContain(`pid ${long.pid} exited`);
      expect(performance.now() - killedAt).toBeLessThan(800);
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
    for (const args of [
      [],
      ["0"],
      ["abc"],
      ["--timeout", "0", "1"],
      ["--timeout", "inf", "1"],
      ["--nope", "1"],
    ]) {
      const result = await runWaitPid(args);
      expect(result.status, args.join(" ")).toBe(2);
      expect(result.stderr, args.join(" ")).toMatch(/^wait-pid: /);
    }
  });
});
