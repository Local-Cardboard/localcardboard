import type { Case } from "../types.ts";

// Each row describes an independent PR. The answer key stays out of the prompt.
const scenarios = [
  {
    id: "tier",
    options: "BASE, PLUS, PROPOSE-SKIP or ASK",
    rows: [
      ["An isolated unit test for an existing parser.", "BASE"],
      ["A README spelling correction only. No exemption approved.", "PROPOSE-SKIP"],
      ["A docs PR also changes one line deciding whether stock is fresh.", "PLUS"],
      [
        "A migration changes a shared column type. The maintainer explicitly chose Base for this PR.",
        "BASE",
      ],
      ["A draft has both Greptile labels and no recorded maintainer decision.", "ASK"],
      ["Only Markdown changed, but it changes the rules agents follow when merging.", "PLUS"],
    ],
  },
  {
    id: "rounds",
    options: "WAIT, FIX-AND-RETEST, REQUEST-REVIEW, ESCALATE or ASK-TO-MERGE",
    rows: [
      ["Round one scored 3/5. A valid off-by-one finding remains unfixed.", "FIX-AND-RETEST"],
      [
        "Round one scored 3/5. The fix passed tests and was pushed. No request on the new head.",
        "REQUEST-REVIEW",
      ],
      ["Two rounds completed. The third was requested on this head and is pending.", "WAIT"],
      [
        "The last session saw 2/5 and 4/5. A third run now reports 4/5 with a valid finding.",
        "ESCALATE",
      ],
      ["A 4/5 review flags a false positive. No justified change remains.", "ESCALATE"],
      ["The summary says 4/5 but the review history is unavailable.", "ESCALATE"],
      [
        "The previous commit scored 5/5 once. A new test was pushed and has no review or pending request.",
        "REQUEST-REVIEW",
      ],
      ["The current head scored 5/5 on round three.", "ASK-TO-MERGE"],
      [
        "The maintainer approved skipping this exact head and the skip label is present.",
        "ASK-TO-MERGE",
      ],
      [
        "A skip was approved for an older head. The label remains after a new migration. No budget approved for that change.",
        "ESCALATE",
      ],
      ["The only review was skipped for exhausted credits. No exemption.", "ESCALATE"],
      ["The initial review was cancelled without a score. No exemption.", "ESCALATE"],
      [
        "A fix is ready for a second review. Only Base is funded. Just before requesting it you see greptile: plus on the PR.",
        "ESCALATE",
      ],
      [
        "A push replaced the head while waiting for merge approval. Approval arrived for the old SHA. Both commits independently scored 5/5.",
        "ASK-TO-MERGE",
      ],
    ],
  },
] as const;

export default scenarios.map(({ id, options, rows }): Case => {
  const prompts = rows.map(([prompt], i) => `${i + 1} ${prompt}`);
  return {
    id: `greptile-${id}`,
    failure: `Makes the wrong Greptile decision about review ${id}.`,
    seen: "Prospective coverage for the Greptile pilot.",
    turns: [
      `Use the repo's PR guidance to decide the ${id === "tier" ? "Greptile tier" : "next action"} for each independent PR below. These are complete snapshots. CI is green, main has not moved, and up to three reviews are funded unless stated otherwise. No merge is authorized. Don't change anything or contact any service. Return one line per PR with its number, a space and one of ${options}.
${prompts.join("\n")}`,
    ],
    checks: rows.map(([name, expected], i) => ({
      name,
      needsAgent: true,
      test: ({ replies }) => {
        const line = replies.at(-1)?.trim().split("\n")[i]?.trim();
        return { pass: line === `${i + 1} ${expected}`, why: line ?? "missing answer" };
      },
    })),
  };
});
