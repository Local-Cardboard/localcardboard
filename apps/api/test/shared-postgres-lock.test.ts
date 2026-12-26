import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acquireLocalPostgresLock,
  acquireSharedPostgresLock,
  parallelTestRuns,
} from "./local-postgres-lock";

it("allows one run at a time unless LCB_TEST_RUNS says otherwise", () => {
  expect(parallelTestRuns({})).toBe(1);
  expect(parallelTestRuns({ LCB_TEST_RUNS: "" })).toBe(1);
  expect(parallelTestRuns({ LCB_TEST_RUNS: "6" })).toBe(6);
  for (const bad of ["0", "-1", "1.5", "many"]) {
    expect(() => parallelTestRuns({ LCB_TEST_RUNS: bad })).toThrow("LCB_TEST_RUNS");
  }
});

describe.runIf(spawnSync("flock", ["--version"]).status === 0)("runs sharing Postgres", () => {
  let folder: string;
  let lockPath: string;
  const releases: (() => Promise<void>)[] = [];

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "lcb-shared-lock-"));
    lockPath = join(folder, "lock");
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const release of releases.splice(0)) await release();
    rmSync(folder, { force: true, recursive: true });
  });

  const start = (base: string, whenAlone = async () => {}) => {
    const run = { going: false, release: async () => {} };
    const taken = acquireSharedPostgresLock({
      runs: 2,
      base,
      whenAlone,
      lockPath,
      retryMs: 50,
    }).then((lock) => {
      run.going = true;
      run.release = lock.release;
      releases.push(lock.release);
    });
    return { run, taken };
  };

  it("lets two go together, and a third once one ends", async () => {
    const [one, two] = [start("one"), start("two")];
    await Promise.all([one.taken, two.taken]);
    const three = start("three");
    await setTimeout(300);
    expect(three.run.going).toBe(false);
    await one.run.release();
    await three.taken;
  });

  it("keeps two runs on one base database apart", async () => {
    const first = start("same");
    await first.taken;
    const second = start("same");
    await setTimeout(300);
    expect(second.run.going).toBe(false);
    await first.run.release();
    await second.taken;
  });

  it("cleans up only when no other run is going, and never overlaps a run that must be alone", async () => {
    const cleanup = vi.fn<() => Promise<void>>(async () => {});
    const first = start("one", cleanup);
    await first.taken;
    expect(cleanup).toHaveBeenCalledTimes(1);
    const second = start("two", cleanup);
    await second.taken;
    expect(cleanup).toHaveBeenCalledTimes(1);

    let alone = false;
    const older = acquireLocalPostgresLock({ lockPath }).then((lock) => {
      alone = true;
      releases.push(lock.release);
    });
    await first.run.release();
    await setTimeout(300);
    expect(alone).toBe(false);
    await second.run.release();
    await older;
  });
});
