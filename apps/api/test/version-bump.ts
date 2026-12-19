import { readFileSync } from "node:fs";
import { join } from "node:path";
import { changeOf, type RepoComparison } from "./pr-change";

// Our User-Agent sends package.json's version, so a change to how we talk to
// Scryfall or MTGJSON raises it, unless the change says one of its two phrases.
export const EXEMPTION = "no version bump: nothing Scryfall or MTGJSON can see changed";
const TOOLS_EXEMPTION = "no version bump: tools only";
// Keep direct callers and request inputs explicit. Other tools use the same
// client for unrelated hosts, and Moxfield has its own transport.
const REQUEST_FILES = new Set([
  "src/lib/version.ts",
  "src/lib/http-client/index.ts",
  "src/lib/http-client/scryfall-pace.ts",
  "src/lib/http-client/scryfall-refusal.ts",
  "src/lib/http-client/scryfall-transport.ts",
  "src/imports/scryfall.ts",
  "src/imports/prices.ts",
  "src/imports/tags.ts",
  "src/tools/scryfall-get.ts",
  "src/tools/scryfall-search.ts",
  "src/tools/dev-assets.ts",
  "src/tools/dev-assets-server.ts",
  "src/tools/side-by-side.ts",
  "src/tools/side-by-side.txt",
  "src/db/search/side-by-side.ts",
]);
// Only agent tools run these, never the site or an import.
const RUN_ONLY_BY_TOOLS: readonly string[] = [
  "src/lib/scryfall/saved-answers.ts",
  "src/lib/scryfall/search.ts",
];

type VersionBumpResult =
  | { kind: "not-triggered" }
  | { kind: "bumped"; from: string; to: string }
  | { kind: "exempt"; phrase: string }
  | { kind: "missing-bump"; files: string[]; version: string; exemptions: string[] };

export function checkVersionBump({
  changedFiles,
  baseVersion,
  headVersion,
  exemptionText,
}: {
  changedFiles: readonly string[];
  baseVersion: string;
  headVersion: string;
  exemptionText: string;
}): VersionBumpResult {
  const files = changedFiles.filter(
    (file) =>
      file.startsWith("src/lib/scryfall/") ||
      file.startsWith("src/lib/mtgjson/") ||
      REQUEST_FILES.has(file),
  );
  if (files.length === 0) return { kind: "not-triggered" };
  if (compareVersions(headVersion, baseVersion) > 0) {
    return { kind: "bumped", from: baseVersion, to: headVersion };
  }
  const exemptions = files.every((file) => RUN_ONLY_BY_TOOLS.includes(file))
    ? [EXEMPTION, TOOLS_EXEMPTION]
    : [EXEMPTION];
  for (const exemption of exemptions) {
    const phrase = new RegExp(exemption.replaceAll(" ", "\\s+"), "i").exec(exemptionText)?.[0];
    if (phrase) return { kind: "exempt", phrase };
  }
  return { kind: "missing-bump", files, version: headVersion, exemptions };
}

function compareVersions(a: string, b: string): number {
  const [aMajor, aMinor, aPatch] = parseVersion(a);
  const [bMajor, bMinor, bPatch] = parseVersion(b);
  return aMajor - bMajor || aMinor - bMinor || aPatch - bPatch;
}

function parseVersion(version: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`package.json's version ${version} is not major.minor.patch`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Checks the change from `base` to `head`, its commit messages and PR body included. */
export function checkRepoVersionBump(comparison: RepoComparison): VersionBumpResult {
  const { head, cwd = process.cwd() } = comparison;
  const { changedFiles, text, git } = changeOf(comparison);
  const versionIn = (packageJson: string) =>
    (JSON.parse(packageJson) as { version: string }).version;
  const prefix = git("rev-parse", "--show-prefix").trim();
  const headPackage = head
    ? git("show", `${head}:${prefix}package.json`)
    : readFileSync(join(cwd, "package.json"), "utf8");
  return checkVersionBump({
    changedFiles,
    baseVersion: versionIn(
      git(
        "show",
        `${comparison.base}:${prefix && git("ls-tree", "--name-only", comparison.base, "--", "package.json").trim() ? prefix : ""}package.json`,
      ),
    ),
    headVersion: versionIn(headPackage),
    exemptionText: text,
  });
}
