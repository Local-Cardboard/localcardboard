import { strayCloses } from "./closing-phrases";
import type { PrWording } from "./types";

// The squash commit pr:merge writes to main (spec #311, "The check-and-merge
// script"), and the closing words it and pr:ready refuse.

/**
 * The PR's title as subject, with the PR's number as GitHub's own squash adds it,
 * and the branch's commit subjects as body. A merge of main into the branch isn't
 * the branch's own work, so it is left out.
 */
export function squashMessage(pr: number, wording: PrWording) {
  const subjects = wording.commits.filter((c) => !c.merge).map((c) => c.subject);
  return { subject: `${wording.title} (#${pr})`, body: subjects.join("\n") };
}

/**
 * One line for each of the title, the body and the squash message that has a
 * closing phrase off a line of its own, naming the issues it would close.
 */
export function closingWaits(pr: number, wording: PrWording): string[] {
  // The squash message's subject is the title and "(#n)", so the title's check
  // covers it; its body is checked on its own.
  const places = [
    ["the title", wording.title, "gh pr edit --title"],
    ["the body", wording.body, "gh pr edit --body-file"],
    [
      "the squash message (the branch's commit subjects)",
      squashMessage(pr, wording).body,
      "a new commit",
    ],
  ] as const;
  return places.flatMap(([where, text, fix]) => {
    const refs = [...new Set(strayCloses(text))];
    if (refs.length === 0) return [];
    return [
      `no stray closing words in ${where}: merging would close ${refs.join(", ")}; ` +
        `a closing phrase may only stand as a line of its own (fix with ${fix})`,
    ];
  });
}
