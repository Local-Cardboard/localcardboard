import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import {
  acquireBuildLock,
  installBinaryAtomically,
  resolveCargoPlan,
  runCargo,
} from "@/tools/cargo-searchd";
import { gitFixtureEnv } from "./git-fixture";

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

  it("honors CLI --target-dir, --profile, --target and CARGO_BUILD_TARGET overrides", () => {
    for (const args of [
      ["--target-dir", "searchd/target"],
      ["--target-dir=searchd/target"],
      ["--profile", "dev"],
      ["--profile=dev"],
      ["--target", "x86_64-unknown-linux-gnu"],
      ["--target=x86_64-unknown-linux-gnu"],
    ]) {
      const plan = resolveCargoPlan({}, "/repo/.git", 16, args);
      expect(plan.sharedTargetDir).toBeUndefined();
      expect(plan.env.CARGO_TARGET_DIR).toBeUndefined();
      expect(plan.copyReleaseBinary).toBe(false);
    }

    const envTargetPlan = resolveCargoPlan(
      { CARGO_BUILD_TARGET: "x86_64-unknown-linux-gnu" },
      "/repo/.git",
      16,
    );
    expect(envTargetPlan.sharedTargetDir).toBeUndefined();
    expect(envTargetPlan.env.CARGO_TARGET_DIR).toBeUndefined();
    expect(envTargetPlan.copyReleaseBinary).toBe(false);

    // Arguments after `--` belong to the test binary, not Cargo.
    const afterSeparator = resolveCargoPlan({}, "/repo/.git", 16, ["--", "--target-dir", "x"]);
    expect(afterSeparator.sharedTargetDir).toBe("/repo/.git/lcb-cargo-target");
    expect(afterSeparator.copyReleaseBinary).toBe(true);
  });

  it("keeps searchd:test on the worktree target while still capping local jobs", () => {
    const plan = resolveCargoPlan({}, "/repo/.git", 16, [], "test");
    expect(plan.sharedTargetDir).toBeUndefined();
    expect(plan.env.CARGO_TARGET_DIR).toBeUndefined();
    expect(plan.env.CARGO_BUILD_JOBS).toBe("8");
    expect(plan.copyReleaseBinary).toBe(false);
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

const hasCargo = spawnSync("cargo", ["--version"]).status === 0;

describe.runIf(hasCargo)("runCargo across linked worktrees", { timeout: 60_000 }, () => {
  it("rebuilds lcb-search for a second worktree whose sources are older and different", async () => {
    const root = mkdtempSync(join(tmpdir(), "lcb-cargo-wt-"));
    const mainWt = join(root, "main");
    const otherWt = join(root, "other");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: root, env: gitFixtureEnv(), stdio: "pipe" });
    const manifest = `[package]
name = "lcb-search"
version = "0.1.0"
edition = "2021"
`;
    const sourceFor = (label: string) =>
      `fn main() { println!("${label}"); }\n#[test] fn checks_label() { assert_eq!("${label}", std::env::var("EXPECTED").unwrap()); }\n`;

    try {
      mkdirSync(join(mainWt, "searchd/src"), { recursive: true });
      writeFileSync(join(mainWt, "searchd/Cargo.toml"), manifest);
      writeFileSync(join(mainWt, "searchd/src/main.rs"), sourceFor("from-other"));
      writeFileSync(
        join(mainWt, "searchd/Cargo.lock"),
        '# This file is automatically @generated by Cargo.\n# It is not intended for manual editing.\nversion = 4\n\n[[package]]\nname = "lcb-search"\nversion = "0.1.0"\n',
      );
      git("init", "-q", "-b", "main", "--template=", mainWt);
      git("-C", mainWt, "add", "-A");
      git("-C", mainWt, "commit", "-qm", "base");
      git("-C", mainWt, "worktree", "add", "-q", "-b", "other", otherWt);

      // Give `other`'s source an older mtime than `main`'s subsequent build.
      const past = new Date(Date.now() - 120_000);
      utimesSync(join(otherWt, "searchd/src/main.rs"), past, past);
      utimesSync(join(otherWt, "searchd/Cargo.toml"), past, past);

      // Edit and build `main` first so the shared target holds newer `from-main` artifacts.
      writeFileSync(join(mainWt, "searchd/src/main.rs"), sourceFor("from-main"));
      const cleanEnv = { ...process.env };
      delete cleanEnv.CI;
      delete cleanEnv.CARGO_TARGET_DIR;

      expect(await runCargo("build", [], { apiRoot: mainWt, env: cleanEnv })).toBe(0);
      expect(
        execFileSync(join(mainWt, "searchd/target/release/lcb-search"), {
          encoding: "utf8",
        }).trim(),
      ).toBe("from-main");

      // Now build `other` (whose sources are older). Switching worktrees cleans `-p lcb-search`
      // under the lock so `other` compiles its own binary instead of copying `main`'s newer build.
      expect(await runCargo("build", [], { apiRoot: otherWt, env: cleanEnv })).toBe(0);
      expect(
        execFileSync(join(otherWt, "searchd/target/release/lcb-search"), {
          encoding: "utf8",
        }).trim(),
      ).toBe("from-other");
      // And `main`'s local binary remains isolated.
      expect(
        execFileSync(join(mainWt, "searchd/target/release/lcb-search"), {
          encoding: "utf8",
        }).trim(),
      ).toBe("from-main");

      // A repeat unchanged build in the same worktree skips `cargo clean` and does not recompile.
      const sharedBin = join(mainWt, ".git/lcb-cargo-target/release/lcb-search");
      const beforeRepeat = statSync(sharedBin);
      expect(await runCargo("build", [], { apiRoot: otherWt, env: cleanEnv })).toBe(0);
      const afterRepeat = statSync(sharedBin);
      expect(afterRepeat.ino).toBe(beforeRepeat.ino);
      expect(afterRepeat.mtimeMs).toBe(beforeRepeat.mtimeMs);

      // Switching back to `main` copies `main`'s own saved build and compiles nothing.
      expect(await runCargo("build", [], { apiRoot: mainWt, env: cleanEnv })).toBe(0);
      expect(
        execFileSync(join(mainWt, "searchd/target/release/lcb-search"), {
          encoding: "utf8",
        }).trim(),
      ).toBe("from-main");
      expect(statSync(sharedBin).ino).toBe(beforeRepeat.ino);

      const run = (worktree: string) =>
        execFileSync(join(worktree, "searchd/target/release/lcb-search"), {
          encoding: "utf8",
        }).trim();
      const compiles = async (apiRoot: string, env = cleanEnv) => {
        const before = statSync(sharedBin).mtimeMs;
        expect(await runCargo("build", [], { apiRoot, env })).toBe(0);
        return statSync(sharedBin).mtimeMs !== before;
      };
      const builds = join(mainWt, ".git/lcb-search-builds");
      const mainSource = join(mainWt, "searchd/src/main.rs");
      const label = join(mainWt, "searchd/src/label.txt");

      // Any change to the crate, committed or not, is compiled.
      writeFileSync(mainSource, 'fn main() { print!("{}", include_str!("label.txt")); }\n');
      for (const text of ["one", "two"]) {
        writeFileSync(label, text);
        expect(await compiles(mainWt), text).toBe(true);
        expect(run(mainWt)).toBe(text);
      }
      // So is a change to the compiler's settings.
      expect(await compiles(mainWt, { ...cleanEnv, RUSTFLAGS: "-Copt-level=1" })).toBe(true);

      // Cargo takes a file with an old date for the one it compiled. That binary isn't saved, so
      // the other worktree compiles the same crate for itself.
      expect(await compiles(mainWt)).toBe(true);
      writeFileSync(label, "old");
      utimesSync(label, past, past);
      expect(await compiles(mainWt)).toBe(false);
      writeFileSync(join(otherWt, "searchd/src/main.rs"), readFileSync(mainSource));
      writeFileSync(join(otherWt, "searchd/src/label.txt"), "old");
      expect(await compiles(otherWt)).toBe(true);
      expect(run(otherWt)).toBe("old");
      // That one is saved, as it was compiled afresh.
      expect(await compiles(mainWt)).toBe(false);
      expect(run(mainWt)).toBe("old");

      // A damaged saved build is never copied.
      for (const name of readdirSync(builds)) writeFileSync(join(builds, name), "cut short");
      expect(await compiles(mainWt)).toBe(true);
      expect(run(mainWt)).toBe("old");

      // A file outside the crate, or this worktree's path in the binary, keeps a build unsaved.
      writeFileSync(join(mainWt, "outside.txt"), "outside\n");
      for (const source of ['include_str!("../../outside.txt")', 'env!("CARGO_MANIFEST_DIR")']) {
        rmSync(join(mainWt, ".git/lcb-cargo-target/.lcb-last-worktree"));
        writeFileSync(mainSource, `fn main() { print!("{}", ${source}); }\n`);
        const saved = readdirSync(builds);
        expect(await compiles(mainWt), source).toBe(true);
        expect(readdirSync(builds), source).toEqual(saved);
      }
      writeFileSync(join(otherWt, "searchd/src/main.rs"), sourceFor("from-other"));
      writeFileSync(join(mainWt, "searchd/src/main.rs"), sourceFor("from-main"));

      // `searchd:test` stays on each worktree's own target and runs each worktree's own code.
      expect(
        await runCargo("test", [], {
          apiRoot: mainWt,
          env: { ...cleanEnv, EXPECTED: "from-main" },
        }),
      ).toBe(0);
      expect(
        await runCargo("test", [], {
          apiRoot: otherWt,
          env: { ...cleanEnv, EXPECTED: "from-other" },
        }),
      ).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
