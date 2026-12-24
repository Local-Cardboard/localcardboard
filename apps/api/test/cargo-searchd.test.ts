import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { installBinaryAtomically, resolveCargoPlan } from "@/tools/cargo-searchd";

describe("resolveCargoPlan", () => {
  it("shares CARGO_TARGET_DIR under git common dir and caps CARGO_BUILD_JOBS locally", () => {
    const plan = resolveCargoPlan({}, "/repo/.git", 16);
    expect(plan.sharedTargetDir).toBe("/repo/.git/lcb-cargo-target");
    expect(plan.env.CARGO_TARGET_DIR).toBe("/repo/.git/lcb-cargo-target");
    expect(plan.env.CARGO_BUILD_JOBS).toBe("8");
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

    const customPlan = resolveCargoPlan(
      { CARGO_TARGET_DIR: "/custom/target", CARGO_BUILD_JOBS: "2" },
      "/repo/.git",
      16,
    );
    expect(customPlan.sharedTargetDir).toBeUndefined();
    expect(customPlan.env.CARGO_TARGET_DIR).toBe("/custom/target");
    expect(customPlan.env.CARGO_BUILD_JOBS).toBe("2");
  });

  it("falls back cleanly outside a git repository", () => {
    const plan = resolveCargoPlan({}, undefined, 16);
    expect(plan.sharedTargetDir).toBeUndefined();
    expect(plan.env.CARGO_TARGET_DIR).toBeUndefined();
    expect(plan.env.CARGO_BUILD_JOBS).toBe("8");
  });
});

describe("installBinaryAtomically", () => {
  it("copies the built binary into the destination directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "lcb-cargo-searchd-"));
    try {
      const source = join(dir, "shared/release/lcb-search");
      const dest = join(dir, "worktree/target/release/lcb-search");
      installBinaryAtomically(
        (() => {
          const p = join(dir, "src-bin");
          writeFileSync(p, "binary-v1");
          return p;
        })(),
        dest,
      );
      expect(readFileSync(dest, "utf8")).toBe("binary-v1");

      writeFileSync(source.replace("/shared/release/lcb-search", "/src-bin2"), "binary-v2");
      installBinaryAtomically(join(dir, "src-bin2"), dest);
      expect(readFileSync(dest, "utf8")).toBe("binary-v2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
