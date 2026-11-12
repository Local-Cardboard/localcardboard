import { describe, expect, it } from "vitest";
import { GithubError } from "@/tools/pr-check/github";
import { githubMerger } from "@/tools/pr-check/merge";
import type { CheckRun, Condition, PrComment } from "@/tools/pr-check/types";
import { LAST_COMMIT, mergerStandIn, ranPrMerge, standIn, WORDING } from "./pr-check/stand-in";

// pr:merge's two flags (#320; spec #311, "The check-and-merge script" and "A
// reviewer that can't review"), through its run function with stand-ins.
const NEWER = "9f1c2e0b6d4a8f3e5c7b9a1d2e4f6a8c0b2d4e6f";
const EARLIER = "2b7e4d1c9a0f3e5d7b6a8c1e2f4d6b8a0c2e4f6a";
const waiting: Condition = { name: "ci", waits: async () => ["CI to finish on 43d59a8"] };
const ANYWAY =
  "Merge anyway: merged on Ronny's word at 43d59a8, without pr:merge's readiness check.";
const GREPTILE_OUT =
  "Reviewer out: Greptile couldn't review; merged on CodeRabbit's review and our own.";

describe("pr:merge --merge-anyway", () => {
  it("merges a PR that isn't ready, after adding the override line to its body", async () => {
    const merger = mergerStandIn();

    const { code, printed } = await ranPrMerge(["319", "--merge-anyway"], standIn(), merger, {
      conditions: [waiting],
    });

    expect(merger.edited).toEqual([{ pr: 319, body: `${WORDING.body}\n\n${ANYWAY}` }]);
    expect(merger.merged).toEqual([expect.objectContaining({ pr: 319, commit: LAST_COMMIT })]);
    expect(printed).toBe("Merged #319 at 43d59a8: pr:merge checks a PR, then merges it");
    expect(code).toBe(0);
  });

  it("skips every readiness condition, not only those it is handed", async () => {
    const merger = mergerStandIn();

    // No CI, no reviewer, no review of ours: pr:merge's own conditions all wait.
    const { code } = await ranPrMerge(
      ["319", "--merge-anyway"],
      standIn({ changedFiles: ["src/a.ts"] }),
      merger,
    );

    expect(code).toBe(0);
    expect(merger.merged).toHaveLength(1);
  });

  it("adds the line once when run again after a failed merge", async () => {
    const merger = mergerStandIn();
    const github = standIn({ wording: { ...WORDING, body: `${WORDING.body}\n\n${ANYWAY}\n` } });

    await ranPrMerge(["319", "--merge-anyway"], github, merger, { conditions: [waiting] });

    expect(merger.edited).toEqual([]);
    expect(merger.merged).toHaveLength(1);
  });
});

describe("pr:merge --reviewer-out", () => {
  // A ticket PR that CI passed, CodeRabbit read and Sol read; Greptile never did.
  const facts = {
    changedFiles: ["src/tools/pr-merge.ts"],
    checkRuns: [ci(), coderabbitFinished()],
    comments: [prComment(`Our review: Sol read ${LAST_COMMIT}`)],
  };

  it("merges without Greptile, after adding its line to the body", async () => {
    const merger = mergerStandIn();

    const { code, printed } = await ranPrMerge(
      ["319", "--reviewer-out", "Greptile"],
      standIn(facts),
      merger,
    );

    expect(merger.edited).toEqual([{ pr: 319, body: `${WORDING.body}\n\n${GREPTILE_OUT}` }]);
    expect(merger.merged).toHaveLength(1);
    expect(printed).toBe("Merged #319 at 43d59a8: pr:merge checks a PR, then merges it");
    expect(code).toBe(0);
  });

  it("still waits for Greptile without the flag", async () => {
    const { printed } = await ranPrMerge(["319"], standIn(facts), mergerStandIn());

    expect(printed).toContain("- Greptile to review the PR: no summary comment from it yet");
  });

  it("drops the named reviewer's unanswered findings, not the other's", async () => {
    const merger = mergerStandIn();
    const github = standIn({
      ...facts,
      reviewComments: [finding("greptile-apps[bot]", 11), finding("coderabbitai[bot]", 12)],
    });

    const { code, printed } = await ranPrMerge(
      ["319", "--reviewer-out", "greptile"],
      github,
      merger,
    );

    expect(printed).toBe(
      "#319 at 43d59a8 waits for:\n" +
        "- a reply from us to CodeRabbit's comment https://example.com/12\n" +
        "Not merged.",
    );
    expect(code).toBe(1);
    expect(merger.edited).toEqual([]);
    expect(merger.merged).toEqual([]);
  });

  it("still needs CI, the other reviewer and a review of ours of the last commit", async () => {
    const merger = mergerStandIn();
    const github = standIn({
      ...facts,
      commits: [EARLIER, LAST_COMMIT],
      checkRuns: [ci("failure")],
      checkRunsOn: { [EARLIER]: [coderabbitFinished()] },
      comments: [prComment(`Our review: Sol read ${EARLIER}`)],
    });

    const { code, printed } = await ranPrMerge(
      ["319", "--reviewer-out", "Greptile"],
      github,
      merger,
    );

    expect(printed).toBe(
      "#319 at 43d59a8 waits for:\n" +
        "- CI to pass on 43d59a8: it ended failure\n" +
        "- a review of ours of 43d59a8: ours last read 2b7e4d1, and no outside reviewer " +
        `has read 43d59a8; recorded on the PR as "Our review: Sol read ${LAST_COMMIT}"\n` +
        "Not merged.",
    );
    expect(code).toBe(1);
    expect(merger.merged).toEqual([]);
  });

  it("names both reviewers when both were out, and then needs our own review", async () => {
    const merger = mergerStandIn();
    const github = standIn({ ...facts, checkRuns: [ci()] });

    await ranPrMerge(
      ["319", "--reviewer-out", "Greptile", "--reviewer-out", "CodeRabbit"],
      github,
      merger,
    );

    expect(merger.edited).toEqual([
      {
        pr: 319,
        body:
          `${WORDING.body}\n\n` +
          "Reviewer out: Greptile and CodeRabbit couldn't review; merged on our own review.",
      },
    ]);
    expect(merger.merged).toHaveLength(1);
  });
});

describe("pr:merge flags, what neither skips", () => {
  const flags = [["--merge-anyway"], ["--reviewer-out", "Greptile"]];
  const ready = {
    changedFiles: ["src/tools/pr-merge.ts"],
    checkRuns: [ci(), coderabbitFinished()],
    comments: [prComment(`Our review: Sol read ${LAST_COMMIT}`)],
  };

  for (const flag of flags) {
    it(`${flag[0]}: stray closing words still refuse the merge`, async () => {
      const merger = mergerStandIn();
      const github = standIn({
        ...ready,
        wording: { ...WORDING, body: "Progress on #235. It does not close #235." },
      });

      const { code, printed } = await ranPrMerge(["319", ...flag], github, merger);

      expect(printed).toContain("no stray closing words in the body: merging would close #235");
      expect(printed).toContain("Not merged.");
      expect(code).toBe(1);
      expect(merger.edited).toEqual([]);
      expect(merger.merged).toEqual([]);
    });

    it(`${flag[0]}: a push after the check still fails the merge`, async () => {
      const merger = mergerStandIn(NEWER);

      const { code, printed } = await ranPrMerge(["319", ...flag], standIn(ready), merger);

      expect(printed).toBe(
        "#319 at 43d59a8: not merged: GraphQL: Head branch was modified. " +
          "Review and try the merge again. (mergePullRequest)",
      );
      expect(code).toBe(5);
      expect(merger.merged).toEqual([]);
    });
  }

  it("refuses an unknown reviewer, a missing name and both flags at once", async () => {
    const merger = mergerStandIn();
    const usage = (args: string[]) => ranPrMerge(args, standIn(ready), merger);

    for (const args of [
      ["319", "--reviewer-out", "Sol"],
      ["319", "--reviewer-out"],
      ["319", "--reviewer-out", "Greptile", "--reviewer-out", "greptile"],
      ["319", "--merge-anyway", "--reviewer-out", "Greptile"],
      ["319", "--merge-anyway", "--merge-anyway"],
    ])
      expect((await usage(args)).code).toBe(2);
    expect((await usage(["319", "--reviewer-out", "Sol"])).printed).toContain(
      "--reviewer-out takes one of: Greptile, CodeRabbit",
    );
    expect(merger.edited).toEqual([]);
    expect(merger.merged).toEqual([]);
  });

  it("doesn't merge when the line can't be written into the body", async () => {
    const merger = mergerStandIn();
    merger.editBody = async () => {
      throw new GithubError("gh: HTTP 403", false);
    };

    const { code, printed } = await ranPrMerge(["319", "--merge-anyway"], standIn(), merger);

    expect(printed).toBe(
      "#319: not merged: the flag's line couldn't be written into the body: gh: HTTP 403",
    );
    expect(code).toBe(4);
    expect(merger.merged).toEqual([]);
  });

  it("asks gh to replace the PR's body", async () => {
    const calls: string[][] = [];
    const merger = githubMerger((args) => {
      calls.push(args);
      return "{}";
    });

    await merger.editBody(319, "Closes #319\n\nA line.");

    expect(calls).toEqual([
      [
        "api",
        "--method",
        "PATCH",
        "repos/{owner}/{repo}/pulls/319",
        "-f",
        "body=Closes #319\n\nA line.",
      ],
    ]);
  });
});

function ci(conclusion = "success"): CheckRun {
  return {
    name: "CI",
    app: "github-actions",
    status: "completed",
    conclusion,
    startedAt: "2026-11-12T17:14:33Z",
  };
}

function coderabbitFinished(): CheckRun {
  return {
    name: "CodeRabbit",
    app: "coderabbitai",
    status: "completed",
    conclusion: "success",
    startedAt: "2026-11-12T17:15:00Z",
    title: "Finished",
  };
}

function prComment(body: string): PrComment {
  return {
    id: 1,
    author: "lcb-claude[bot]",
    body,
    createdAt: "2026-11-12T17:16:30Z",
    url: "https://example.com/1",
    inReplyTo: null,
  };
}

function finding(author: string, id: number): PrComment {
  return { ...prComment("A finding."), author, id, url: `https://example.com/${id}` };
}
