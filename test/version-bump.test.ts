import { execFileSync, spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "esbuild";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkRepoVersionBump,
  checkVersionBump,
  EXEMPTION,
  type RepoComparison,
  RUN_ONLY_BY_TOOLS,
} from "./version-bump";

const unchanged = { baseVersion: "0.5.2", headVersion: "0.5.2", exemptionText: "" };

describe("checkVersionBump", () => {
  it("leaves alone a change that doesn't touch how we talk to Scryfall or MTGJSON", () => {
    const changedFiles = [
      "src/lib/search/reader.ts",
      "src/lib/scryfall-search.ts",
      "src/lib/http-client.test.ts",
      "src/lib/http-client/moxfield.ts",
      "src/tools/scryfall-search.ts",
      "src/imports/shops.ts",
      "test/http-client.test.ts",
      "docs/adr/0036-user-agent.md",
    ];
    expect(checkVersionBump({ ...unchanged, changedFiles })).toEqual({ kind: "not-triggered" });
  });

  it.each([
    "src/lib/http-client/index.ts",
    "src/lib/scryfall/api.ts",
    "src/lib/mtgjson/files.ts",
    "src/imports/prices.ts",
    "src/imports/scryfall.ts",
    "src/imports/tags.ts",
  ])("asks for a new version when %s changes", (file) => {
    expect(
      checkVersionBump({ ...unchanged, changedFiles: [file, "src/lib/search/reader.ts"] }),
    ).toEqual({ kind: "missing-bump", files: [file], version: "0.5.2", exemptions: [EXEMPTION] });
  });

  it.each([
    ["0.5.2", "0.5.3"],
    ["0.5.2", "0.6.0"],
    ["0.5.2", "1.0.0"],
    ["0.9.9", "0.10.0"],
  ])("passes a version raised from %s to %s", (from, to) => {
    expect(
      checkVersionBump({
        changedFiles: ["src/lib/scryfall/api.ts"],
        baseVersion: from,
        headVersion: to,
        exemptionText: "",
      }),
    ).toEqual({ kind: "bumped", from, to });
  });

  it.each([
    ["0.5.2", "0.5.2"],
    ["0.5.2", "0.5.1"],
    ["0.10.0", "0.9.0"],
  ])("fails a version left at or lowered from %s to %s", (from, to) => {
    expect(
      checkVersionBump({
        changedFiles: ["src/lib/scryfall/api.ts"],
        baseVersion: from,
        headVersion: to,
        exemptionText: "",
      }),
    ).toEqual({
      kind: "missing-bump",
      files: ["src/lib/scryfall/api.ts"],
      version: to,
      exemptions: [EXEMPTION],
    });
  });

  it("passes a change that says nothing Scryfall or MTGJSON can see changed, in any case and wrapped", () => {
    const exemptionText =
      "Reads the bulk file in pieces.\n\nNo version bump: nothing Scryfall\nor MTGJSON can see changed.";
    expect(
      checkVersionBump({ ...unchanged, changedFiles: ["src/lib/scryfall/api.ts"], exemptionText }),
    ).toEqual({
      kind: "exempt",
      phrase: "No version bump: nothing Scryfall\nor MTGJSON can see changed",
    });
  });

  it("passes a change to files only agent tools run that says tools only", () => {
    expect(
      checkVersionBump({
        ...unchanged,
        changedFiles: ["src/lib/scryfall/search.ts", "src/tools/scryfall-search.ts"],
        exemptionText: "Pages through every result.\n\nNo version bump: tools only.",
      }),
    ).toEqual({ kind: "exempt", phrase: "No version bump: tools only" });
  });

  it("offers tools only as a reason for a change to files only agent tools run", () => {
    expect(
      checkVersionBump({ ...unchanged, changedFiles: ["src/lib/scryfall/search.ts"] }),
    ).toEqual({
      kind: "missing-bump",
      files: ["src/lib/scryfall/search.ts"],
      version: "0.5.2",
      exemptions: [EXEMPTION, "no version bump: tools only"],
    });
  });

  it.each([
    [["src/lib/mtgjson/files.ts"]],
    [["src/lib/scryfall/search.ts", "src/lib/scryfall/api.ts"]],
  ])("fails a change to %j, which the site or an import runs, that says tools only", (files) => {
    expect(
      checkVersionBump({
        ...unchanged,
        changedFiles: files,
        exemptionText: "no version bump: tools only",
      }),
    ).toEqual({ kind: "missing-bump", files, version: "0.5.2", exemptions: [EXEMPTION] });
  });
});

describe("RUN_ONLY_BY_TOOLS", () => {
  it("is every watched file the site and the imports never load", async () => {
    const { metafile } = await build({
      entryPoints: globSync([
        "next.config.ts",
        // Next.js runs src/proxy.ts and src/instrumentation*.ts from beside src/app.
        "src/*.{ts,tsx}",
        "src/app/**/*.{ts,tsx}",
        "src/imports/*.ts",
      ]),
      bundle: true,
      packages: "external",
      platform: "node",
      format: "esm",
      loader: { ".css": "empty" },
      metafile: true,
      write: false,
      outdir: "unwritten",
    });
    const loaded = new Set(Object.keys(metafile.inputs));
    const watched = globSync("src/**/*.{ts,tsx}").filter(
      (file) => checkVersionBump({ ...unchanged, changedFiles: [file] }).kind === "missing-bump",
    );
    expect(watched.filter((file) => !loaded.has(file)).sort()).toEqual(
      [...RUN_ONLY_BY_TOOLS].sort(),
    );
  });
});

describe("checkRepoVersionBump", () => {
  // A git hook that runs the tests sets GIT_DIR and the like, which would point git at
  // this repository instead of the fixture.
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith("GIT_")) delete env[name];
  }
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_NOSYSTEM = "1";
  let cwd: string;
  let base: string;
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  };
  const writeVersion = (version: string) => write("package.json", JSON.stringify({ version }));
  const commit = (message: string) => {
    git("add", "-A");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.com",
      "commit",
      "--no-gpg-sign",
      "-qm",
      message,
    );
  };
  const check = (comparison: Partial<RepoComparison> = {}) =>
    checkRepoVersionBump({ cwd, env, base, head: "HEAD", ...comparison });
  const moveClientOut = () => {
    mkdirSync(join(cwd, "src/lib/cards"));
    git("mv", "src/lib/scryfall/api.ts", "src/lib/cards/api.ts");
  };

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "lcb-version-bump-"));
    git("init", "-q", "--template=");
    // With rename detection on, a moved file is listed under its new path only, unless
    // --no-renames asks for both.
    git("config", "diff.renames", "true");
    writeVersion("0.5.2");
    write("src/lib/scryfall/api.ts", "export const api = 1;\n");
    commit("start");
    base = git("rev-parse", "HEAD");
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  it("counts a file moved out of src/lib/scryfall/ under its old path", () => {
    moveClientOut();
    commit("move the client");
    expect(check()).toEqual({
      kind: "missing-bump",
      files: ["src/lib/scryfall/api.ts"],
      version: "0.5.2",
      exemptions: [EXEMPTION],
    });
  });

  it("passes once package.json's version goes up", () => {
    moveClientOut();
    writeVersion("0.5.3");
    commit("move the client");
    expect(check()).toEqual({ kind: "bumped", from: "0.5.2", to: "0.5.3" });
  });

  it("passes when a commit message says nothing Scryfall or MTGJSON can see changed", () => {
    moveClientOut();
    commit(`move the client\n\n${EXEMPTION}`);
    expect(check()).toEqual({ kind: "exempt", phrase: EXEMPTION });
  });

  it("passes when the PR body says so", () => {
    moveClientOut();
    commit("move the client");
    expect(check({ prBody: `Moves the client.\n\n${EXEMPTION}` })).toEqual({
      kind: "exempt",
      phrase: EXEMPTION,
    });
  });

  it("reads the working tree, new files and package.json included, when given no head", () => {
    write("src/lib/mtgjson/files.ts", "export const files = 1;\n");
    expect(check({ head: undefined })).toEqual({
      kind: "missing-bump",
      files: ["src/lib/mtgjson/files.ts"],
      version: "0.5.2",
      exemptions: [EXEMPTION],
    });
    writeVersion("0.6.0");
    expect(check({ head: undefined })).toEqual({ kind: "bumped", from: "0.5.2", to: "0.6.0" });
  });
});

// The check on this change itself: on a PR, against main as CI passes it; on a checkout,
// the working tree against where it left main. A push to main is a PR already checked, and
// a squash merge keeps no PR body to read.
function thisChange(): RepoComparison | undefined {
  if (process.env.GITHUB_EVENT_NAME === "pull_request") {
    const base = process.env.VERSION_BUMP_BASE;
    if (!base) throw new Error("CI passes VERSION_BUMP_BASE on a PR (.github/workflows/ci.yml)");
    return { base, head: "HEAD", prBody: process.env.PR_BODY };
  }
  for (const trunk of ["origin/main", "main"]) {
    const forkPoint = spawnSync("git", ["merge-base", "HEAD", trunk], { encoding: "utf8" });
    if (forkPoint.status === 0)
      return { base: forkPoint.stdout.trim(), prBody: process.env.PR_BODY };
  }
}

describe("this change", () => {
  it.skipIf(process.env.GITHUB_EVENT_NAME === "push")(
    "raises package.json's version when it changes how we talk to Scryfall or MTGJSON (decision 36)",
    ({ skip }) => {
      const comparison = thisChange();
      if (!comparison) return skip("no main to compare with");
      const result = checkRepoVersionBump(comparison);
      const advice =
        result.kind === "missing-bump"
          ? `${result.files.join(", ")} changed: raise package.json's version past ${result.version}, or put "${result.exemptions.join('" or "')}" in the PR body or a commit message (decision 36)`
          : "";
      expect(result.kind, advice).not.toBe("missing-bump");
    },
  );
});
