import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const HEAVY = join(import.meta.dirname, "../../../tools/heavy.sh");
const canQueue = spawnSync("setsid", ["--version"]).status === 0;

describe.runIf(canQueue)("the heavy queue", () => {
  let folder: string;
  let log: string;
  let env: NodeJS.ProcessEnv;

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "lcb-heavy-"));
    log = join(folder, "log");
    env = {
      ...process.env,
      LCB_HEAVY_LOCKS: join(folder, "slot"),
      LCB_HEAVY_SLOT: "",
      LCB_HEAVY_SLOTS: "",
      LOG: log,
    };
  });
  afterAll(() => rmSync(folder, { force: true, recursive: true }));

  const heavyWith = (extra: Record<string, string>, ...command: string[]) =>
    new Promise<number>((resolve) => {
      const child = execFile(HEAVY, command, { env: { ...env, ...extra } }, () =>
        resolve(child.exitCode ?? -1),
      );
    });
  const heavy = (...command: string[]) => heavyWith({}, ...command);

  it("runs two commands at a time, hands off quickly, and passes on how each ended", async () => {
    writeFileSync(log, "");
    const started = performance.now();
    const job = (status: number) =>
      heavy("sh", "-c", `echo start >>"$LOG"; sleep 0.2; echo end >>"$LOG"; exit ${status}`);
    expect(await Promise.all([job(0), job(3), job(75)])).toEqual([0, 3, 75]);
    // Short backoff wakes a waiting job quickly without a 2 s poll stall.
    expect(performance.now() - started).toBeLessThan(1_500);
    const events = readFileSync(log, "utf8").trim().split("\n");
    expect(events.filter((event) => event === "start")).toHaveLength(3);
    let going = 0;
    for (const event of events) {
      going += event === "start" ? 1 : -1;
      expect(going).toBeLessThanOrEqual(2);
    }
  });

  it("blocks directly on flock when LCB_HEAVY_SLOTS=1 and cleans up flock when cancelled", async () => {
    writeFileSync(log, "");
    const started = performance.now();
    const job = (status: number) =>
      heavyWith(
        { LCB_HEAVY_SLOTS: "1" },
        "sh",
        "-c",
        `echo start >>"$LOG"; sleep 0.15; echo end >>"$LOG"; exit ${status}`,
      );
    expect(await Promise.all([job(0), job(5)])).toEqual([0, 5]);
    expect(performance.now() - started).toBeLessThan(1_200);
    const events = readFileSync(log, "utf8").trim().split("\n");
    expect(events).toEqual(["start", "end", "start", "end"]);

    // Terminating a queued single-slot wrapper terminates/reaps flock and closes stdio promptly.
    writeFileSync(log, "");
    const holder = execFile(HEAVY, ["sh", "-c", 'echo held >>"$LOG"; sleep 5'], {
      env: { ...env, LCB_HEAVY_SLOTS: "1" },
    });
    const holderClosed = new Promise<void>((resolve) => holder.on("close", () => resolve()));
    try {
      await vi.waitFor(() => expect(readFileSync(log, "utf8")).toBe("held\n"));
      let stderr = "";
      const waiter = execFile(HEAVY, ["sh", "-c", 'echo ran >>"$LOG"'], {
        env: { ...env, LCB_HEAVY_SLOTS: "1" },
      });
      waiter.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      const waiterClosed = new Promise<number | null>((resolve) =>
        waiter.on("close", (code) => resolve(code)),
      );
      await vi.waitFor(() => expect(stderr).toContain("Waiting for one of 1 heavy slots"));
      const killedAt = performance.now();
      waiter.kill("SIGTERM");
      expect(await waiterClosed).toBe(143);
      expect(performance.now() - killedAt).toBeLessThan(1_000);
      expect(free(1)).toBe(false);
      expect(readFileSync(log, "utf8")).toBe("held\n");
    } finally {
      holder.kill("SIGTERM");
      await holderClosed;
    }
    expect(free(1)).toBe(true);
  });

  it("runs as many at a time as LCB_HEAVY_SLOTS says, and refuses a bad count", async () => {
    // Each job ends only once all three have started, so two slots would never finish.
    const all = join(folder, "all-");
    const job = `echo >"${all}$$"; for i in $(seq 100); do [ $(ls "${all}"* | wc -l) = 3 ] && exit 0; sleep 0.03; done; exit 9`;
    const three = [1, 2, 3].map(() => heavyWith({ LCB_HEAVY_SLOTS: "3" }, "sh", "-c", job));
    expect(await Promise.all(three)).toEqual([0, 0, 0]);
    expect(await heavyWith({ LCB_HEAVY_SLOTS: "0" }, "true")).toBe(2);
    expect(await heavyWith({ LCB_HEAVY_SLOTS: "many" }, "true")).toBe(2);
  });

  const free = (slot: number) =>
    spawnSync("flock", ["-n", join(folder, `slot-${slot}.lock`), "true"]).status === 0;

  it("stops all its command started when stopped, and keeps the slot until that ends", async () => {
    writeFileSync(log, "");
    const slow =
      'trap "sleep 0.5; echo ended >>$LOG; exit" TERM; echo start >>"$LOG"; for i in $(seq 100); do sleep 0.05; done';
    const child = execFile(HEAVY, ["sh", "-c", 'sh -c "$SLOW"; true'], {
      env: { ...env, SLOW: slow },
    });
    const ended = new Promise((resolve) => child.on("exit", resolve));
    await vi.waitFor(() => expect(readFileSync(log, "utf8")).toBe("start\n"));
    child.kill();
    await setTimeout(200);
    expect(free(1)).toBe(false);
    expect(await ended).toBe(143);
    expect(readFileSync(log, "utf8")).toBe("start\nended\n");
    expect(free(1)).toBe(true);
  });

  it("doesn't wait for itself, or for a server a command left running", async () => {
    const left = heavy("sh", "-c", 'sleep 30 >/dev/null 2>&1 & echo $! >>"$LOG.pid"');
    expect(await left).toBe(0);
    expect(free(1)).toBe(true);
    const nested = await Promise.all([1, 2].map(() => heavy(HEAVY, HEAVY, "true")));
    expect(nested).toEqual([0, 0]);
    process.kill(Number(readFileSync(`${log}.pid`, "utf8")));
  });
});
