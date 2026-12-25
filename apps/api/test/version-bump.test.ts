import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gitFixtureEnv } from "./git-fixture";
import { thisChange } from "./pr-change";
import { checkRepoVersionBump, checkVersionBump, EXEMPTION } from "./version-bump";

const unchanged = { baseVersion: "0.5.2", headVersion: "0.5.2", exemptionText: "" };

describe("checkVersionBump", () => {
  it("leaves alone changes outside Scryfall and MTGJSON paths, and flags watched paths", () => {
    expect(
      checkVersionBump({
        ...unchanged,
        changedFiles: [
          "src/lib/search/reader.ts",
          "src/imports/shops.ts",
          "src/lib/http-client/moxfield.ts",
          "src/lib/moxfield/deck.ts",
          "src/tools/places-index.ts",
          "src/tools/suggest-bench.ts",
          "test/scryfall-transport.test.ts",
          "docs/agents/data-sources.md",
        ],
      }),
    ).toEqual({ kind: "not-triggered" });

    for (const file of [
      "src/lib/http-client/http-date.ts",
      "src/lib/http-client/index.ts",
      "src/lib/http-client/scryfall-pace.ts",
      "src/lib/http-client/scryfall-refusal.ts",
      "src/lib/http-client/scryfall-transport.ts",
      "src/lib/version.ts",
      "src/tools/scryfall-get.ts",
      "src/tools/scryfall-search.ts",
      "src/tools/dev-assets.ts",
      "src/tools/dev-assets-server.ts",
      "src/tools/side-by-side.ts",
      "src/tools/side-by-side.txt",
      "src/db/search/side-by-side.ts",
      "src/lib/scryfall/api.ts",
      "src/lib/mtgjson/files.ts",
      "src/imports/scryfall.ts",
      "src/imports/prices.ts",
      "src/imports/tags.ts",
    ]) {
      expect(checkVersionBump({ ...unchanged, changedFiles: [file] }), file).toEqual({
        kind: "missing-bump",
        files: [file],
        version: "0.5.2",
        exemptions: [EXEMPTION],
      });
    }
  });

  it("compares semver correctly and honors both exemption phrases", () => {
    expect(
      checkVersionBump({
        changedFiles: ["src/lib/scryfall/api.ts"],
        baseVersion: "0.9.9",
        headVersion: "0.10.0",
        exemptionText: "",
      }),
    ).toEqual({ kind: "bumped", from: "0.9.9", to: "0.10.0" });

    expect(
      checkVersionBump({
        changedFiles: ["src/lib/scryfall/api.ts"],
        baseVersion: "0.10.0",
        headVersion: "0.9.0",
        exemptionText: "",
      }),
    ).toMatchObject({ kind: "missing-bump" });

    expect(
      checkVersionBump({
        ...unchanged,
        changedFiles: ["src/lib/scryfall/api.ts"],
        exemptionText:
          "Reads the bulk file in pieces.\n\nNo version bump: nothing Scryfall\nor MTGJSON can see changed.",
      }),
    ).toMatchObject({ kind: "exempt" });

    expect(
      checkVersionBump({
        ...unchanged,
        changedFiles: ["src/lib/scryfall/search.ts", "src/lib/scryfall/saved-answers.ts"],
        exemptionText: "No version bump: tools only.",
      }),
    ).toEqual({ kind: "exempt", phrase: "No version bump: tools only" });

    expect(
      checkVersionBump({
        ...unchanged,
        changedFiles: ["src/lib/scryfall/search.ts", "src/lib/http-client/scryfall-pace.ts"],
        exemptionText: "no version bump: tools only",
      }),
    ).toMatchObject({ kind: "missing-bump" });
  });
});

it("checks both sides of Git renames and reads exemptions only from the PR or commits after base", ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "lcb-version-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const env = gitFixtureEnv();
  const git = (...args: string[]) => execFileSync("git", args, { cwd, env });
  const comparison = { cwd, env, base: "HEAD^", head: "HEAD" };
  const pace = "src/lib/http-client/scryfall-pace.ts";
  git("init", "-q", "--template=");
  mkdirSync(join(cwd, "src/lib/http-client"), { recursive: true });
  writeFileSync(join(cwd, "package.json"), '{"version":"0.5.2"}');
  writeFileSync(join(cwd, "other.ts"), EXEMPTION);
  git("add", ".");
  git("commit", "-qm", EXEMPTION);

  git("mv", "other.ts", pace);
  git("commit", "-qm", "Move into the client");
  const missing = { kind: "missing-bump", files: [pace] };
  expect(checkRepoVersionBump(comparison)).toMatchObject(missing);
  const working = { cwd, env, base: "HEAD^" };
  expect(checkRepoVersionBump(working)).toMatchObject(missing);
  expect(checkRepoVersionBump({ ...comparison, prBody: EXEMPTION })).toEqual({
    kind: "exempt",
    phrase: EXEMPTION,
  });

  mkdirSync(join(cwd, "apps/api"), { recursive: true });
  git("mv", "src", "package.json", "apps/api/");
  writeFileSync(join(cwd, "package.json"), "{}");
  git("add", "package.json");
  git("commit", "-qm", "Move the API");
  expect(checkRepoVersionBump(comparison)).toMatchObject({ kind: "missing-bump" });
  writeFileSync(join(cwd, "apps/api/package.json"), '{"version":"0.5.3"}');
  expect(checkRepoVersionBump(working)).toEqual({ kind: "bumped", from: "0.5.2", to: "0.5.3" });
  git("mv", "apps/api/" + pace, "other.ts");
  git("commit", "-qm", "Move out of the client");
  expect(checkRepoVersionBump(comparison)).toMatchObject(missing);
  git("commit", "--allow-empty", "-qm", "Explain the move", "-m", EXEMPTION);
  expect(checkRepoVersionBump({ ...comparison, base: "HEAD~2" })).toEqual({
    kind: "exempt",
    phrase: EXEMPTION,
  });
});

describe("this change", () => {
  // A merge queue run carries no PR body, so it can't see an exemption written there. The PR's
  // own run made this check.
  it.skipIf(["push", "merge_group"].includes(process.env.GITHUB_EVENT_NAME ?? ""))(
    "raises the API version when it changes how we talk to Scryfall or MTGJSON",
    ({ skip }) => {
      const comparison = thisChange();
      if (!comparison) return skip("no main to compare with");
      const result = checkRepoVersionBump(comparison);
      const advice =
        result.kind === "missing-bump"
          ? `${result.files.join(", ")} changed: raise the version in apps/api/package.json past ${result.version}, or put "${result.exemptions.join('" or "')}" in the PR body or a commit message. An edited PR body counts from the next push; a commit message counts at once.`
          : "";
      expect(result.kind, advice).not.toBe("missing-bump");
    },
  );
});
