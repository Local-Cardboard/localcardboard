import { describe, expect, it } from "vitest";
import { behindMain } from "@/tools/pr-check/conditions/behind-main";
import { ourReviewCondition } from "@/tools/pr-check/conditions/our-review";
import { githubReader } from "@/tools/pr-check/github";
import { LAST_COMMIT, ranPrReady } from "./stand-in";

// The reads #317 added to github.ts (changedFiles, comments, mainChangedSince), each
// a plain `gh api` GET, through pr:ready with the two conditions that use them.
const REPO = "repos/{owner}/{repo}";
const PR = { head: { sha: LAST_COMMIT }, state: "open", merged: false };
const conditions = [ourReviewCondition(async () => []), behindMain];

/** A gh that answers these paths and fails on any other, noting every call. */
function gh(answers: Record<string, unknown>) {
  const calls: string[][] = [];
  const github = githubReader((args) => {
    calls.push(args);
    // #361: pr:ready reads the comments for Sol's reads; none unless a test gives some.
    const none = /\/issues\/\d+\/comments\?/.test(args[1]!) ? [] : undefined;
    const answer = answers[args[1]!] ?? none;
    if (answer === undefined) throw new Error(`no answer for gh ${args.join(" ")}`);
    return JSON.stringify(answer);
  });
  return { github, calls };
}

const md = (n: number) => Array.from({ length: n }, (_, i) => ({ filename: `docs/${i}.md` }));

describe("pr:ready, reading files, comments and main through gh", () => {
  it("reads every page of the PR's files, so a code file on page 2 makes a ticket PR", async () => {
    const { github, calls } = gh({
      [`${REPO}/pulls/329`]: PR,
      [`${REPO}/pulls/329/files?per_page=100&page=1`]: md(100),
      [`${REPO}/pulls/329/files?per_page=100&page=2`]: [{ filename: "src/tools/pr-ready.ts" }],
      [`${REPO}/issues/329/comments?per_page=100&page=1`]: [],
      [`${REPO}/compare/${LAST_COMMIT}...main?per_page=1`]: { files: [] },
    });

    const { printed } = await ranPrReady(["329"], github, { conditions });

    expect(printed).toContain("a review of ours of 43d59a8");
    for (const args of calls) expect(args).toEqual(["api", args[1]]);
  });

  it("reads every page of the comments, and a comment GitHub left without a body or author", async () => {
    const filler = Array.from({ length: 100 }, () => ({ user: null, body: null }));
    const { github } = gh({
      [`${REPO}/pulls/329`]: PR,
      [`${REPO}/pulls/329/files?per_page=100&page=1`]: [{ filename: "src/a.ts" }],
      [`${REPO}/issues/329/comments?per_page=100&page=1`]: filler,
      [`${REPO}/issues/329/comments?per_page=100&page=2`]: [
        { user: { login: "lcb-claude[bot]" }, body: `Our review: Sol read ${LAST_COMMIT}` },
      ],
      [`${REPO}/compare/${LAST_COMMIT}...main?per_page=1`]: { files: [] },
    });

    expect((await ranPrReady(["329"], github, { conditions })).printed).toBe(
      "#329 at 43d59a8: ready",
    );
  });

  it("takes main's renamed files under both names, and a full list of 300 as incomplete", async () => {
    const renamed = gh({
      [`${REPO}/pulls/329`]: PR,
      [`${REPO}/pulls/329/files?per_page=100&page=1`]: [{ filename: "src/old.ts" }],
      [`${REPO}/compare/${LAST_COMMIT}...main?per_page=1`]: {
        files: [{ filename: "src/new.ts", previous_filename: "src/old.ts" }],
      },
    });
    const full = gh({
      [`${REPO}/pulls/329`]: PR,
      [`${REPO}/pulls/329/files?per_page=100&page=1`]: [{ filename: "src/a.ts" }],
      [`${REPO}/compare/${LAST_COMMIT}...main?per_page=1`]: {
        files: Array.from({ length: 300 }, (_, i) => ({ filename: `data/${i}.json` })),
      },
    });
    // An identical compare (main hasn't moved) lists no files.
    const identical = gh({
      [`${REPO}/pulls/329`]: PR,
      [`${REPO}/compare/${LAST_COMMIT}...main?per_page=1`]: { status: "identical", files: [] },
    });
    // A compare that didn't list its files at all says nothing about them.
    const unlisted = gh({
      [`${REPO}/pulls/329`]: PR,
      [`${REPO}/pulls/329/files?per_page=100&page=1`]: [{ filename: "src/a.ts" }],
      [`${REPO}/compare/${LAST_COMMIT}...main?per_page=1`]: { status: "diverged" },
    });

    const run = (github: ReturnType<typeof gh>["github"]) =>
      ranPrReady(["329"], github, { conditions: [behindMain] });
    expect((await run(renamed.github)).printed).toContain("main has changed src/old.ts since");
    expect((await run(full.github)).printed).toContain("than GitHub lists");
    expect((await run(identical.github)).printed).toBe("#329 at 43d59a8: ready");
    expect((await run(unlisted.github)).printed).toContain("than GitHub lists");
  });

  it("takes the PR's renamed files under both names", async () => {
    const answers = (mainChanged: string) => ({
      [`${REPO}/pulls/329`]: PR,
      [`${REPO}/pulls/329/files?per_page=100&page=1`]: [
        { filename: "docs/pr-check.md", previous_filename: "src/tools/pr-check/notes.ts" },
      ],
      [`${REPO}/issues/329/comments?per_page=100&page=1`]: [],
      [`${REPO}/compare/${LAST_COMMIT}...main?per_page=1`]: { files: [{ filename: mainChanged }] },
    });

    const { printed } = await ranPrReady(
      ["329"],
      gh(answers("src/tools/pr-check/notes.ts")).github,
      {
        conditions,
      },
    );

    // Moving code into a Markdown file is a ticket PR, and main editing the old name is overlap.
    expect(printed).toContain("a review of ours of 43d59a8");
    expect(printed).toContain("main has changed src/tools/pr-check/notes.ts since");
  });

  it("ends in one plain line when GitHub answers a list with something else", async () => {
    const { github } = gh({
      [`${REPO}/pulls/329`]: PR,
      [`${REPO}/pulls/329/files?per_page=100&page=1`]: { message: "Server Error" },
    });

    expect(await ranPrReady(["329"], github, { conditions })).toEqual({
      code: 4,
      printed: `Couldn't read GitHub: expected a list from ${REPO}/pulls/329/files?per_page=100&page=1`,
    });
  });
});
