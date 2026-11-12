import type { Condition } from "../types";
import { OUR_BOT } from "./our-review";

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
// A code block opens with three or more backticks or tildes and closes only with a
// line of the same character, at least as long, and nothing after it; a shorter or
// other fence inside it is part of the code.
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** Whether this PR body has a "Your decision, Ronny" section. */
export function asksRonny(body: string): boolean {
  let open: string | null = null;
  for (const line of body.split(/\r?\n/)) {
    const [, fence, rest] = FENCE.exec(line) ?? [];
    if (open) {
      const same = fence !== undefined && fence[0] === open[0] && fence.length >= open.length;
      if (same && !rest?.trim()) open = null;
    } else if (fence) open = fence;
    else {
      const found = HEADING.exec(line);
      const words = found && (found[1] ?? found[2] ?? found[3] ?? "").trim();
      if (words && WORDS.test(words)) return true;
    }
  }
  return false;
}

export const questions: Condition = {
  name: "questions for Ronny",
  async waits({ pr, github }) {
    const holding = (await github.openPullRequests())
      .filter((open) => open.author === OUR_BOT && asksRonny(open.body))
      .map((open) => open.number)
      .sort((a, b) => a - b)
      .map((n) => (n === pr ? `#${n} (this PR)` : `#${n}`));
    if (holding.length === 0) return [];
    return [`Ronny's answer under "Your decision, Ronny" in ${holding.join(", ")}`];
  },
};
