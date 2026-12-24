import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gitFixtureEnv } from "./git-fixture";
import { onLinux } from "./linux-only";
import { bash, cut, REPO, repoFile } from "./properties/tools-deploy-b-scripts";

// Git's maintenance once held a lock file that vanished while a test copied the repository
// (#1125). A commit, merge or pull starts it in the background unless the setting is off, as
// does the repository that takes a push.
// properties/tools-deploy-b-updater.test.ts asks the same of test-sync.sh.
const REPOSITORY = `
  git init -q -b main one
  cd one
  export GIT_TRACE=2
  git commit -q --allow-empty -m first
  git clone -q . ../two
  git commit -q --allow-empty -m second
  git -C ../two commit -q --allow-empty -m third
  git -C ../two pull -q --no-rebase origin main
  git clone -q --bare . ../bare
  git -C ../two push -q ../bare main`;

function expectNoBackgroundWork({ status, out }: Awaited<ReturnType<typeof bash>>) {
  expect(status, out).toBe(0);
  expect(out).toContain("built-in: git commit");
  expect(out).toContain("git-receive-pack");
  expect(out.split("\n").filter((line) => line.includes("maintenance run"))).toEqual([]);
}

describe("a Git repository a test makes", () => {
  it("has no command start work in the background with the shared settings", async ({
    onTestFinished,
  }) => {
    const cwd = mkdtempSync(join(tmpdir(), "lcb-git-fixture-"));
    onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
    expectNoBackgroundWork(await bash(`set -e${REPOSITORY}`, { env: gitFixtureEnv(), cwd }));
  });

  it
    .runIf(onLinux("git-fixture.test.ts", "the dev machine's updater"))
    .each(["deploy/dev/test-search.sh", "deploy/dev/test-upgrade.sh"])(
    "has no command start work in the background in %s",
    async (script) => {
      const setup = cut(repoFile(script), "#!", "git init ");
      const { PATH } = process.env;
      expectNoBackgroundWork(
        await bash(setup + REPOSITORY, { env: { PATH }, cwd: REPO, name: join(REPO, script) }),
      );
    },
  );
});
