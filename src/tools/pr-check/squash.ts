import { strayCloses } from "./closing-phrases";
import type { PrWording } from "./types";

// The squash commit pr:merge writes to main (spec #311, "The check-and-merge
// script"), and the closing words it and pr:ready refuse.

/**
 * The PR's title as subject, with the PR's number as GitHub's own squash adds it,
 * and the branch's commit subjects as body. A merge of main into the branch isn't
 * the branch's own work, so it is left out: one with two parents and git's own
 * merge subject ("Merge main into …", "Merge remote-tracking branch …"). A
 * two-parent commit under a subject of its own carries work and stays (#340's
 * bdf5f80).
 */
export function squashMessage(pr: number, wording: PrWording) {
  const subjects = wording.commits
    .map((c) => ({ subject: c.message.split("\n")[0]!, parents: c.parents }))
    .filter((c) => !(c.parents > 1 && c.subject.startsWith("Merge ")))
    .map((c) => c.subject);
  return { subject: `${wording.title} (#${pr})`, body: subjects.join("\n") };
}

/**
 * One line for each of the title, the squash subject, the body and the squash
 * body that has a closing phrase off a line of its own, naming the issues it
 * would close.
 */
export function closingWaits(pr: number, wording: PrWording): string[] {
  const squash = squashMessage(pr, wording);
  const wait = (where: string, text: string, fix: string) => {
    const refs = [...new Set(strayCloses(text))];
    if (refs.length === 0) return [];
    return [
      `no stray closing words in ${where}: merging would close ${refs.join(", ")}; ` +
        `a closing phrase may only stand as a line of its own (fix with ${fix})`,
    ];
  };
  const title = wait("the title", wording.title, "gh pr edit --title");
  return [
    ...title,
    // The squash subject is the title and "(#n)": a title that is only a closing
    // phrase passes on its own line but not with "(#n)" after it. A title already
    // held for its own words isn't reported twice.
    ...(title.length > 0
      ? []
      : wait(
          `the squash message's subject (the title and (#${pr}))`,
          squash.subject,
          "gh pr edit --title",
        )),
    ...wait("the body", wording.body, "gh pr edit --body-file"),
    ...wait("the squash message (the branch's commit subjects)", squash.body, "a new commit"),
  ];
}
