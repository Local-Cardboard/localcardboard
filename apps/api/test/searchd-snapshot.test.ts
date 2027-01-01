import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSnapshot, resolveBuildJobs, runSnapshot } from "@/tools/searchd-snapshot";

describe("resolveBuildJobs", () => {
  it("omits --jobs for offline builds when neither CLI nor env is set", () => {
    expect(resolveBuildJobs({}, {}, 8)).toBeUndefined();
    expect(
      resolveBuildJobs({ socket: undefined }, { LCB_SEARCH_BUILD_JOBS: "" }, 4),
    ).toBeUndefined();
  });

  it("scales online build defaults by CPU count, leaving 1 core free up to 3 readers", () => {
    const socket = "@search";
    expect(resolveBuildJobs({ socket }, {}, 1)).toBe(1);
    expect(resolveBuildJobs({ socket }, {}, 2)).toBe(1);
    expect(resolveBuildJobs({ socket }, {}, 3)).toBe(2);
    expect(resolveBuildJobs({ socket }, {}, 4)).toBe(3);
    expect(resolveBuildJobs({ socket }, {}, 8)).toBe(3);
    expect(resolveBuildJobs({ socket }, {}, 32)).toBe(3);
    expect(resolveBuildJobs({ socket }, { LCB_SEARCH_BUILD_JOBS: "" }, 4)).toBe(3);
  });

  it("uses LCB_SEARCH_BUILD_JOBS for both offline and online builds", () => {
    expect(resolveBuildJobs({}, { LCB_SEARCH_BUILD_JOBS: "1" }, 8)).toBe(1);
    expect(resolveBuildJobs({}, { LCB_SEARCH_BUILD_JOBS: "6" }, 8)).toBe(6);
    expect(resolveBuildJobs({ socket: "@search" }, { LCB_SEARCH_BUILD_JOBS: "16" }, 2)).toBe(16);
  });

  it("lets CLI --jobs override LCB_SEARCH_BUILD_JOBS and defaults", () => {
    expect(resolveBuildJobs({ jobs: "4" }, { LCB_SEARCH_BUILD_JOBS: "2" }, 2)).toBe(4);
    expect(
      resolveBuildJobs({ socket: "@search", jobs: "1" }, { LCB_SEARCH_BUILD_JOBS: "8" }, 8),
    ).toBe(1);
    expect(resolveBuildJobs({ jobs: 12 }, { LCB_SEARCH_BUILD_JOBS: "invalid" }, 8)).toBe(12);
  });

  it("rejects invalid CLI --jobs values clearly", () => {
    for (const bad of [
      "",
      "0",
      "-1",
      "17",
      "1.5",
      "02",
      " 2",
      "2 ",
      "abc",
      "1e1",
      0,
      -2,
      1.5,
      17,
      Number.NaN,
    ]) {
      expect(() => resolveBuildJobs({ jobs: bad }, {}, 4)).toThrow(
        /--jobs must be a whole integer between 1 and 16/,
      );
    }
  });

  it("rejects invalid LCB_SEARCH_BUILD_JOBS values clearly", () => {
    for (const bad of ["0", "-1", "17", "2.5", "04", " 3", "3 ", "many", "2e0"]) {
      expect(() => resolveBuildJobs({}, { LCB_SEARCH_BUILD_JOBS: bad }, 4)).toThrow(
        /LCB_SEARCH_BUILD_JOBS must be a whole integer between 1 and 16/,
      );
    }
  });
});

describe("runSnapshot and buildSnapshot --jobs plumbing", () => {
  let dir: string;
  let probe: string;
  let seen: string;
  let out: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lcb-searchd-snapshot-test-"));
    probe = join(dir, "probe.sh");
    seen = join(dir, "seen.txt");
    out = join(dir, "snap.bin");
    writeFileSync(probe, `#!/bin/sh\nprintf '%s\\n' "$@" > "${seen}"\nexit 0\n`);
    chmodSync(probe, 0o755);
    vi.stubEnv("DATABASE_URL", "postgresql:///lcb_unused");
    vi.stubEnv("LCB_SEARCH_BUILD_JOBS", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  const jobsFlag = (): string[] => {
    const args = readFileSync(seen, "utf8").trim().split("\n");
    const idx = args.indexOf("--jobs");
    return idx === -1 ? [] : args.slice(idx, idx + 2);
  };

  it("omits --jobs offline and passes CPU-scaled --jobs online by default", () => {
    expect(runSnapshot(["--binary", probe, "--out", out])).toBe(0);
    expect(jobsFlag()).toEqual([]);

    expect(runSnapshot(["--binary", probe, "--out", out, "--socket", "@search"])).toBe(0);
    const expectedOnline = String(Math.max(1, Math.min(3, availableParallelism() - 1)));
    expect(jobsFlag()).toEqual(["--jobs", expectedOnline]);
  });

  it("passes CLI --jobs and LCB_SEARCH_BUILD_JOBS to build, and omits --jobs for --stock-only", () => {
    vi.stubEnv("LCB_SEARCH_BUILD_JOBS", "5");
    expect(runSnapshot(["--binary", probe, "--out", out])).toBe(0);
    expect(jobsFlag()).toEqual(["--jobs", "5"]);

    expect(
      runSnapshot(["--binary", probe, "--out", out, "--socket", "@search", "--jobs", "2"]),
    ).toBe(0);
    expect(jobsFlag()).toEqual(["--jobs", "2"]);

    const stockRun = buildSnapshot({
      out,
      socket: "@search",
      binary: probe,
      "stock-only": true,
    });
    expect(stockRun.status).toBe(0);
    expect(jobsFlag()).toEqual([]);
  });

  it("throws on invalid --jobs or LCB_SEARCH_BUILD_JOBS before spawning lcb-search", () => {
    expect(() => runSnapshot(["--binary", probe, "--out", out, "--jobs", "0"])).toThrow(
      /--jobs must be a whole integer between 1 and 16/,
    );
    vi.stubEnv("LCB_SEARCH_BUILD_JOBS", "99");
    expect(() => runSnapshot(["--binary", probe, "--out", out])).toThrow(
      /LCB_SEARCH_BUILD_JOBS must be a whole integer between 1 and 16/,
    );
  });

  it("ignores invalid LCB_SEARCH_BUILD_JOBS for --stock-only refreshes", () => {
    vi.stubEnv("LCB_SEARCH_BUILD_JOBS", "invalid");
    expect(
      runSnapshot(["--binary", probe, "--out", out, "--socket", "@search", "--stock-only"]),
    ).toBe(0);
    expect(jobsFlag()).toEqual([]);

    const stockRun = buildSnapshot({
      out,
      socket: "@search",
      binary: probe,
      "stock-only": true,
    });
    expect(stockRun.status).toBe(0);
    expect(jobsFlag()).toEqual([]);
  });
});
