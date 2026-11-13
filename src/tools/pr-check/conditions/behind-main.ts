import type { Condition } from "../types";

// Refused when main has changed a file the PR changes since the branch last took
// main in (spec #311, "The check-and-merge script"). Main having moved on in other
// files is fine: the squash merge takes those as they are.
export const behindMain: Condition = {
  name: "behind main",
  async waits({ pr, commit, github }) {
    const main = await github.mainChangedSince(commit);
    if (main.files.length === 0 && main.complete) return [];
    const changedByMain = new Set(main.files);
    const both = (await github.changedFiles(pr)).filter((file) => changedByMain.has(file));
    const since = "since the branch last took it in";
    if (both.length > 0)
      return [`main merged into the branch: main has changed ${listed(both)} ${since}`];
    if (!main.complete)
      return [
        `main merged into the branch: main has changed more files ${since} than GitHub lists, ` +
          "so the overlap can't be checked",
      ];
    return [];
  },
};

/** "a", "a and b", "a, b and c". */
function listed(files: string[]) {
  const allButLast = files.slice(0, -1);
  return files.length === 1 ? files[0]! : `${allButLast.join(", ")} and ${files.at(-1)}`;
}
