import { describe, expect, it } from "vitest";
import { GithubError } from "@/tools/pr-check/github";
import { githubMerger } from "@/tools/pr-check/merge";
import { npmTook } from "@/tools/pr-check/merge-flags";
import type { CheckRun, Condition, PrComment } from "@/tools/pr-check/types";
import {
  type Facts,
  LAST_COMMIT,
  mergerStandIn,
  ranPrMerge,
  standIn,
  WORDING,
} from "./pr-check/stand-in";

// pr:merge's two flags (#320; spec #311, "The check-and-merge script" and "A
// reviewer that can't review"), through its run function with stand-ins.
const NEWER = "9f1c2e0b6d4a8f3e5c7b9a1d2e4f6a8c0b2d4e6f";
const EARLIER = "2b7e4d1c9a0f3e5d7b6a8c1e2f4d6b8a0c2e4f6a";
const waiting: Condition = { name: "ci", waits: async () => ["CI to finish on 43d59a8"] };
const ANYWAY =
  "Merge anyway: Ronny said in chat to merge this at 43d59a8 without pr:merge's readiness check.";
const GREPTILE_OUT =
  "Reviewer out: Greptile couldn't review this PR; it merges on CodeRabbit's review and our own.";
const GREPTILE_OUT_DOC =
  "Reviewer out: Greptile couldn't review this PR; it merges on CodeRabbit's review alone, " +
  "as a doc PR needs no review of ours.";

describe("pr:merge merge-anyway", () => {
  it("merges a PR that isn't ready, after adding the override line to its body", async () => {
    const merger = mergerStandIn();

    const { code, printed } = await ranPrMerge(["319", "merge-anyway"], standIn(), merger, {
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
      ["319", "merge-anyway"],
      standIn({ changedFiles: ["src/a.ts"] }),
      merger,
    );

    expect(code).toBe(0);
    expect(merger.merged).toHaveLength(1);
  });

  it("adds the line once when run again after a failed merge", async () => {
    const merger = mergerStandIn();
    const github = standIn({ wording: { ...WORDING, body: `${WORDING.body}\n\n${ANYWAY}\n` } });

    await ranPrMerge(["319", "merge-anyway"], github, merger, { conditions: [waiting] });

    expect(merger.edited).toEqual([]);
    expect(merger.merged).toHaveLength(1);
  });
});

describe("pr:merge reviewer-out", () => {
  // A ticket PR that CI passed, CodeRabbit read and Sol read; Greptile never did.
  const facts = {
    changedFiles: ["src/tools/pr-merge.ts"],
    checkRuns: [ci(), coderabbitFinished()],
    comments: [prComment(`Our review: Sol read ${LAST_COMMIT}`)],
  };

  it("merges without Greptile, after adding its line to the body", async () => {
    const merger = mergerStandIn();

    const { code, printed } = await ranPrMerge(
      ["319", "reviewer-out", "Greptile"],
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

    const { code, printed } = await ranPrMerge(["319", "reviewer-out", "greptile"], github, merger);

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

    const { code, printed } = await ranPrMerge(["319", "reviewer-out", "Greptile"], github, merger);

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
      ["319", "reviewer-out", "Greptile", "reviewer-out", "CodeRabbit"],
      github,
      merger,
    );

    expect(merger.edited).toEqual([
      {
        pr: 319,
        body:
          `${WORDING.body}\n\n` +
          "Reviewer out: Greptile and CodeRabbit couldn't review this PR; it merges on our own " +
          "review alone.",
      },
    ]);
    expect(merger.merged).toHaveLength(1);
  });
});

describe("pr:merge flags, what neither skips", () => {
  const flags = [["merge-anyway"], ["reviewer-out", "Greptile"]];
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
          "Review and try the merge again. (mergePullRequest)\n" +
          "The PR's body is back as it was before this run.",
      );
      expect(code).toBe(5);
      expect(merger.merged).toEqual([]);
    });
  }

  it("refuses an unknown reviewer, a missing name and both flags at once", async () => {
    const merger = mergerStandIn();
    const usage = (args: string[]) => ranPrMerge(args, standIn(ready), merger);

    for (const args of [
      ["319", "reviewer-out", "Sol"],
      ["319", "reviewer-out"],
      ["319", "reviewer-out", "Greptile", "reviewer-out", "greptile"],
      ["319", "merge-anyway", "reviewer-out", "Greptile"],
      ["319", "merge-anyway", "merge-anyway"],
    ])
      expect((await usage(args)).code).toBe(2);
    expect((await usage(["319", "reviewer-out", "Sol"])).printed).toContain(
      "reviewer-out takes one of: Greptile, CodeRabbit",
    );
    expect(merger.edited).toEqual([]);
    expect(merger.merged).toEqual([]);
  });

  it("doesn't merge when the line can't be written into the body", async () => {
    const merger = mergerStandIn();
    merger.editBody = async () => {
      throw new GithubError("gh: HTTP 403", false);
    };

    const { code, printed } = await ranPrMerge(["319", "merge-anyway"], standIn(), merger);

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

describe("pr:merge flags, as typed through npm", () => {
  it("takes the dashed spellings too, as given after npm's --", async () => {
    const merger = mergerStandIn();

    const { code } = await ranPrMerge(["319", "--merge-anyway"], standIn(), merger, {
      conditions: [waiting],
    });

    expect(code).toBe(0);
    expect(merger.edited).toEqual([{ pr: 319, body: `${WORDING.body}\n\n${ANYWAY}` }]);
  });

  it("refuses a run whose dashed flag npm took as its own option", async () => {
    const merger = mergerStandIn();

    // `npm run pr:merge 319 --merge-anyway`: npm keeps the flag, the script sees 319.
    const { code, printed } = await ranPrMerge(["319"], standIn(), merger, {
      npmTook: ["merge-anyway"],
    });

    expect(printed).toBe(
      "Usage: npm run pr:merge <PR number> [reviewer-out <reviewer>]... | [merge-anyway]\n" +
        "npm took --merge-anyway as its own option, so pr:merge never saw it: " +
        "write merge-anyway, without the dashes",
    );
    expect(code).toBe(2);
    expect(merger.edited).toEqual([]);
    expect(merger.merged).toEqual([]);
  });

  it("reads which options npm took from its environment", () => {
    expect(npmTook({ npm_config_merge_anyway: "true", npm_config_reviewer_out: "true" })).toEqual([
      "merge-anyway",
      "reviewer-out",
    ]);
    expect(npmTook({ npm_config_cache: "/home/x/.npm" })).toEqual([]);
  });
});

describe("pr:merge flags, the line in the body", () => {
  const ticket = {
    changedFiles: ["src/tools/pr-merge.ts"],
    checkRuns: [ci(), coderabbitFinished()],
    comments: [prComment(`Our review: Sol read ${LAST_COMMIT}`)],
  };

  it("replaces an earlier line of the same kind, written at another commit", async () => {
    const stale =
      "Merge anyway: Ronny said in chat to merge this at 2b7e4d1 without pr:merge's readiness check.";
    const { github, merger } = linked({
      wording: { ...WORDING, body: `${WORDING.body}\n\n${stale}\n\n${GREPTILE_OUT}` },
    });

    await ranPrMerge(["319", "merge-anyway"], github, merger, { conditions: [waiting] });

    expect(merger.edited).toEqual([
      { pr: 319, body: `${WORDING.body}\n\n${ANYWAY}\n\n${GREPTILE_OUT}` },
    ]);
  });

  it("replaces an earlier reviewer-out line naming other reviewers", async () => {
    const both =
      "Reviewer out: Greptile and CodeRabbit couldn't review this PR; it merges on our own " +
      "review alone.";
    const { github, merger } = linked({
      ...ticket,
      wording: { ...WORDING, body: `${WORDING.body}\n\n${both}` },
    });

    await ranPrMerge(["319", "reviewer-out", "Greptile"], github, merger);

    expect(merger.edited).toEqual([{ pr: 319, body: `${WORDING.body}\n\n${GREPTILE_OUT}` }]);
  });

  it("writes onto the body as read just before writing", async () => {
    const merger = mergerStandIn();
    const reader = standIn();
    const bodies = [WORDING.body, `${WORDING.body}\n\nEdited during the check.`];
    const github = { ...reader, wording: async () => ({ ...WORDING, body: bodies.shift()! }) };

    // The closing-words condition reads the body first; the write reads it again.
    await ranPrMerge(["319", "reviewer-out", "Greptile"], github, merger, {
      conditions: [{ name: "reads", waits: async () => (await github.wording(), []) }],
    });

    expect(merger.edited).toEqual([
      { pr: 319, body: `${WORDING.body}\n\nEdited during the check.\n\n${GREPTILE_OUT_DOC}` },
    ]);
  });

  it("puts the body back when the merge is refused and the PR is still open", async () => {
    const { github, merger } = linked({}, NEWER);

    const { code, printed } = await ranPrMerge(["319", "merge-anyway"], github, merger, {
      conditions: [waiting],
    });

    expect(code).toBe(5);
    expect(printed).toContain("The PR's body is back as it was before this run.");
    expect(merger.edited.at(-1)).toEqual({ pr: 319, body: WORDING.body });
  });

  it("puts back the earlier line it replaced", async () => {
    const stale =
      "Merge anyway: Ronny said in chat to merge this at 2b7e4d1 without pr:merge's readiness check.";
    const before = `${WORDING.body}\n\n${stale}\n`;
    const { github, merger } = linked({ wording: { ...WORDING, body: before } }, NEWER);

    await ranPrMerge(["319", "merge-anyway"], github, merger, { conditions: [waiting] });

    expect(merger.edited.at(-1)).toEqual({ pr: 319, body: before });
  });

  it("says the line is still in the body when putting it back fails", async () => {
    const { github, merger } = linked({}, NEWER);
    const write = merger.editBody;
    let writes = 0;
    merger.editBody = async (pr, body) => {
      if (++writes > 1) throw new GithubError("gh: HTTP 502", false);
      await write(pr, body);
    };

    const { code, printed } = await ranPrMerge(["319", "merge-anyway"], github, merger, {
      conditions: [waiting],
    });

    expect(code).toBe(5);
    expect(printed).toContain(
      `The PR's body couldn't be put back (gh: HTTP 502), so it still has this line: ${ANYWAY}`,
    );
  });

  it("says the line is still in the body when the outcome is unknown", async () => {
    const { github, merger } = linked({}, NEWER);
    let reads = 0;
    const read = github.pullRequest;
    github.pullRequest = async (pr) => {
      if (++reads > 1) throw new GithubError("gh: connection reset", false);
      return read(pr);
    };

    const { code, printed } = await ranPrMerge(["319", "merge-anyway"], github, merger, {
      conditions: [waiting],
    });

    expect(code).toBe(6);
    expect(printed).toContain(`The PR's body still has this line: ${ANYWAY}`);
  });

  it("leaves the body alone after a refused merge it didn't change", async () => {
    const { github, merger } = linked(
      { wording: { ...WORDING, body: `${WORDING.body}\n\n${ANYWAY}` } },
      NEWER,
    );

    const { printed } = await ranPrMerge(["319", "merge-anyway"], github, merger, {
      conditions: [waiting],
    });

    expect(merger.edited).toEqual([]);
    expect(printed).not.toContain("body");
  });

  it("leaves a line quoted in a code block alone and adds its own below the body", async () => {
    const quoted = [
      "The line reads like this:",
      "```",
      "Merge anyway: Ronny said in chat to merge this at 2b7e4d1 without pr:merge's readiness check.",
      "```",
      "~~~text",
      GREPTILE_OUT,
      "~~~",
    ].join("\n");
    const { github, merger } = linked({ wording: { ...WORDING, body: quoted } });

    await ranPrMerge(["319", "merge-anyway"], github, merger, { conditions: [waiting] });

    expect(merger.edited).toEqual([{ pr: 319, body: `${quoted}\n\n${ANYWAY}` }]);
  });

  it("leaves a line of prose that starts with a flag's words alone", async () => {
    const prose = `${WORDING.body}\n\nReviewer out: options are described below.\n\nMore words.`;
    const { github, merger } = linked({ ...ticket, wording: { ...WORDING, body: prose } });

    await ranPrMerge(["319", "reviewer-out", "Greptile"], github, merger);

    expect(merger.edited).toEqual([{ pr: 319, body: `${prose}\n\n${GREPTILE_OUT}` }]);
  });

  it("takes its untouched line out after a refused merge, keeping edits made elsewhere", async () => {
    const { github, merger } = linked({}, NEWER);
    const write = merger.editBody;
    let writes = 0;
    // Someone edits the heading between pr:merge's write and its put-back.
    merger.editBody = async (pr, body) =>
      write(pr, ++writes === 1 ? body.replace("## Summary", "## Summary, edited") : body);

    const { printed } = await ranPrMerge(["319", "merge-anyway"], github, merger, {
      conditions: [waiting],
    });

    expect(merger.edited.at(-1)).toEqual({
      pr: 319,
      body: WORDING.body.replace("## Summary", "## Summary, edited"),
    });
    expect(printed).toContain("pr:merge's line is out of the PR's body again");
  });

  it("leaves the line alone when someone edited it before the put-back", async () => {
    const { github, merger } = linked({}, NEWER);
    const edited = "Merge anyway: Ronny, check this one first.";
    const write = merger.editBody;
    // Someone edits pr:merge's line between its write and its put-back.
    merger.editBody = async (pr, body) => write(pr, body.replace(ANYWAY, edited));

    const { code, printed } = await ranPrMerge(["319", "merge-anyway"], github, merger, {
      conditions: [waiting],
    });

    expect(code).toBe(5);
    expect(merger.edited).toEqual([{ pr: 319, body: `${WORDING.body}\n\n${edited}` }]);
    expect(printed).toContain(
      "pr:merge's line isn't in the PR's body as this run wrote it any more, so the body is left as it is.",
    );
  });

  it("leaves an edited line alone even when the edit still fits the line's form", async () => {
    const { github, merger } = linked(ticket, NEWER);
    const edited =
      "Reviewer out: Greptile couldn't review this PR; it merges only after Ronny confirms the remaining review.";
    const write = merger.editBody;
    merger.editBody = async (pr, body) => write(pr, body.replace(GREPTILE_OUT, edited));

    const { code, printed } = await ranPrMerge(
      ["319", "reviewer-out", "Greptile"],
      github,
      merger,
      {
        conditions: [],
      },
    );

    expect(code).toBe(5);
    expect(merger.edited).toEqual([{ pr: 319, body: `${WORDING.body}\n\n${edited}` }]);
    expect(printed).toContain("so the body is left as it is.");
  });

  it("leaves an edited line alone when the body also quotes the written line in a code block", async () => {
    const quoted = `${WORDING.body}\n\n\`\`\`\n${GREPTILE_OUT}\n\`\`\``;
    const { github, merger } = linked({ ...ticket, wording: { ...WORDING, body: quoted } }, NEWER);
    const edited =
      "Reviewer out: Greptile couldn't review this PR; it merges only after Ronny confirms the remaining review.";
    const write = merger.editBody;
    merger.editBody = async (pr, body) =>
      write(pr, body.replace(`\n\n${GREPTILE_OUT}`, `\n\n${edited}`));

    const { code } = await ranPrMerge(["319", "reviewer-out", "Greptile"], github, merger, {
      conditions: [],
    });

    expect(code).toBe(5);
    expect(merger.edited).toEqual([{ pr: 319, body: `${quoted}\n\n${edited}` }]);
  });

  it("on a doc PR, names the other reviewer's review alone", async () => {
    const { github, merger } = linked({
      ...ticket,
      changedFiles: ["docs/agents/pull-requests.md"],
    });

    await ranPrMerge(["319", "reviewer-out", "Greptile"], github, merger);

    expect(merger.edited).toEqual([{ pr: 319, body: `${WORDING.body}\n\n${GREPTILE_OUT_DOC}` }]);
  });

  it("on a doc PR with both reviewers out, says it merges with no review", async () => {
    const { github, merger } = linked({ checkRuns: [ci()] });

    await ranPrMerge(
      ["319", "reviewer-out", "Greptile", "reviewer-out", "CodeRabbit"],
      github,
      merger,
    );

    expect(merger.edited).toEqual([
      {
        pr: 319,
        body:
          `${WORDING.body}\n\nReviewer out: Greptile and CodeRabbit couldn't review this PR; ` +
          "it merges with no review, as a doc PR needs none of ours.",
      },
    ]);
    expect(merger.merged).toHaveLength(1);
  });
});

/** A reader and merger sharing one body: what editBody writes, wording reads back. */
function linked(facts: Facts, head = LAST_COMMIT) {
  const reader = standIn(facts);
  const merger = mergerStandIn(head);
  let body = (facts.wording ?? WORDING).body;
  const github = { ...reader, wording: async () => ({ ...(facts.wording ?? WORDING), body }) };
  const record = merger.editBody;
  merger.editBody = async (pr, written) => {
    await record(pr, written);
    body = written;
  };
  return { github, merger };
}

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
