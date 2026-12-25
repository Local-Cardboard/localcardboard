import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { acquireBuildLock, installBinaryAtomically, resolveCargoPlan } from "@/tools/cargo-searchd";

describe("resolveCargoPlan", () => {
  it("shares CARGO_TARGET_DIR under git common dir and caps CARGO_BUILD_JOBS locally", () => {
    const plan = resolveCargoPlan({}, "/repo/.git", 16);
    expect(plan.sharedTargetDir).toBe("/repo/.git/lcb-cargo-target");
    expect(plan.env.CARGO_TARGET_DIR).toBe("/repo/.git/lcb-cargo-target");
    expect(plan.env.CARGO_BUILD_JOBS).toBe("8");
    expect(plan.copyReleaseBinary).toBe(true);
  });

  it("respects lower CPU counts", () => {
    const plan = resolveCargoPlan({}, "/repo/.git", 4);
    expect(plan.env.CARGO_BUILD_JOBS).toBe("4");
  });

  it("leaves CI and explicit overrides untouched", () => {
    const ciPlan = resolveCargoPlan({ CI: "true" }, "/repo/.git", 16);
    expect(ciPlan.sharedTargetDir).toBeUndefined();
    expect(ciPlan.env.CARGO_TARGET_DIR).toBeUndefined();
    expect(ciPlan.env.CARGO_BUILD_JOBS).toBeUndefined();
    expect(ciPlan.copyReleaseBinary).toBe(false);

    const customPlan = resolveCargoPlan(
      { CARGO_TARGET_DIR: "/custom/target", CARGO_BUILD_JOBS: "2" },
      "/repo/.git",
      16,
    );
    expect(customPlan.sharedTargetDir).toBeUndefined();
    expect(customPlan.env.CARGO_TARGET_DIR).toBe("/custom/target");
    expect(customPlan.env.CARGO_BUILD_JOBS).toBe("2");
    expect(customPlan.copyReleaseBinary).toBe(false);
  });

  it("honors CLI --target-dir, --profile, and --target overrides", () => {
    for (const args of [["--target-dir", "searchd/target"], ["--target-dir=searchd/target"]]) {
      const plan = resolveCargoPlan({}, "/repo/.git", 16, args);
      expect(plan.sharedTargetDir).toBeUndefined();
      expect(plan.env.CARGO_TARGET_DIR).toBeUndefined();
      expect(plan.copyReleaseBinary).toBe(false);
    }

    for (const args of [
      ["--profile", "dev"],
      ["--profile=dev"],
      ["--target", "x86_64-unknown-linux-gnu"],
      ["--target=x86_64-unknown-linux-gnu"],
    ]) {
      const plan = resolveCargoPlan({}, "/repo/.git", 16, args);
      expect(plan.sharedTargetDir).toBe("/repo/.git/lcb-cargo-target");
      expect(plan.copyReleaseBinary).toBe(false);
    }

    // Arguments after `--` belong to the test binary, not Cargo.
    const afterSeparator = resolveCargoPlan({}, "/repo/.git", 16, ["--", "--target-dir", "x"]);
    expect(afterSeparator.sharedTargetDir).toBe("/repo/.git/lcb-cargo-target");
    expect(afterSeparator.copyReleaseBinary).toBe(true);
  });

  it("falls back cleanly outside a git repository", () => {
    const plan = resolveCargoPlan({}, undefined, 16);
    expect(plan.sharedTargetDir).toBeUndefined();
    expect(plan.env.CARGO_TARGET_DIR).toBeUndefined();
    expect(plan.env.CARGO_BUILD_JOBS).toBe("8");
    expect(plan.copyReleaseBinary).toBe(false);
  });
});

describe("installBinaryAtomically", () => {
  it("copies the built binary into the destination directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "lcb-cargo-searchd-"));
    try {
      const dest = join(dir, "worktree/target/release/lcb-search");
      const src1 = join(dir, "src-bin");
      writeFileSync(src1, "binary-v1");
      installBinaryAtomically(src1, dest);
      expect(readFileSync(dest, "utf8")).toBe("binary-v1");

      const src2 = join(dir, "src-bin2");
      writeFileSync(src2, "binary-v2");
      installBinaryAtomically(src2, dest);
      expect(readFileSync(dest, "utf8")).toBe("binary-v2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const hasFlock = spawnSync("flock", ["--version"]).status === 0;

describe("acquireBuildLock", () => {
  it("returns held: false when flock is unavailable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lcb-cargo-nolock-"));
    try {
      const lock = await acquireBuildLock(join(dir, "build.lock"), "definitely-not-flock-bin");
      expect(lock.held).toBe(false);
      await lock.release();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(hasFlock)("serializes concurrent builds until the lock is released", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lcb-cargo-lock-"));
    try {
      const lockPath = join(dir, "build.lock");
      const events: string[] = [];
      const first = await acquireBuildLock(lockPath);
      expect(first.held).toBe(true);
      events.push("first-acquired");

      const secondPromise = acquireBuildLock(lockPath).then(async (second) => {
        events.push("second-acquired");
        await second.release();
        events.push("second-released");
      });

      await delay(50);
      expect(events).toEqual(["first-acquired"]);
      events.push("first-releasing");
      await first.release();
      await secondPromise;
      expect(events).toEqual([
        "first-acquired",
        "first-releasing",
        "second-acquired",
        "second-released",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
