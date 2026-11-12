import { describe, expect, it } from "vitest";
import { ourReviewCondition } from "@/tools/pr-check/conditions/our-review";
import { GithubError } from "@/tools/pr-check/github";
import { LAST_COMMIT, mergerStandIn, prComment, ranPrMerge, ranPrReady, standIn } from "./stand-in";

// #361: pr:ready counts Sol's reads of a PR (src/tools/pr-check/sol-reads.ts) and,
// past the cap of three, says so after its other lines. The line is a note: the
// verdict, and pr:merge, are the same whatever the count.
const OLDER = "9f1c2e7b5a3d4c6e8f0a1b2c3d4e5f6a7b8c9d0e";
const TICKET = ["src/tools/pr-ready.ts", "test/pr-ready.test.ts"];
const ourReview = [ourReviewCondition(async () => [])];
const ours = (body: string) => prComment("lcb-claude[bot]", body);
const solRead = (commit: string) => ours(`Our review: Sol read ${commit}\n\nNo findings.`);

describe("pr:ready, Sol's reads of a PR", () => {
  it("prints nothing extra with three of Sol's records or fewer", async () => {
    // A fresh Claude thread's record isn't one of Sol's reads.
    const github = standIn({
      changedFiles: TICKET,
      comments: [
        solRead(OLDER),
        solRead(OLDER),
        ours(`Our review: a fresh Claude thread read ${OLDER}`),
        solRead(LAST_COMMIT),
      ],
    });

    const { code, printed } = await ranPrReady(["361"], github, { conditions: ourReview });

    expect(printed).toBe("#361 at 43d59a8: ready");
    expect(code).toBe(0);
  });

  it("says so after a fourth, and the PR is still ready, and merges", async () => {
    const facts = {
      changedFiles: TICKET,
      comments: [solRead(OLDER), solRead(OLDER), solRead(OLDER), solRead(LAST_COMMIT)],
    };

    const { code, printed } = await ranPrReady(["361"], standIn(facts), {
      conditions: ourReview,
    });

    expect(printed).toBe("#361 at 43d59a8: ready\nSol has read this PR 4 times; the cap is three");
    expect(code).toBe(0);

    // It holds nothing: pr:merge merges the same PR.
    const merger = mergerStandIn();
    const merged = await ranPrMerge(["361"], standIn(facts), merger, { conditions: ourReview });
    expect(merger.merged).toHaveLength(1);
    expect(merged.code).toBe(0);
  });

  it("keeps the verdict when the comments can't be read for the note", async () => {
    const github = {
      ...standIn(),
      comments: async () => {
        throw new GithubError("gh: HTTP 502 Bad Gateway", false);
      },
    };

    const { code, printed } = await ranPrReady(["361"], github, { conditions: [] });

    expect(printed).toBe("#361 at 43d59a8: ready");
    expect(code).toBe(0);
  });
});
