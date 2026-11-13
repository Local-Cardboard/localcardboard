import { describe, expect, it } from "vitest";
import { GithubError, githubReader } from "@/tools/pr-check/github";
import { githubMerger } from "@/tools/pr-check/merge";
import type { Condition, PrMerger } from "@/tools/pr-check/types";
import {
  HEAD_BRANCH,
  LAST_COMMIT,
  mergerStandIn,
  PR_340,
  ranPrMerge,
  standIn,
} from "./pr-check/stand-in";

// pr:merge (src/tools/pr-merge.ts) through its run function, with stand-ins for
// GitHub's reads and for the merge. The closing-words tests are in
// test/pr-check/closing-words.test.ts.
const met: Condition = { name: "met", waits: async () => [] };
const ready = { conditions: [met] };
const NEWER = "9f1c2e0b6d4a8f3e5c7b9a1d2e4f6a8c0b2d4e6f";

describe("pr:merge", () => {
  it("merges a ready PR on the commit it checked, and prints one line for chat", async () => {
    const merger = mergerStandIn();

    const { code, printed } = await ranPrMerge(["#319"], standIn(), merger, ready);

    expect(merger.merged).toEqual([
      {
        pr: 319,
        commit: LAST_COMMIT,
        subject: "pr:merge checks a PR, then merges it (#319)",
        body: "npm run pr:merge merges a ready PR (#319)",
      },
    ]);
    expect(printed).toBe("Merged #319 at 43d59a8: pr:merge checks a PR, then merges it");
    expect(code).toBe(0);
  });

  it("doesn't merge a PR that isn't ready, and says what it waits for", async () => {
    const merger = mergerStandIn();
    const waiting: Condition = { name: "ci", waits: async () => ["CI to finish on 43d59a8"] };

    const { code, printed } = await ranPrMerge(["319"], standIn(), merger, {
      conditions: [waiting],
    });

    expect(printed).toBe("#319 at 43d59a8 waits for:\n- CI to finish on 43d59a8\nNot merged.");
    expect(code).toBe(1);
    expect(merger.merged).toEqual([]);
  });

  it("fails the merge when a commit was pushed after the check", async () => {
    const merger = mergerStandIn(NEWER);

    const { code, printed } = await ranPrMerge(["319"], standIn(), merger, ready);

    expect(printed).toBe(
      "#319 at 43d59a8: not merged: GraphQL: Head branch was modified. " +
        "Review and try the merge again. (mergePullRequest)",
    );
    expect(code).toBe(5);
    expect(merger.merged).toEqual([]);
  });

  it("counts a merge GitHub made even when gh failed afterwards", async () => {
    const github = standIn();
    let reads = 0;
    const merged = {
      ...github,
      async pullRequest(pr: number) {
        reads++;
        return reads === 1
          ? github.pullRequest(pr)
          : { commit: LAST_COMMIT, state: "merged" as const, branch: HEAD_BRANCH };
      },
    };
    const merger: PrMerger = {
      editBody: async () => {},
      async merge() {
        throw new GithubError("failed to delete local branch m13-319-pr-merge", false);
      },
    };

    const { code, printed } = await ranPrMerge(["319"], merged, merger, ready);

    expect(printed).toBe(
      "Merged #319 at 43d59a8: pr:merge checks a PR, then merges it\n" +
        "(gh said afterwards: failed to delete local branch m13-319-pr-merge)",
    );
    expect(code).toBe(0);
  });

  // gh failed and the PR couldn't be read afterwards either: GitHub may have merged.
  it("says the outcome is unknown when the PR can't be read after gh failed", async () => {
    const github = standIn();
    let reads = 0;
    const unreadable = {
      ...github,
      async pullRequest(pr: number) {
        reads++;
        if (reads === 1) return github.pullRequest(pr);
        throw new GithubError("gh: HTTP 502", false);
      },
    };
    const merger: PrMerger = {
      editBody: async () => {},
      async merge() {
        throw new GithubError("gh: connection reset", false);
      },
    };

    const { code, printed } = await ranPrMerge(["319"], unreadable, merger, ready);

    expect(printed).toBe(
      "#319 at 43d59a8: merged or not is unknown: gh failed (gh: connection reset) and " +
        "the PR couldn't be read afterwards (gh: HTTP 502); look at the PR on GitHub " +
        "before running pr:merge again",
    );
    expect(code).toBe(6);
  });

  it("says a PR closed or merged elsewhere wasn't merged by this run", async () => {
    const github = standIn();
    let reads = 0;
    const closed = {
      ...github,
      async pullRequest(pr: number) {
        reads++;
        return reads === 1
          ? github.pullRequest(pr)
          : { commit: LAST_COMMIT, state: "closed" as const, branch: HEAD_BRANCH };
      },
    };
    const merger: PrMerger = {
      editBody: async () => {},
      async merge() {
        throw new GithubError("GraphQL: Pull request is closed (mergePullRequest)", false);
      },
    };

    const { code, printed } = await ranPrMerge(["319"], closed, merger, ready);

    expect(printed).toBe(
      "#319 at 43d59a8: not merged by this run, and the PR is now closed: " +
        "GraphQL: Pull request is closed (mergePullRequest)",
    );
    expect(code).toBe(3);
  });

  it("writes the squash message: the title, then the branch's commit subjects", async () => {
    const merger = mergerStandIn();
    const github = standIn({
      wording: {
        title: "Search: the set word",
        body: "Closes #210",
        commits: [
          { message: "e: finds a card by its set code (#210)", parents: 1 },
          { message: "Merge remote-tracking branch 'origin/main' into m9-210", parents: 2 },
          { message: "e: an unknown set code warns (#210)", parents: 1 },
        ],
      },
    });

    await ranPrMerge(["212"], github, merger, ready);

    expect(merger.merged).toEqual([
      expect.objectContaining({
        subject: "Search: the set word (#212)",
        body: "e: finds a card by its set code (#210)\ne: an unknown set code warns (#210)",
      }),
    ]);
  });

  // PR #340's commits as GitHub lists them: bdf5f80 has two parents but carries
  // the ticket's work under a subject of its own, so only git's own merge
  // subjects ("Merge …") are left out.
  it("leaves out only the merges of main that carry git's own merge subject", async () => {
    const merger = mergerStandIn();
    const github = standIn({ wording: { ...PR_340, body: "Closes #331" } });

    await ranPrMerge(["340"], github, merger, ready);

    expect(merger.merged).toEqual([
      expect.objectContaining({
        body:
          "pr:ready waits until each outside reviewer has read the PR and every finding " +
          "of theirs has a reply from us (#331)\n" +
          "pr:ready waits while an outside review of the last commit is still running, and " +
          "drops a Greptile review of a commit no longer in the PR (#331)\n" +
          "pr:ready lets an older review of ours stand once an outside reviewer has read " +
          "the PR's last commit (#331)\n\n" +
          // Who built it reaches main, as GitHub's own squash would carry it: each
          // co-author once, first seen first, merges of main included.
          "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\n" +
          "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>",
      }),
    ]);
  });

  it("names a co-author once whatever the capitals of the whole line", async () => {
    const merger = mergerStandIn();
    const github = standIn({
      wording: {
        title: "Search: the set word",
        body: "Closes #210",
        commits: [
          { message: "a (#210)\n\nco-authored-by: Ana <ana@example.com>", parents: 1 },
          { message: "b (#210)\n\nCo-Authored-By: Ana <ana@example.com>", parents: 1 },
          { message: "c (#210)\n\nCO-AUTHORED-BY: Ben <ben@example.com>", parents: 1 },
          { message: "d (#210)\n\nCo-Authored-By: ANA <ANA@example.com>", parents: 1 },
        ],
      },
    });

    await ranPrMerge(["212"], github, merger, ready);

    expect(merger.merged).toEqual([
      expect.objectContaining({
        body:
          "a (#210)\nb (#210)\nc (#210)\nd (#210)\n\n" +
          "co-authored-by: Ana <ana@example.com>\nCO-AUTHORED-BY: Ben <ben@example.com>",
      }),
    ]);
  });

  it("refuses a wrong argument, a closed PR and an unreadable GitHub without merging", async () => {
    const merger = mergerStandIn();

    expect(await ranPrMerge(["main"], standIn(), merger, ready)).toEqual({
      code: 2,
      printed: "Usage: npm run pr:merge <PR number> [reviewer-out <reviewer>]... | [merge-anyway]",
    });
    expect(await ranPrMerge(["307"], standIn({ state: "merged" }), merger, ready)).toEqual({
      code: 3,
      printed: "#307 at 43d59a8: already merged, so there is nothing to check",
    });
    expect(await ranPrMerge(["319"], standIn({ failing: "gh: HTTP 502" }), merger)).toEqual({
      code: 4,
      printed: "Couldn't read GitHub: gh: HTTP 502",
    });
    expect(merger.merged).toEqual([]);
  });

  // #375: one reader of a PR number for the four PR tools.
  it("takes 329 or #329, and refuses 0 and a number too long to hold exactly without asking GitHub", async () => {
    for (const arg of ["319", "#319"]) {
      const { code, printed } = await ranPrMerge([arg], standIn(), mergerStandIn(), ready);
      expect(printed).toBe("Merged #319 at 43d59a8: pr:merge checks a PR, then merges it");
      expect(code).toBe(0);
    }
    for (const arg of ["0", "12345678901234567890"]) {
      const github = standIn();
      const merger = mergerStandIn();
      const { code, printed } = await ranPrMerge([arg], github, merger, ready);
      expect(printed).toBe(
        "Usage: npm run pr:merge <PR number> [reviewer-out <reviewer>]... | [merge-anyway]",
      );
      expect(github.asked).toEqual([]);
      expect(merger.merged).toEqual([]);
      expect(code).toBe(2);
    }
  });

  // #321: GitHub deletes the remote branch, pr:merge's tidy the local ones.
  it("asks gh for a squash that names the checked commit", async () => {
    const calls: string[][] = [];
    const merger = githubMerger((args) => {
      calls.push(args);
      return "";
    });

    await merger.merge(319, { commit: LAST_COMMIT, subject: "Title (#319)", body: "a\nb" });

    expect(calls).toEqual([
      [
        ...["pr", "merge", "319", "--squash"],
        ...["--match-head-commit", LAST_COMMIT, "--subject", "Title (#319)", "--body", "a\nb"],
      ],
    ]);
  });

  it("reads each commit's message and how many parents it has", async () => {
    const github = githubReader(([, path]) => {
      if (path === "repos/{owner}/{repo}/pulls/212")
        return JSON.stringify({ title: "Search: the set word", body: null });
      if (path === "repos/{owner}/{repo}/pulls/212/commits?per_page=100&page=1")
        return JSON.stringify([
          { commit: { message: "e: finds a set (#210)\n\nLonger.\n" }, parents: [{}] },
          { commit: { message: "Merge branch 'main' into m9-210" }, parents: [{}, {}] },
        ]);
      throw new Error(`no answer for ${path}`);
    });

    expect(await github.wording(212)).toEqual({
      title: "Search: the set word",
      body: "",
      commits: [
        { message: "e: finds a set (#210)\n\nLonger.\n", parents: 1 },
        { message: "Merge branch 'main' into m9-210", parents: 2 },
      ],
    });
  });

  it("passes on gh's first line when GitHub refuses the merge", async () => {
    const merger = githubMerger(() => {
      throw Object.assign(new Error("Command failed"), {
        stderr: "GraphQL: Head branch was modified. (mergePullRequest)\nmore\n",
      });
    });

    await expect(
      merger.merge(319, { commit: LAST_COMMIT, subject: "s", body: "b" }),
    ).rejects.toThrow("GraphQL: Head branch was modified. (mergePullRequest)");
  });
});
