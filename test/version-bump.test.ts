import { describe, expect, it } from "vitest";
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
          "docs/adr/0036-user-agent.md",
        ],
      }),
    ).toEqual({ kind: "not-triggered" });

    for (const file of [
      "src/lib/http-client/index.ts",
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
        changedFiles: ["src/lib/scryfall/search.ts"],
        exemptionText: "No version bump: tools only.",
      }),
    ).toEqual({ kind: "exempt", phrase: "No version bump: tools only" });

    expect(
      checkVersionBump({
        ...unchanged,
        changedFiles: ["src/lib/mtgjson/files.ts"],
        exemptionText: "no version bump: tools only",
      }),
    ).toMatchObject({ kind: "missing-bump" });
  });
});

describe("this change", () => {
  it.skipIf(process.env.GITHUB_EVENT_NAME === "push")(
    "raises package.json's version when it changes how we talk to Scryfall or MTGJSON (decision 36)",
    ({ skip }) => {
      const comparison = thisChange();
      if (!comparison) return skip("no main to compare with");
      const result = checkRepoVersionBump(comparison);
      const advice =
        result.kind === "missing-bump"
          ? `${result.files.join(", ")} changed: raise package.json's version past ${result.version}, or put "${result.exemptions.join('" or "')}" in the PR body or a commit message (decision 36). An edited PR body counts from the next push; a commit message counts at once.`
          : "";
      expect(result.kind, advice).not.toBe("missing-bump");
    },
  );
});
