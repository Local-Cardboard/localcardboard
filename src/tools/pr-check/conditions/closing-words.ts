import { closingWaits } from "../squash";
import type { Condition } from "../types";

// Closing words (spec #311, "The check-and-merge script"): GitHub closes an issue
// named after close, fix or resolve anywhere in a merged PR's title or body or its
// squash commit, so a closing phrase passes only on a line of its own. It is in
// the shared check, so pr:ready reports it too (Sol, on #319).
export const closingWords: Condition = {
  name: "closing words",
  async waits({ pr, github }) {
    return closingWaits(pr, await github.wording(pr));
  },
};
