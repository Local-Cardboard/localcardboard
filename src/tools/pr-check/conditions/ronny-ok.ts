import type { Condition } from "../types";

// Ronny's ok (spec #311, "Ronny's ok"): a PR that changes what a player or shop sees,
// or one labelled needs-ok by hand, waits for the ronny-ok label. The session adds
// that label once Ronny has said a clear yes about the PR in chat.
export const OK_LABEL = "ronny-ok";
export const NEEDS_OK_LABEL = "needs-ok";

// The paths whose change a player or shop sees, the one list the check reads. A
// path ending in "/" is a folder and everything in it; one starting with "!" is
// left out even though a folder above it is in. The site's pages and layouts,
// components, style and token files (tokens.css, palette.css, globals.css and the
// CSS modules) live under src/app/ and src/components/, and public/ holds what the
// browser loads as is. The dev-only pages are left out: nobody but Ronny and the
// sessions ever opens them (the motion inspector loads only in development, and
// /preview and /prototypes/* are where a design waits for his look), so a change to
// them is shown to him as part of the design work, not held at merge.
export const SEEN_BY_PLAYERS = [
  "src/app/",
  "src/components/",
  "public/",
  "DESIGN.md",
  "!src/app/motion-test/", // the motion inspector's test page
  "!src/app/preview/",
  "!src/app/prototypes/",
];

const matches = (path: string, entry: string) =>
  entry.endsWith("/") ? path.startsWith(entry) : path === entry;

/** Whether a change to this file (by its path in the repo) is one a player or shop sees. */
export function seenByPlayers(path: string): boolean {
  const left = SEEN_BY_PLAYERS.filter((e) => e.startsWith("!")).map((e) => e.slice(1));
  const kept = SEEN_BY_PLAYERS.filter((e) => !e.startsWith("!"));
  return kept.some((e) => matches(path, e)) && !left.some((e) => matches(path, e));
}

/** How many of the files a player sees the wait line names before "and N more". */
const NAMED = 3;

export const ronnyOk: Condition = {
  name: "Ronny's ok",
  async waits({ pr, github }) {
    const labels = await github.labels(pr);
    if (labels.includes(OK_LABEL)) return [];
    const why: string[] = [];
    if (labels.includes(NEEDS_OK_LABEL)) why.push(`it is labelled ${NEEDS_OK_LABEL}`);
    const seen = (await github.changedFiles(pr)).filter(seenByPlayers);
    if (seen.length > 0) {
      const more = seen.length > NAMED ? ` and ${seen.length - NAMED} more` : "";
      const named = seen.slice(0, NAMED);
      why.push(`it changes what a player or shop sees (${named.join(", ")}${more})`);
    }
    if (why.length === 0) return [];
    return [`Ronny's ok (the ${OK_LABEL} label): ${why.join(", and ")}`];
  },
};
