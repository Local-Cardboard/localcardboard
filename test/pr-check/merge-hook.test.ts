import { describe, expect, it } from "vitest";
import { GithubError } from "@/tools/pr-check/github";
import type { Condition } from "@/tools/pr-check/types";
import { gitStandIn, MAIN_CHECKOUT, mergerStandIn, ranPrMerge, standIn } from "./stand-in";

// #377 (A4): after merging a PR that changed package.json, pr:merge reinstalls the
// shared git hook (npx simple-git-hooks) in the main checkout, through LocalGit, so
// no test runs the real command. A failure is one line: the merge's line and exit
// code stand.
const met: Condition = { name: "met", waits: async () => [] };
const ready = { conditions: [met] };
const MERGED = "Merged #319 at 43d59a8: pr:merge checks a PR, then merges it";

describe("pr:merge, the shared git hook after a merge", () => {
  it("reinstalls it in the main checkout when the PR changed package.json", async () => {
    const git = gitStandIn();
    const github = standIn({ changedFiles: ["package.json", "src/tools/pr-merge.ts"] });

    const { code, printed } = await ranPrMerge(["319"], github, mergerStandIn(), {
      ...ready,
      git,
    });

    expect(git.changed).toEqual([`reinstall hook in ${MAIN_CHECKOUT}`]);
    expect(printed).toBe(
      `${MERGED}\nReinstalled the shared git hook in ${MAIN_CHECKOUT}, since #319 changed package.json.`,
    );
    expect(code).toBe(0);
  });

  it("leaves it alone when the PR didn't change package.json", async () => {
    const git = gitStandIn();
    const github = standIn({ changedFiles: ["src/tools/pr-merge.ts"] });

    const { code, printed } = await ranPrMerge(["319"], github, mergerStandIn(), {
      ...ready,
      git,
    });

    expect(git.changed).toEqual([]);
    expect(printed).toBe(MERGED);
    expect(code).toBe(0);
  });

  it("still reports the merge, and exits 0, when the reinstall or its read fails", async () => {
    const git = gitStandIn({ hookFails: "sh: 1: simple-git-hooks: not found" });
    const github = standIn({ changedFiles: ["package.json"] });

    const { code, printed } = await ranPrMerge(["319"], github, mergerStandIn(), {
      ...ready,
      git,
    });

    expect(printed).toBe(
      `${MERGED}\nCouldn't reinstall the shared git hook (npx simple-git-hooks): sh: 1: simple-git-hooks: not found`,
    );
    expect(code).toBe(0);

    // The read of the PR's files after the merge fails (the only read of them here).
    const unread = gitStandIn();
    const failsAfter = {
      ...standIn(),
      changedFiles: async () => {
        throw new GithubError("gh: HTTP 502 Bad Gateway", false);
      },
    };
    const after = await ranPrMerge(["319"], failsAfter, mergerStandIn(), { ...ready, git: unread });
    expect(unread.changed).toEqual([]);
    expect(after.printed).toBe(
      `${MERGED}\nCouldn't read whether #319 changed package.json: gh: HTTP 502 Bad Gateway`,
    );
    expect(after.code).toBe(0);
  });
});
