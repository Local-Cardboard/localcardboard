import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { gitFixtureEnv } from "./git-fixture";
import { changeOf, thisChange, type RepoComparison } from "./pr-change";

// A new CARD_NAME_INDEX_VERSION needs db:migrate to build the index again. The dev updater asks for
// that only when the drizzle folder changes (deploy/dev/sync.sh), so without a migration the new
// code would run on the old index until the next Scryfall import (#906).
const FILE = "src/db/card-names.ts";

function isMissingMigration(comparison: RepoComparison): boolean {
  const { changedFiles, apiFileAt } = changeOf(comparison);
  if (!changedFiles.includes(FILE)) return false;
  const versionAt = (commit?: string) => {
    const version = /CARD_NAME_INDEX_VERSION = (\d+);/.exec(apiFileAt(commit, FILE))?.[1];
    if (!version) throw new Error(`no CARD_NAME_INDEX_VERSION in ${FILE}`);
    return version;
  };
  if (versionAt(comparison.base) === versionAt(comparison.head)) return false;
  return !changedFiles.some((path) => /^drizzle\/[^/]+\/migration\.sql$/.test(path));
}

it("finds a new version of the card-name index that comes without a migration", ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "lcb-name-index-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const env = gitFixtureEnv();
  const git = (...args: string[]) => execFileSync("git", args, { cwd, env });
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(cwd, "apps/api", path)), { recursive: true });
    writeFileSync(join(cwd, "apps/api", path), text);
  };
  git("init", "-q", "--template=");
  write("package.json", "{}");
  write(FILE, "export const CARD_NAME_INDEX_VERSION = 1;\n");
  git("add", ".");
  git("commit", "-qm", "start");
  const working = { cwd, env, base: "HEAD" };

  write(FILE, "export const CARD_NAME_INDEX_VERSION = 1;\nexport const other = 1;\n");
  expect(isMissingMigration(working)).toBe(false);
  write(FILE, "export const CARD_NAME_INDEX_VERSION = 2;\n");
  expect(isMissingMigration(working)).toBe(true);
  write("drizzle/schema.ts", "");
  expect(isMissingMigration(working)).toBe(true);
  write("drizzle/20260101000000_name_index/migration.sql", "SELECT 1;\n");
  expect(isMissingMigration(working)).toBe(false);
  git("add", ".");
  git("commit", "-qm", "raise it");
  expect(isMissingMigration({ cwd, env, base: "HEAD^", head: "HEAD" })).toBe(false);
});

it.skipIf(process.env.GITHUB_EVENT_NAME === "push")(
  "this change adds a migration if it changes the version of the card-name index",
  ({ skip }) => {
    const comparison = thisChange();
    if (!comparison) return skip("no main to compare with");
    const advice =
      "CARD_NAME_INDEX_VERSION changed: add a migration too, or the dev updater won't ask for " +
      "db:migrate. In apps/api, npm run db:generate -- --custom --name <name> makes an empty one.";
    expect(isMissingMigration(comparison), advice).toBe(false);
  },
);
