import type { Condition } from "../types";
import { inCodeBlock } from "../fences";
import { US } from "../reviewers";

// Questions for Ronny (spec #311, "Questions for Ronny"): while any open PR of ours,
// this one included, asks him something under "Your decision, Ronny", no PR is
// ready. Once he answers, the session moves the answer out of that section, so the
// section being there always means a question is open.
//
// The section is a heading line whose words are "Your decision, Ronny": a Markdown
// heading (## Your decision, Ronny) or a line of bold on its own
// (**Your decision, Ronny**), as our PR bodies have written it. The words in a
// sentence, or quoted in a code block, are not a section.
const HEADING = /^ {0,3}(?:#{1,6}\s+(.*?)(?:\s+#+)?|\*\*(.*?)\*\*|__(.*?)__)\s*$/;
const WORDS = /^your decision,\s*ronny\s*:?$/i;

/** Whether this PR body has a "Your decision, Ronny" section. */
export function asksRonny(body: string): boolean {
  const lines = body.split(/\r?\n/);
  const code = inCodeBlock(lines);
  return lines.some((line, i) => {
    if (code[i]) return false;
    const found = HEADING.exec(line);
    const words = found && (found[1] ?? found[2] ?? found[3] ?? "").trim();
    return !!words && WORDS.test(words);
  });
}

export const questions: Condition = {
  name: "questions for Ronny",
  async waits({ pr, github }) {
    const holding = (await github.openPullRequests())
      .filter((open) => open.author === US && asksRonny(open.body))
      .map((open) => open.number)
      .sort((a, b) => a - b)
      .map((n) => (n === pr ? `#${n} (this PR)` : `#${n}`));
    if (holding.length === 0) return [];
    return [`Ronny's answer under "Your decision, Ronny" in ${holding.join(", ")}`];
  },
};
