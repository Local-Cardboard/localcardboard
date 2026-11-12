import { describe, expect, it } from "vitest";
import { ourReview as joined, ourReviewCondition } from "@/tools/pr-check/conditions/our-review";
import { LAST_COMMIT, prComment, ranPrReady, standIn } from "./stand-in";

// Our own review (src/tools/pr-check/conditions/our-review.ts), through pr:ready's
// run function: a ticket PR needs a review of ours recorded, and one naming the last
// commit whenever no outside reviewer has read that commit; a doc PR needs none.
const OLDER = "9f1c2e7b5a3d4c6e8f0a1b2c3d4e5f6a7b8c9d0e";
const TICKET = ["src/tools/pr-ready.ts", "test/pr-ready.test.ts", "docs/agents/pull-requests.md"];

/** The condition, with the outside reviewers having last read these commits. */
const ourReview = (outsideRead: string[] = []) => [ourReviewCondition(async () => outsideRead)];
const ours = (body: string) => prComment("lcb-claude[bot]", body);

describe("pr:ready, our own review", () => {
  it("waits on a ticket PR with no review of ours recorded", async () => {
    const github = standIn({ changedFiles: TICKET, comments: [] });

    const { code, printed } = await ranPrReady(["329"], github, { conditions: ourReview() });

    expect(printed).toBe(
      "#329 at 43d59a8 waits for:\n" +
        `- a review of ours of 43d59a8, recorded on the PR as "Our review: Sol read ${LAST_COMMIT}"`,
    );
    expect(code).toBe(1);
  });

  it("waits when ours read an older commit and no outside reviewer has read the last", async () => {
    const github = standIn({
      changedFiles: TICKET,
      comments: [ours(`Our review: Sol read ${OLDER}\n\nNo findings.`)],
    });

    const { printed } = await ranPrReady(["329"], github, { conditions: ourReview([OLDER]) });

    expect(printed).toBe(
      "#329 at 43d59a8 waits for:\n" +
        "- a review of ours of 43d59a8: ours last read 9f1c2e7, and no outside reviewer has read 43d59a8; " +
        `recorded on the PR as "Our review: Sol read ${LAST_COMMIT}"`,
    );
  });

  it("is met by a review of ours naming the last commit, by Sol or a fresh Claude thread", async () => {
    for (const record of [
      `Our review: Sol read ${LAST_COMMIT}`,
      `Our review: a fresh Claude thread read ${LAST_COMMIT}\r\nTwo findings, both fixed.`,
    ]) {
      const github = standIn({
        changedFiles: TICKET,
        comments: [ours(`Our review: Sol read ${OLDER}`), ours(record)],
      });

      const { code, printed } = await ranPrReady(["329"], github, { conditions: ourReview() });

      expect(printed).toBe("#329 at 43d59a8: ready");
      expect(code).toBe(0);
    }
  });

  it("takes the commit in a record in capitals too, as some tools print it", async () => {
    const github = standIn({
      changedFiles: TICKET,
      comments: [ours(`Our review: Sol read ${LAST_COMMIT.toUpperCase()}`)],
    });

    expect((await ranPrReady(["329"], github, { conditions: ourReview() })).printed).toBe(
      "#329 at 43d59a8: ready",
    );
  });

  it("is met by an older review of ours once an outside reviewer has read the last commit", async () => {
    const github = standIn({
      changedFiles: TICKET,
      comments: [ours(`Our review: Sol read ${OLDER}`)],
    });

    const { printed } = await ranPrReady(["329"], github, {
      conditions: ourReview([OLDER, LAST_COMMIT]),
    });

    expect(printed).toBe("#329 at 43d59a8: ready");
  });

  it("needs no review of ours on a doc PR, only Markdown changed", async () => {
    const github = standIn({ changedFiles: ["CLAUDE.md", "docs/adr/0082-models.md"] });

    const { printed } = await ranPrReady(["337"], github, { conditions: ourReview() });

    expect(printed).toBe("#337 at 43d59a8: ready");
  });

  it("counts only records by our bot whose first line has the fixed form", async () => {
    const github = standIn({
      changedFiles: ["README.md", "src/tools/pr-ready.ts"],
      comments: [
        prComment("coderabbitai[bot]", `Our review: Sol read ${LAST_COMMIT}`),
        prComment("someone-else", `Our review: Sol read ${LAST_COMMIT}`),
        ours(`Sol reviewed this.\nOur review: Sol read ${LAST_COMMIT}`),
        ours(`Our review: Sol read ${LAST_COMMIT.slice(0, 7)}`),
        ours(`Our review: Opus read ${LAST_COMMIT}`),
        ours(`> Our review: Sol read ${LAST_COMMIT}`),
      ],
    });

    const { printed } = await ranPrReady(["329"], github, { conditions: ourReview() });

    expect(printed).toContain("a review of ours of 43d59a8, recorded on the PR as");
  });

  // With the command's own list of conditions, so taking this one or behind-main out
  // of the list (src/tools/pr-check/conditions.ts) fails a test.
  it("is checked by the command itself, as is a PR behind main", async () => {
    const github = standIn({
      changedFiles: TICKET,
      mainChanged: { files: ["src/tools/pr-ready.ts"], complete: true },
    });

    const { code, printed } = await ranPrReady(["329"], github);

    expect(printed).toContain("- a review of ours of 43d59a8");
    expect(printed).toContain(
      "- main merged into the branch: main has changed src/tools/pr-ready.ts",
    );
    expect(code).toBe(1);
  });
});

// #331 joined to #317: what the outside reviewers last read comes from their own
// reads (src/tools/pr-check/reviewers.ts), not from the test.
describe("pr:ready, our own review against what the outside reviewers read", () => {
  /** Greptile's summary comment, its footer naming the commit it last read. */
  const greptileRead = (commit: string) =>
    prComment(
      "greptile-apps[bot]",
      "<!-- greptile_summary -->\n\n<sub>Reviews (2) · Last reviewed commit: " +
        `["A commit"](https://github.com/local-cardboard/localcardboard/commit/${commit})</sub>`,
    );
  /** CodeRabbit's check on a commit it finished reviewing. */
  const coderabbitFinished = {
    name: "CodeRabbit",
    app: "coderabbitai",
    status: "completed",
    conclusion: "success",
    startedAt: "2026-11-12T17:10:00Z",
    title: "Finished",
  };
  const run = (github: ReturnType<typeof standIn>) =>
    ranPrReady(["329"], github, { conditions: [joined] });

  it("is met by an older review of ours once Greptile has read the last commit", async () => {
    const github = standIn({
      changedFiles: TICKET,
      commits: [OLDER, LAST_COMMIT],
      comments: [ours(`Our review: Sol read ${OLDER}`), greptileRead(LAST_COMMIT)],
    });

    expect((await run(github)).printed).toBe("#329 at 43d59a8: ready");
  });

  it("is met by an older review of ours once CodeRabbit has read the last commit", async () => {
    const github = standIn({
      changedFiles: TICKET,
      commits: [OLDER, LAST_COMMIT],
      checkRuns: [coderabbitFinished],
      comments: [ours(`Our review: Sol read ${OLDER}`), greptileRead(OLDER)],
    });

    expect((await run(github)).printed).toBe("#329 at 43d59a8: ready");
  });

  it("waits when every outside reviewer last read an earlier commit than the last", async () => {
    const github = standIn({
      changedFiles: TICKET,
      commits: [OLDER, LAST_COMMIT],
      checkRunsOn: { [OLDER]: [coderabbitFinished] },
      comments: [ours(`Our review: Sol read ${OLDER}`), greptileRead(OLDER)],
    });

    const { code, printed } = await run(github);

    expect(printed).toBe(
      "#329 at 43d59a8 waits for:\n" +
        "- a review of ours of 43d59a8: ours last read 9f1c2e7, and no outside reviewer has read 43d59a8; " +
        `recorded on the PR as "Our review: Sol read ${LAST_COMMIT}"`,
    );
    expect(code).toBe(1);
  });

  it("still needs some review of ours when an outside reviewer has read the last commit", async () => {
    const github = standIn({
      changedFiles: TICKET,
      commits: [OLDER, LAST_COMMIT],
      checkRuns: [coderabbitFinished],
      comments: [greptileRead(LAST_COMMIT)],
    });

    expect((await run(github)).printed).toBe(
      "#329 at 43d59a8 waits for:\n" +
        `- a review of ours of 43d59a8, recorded on the PR as "Our review: Sol read ${LAST_COMMIT}"`,
    );
  });
});
