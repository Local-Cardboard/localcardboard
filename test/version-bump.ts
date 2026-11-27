import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Decision 36: our User-Agent sends package.json's version, so a change to how we talk to
// Scryfall or MTGJSON raises it, unless the change says one of its two phrases.
export const EXEMPTION = "no version bump: nothing Scryfall or MTGJSON can see changed";
const TOOLS_EXEMPTION = "no version bump: tools only";
const TALKS_TO_SCRYFALL_OR_MTGJSON =
  /^(src\/lib\/http-client\/index\.ts$|src\/lib\/scryfall\/|src\/lib\/mtgjson\/|src\/imports\/(?:scryfall|prices|tags)\.ts$)/;
// Only agent tools run these, never the site or an import (decision 58).
export const RUN_ONLY_BY_TOOLS: readonly string[] = [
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
  const files = changedFiles.filter((file) => TALKS_TO_SCRYFALL_OR_MTGJSON.test(file));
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

export interface RepoComparison {
  base: string;
  /** The working tree when left out. */
  head?: string;
  prBody?: string;
  /** The repository's top folder. */
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

/** Checks the change from `base` to `head`, its commit messages and PR body included. */
export function checkRepoVersionBump({
  base,
  head,
  prBody = "",
  cwd = process.cwd(),
  env = process.env,
}: RepoComparison): VersionBumpResult {
  const git = (...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" });
  const versionIn = (packageJson: string) =>
    (JSON.parse(packageJson) as { version: string }).version;
  // --no-renames lists a moved file under its old path too, so code moved out of a
  // watched folder still counts.
  const diffed = git("diff", "--no-renames", "--name-only", base, ...(head ? [head] : []));
  const untracked = head ? "" : git("ls-files", "--others", "--exclude-standard");
  const headPackage = head
    ? git("show", `${head}:package.json`)
    : readFileSync(join(cwd, "package.json"), "utf8");
  const messages = git("log", "--format=%B", `${base}..${head ?? "HEAD"}`);
  return checkVersionBump({
    changedFiles: `${diffed}${untracked}`.split("\n").filter(Boolean),
    baseVersion: versionIn(git("show", `${base}:package.json`)),
    headVersion: versionIn(headPackage),
    exemptionText: `${prBody}\n${messages}`,
  });
}
