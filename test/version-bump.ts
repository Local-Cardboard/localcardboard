import { readFileSync } from "node:fs";
import { join } from "node:path";
import { changeOf, type RepoComparison } from "./pr-change";

// Decision 36: our User-Agent sends package.json's version, so a change to how we talk to
// Scryfall or MTGJSON raises it, unless the change says it doesn't need to.
export const EXEMPTION = "no version bump: nothing Scryfall or MTGJSON can see changed";
const TALKS_TO_SCRYFALL_OR_MTGJSON =
  /^(src\/lib\/http-client\/index\.ts$|src\/lib\/scryfall\/|src\/lib\/mtgjson\/|src\/imports\/(?:scryfall|prices|tags)\.ts$)/;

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
  const files = changedFiles.filter((file) => TALKS_TO_SCRYFALL_OR_MTGJSON.test(file));
  if (files.length === 0) return { kind: "not-triggered" };
  if (compareVersions(headVersion, baseVersion) > 0) {
    return { kind: "bumped", from: baseVersion, to: headVersion };
  }
  const phrase = new RegExp(EXEMPTION.replaceAll(" ", "\\s+"), "i").exec(exemptionText)?.[0];
  if (phrase) return { kind: "exempt", phrase };
  return { kind: "missing-bump", files, version: headVersion, exemptions: [EXEMPTION] };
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
  const headPackage = head
    ? git("show", `${head}:package.json`)
    : readFileSync(join(cwd, "package.json"), "utf8");
  return checkVersionBump({
    changedFiles,
    baseVersion: versionIn(git("show", `${comparison.base}:package.json`)),
    headVersion: versionIn(headPackage),
    exemptionText: text,
  });
}
