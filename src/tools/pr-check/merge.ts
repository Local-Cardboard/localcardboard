import { gh, ghFailure, type Gh } from "./github";
import type { PrMerger } from "./types";

/**
 * PrMerger over gh: the merge in docs/agents/greptile.md, "A ticket's PR", step 3.
 * A squash that deletes the branch, with our own squash message, refused by GitHub
 * unless the checked commit is still the PR's last (--match-head-commit).
 */
export function githubMerger(run: Gh = gh): PrMerger {
  return {
    async merge(pr, { commit, subject, body }) {
      try {
        run([
          ...["pr", "merge", String(pr), "--squash", "--delete-branch"],
          ...["--match-head-commit", commit, "--subject", subject, "--body", body],
        ]);
      } catch (error) {
        throw ghFailure(error);
      }
    },
    // #320: a PATCH of the PR through the REST API; -f sends the body as text.
    async editBody(pr, body) {
      try {
        run(["api", "--method", "PATCH", `repos/{owner}/{repo}/pulls/${pr}`, "-f", `body=${body}`]);
      } catch (error) {
        throw ghFailure(error);
      }
    },
  };
}
