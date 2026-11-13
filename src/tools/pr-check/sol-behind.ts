import { isDocPr } from "./doc-pr";
import { reviewedCommit } from "./conditions/our-review";
import { isSolRead } from "./sol-reads";
import type { PrReader } from "./types";

// #377 (A2): when Sol's newest record on a ticket PR names an older commit than
// the PR's last, pr:ready says what changed since, so the next fix round's brief
// needn't work it out by hand. A note, like sol-reads.ts's: it holds nothing.

/**
 * The note pr:ready prints after the verdict, or null: on a doc PR, when Sol read
 * `commit` or never read the PR, or when none of the PR's files changed since.
 * Only the PR's own files are named, so a merge of main since adds none of main's.
 */
export async function solBehindNote(
  pr: number,
  commit: string,
  github: PrReader,
): Promise<string | null> {
  const ours = await github.changedFiles(pr);
  if (isDocPr(ours)) return null;
  const read = (await github.comments(pr)).filter(isSolRead).map(reviewedCommit).at(-1);
  if (!read || read === commit) return null;
  const changed = (await github.changedBetween(read, commit)).filter((f) => ours.includes(f));
  if (changed.length === 0) return null;
  const files = changed.join(", ");
  return `Sol last read ${read.slice(0, 7)}; changed since: ${files}`;
}
