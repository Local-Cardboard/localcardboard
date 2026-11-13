import { describe, expect, it } from "vitest";
import { GithubError } from "@/tools/pr-check/github";
import { LAST_COMMIT, prComment, ranPrReady, standIn } from "./stand-in";

// #377 (A2): on a ticket PR whose newest "Our review: Sol read <commit>" names an
// older commit than the PR's last, pr:ready says, after the verdict, which commit
// Sol read and which files changed since (src/tools/pr-check/sol-behind.ts). It is
// a note: no verdict or exit code changes, and a failed read drops only the note.
const OLDER = "9f1c2e7b5a3d4c6e8f0a1b2c3d4e5f6a7b8c9d0e";
const TICKET = ["src/tools/pr-ready.ts", "test/pr-ready.test.ts"];
const solRead = (commit: string) =>
  prComment("lcb-claude[bot]", `Our review: Sol read ${commit}\n\nNo findings.`);
// A merge of main since Sol's read brought in README.md, which the PR doesn't change.
const since = { [`${OLDER}...${LAST_COMMIT}`]: ["README.md", ...TICKET] };

describe("pr:ready, what changed since Sol's last read", () => {
  it("names the commit Sol read and the PR's files changed since, after the verdict", async () => {
    const github = standIn({
      changedFiles: TICKET,
      comments: [solRead(LAST_COMMIT), solRead(OLDER)],
      changedBetween: since,
    });

    const { code, printed } = await ranPrReady(["377"], github, { conditions: [] });

    expect(printed).toBe(
      "#377 at 43d59a8: ready\n" +
        "Sol last read 9f1c2e7; changed since: src/tools/pr-ready.ts, test/pr-ready.test.ts",
    );
    expect(code).toBe(0);
  });

  it("prints nothing extra when Sol's newest record is of the last commit", async () => {
    const github = standIn({
      changedFiles: TICKET,
      comments: [solRead(OLDER), solRead(LAST_COMMIT)],
      changedBetween: since,
    });

    const { code, printed } = await ranPrReady(["377"], github, { conditions: [] });

    expect(printed).toBe("#377 at 43d59a8: ready");
    expect(code).toBe(0);
  });

  it("keeps the verdict and drops the note when the changed files can't be read", async () => {
    const github = {
      ...standIn({ changedFiles: TICKET, comments: [solRead(OLDER)] }),
      changedBetween: async () => {
        throw new GithubError("gh: HTTP 404: Not Found", true);
      },
    };

    const { code, printed } = await ranPrReady(["377"], github, { conditions: [] });

    expect(printed).toBe("#377 at 43d59a8: ready");
    expect(code).toBe(0);
  });
});
