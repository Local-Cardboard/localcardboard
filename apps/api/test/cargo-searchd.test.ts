import { execFileSync, spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import {
  acquireBuildLock,
  evictOldSavedBuilds,
  installBinaryAtomically,
  isBuildEnvVar,
  isCacheableBuildArgs,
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

describe("isBuildEnvVar", () => {
  it("excludes diagnostic, terminal, network, HTTP and scheduling vars", () => {
    for (const name of [
      "RUST_BACKTRACE",
      "RUST_LIB_BACKTRACE",
      "RUST_LOG",
      "RUST_LOG_STYLE",
      "RUST_TEST_THREADS",
      "CARGO_LOG",
      "CARGO_TERM_COLOR",
      "CARGO_TERM_VERBOSE",
      "CARGO_NET_OFFLINE",
      "CARGO_HTTP_TIMEOUT",
      "CARGO_BUILD_JOBS",
      "CARGO_TARGET_DIR",
      "RUSTDOCFLAGS",
      "HOME",
      "PATH",
    ]) {
      expect(isBuildEnvVar(name), name).toBe(false);
    }
  });

  it("includes build-affecting compiler, Cargo profile/target and C toolchain vars", () => {
    for (const name of [
      "RUSTFLAGS",
      "CARGO_ENCODED_RUSTFLAGS",
      "CARGO_BUILD_RUSTFLAGS",
      "CARGO_PROFILE_RELEASE_OPT_LEVEL",
      "CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER",
      "CC",
      "CC_x86_64_unknown_linux_gnu",
      "CXX",
      "CFLAGS",
      "CPPFLAGS",
      "CXXFLAGS",
      "LDFLAGS",
      "LD",
      "AR",
      "RUSTC",
      "RUSTC_WRAPPER",
    ]) {
      expect(isBuildEnvVar(name), name).toBe(true);
    }
  });
});

describe("isCacheableBuildArgs", () => {
  it("allows only flags that cannot change the output binary", () => {
    expect(isCacheableBuildArgs([])).toBe(true);
    expect(isCacheableBuildArgs(["--locked"])).toBe(true);
    expect(isCacheableBuildArgs(["--quiet"])).toBe(true);
    expect(isCacheableBuildArgs(["-q"])).toBe(true);
    expect(isCacheableBuildArgs(["--locked", "--quiet"])).toBe(true);

    expect(isCacheableBuildArgs(["--features", "extra"])).toBe(false);
    expect(isCacheableBuildArgs(["--verbose"])).toBe(false);
    expect(isCacheableBuildArgs(["-v"])).toBe(false);
    expect(isCacheableBuildArgs(["--all-targets"])).toBe(false);
    expect(isCacheableBuildArgs(["--profile", "dev"])).toBe(false);
  });
});

describe("evictOldSavedBuilds", () => {
  it("ignores .tmp files and tolerates concurrent ENOENT during statSync", () => {
    const dir = mkdtempSync(join(tmpdir(), "lcb-cargo-evict-"));
    try {
      const oldest = join(dir, `${"a".repeat(64)}-${"1".repeat(64)}`);
      const vanished = join(dir, `${"b".repeat(64)}-${"2".repeat(64)}`);
      const newest = join(dir, `${"c".repeat(64)}-${"3".repeat(64)}`);
      const inFlight = `${newest}.tmp.99999.1`;
      for (const file of [oldest, vanished, newest, inFlight]) writeFileSync(file, "bin");
      utimesSync(oldest, new Date(1_000), new Date(1_000));
      utimesSync(vanished, new Date(2_000), new Date(2_000));
      utimesSync(newest, new Date(3_000), new Date(3_000));
      utimesSync(inFlight, new Date(500), new Date(500));

      let sawVanished = false;
      evictOldSavedBuilds(dir, newest, 1, (path) => {
        if (path === vanished) {
          sawVanished = true;
          rmSync(vanished);
        }
        return statSync(path);
      });

      expect(sawVanished).toBe(true);
      expect(existsSync(newest)).toBe(true);
      expect(existsSync(oldest)).toBe(false);
      expect(existsSync(inFlight)).toBe(true);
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

function createLinkedWorktrees() {
  const root = mkdtempSync(join(tmpdir(), "lcb-cargo-wt-"));
  // The clone itself. `main` and `other` are both linked worktrees, as only those share builds.
  const clone = join(root, "clone");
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

  mkdirSync(join(clone, "searchd/src"), { recursive: true });
  writeFileSync(join(clone, "searchd/Cargo.toml"), manifest);
  writeFileSync(join(clone, "searchd/src/main.rs"), sourceFor("from-other"));
  writeFileSync(
    join(clone, "searchd/Cargo.lock"),
    '# This file is automatically @generated by Cargo.\n# It is not intended for manual editing.\nversion = 4\n\n[[package]]\nname = "lcb-search"\nversion = "0.1.0"\n',
  );
  git("init", "-q", "-b", "base", "--template=", clone);
  git("-C", clone, "add", "-A");
  git("-C", clone, "commit", "-qm", "base");
  git("-C", clone, "worktree", "add", "-q", "-b", "main", mainWt);
  git("-C", clone, "worktree", "add", "-q", "-b", "other", otherWt);

  const cleanEnv = { ...process.env };
  delete cleanEnv.CI;
  delete cleanEnv.CARGO_TARGET_DIR;

  const sharedBin = join(clone, ".git/lcb-cargo-target/release/lcb-search");
  const builds = join(clone, ".git/lcb-search-builds");
  const run = (worktree: string) =>
    execFileSync(join(worktree, "searchd/target/release/lcb-search"), {
      encoding: "utf8",
    }).trim();

  return { root, clone, mainWt, otherWt, cleanEnv, sharedBin, builds, sourceFor, run };
}

describe.runIf(hasCargo)("runCargo across linked worktrees", { timeout: 60_000 }, () => {
  it("rebuilds lcb-search for a second worktree whose sources are older and different", async () => {
    const { root, clone, mainWt, otherWt, cleanEnv, sharedBin, builds, sourceFor, run } =
      createLinkedWorktrees();

    try {
      // Give `other`'s source an older mtime than `main`'s subsequent build.
      const past = new Date(Date.now() - 120_000);
      utimesSync(join(otherWt, "searchd/src/main.rs"), past, past);
      utimesSync(join(otherWt, "searchd/Cargo.toml"), past, past);

      // Edit and build `main` first so the shared target holds newer `from-main` artifacts.
      writeFileSync(join(mainWt, "searchd/src/main.rs"), sourceFor("from-main"));

      expect(await runCargo("build", [], { apiRoot: mainWt, env: cleanEnv })).toBe(0);
      expect(run(mainWt)).toBe("from-main");

      // Now build `other` (whose sources are older). Switching worktrees cleans `-p lcb-search`
      // under the lock so `other` compiles its own binary instead of copying `main`'s newer build.
      expect(await runCargo("build", [], { apiRoot: otherWt, env: cleanEnv })).toBe(0);
      expect(run(otherWt)).toBe("from-other");
      // And `main`'s local binary remains isolated.
      expect(run(mainWt)).toBe("from-main");

      // A repeat unchanged build in the same worktree skips `cargo clean` and does not recompile.
      const beforeRepeat = statSync(sharedBin);
      expect(await runCargo("build", [], { apiRoot: otherWt, env: cleanEnv })).toBe(0);
      const afterRepeat = statSync(sharedBin);
      expect(afterRepeat.ino).toBe(beforeRepeat.ino);
      expect(afterRepeat.mtimeMs).toBe(beforeRepeat.mtimeMs);

      // Switching back to `main` copies `main`'s own saved build and compiles nothing.
      expect(await runCargo("build", [], { apiRoot: mainWt, env: cleanEnv })).toBe(0);
      expect(run(mainWt)).toBe("from-main");
      expect(statSync(sharedBin).ino).toBe(beforeRepeat.ino);

      const compiles = async (apiRoot: string, env = cleanEnv) => {
        const before = statSync(sharedBin).mtimeMs;
        expect(await runCargo("build", [], { apiRoot, env })).toBe(0);
        return statSync(sharedBin).mtimeMs !== before;
      };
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
        rmSync(join(clone, ".git/lcb-cargo-target/.lcb-last-worktree"));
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

  it("ignores in-flight .tmp files and falls back to Cargo on copy ENOENT", async () => {
    const { root, mainWt, otherWt, cleanEnv, sharedBin, builds, run } = createLinkedWorktrees();
    try {
      expect(await runCargo("build", [], { apiRoot: mainWt, env: cleanEnv })).toBe(0);
      const [savedName] = readdirSync(builds);
      expect(savedName).toMatch(/^[0-9a-f]{64}-[0-9a-f]{64}$/);
      const key = savedName!.slice(0, 64);

      // Put an in-flight `.tmp.<pid>` file that sorts before the complete saved build.
      const inFlight = join(builds, `${key}-${"0".repeat(64)}.tmp.99999`);
      writeFileSync(inFlight, "partial-write");

      const beforeHit = statSync(sharedBin);
      expect(await runCargo("build", [], { apiRoot: otherWt, env: cleanEnv })).toBe(0);
      expect(run(otherWt)).toBe("from-other");
      expect(statSync(sharedBin).mtimeMs).toBe(beforeHit.mtimeMs);
      expect(existsSync(inFlight)).toBe(true);

      // Even when only the `.tmp.<pid>` file exists, readers ignore and preserve it.
      rmSync(join(builds, savedName!));
      expect(await runCargo("build", [], { apiRoot: otherWt, env: cleanEnv })).toBe(0);
      expect(run(otherWt)).toBe("from-other");
      expect(existsSync(inFlight)).toBe(true);
      expect(existsSync(join(builds, savedName!))).toBe(true);

      // If the selected saved build is evicted before copyFileSync runs, treat ENOENT as a miss
      // and fall through cleanly to Cargo instead of failing.
      let evicted = false;
      const beforeFallback = statSync(sharedBin).mtimeMs;
      expect(
        await runCargo("build", [], {
          apiRoot: mainWt,
          env: cleanEnv,
          installBinary: (source, destination) => {
            if (!evicted && source.startsWith(builds)) {
              evicted = true;
              rmSync(source);
            }
            installBinaryAtomically(source, destination);
          },
        }),
      ).toBe(0);
      expect(evicted).toBe(true);
      expect(statSync(sharedBin).mtimeMs).not.toBe(beforeFallback);
      expect(run(mainWt)).toBe("from-other");
      expect(existsSync(join(builds, savedName!))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("re-checks saved builds after acquiring the lock to avoid redundant compiles", async () => {
    const { root, mainWt, otherWt, cleanEnv, sharedBin, builds, run } = createLinkedWorktrees();
    try {
      expect(await runCargo("build", [], { apiRoot: mainWt, env: cleanEnv })).toBe(0);
      const [savedName] = readdirSync(builds);
      const savedPath = join(builds, savedName!);
      const stashPath = join(root, "stashed-saved-build");
      renameSync(savedPath, stashPath);

      // `otherWt` misses the pre-lock check because the build is not saved yet; while waiting on
      // the lock, another worktree finishes and publishes it. Re-checking under the lock copies it.
      const before = statSync(sharedBin);
      expect(
        await runCargo("build", [], {
          apiRoot: otherWt,
          env: cleanEnv,
          acquireLock: async (lockPath) => {
            const lock = await acquireBuildLock(lockPath);
            renameSync(stashPath, savedPath);
            return lock;
          },
        }),
      ).toBe(0);
      expect(run(otherWt)).toBe("from-other");
      expect(statSync(sharedBin).ino).toBe(before.ino);
      expect(statSync(sharedBin).mtimeMs).toBe(before.mtimeMs);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("saves clean same-worktree builds after target cleanup or a failed build", async () => {
    const { root, mainWt, otherWt, cleanEnv, sharedBin, sourceFor, run } = createLinkedWorktrees();
    try {
      // Build v1 in `mainWt`, setting `.lcb-last-worktree` to `mainWt`.
      writeFileSync(join(mainWt, "searchd/src/main.rs"), sourceFor("v1"));
      expect(await runCargo("build", [], { apiRoot: mainWt, env: cleanEnv })).toBe(0);

      // Remove the shared binary while `.lcb-last-worktree` still points to `mainWt`.
      rmSync(sharedBin);
      writeFileSync(join(mainWt, "searchd/src/main.rs"), sourceFor("v2"));
      expect(await runCargo("build", [], { apiRoot: mainWt, env: cleanEnv })).toBe(0);
      expect(run(mainWt)).toBe("v2");

      // Because `mainWt` compiled afresh with no prior binary, `v2` was saved for `otherWt`.
      writeFileSync(join(otherWt, "searchd/src/main.rs"), sourceFor("v2"));
      const beforeCopyV2 = statSync(sharedBin);
      expect(await runCargo("build", [], { apiRoot: otherWt, env: cleanEnv })).toBe(0);
      expect(run(otherWt)).toBe("v2");
      expect(statSync(sharedBin).mtimeMs).toBe(beforeCopyV2.mtimeMs);

      // Switch to `otherWt`, then fail a build in `mainWt`: the retry in `mainWt` still cleans
      // and saves the resulting binary once fixed.
      writeFileSync(join(otherWt, "searchd/src/main.rs"), sourceFor("v3"));
      expect(await runCargo("build", [], { apiRoot: otherWt, env: cleanEnv })).toBe(0);
      writeFileSync(join(mainWt, "searchd/src/main.rs"), "fn main() { broken syntax");
      expect(await runCargo("build", [], { apiRoot: mainWt, env: cleanEnv })).not.toBe(0);

      writeFileSync(join(mainWt, "searchd/src/main.rs"), sourceFor("v4"));
      expect(await runCargo("build", [], { apiRoot: mainWt, env: cleanEnv })).toBe(0);
      expect(run(mainWt)).toBe("v4");

      writeFileSync(join(otherWt, "searchd/src/main.rs"), sourceFor("v4"));
      const beforeCopyV4 = statSync(sharedBin);
      expect(await runCargo("build", [], { apiRoot: otherWt, env: cleanEnv })).toBe(0);
      expect(run(otherWt)).toBe("v4");
      expect(statSync(sharedBin).mtimeMs).toBe(beforeCopyV4.mtimeMs);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reuses saved builds across diagnostic env vars and safe flags, while RUSTFLAGS busts cache", async () => {
    const { root, mainWt, otherWt, cleanEnv, sharedBin, run } = createLinkedWorktrees();
    try {
      expect(await runCargo("build", [], { apiRoot: mainWt, env: cleanEnv })).toBe(0);
      const before = statSync(sharedBin);

      // Diagnostic-only env vars still hit the saved build.
      expect(
        await runCargo("build", [], {
          apiRoot: otherWt,
          env: {
            ...cleanEnv,
            RUST_BACKTRACE: "1",
            RUST_LOG: "debug",
            CARGO_TERM_COLOR: "always",
            CARGO_NET_OFFLINE: "true",
            CARGO_HTTP_TIMEOUT: "30",
          },
        }),
      ).toBe(0);
      expect(run(otherWt)).toBe("from-other");
      expect(statSync(sharedBin).mtimeMs).toBe(before.mtimeMs);

      // Harmless Cargo flags (--locked, --quiet) also hit the saved build.
      expect(
        await runCargo("build", ["--locked", "--quiet"], { apiRoot: otherWt, env: cleanEnv }),
      ).toBe(0);
      expect(statSync(sharedBin).mtimeMs).toBe(before.mtimeMs);

      // Build-affecting env vars bust the saved build cache and recompile.
      expect(
        await runCargo("build", [], {
          apiRoot: otherWt,
          env: { ...cleanEnv, RUSTFLAGS: "-Copt-level=1" },
        }),
      ).toBe(0);
      expect(statSync(sharedBin).mtimeMs).not.toBe(before.mtimeMs);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("never saves a plain clone's build or gives it a saved one, as a server builds in one", async () => {
    const { root, clone, mainWt, cleanEnv, sharedBin, builds, run } = createLinkedWorktrees();
    try {
      expect(await runCargo("build", [], { apiRoot: clone, env: cleanEnv })).toBe(0);
      expect(existsSync(builds)).toBe(false);

      expect(await runCargo("build", [], { apiRoot: mainWt, env: cleanEnv })).toBe(0);
      const saved = readdirSync(builds);
      expect(saved).toHaveLength(1);
      // A saved build of the same crate that would give itself away if it were used.
      const key = saved[0]!.slice(0, 64);
      rmSync(join(builds, saved[0]!));
      const planted = "#!/bin/sh\necho planted\n";
      const plantedPath = join(builds, `${key}-${hash("sha256", planted)}`);
      writeFileSync(plantedPath, planted, { mode: 0o755 });

      const before = statSync(sharedBin).mtimeMs;
      expect(await runCargo("build", [], { apiRoot: clone, env: cleanEnv })).toBe(0);
      expect(run(clone)).toBe("from-other");
      expect(statSync(sharedBin).mtimeMs).not.toBe(before);
      expect(readdirSync(builds)).toEqual([basename(plantedPath)]);
      // A linked worktree does use it.
      expect(await runCargo("build", [], { apiRoot: mainWt, env: cleanEnv })).toBe(0);
      expect(run(mainWt)).toBe("planted");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("doesn't save a build if a file was edited and restored while it ran", async () => {
    const { root, mainWt, cleanEnv, builds, sourceFor } = createLinkedWorktrees();
    try {
      const source = join(mainWt, "searchd/src/main.rs");
      const original = readFileSync(source);
      const build = (edit: () => void) =>
        runCargo("build", [], {
          apiRoot: mainWt,
          env: cleanEnv,
          // Runs once Cargo is done and before the build is saved.
          installBinary: (from, to) => {
            edit();
            installBinaryAtomically(from, to);
          },
        });
      const editAndRestore = () => {
        writeFileSync(source, sourceFor("edited"));
        writeFileSync(source, original);
      };
      expect(await build(editAndRestore)).toBe(0);
      expect(existsSync(builds)).toBe(false);
      rmSync(join(root, "clone/.git/lcb-cargo-target/.lcb-last-worktree"));
      expect(await build(() => {})).toBe(0);
      expect(readdirSync(builds)).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
