import { describe, expect, it } from "vitest";
import { readBy, reviewersRead } from "@/tools/pr-check/conditions/reviewers-read";
import {
  coderabbit as coderabbitReviewer,
  greptile,
  lastOutsideRead,
} from "@/tools/pr-check/reviewers";
import type { CheckRun, PrComment } from "@/tools/pr-check/types";
import { LAST_COMMIT, ranPrReady, standIn } from "./stand-in";

// The outside reviewers' condition (src/tools/pr-check/conditions/reviewers-read.ts),
// through pr:ready's run function: each reviewer in use has read the PR at least once.
const run = (github: ReturnType<typeof standIn>) =>
  ranPrReady(["329"], github, { conditions: [reviewersRead] });

describe("pr:ready, outside reviewers have read the PR", () => {
  it("waits for a reviewer that hasn't read the PR", async () => {
    const github = standIn({ checkRuns: [coderabbit("Finished")] });

    const { code, printed } = await run(github);

    expect(printed).toBe(
      "#329 at 43d59a8 waits for:\n- Greptile to review the PR: no summary comment from it yet",
    );
    expect(code).toBe(1);
  });

  it("is met once each reviewer has read the PR", async () => {
    const github = standIn({
      checkRuns: [coderabbit("Finished")],
      issueComments: [greptileSummary(LAST_COMMIT)],
    });

    expect(await run(github)).toEqual({ code: 0, printed: "#329 at 43d59a8: ready" });
  });

  it("is met by a review of an earlier commit, from either reviewer", async () => {
    const github = standIn({
      commits: [EARLIER, LAST_COMMIT],
      checkRunsOn: { [EARLIER]: [coderabbit("Finished")] },
      checkRuns: [coderabbit("Review skipped: automatic reviews are disabled", "skipped")],
      issueComments: [greptileSummary(EARLIER)],
    });

    expect((await run(github)).printed).toBe("#329 at 43d59a8: ready");
    expect(await lastOutsideRead(329, github)).toBe(EARLIER);
  });

  it("counts a CodeRabbit check that ends success but is titled Review failed as no review", async () => {
    const github = standIn({
      checkRuns: [coderabbit("Review failed")],
      issueComments: [greptileSummary(LAST_COMMIT)],
    });

    expect((await run(github)).printed).toBe(
      "#329 at 43d59a8 waits for:\n" +
        '- CodeRabbit to review the PR: its check on 43d59a8 reads success, "Review failed"',
    );
  });

  it("counts a skipped, running or missing CodeRabbit check as no review", async () => {
    const said = async (checkRuns: CheckRun[]) =>
      (await run(standIn({ checkRuns, issueComments: [greptileSummary(LAST_COMMIT)] }))).printed;

    expect(
      await said([coderabbit("Review skipped: automatic reviews are disabled", "skipped")]),
    ).toContain(
      'CodeRabbit to review the PR: its check on 43d59a8 reads skipped, "Review skipped: automatic reviews are disabled"',
    );
    expect(await said([coderabbit("Review in progress", null, "in_progress")])).toContain(
      "CodeRabbit to review the PR: its review of 43d59a8 is still running",
    );
    expect(await said([])).toContain("CodeRabbit to review the PR: no check from it yet");
  });

  it("goes by the footer of Greptile's summary, not by any comment of Greptile's", async () => {
    const noFooter = {
      ...greptileSummary(LAST_COMMIT),
      body: "<!-- greptile_summary -->\n\nReviewing…",
    };
    const notSummary = { ...greptileSummary(LAST_COMMIT), body: "Greptile is out of credits." };
    const said = async (comment: PrComment) =>
      (await run(standIn({ checkRuns: [coderabbit("Finished")], issueComments: [comment] })))
        .printed;

    expect(await said(noFooter)).toContain(
      "Greptile to review the PR: its summary names no reviewed commit",
    );
    expect(await said(notSummary)).toContain(
      "Greptile to review the PR: no summary comment from it yet",
    );
  });

  it("asks nothing of a reviewer dropped from the list", async () => {
    const github = standIn({ checkRuns: [], issueComments: [greptileSummary(LAST_COMMIT)] });

    const { printed } = await ranPrReady(["329"], github, { conditions: [readBy([greptile])] });

    expect(printed).toBe("#329 at 43d59a8: ready");
    expect(coderabbitReviewer.name).toBe("CodeRabbit");
  });

  it("waits while a review of the last commit is still running, though an earlier one finished", async () => {
    const github = standIn({
      commits: [EARLIER, LAST_COMMIT],
      checkRunsOn: { [EARLIER]: [coderabbit("Finished")] },
      checkRuns: [
        coderabbit("Review in progress", null, "in_progress"),
        greptileCheck("in_progress", null),
      ],
      issueComments: [greptileSummary(EARLIER)],
    });

    expect((await run(github)).printed).toBe(
      "#329 at 43d59a8 waits for:\n" +
        "- Greptile to review the PR: its review of 43d59a8 is still running\n" +
        "- CodeRabbit to review the PR: its review of 43d59a8 is still running",
    );
  });

  it("is met once Greptile's check on the last commit has finished", async () => {
    const github = standIn({
      checkRuns: [coderabbit("Finished"), greptileCheck("completed", "success")],
      issueComments: [greptileSummary(LAST_COMMIT)],
    });

    expect((await run(github)).printed).toBe("#329 at 43d59a8: ready");
  });

  it("doesn't count a Greptile review of a commit no longer in the PR", async () => {
    const github = standIn({
      checkRuns: [coderabbit("Finished")],
      issueComments: [greptileSummary(EARLIER)],
    });

    expect((await run(github)).printed).toBe(
      "#329 at 43d59a8 waits for:\n" +
        "- Greptile to review the PR: it last read b53a574, which is no longer in the PR",
    );
  });

  it("has read nothing when no reviewer has", async () => {
    expect(await lastOutsideRead(329, standIn({ checkRuns: [] }))).toBeNull();
  });
});

const EARLIER = "b53a5746a35818b993b029140a43087f96476611";

/** Greptile's summary comment, its footer naming the commit it last read. */
function greptileSummary(commit: string): PrComment {
  return {
    id: 4553815000,
    author: "greptile-apps[bot]",
    body:
      "<!-- greptile_summary -->\n\n<h3>Greptile Summary</h3>\n\nAdds three research notes.\n\n" +
      '<sub>Reviews (1) · Last reviewed commit: ["The three research notes behind M13 are ..."]' +
      `(https://github.com/local-cardboard/localcardboard/commit/${commit}) · ` +
      "[Reviewed by Greptile](https://www.greptile.com/?utm_source=greptile_review)</sub>",
    createdAt: "2026-11-12T17:16:30Z",
    url: "https://github.com/Local-Cardboard/localcardboard/pull/329#issuecomment-1",
    inReplyTo: null,
  };
}

/** CodeRabbit's check, as seen on PR #334: its title tells a review from a failed one. */
function coderabbit(
  title: string,
  conclusion: string | null = "success",
  status = "completed",
): CheckRun {
  return {
    name: "CodeRabbit",
    app: "coderabbitai",
    status,
    conclusion,
    startedAt: "2026-11-12T17:14:45Z",
    title,
  };
}

function greptileCheck(status: string, conclusion: string | null): CheckRun {
  return {
    name: "Greptile Review",
    app: "greptile-apps",
    status,
    conclusion,
    startedAt: "2026-11-12T17:14:26Z",
    title: "Plus review",
  };
}
