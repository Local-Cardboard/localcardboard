import { describe, expect, it } from "vitest";
import { questions } from "@/tools/pr-check/conditions/questions";
import type { OpenPr } from "@/tools/pr-check/types";
import { ranPrReady, standIn } from "./stand-in";

// Questions for Ronny (src/tools/pr-check/conditions/questions.ts), through pr:ready's
// run function: no PR is ready while any open PR of ours, this one included, has a
// "Your decision, Ronny" section in its body.
const conditions = [questions];
const ours = (number: number, body: string): OpenPr => ({
  number,
  author: "lcb-claude[bot]",
  body,
});
const ASKING =
  "Closes #318\n\n## Decided\n\n- one list\n\n## Your decision, Ronny\n\nShould /preview need the ok?";

describe("pr:ready, questions for Ronny", () => {
  it("holds the PR while its own body asks Ronny something", async () => {
    const github = standIn({ openPrs: [ours(340, ASKING)] });

    const { code, printed } = await ranPrReady(["340"], github, { conditions });

    expect(printed).toBe(
      "#340 at 43d59a8 waits for:\n" +
        '- Ronny\'s answer under "Your decision, Ronny" in #340 (this PR)',
    );
    expect(code).toBe(0);
  });

  it("holds the PR while another open PR of ours asks, in either heading form", async () => {
    const github = standIn({
      openPrs: [
        ours(337, "**Your decision, Ronny**\r\n\nKeep CodeRabbit?"),
        ours(340, "Closes #318"),
        ours(283, "Summary\n\n### Your decision, Ronny:\n\n1. Which font?"),
      ],
    });

    const { printed } = await ranPrReady(["340"], github, { conditions });

    expect(printed).toBe(
      "#340 at 43d59a8 waits for:\n" +
        '- Ronny\'s answer under "Your decision, Ronny" in #283, #337',
    );
  });

  it("holds nothing when no open PR of ours has the section", async () => {
    const github = standIn({
      openPrs: [
        ours(340, "Closes #318\n\n## Decided\n\n- Turned down a finding, because it was wrong."),
        // Someone else's PR is not ours to wait on.
        { number: 341, author: "someone-else", body: "## Your decision, Ronny\n\n?" },
        // The words in a sentence, or quoted in a code block, are not a section.
        ours(
          342,
          "It asks under Your decision, Ronny when it must.\n\n```md\n## Your decision, Ronny\n```",
        ),
        ours(343, "## Your decision, Ronny's fonts"),
      ],
    });

    const { code, printed } = await ranPrReady(["340"], github, { conditions });

    expect(printed).toBe("#340 at 43d59a8: ready");
    expect(code).toBe(0);
  });

  // A code block closes only with a fence of its own character, at least as long.
  it("reads a shorter or other fence inside a code block as part of the code", async () => {
    const quoted = (open: string, inner: string) =>
      `${open}md\n${inner}\n## Your decision, Ronny\n${inner}\n${open}`;
    const github = standIn({
      openPrs: [ours(340, quoted("````", "```")), ours(342, quoted("```", "~~~"))],
    });

    const { printed } = await ranPrReady(["340"], github, { conditions });

    expect(printed).toBe("#340 at 43d59a8: ready");
  });

  it("holds the PR when the section comes after such a code block has closed", async () => {
    const body = "````md\n```\n````\n\n## Your decision, Ronny\n\nWhich font?";
    const github = standIn({ openPrs: [ours(340, body)] });

    const { printed } = await ranPrReady(["340"], github, { conditions });

    expect(printed).toContain('- Ronny\'s answer under "Your decision, Ronny" in #340 (this PR)');
  });
});
