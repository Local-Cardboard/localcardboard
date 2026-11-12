// GitHub closes issue N when a merged PR's title or body, or the squash commit
// it writes to main, has close, fix or resolve (any form) right before #N,
// whatever surrounds it: on Nov 11, 2026, PR #283's "It does not" wording
// before that phrase shut issue 235.
//
// One rule, so no wording slips through: a closing phrase may only stand as a
// line of its own that starts a sentence (the word, then the number, alone on
// the line). Anywhere else (mid-sentence, after "not", wrapped onto a new line)
// it is stray. Moved here from .claude/hooks/closing-words.mjs (#319), unchanged.

const KEYWORD = String.raw`(?:close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved)`;
// #12, owner/repo#12, or an issue URL, as GitHub links them.
const REFERENCE = String.raw`(?:[\w.-]+\/[\w.-]+)?#\d+|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+`;
const CLOSING = new RegExp(String.raw`\b${KEYWORD}:?\s+(${REFERENCE})`, "gi");
const CLOSE = String.raw`${KEYWORD}:?\s+(?:${REFERENCE})`;
/** A line that is only closing phrases: `Closes #1`, `- Fixes #2, fixes #3.` */
const OWN_LINE = new RegExp(
  String.raw`^\s*(?:[-*]\s+)?${CLOSE}(?:\s*(?:,|and)\s*(?:${CLOSE}|${REFERENCE}))*\s*\.?\s*$`,
  "i",
);

/** The issue references a text names after a closing word anywhere but on a line of their own. */
export function strayCloses(text: string): string[] {
  const lines = text.split("\n");
  const found: string[] = [];
  lines.forEach((line, i) => {
    const prev = (lines[i - 1] ?? "").trim();
    // A line of its own that starts a sentence: the line before it is blank,
    // ends a sentence, or is a closing line too.
    const own = OWN_LINE.test(line) && (prev === "" || /[.!?]$/.test(prev) || OWN_LINE.test(prev));
    if (own) return;
    // A phrase wrapped across the line break counts on the line it starts on.
    for (const m of (line + "\n" + (lines[i + 1] ?? "")).matchAll(CLOSING))
      if (m.index < line.length) found.push(m[1]!);
  });
  return found;
}
