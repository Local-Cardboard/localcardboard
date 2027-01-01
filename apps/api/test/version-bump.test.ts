import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gitFixtureEnv } from "./git-fixture";
import { thisChange } from "./pr-change";
import { checkRepoVersionBump, checkVersionBump, EXEMPTION } from "./version-bump";
import { temporaryFolder } from "./temporary-folder";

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
      "src/lib/http-client/scryfall-refusal.ts",
      "src/tools/side-by-side.txt",
      "src/db/search/side-by-side.ts",
    ]) {
      expect(checkVersionBump({ ...unchanged, changedFiles: [file] }), file).toEqual({
        kind: "missing-bump",
        files: [file],
        version: "0.5.2",
        exemptions: [EXEMPTION],
      });
    }
  });
});

it("checks both sides of Git renames and reads exemptions only from the PR or commits after base", () => {
  const cwd = temporaryFolder("lcb-version-");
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
}, 15_000);

describe("this change", () => {
  it.skipIf(process.env.GITHUB_EVENT_NAME === "push")(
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
