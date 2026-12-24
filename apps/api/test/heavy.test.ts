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
    env = { ...process.env, LCB_HEAVY_LOCKS: join(folder, "slot"), LCB_HEAVY_SLOT: "", LOG: log };
  });
  afterAll(() => rmSync(folder, { force: true, recursive: true }));

  const heavy = (...command: string[]) =>
    new Promise<number>((resolve) => {
      const child = execFile(HEAVY, command, { env }, () => resolve(child.exitCode ?? -1));
    });

  it("runs two commands at a time and passes on how each ended", async () => {
    writeFileSync(log, "");
    const job = (status: number) =>
      heavy("sh", "-c", `echo start >>"$LOG"; sleep 0.3; echo end >>"$LOG"; exit ${status}`);
    expect(await Promise.all([job(0), job(3), job(75)])).toEqual([0, 3, 75]);
    const events = readFileSync(log, "utf8").trim().split("\n");
    expect(events.filter((event) => event === "start")).toHaveLength(3);
    let going = 0;
    for (const event of events) {
      going += event === "start" ? 1 : -1;
      expect(going).toBeLessThanOrEqual(2);
    }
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
