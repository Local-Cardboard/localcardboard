import { describe, expect, it } from "vitest";
import { strayCloses } from "@/tools/pr-check/closing-phrases";
import { closingWords } from "@/tools/pr-check/conditions/closing-words";
import type { PrWording } from "@/tools/pr-check/types";
import { mergerStandIn, ranPrMerge, ranPrReady, standIn, WORDING } from "./stand-in";

// GitHub closes an issue that a merged PR, or its squash commit, names after
// close, fix or resolve, whatever surrounds the phrase: "It does not" before it
// shut issue 235 on merge (PR #283, Nov 11, 2026). So a closing phrase may only
// stand as a line of its own that starts a sentence. Moved with the rule from the
// closing-words hook's tests (#319).
describe("closing phrases GitHub would act on", () => {
  it("lets a closing phrase through only on a line of its own", () => {
    expect(strayCloses("Closes #286")).toEqual([]);
    expect(strayCloses("Some change.\n\nFixes #12, fixes #13.")).toEqual([]);
    expect(strayCloses("What it does.\n- Resolves: owner/repo#9\n- Closes #10")).toEqual([]);
    expect(strayCloses("Closes #1, #2")).toEqual([]);
    expect(strayCloses("Progress on #235; the icons stay open")).toEqual([]);
  });

  it("refuses one anywhere else", () => {
    expect(strayCloses("This PR does not <<NOTE\nCloses #9")).toEqual(["#9"]);
    expect(strayCloses("Progress on #235. It does not close #235.")).toEqual(["#235"]);
    expect(strayCloses("It doesn’t fix #12")).toEqual(["#12"]);
    expect(strayCloses("Progress on #9; the rest will close #9 later")).toEqual(["#9"]);
    expect(strayCloses("Partly fixes #9")).toEqual(["#9"]);
    expect(strayCloses("PR #283's body closed\n#235 that way")).toEqual(["#235"]);
    expect(
      strayCloses("Doesn't close https://github.com/Local-Cardboard/localcardboard/issues/5"),
    ).toEqual(["https://github.com/Local-Cardboard/localcardboard/issues/5"]);
  });

  it("refuses a phrase wrapped onto a line that doesn't start a sentence", () => {
    expect(strayCloses("This PR does not\nclose #235.")).toEqual(["#235"]);
    expect(strayCloses("- This PR does not\n  close #235.")).toEqual(["#235"]);
    expect(strayCloses("This PR does not:\nclose #235")).toEqual(["#235"]);
  });
});

// Both commands, against the same bad title, body and squash message (Sol, on #319).
describe("pr:ready and pr:merge, closing words", () => {
  const bad: [string, PrWording, string][] = [
    [
      "title",
      { ...WORDING, title: "Partly fixes #6" },
      "- no stray closing words in the title: merging would close #6; a closing phrase " +
        "may only stand as a line of its own (fix with gh pr edit --title)",
    ],
    [
      // The title alone is a line of its own; the squash subject adds "(#319)" after it.
      "squash subject",
      { ...WORDING, title: "Closes #319" },
      "- no stray closing words in the squash message's subject (the title and (#319)): " +
        "merging would close #319; a closing phrase may only stand as a line of its own " +
        "(fix with gh pr edit --title)",
    ],
    [
      "body",
      { ...WORDING, body: "Progress on #235. It does not close #235." },
      "- no stray closing words in the body: merging would close #235; a closing phrase " +
        "may only stand as a line of its own (fix with gh pr edit --body-file)",
    ],
    [
      "squash message",
      { ...WORDING, commits: [{ message: "Title, which never fixes #5", parents: 1 }] },
      "- no stray closing words in the squash message's body (the branch's commit " +
        "subjects and co-authors): merging would close #5; a closing phrase may only " +
        "stand as a line of its own (fix with a new branch and PR whose commits are worded " +
        "right, closing this one: pushed commits are never reworded)",
    ],
    [
      // The body is checked as it lands, co-author lines included.
      "squash message's co-author lines",
      {
        ...WORDING,
        commits: [
          { message: "Work (#319)\n\nCo-Authored-By: Fixes #7 <a@example.com>", parents: 1 },
        ],
      },
      "- no stray closing words in the squash message's body (the branch's commit " +
        "subjects and co-authors): merging would close #7; a closing phrase may only " +
        "stand as a line of its own (fix with a new branch and PR whose commits are worded " +
        "right, closing this one: pushed commits are never reworded)",
    ],
  ];

  for (const [where, wording, line] of bad)
    it(`holds a PR with a stray closing phrase in its ${where}`, async () => {
      const github = standIn({ wording });
      const merger = mergerStandIn();

      const readied = await ranPrReady(["319"], github, { conditions: [closingWords] });
      // pr:merge checks what will land even when no condition asks.
      const merged = await ranPrMerge(["319"], github, merger, { conditions: [] });

      expect(readied).toEqual({ code: 1, printed: `#319 at 43d59a8 waits for:\n${line}` });
      expect(merged).toEqual({
        code: 1,
        printed: `#319 at 43d59a8 waits for:\n${line}\nNot merged.`,
      });
      expect(merger.merged).toEqual([]);
    });

  it("passes a closing phrase on a line of its own", async () => {
    const { printed } = await ranPrReady(["319"], standIn(), { conditions: [closingWords] });

    expect(printed).toBe("#319 at 43d59a8: ready");
  });
});
