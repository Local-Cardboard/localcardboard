// Fenced code blocks in a PR body (#318, #320): a line quoted in one is an
// example, not the thing it shows, so the checks that look for a line skip them.
//
// A code block opens with three or more backticks or tildes and closes only with a
// line of the same character, at least as long, and nothing after it; a shorter or
// other fence inside it is part of the code.
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** For each line, whether it is part of a code block, its fences included. */
export function inCodeBlock(lines: string[]): boolean[] {
  let open: string | null = null;
  return lines.map((line) => {
    const [, fence, rest] = FENCE.exec(line) ?? [];
    if (open) {
      const same = fence !== undefined && fence[0] === open[0] && fence.length >= open.length;
      if (same && !rest?.trim()) open = null;
      return true;
    }
    if (fence) open = fence;
    return fence !== undefined;
  });
}
