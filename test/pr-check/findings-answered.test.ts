import { describe, expect, it } from "vitest";
import { findingsAnswered } from "@/tools/pr-check/conditions/findings-answered";
import type { PrComment } from "@/tools/pr-check/types";
import { ranPrReady, standIn } from "./stand-in";

// The findings condition (src/tools/pr-check/conditions/findings-answered.ts), through
// pr:ready's run function: every review thread an outside reviewer started has a
// later reply from us. The comments are shaped on PR #329's.
const run = (reviewComments: PrComment[]) =>
  ranPrReady(["329"], standIn({ reviewComments }), { conditions: [findingsAnswered] });

describe("pr:ready, outside reviewers' findings are answered", () => {
  it("waits for a reply to a finding with none", async () => {
    const { code, printed } = await run([
      comment(4553815792, "greptile-apps[bot]", "17:16:41"),
      comment(4553839738, "coderabbitai[bot]", "17:18:45"),
    ]);

    expect(printed).toBe(
      "#329 at 43d59a8 waits for:\n" +
        `- a reply from us to Greptile's comment ${url(4553815792)}\n` +
        `- a reply from us to CodeRabbit's comment ${url(4553839738)}`,
    );
    expect(code).toBe(1);
  });

  it("is met once each finding has a reply from us", async () => {
    const { code, printed } = await run([
      comment(4553815792, "greptile-apps[bot]", "17:16:41"),
      comment(4553839738, "coderabbitai[bot]", "17:18:45"),
      comment(4553867070, "lcb-claude[bot]", "17:21:10", 4553815792),
      comment(4553867727, "lcb-claude[bot]", "17:21:13", 4553839738),
    ]);

    expect({ code, printed }).toEqual({ code: 0, printed: "#329 at 43d59a8: ready" });
  });

  it("asks no reply to a reviewer's answer to ours", async () => {
    const { printed } = await run([
      comment(4553839738, "coderabbitai[bot]", "17:18:45"),
      comment(4553867727, "lcb-claude[bot]", "17:21:13", 4553839738),
      comment(4553872458, "coderabbitai[bot]", "17:21:38", 4553839738),
    ]);

    expect(printed).toBe("#329 at 43d59a8: ready");
  });

  it("counts only a reply from us, in that finding's thread, after it", async () => {
    const { printed } = await run([
      comment(4553815792, "greptile-apps[bot]", "17:16:41"),
      comment(4553815801, "greptile-apps[bot]", "17:16:41"),
      comment(4553839738, "coderabbitai[bot]", "17:18:45"),
      comment(1, "someone", "17:20:00", 4553815792),
      comment(2, "lcb-claude[bot]", "17:20:00", 4553815792),
      comment(3, "lcb-claude[bot]", "17:15:00", 4553839738),
    ]);

    expect(printed).toBe(
      "#329 at 43d59a8 waits for:\n" +
        `- a reply from us to Greptile's comment ${url(4553815801)}\n` +
        `- a reply from us to CodeRabbit's comment ${url(4553839738)}`,
    );
  });

  it("leaves threads that we or anyone else started alone", async () => {
    const { printed } = await run([
      comment(10, "lcb-claude[bot]", "17:16:00"),
      comment(11, "rhuddleston", "17:17:00"),
      comment(12, "coderabbitai[bot]", "17:18:00", 11),
    ]);

    expect(printed).toBe("#329 at 43d59a8: ready");
  });
});

function url(id: number) {
  return `https://github.com/Local-Cardboard/localcardboard/pull/329#discussion_r${id}`;
}

function comment(id: number, author: string, at: string, inReplyTo: number | null = null) {
  return {
    id,
    author,
    body: "",
    createdAt: `2026-11-12T${at}Z`,
    url: url(id),
    inReplyTo,
  };
}
