import { describe, expect, it } from "vitest";
import { behindMain } from "@/tools/pr-check/conditions/behind-main";
import { ranPrReady, standIn } from "./stand-in";

// Behind main (src/tools/pr-check/conditions/behind-main.ts), through pr:ready's run
// function: refused when main has changed a file the PR changes since the branch
// last took main in.
const PR_FILES = [
  "src/tools/pr-ready.ts",
  "src/tools/pr-check/types.ts",
  "docs/agents/pull-requests.md",
];

describe("pr:ready, behind main", () => {
  it("refuses a PR when main has changed a file it changes", async () => {
    const github = standIn({
      changedFiles: PR_FILES,
      mainChanged: {
        files: ["src/tools/pr-check/types.ts", "package.json", "docs/agents/pull-requests.md"],
        complete: true,
      },
    });

    const { code, printed } = await ranPrReady(["329"], github, { conditions: [behindMain] });

    expect(printed).toBe(
      "#329 at 43d59a8 waits for:\n" +
        "- main merged into the branch: main has changed src/tools/pr-check/types.ts and " +
        "docs/agents/pull-requests.md since the branch last took it in",
    );
    expect(code).toBe(0);
  });

  it("lets a PR through that is behind main only in other files", async () => {
    const github = standIn({
      changedFiles: PR_FILES,
      mainChanged: { files: ["package.json", "CLAUDE.md"], complete: true },
    });

    expect((await ranPrReady(["329"], github, { conditions: [behindMain] })).printed).toBe(
      "#329 at 43d59a8: ready",
    );
  });

  it("counts a file main renamed away from one the PR changes", async () => {
    const github = standIn({
      changedFiles: ["src/tools/pr-check/types.ts"],
      mainChanged: {
        files: ["src/tools/pr-check/reader.ts", "src/tools/pr-check/types.ts"],
        complete: true,
      },
    });

    expect((await ranPrReady(["329"], github, { conditions: [behindMain] })).printed).toContain(
      "main has changed src/tools/pr-check/types.ts since",
    );
  });

  it("refuses when main changed more files than GitHub lists and none of those listed overlap", async () => {
    const github = standIn({
      changedFiles: PR_FILES,
      mainChanged: {
        files: Array.from({ length: 300 }, (_, i) => `data/${i}.json`),
        complete: false,
      },
    });

    expect((await ranPrReady(["329"], github, { conditions: [behindMain] })).printed).toBe(
      "#329 at 43d59a8 waits for:\n" +
        "- main merged into the branch: main has changed more files since the branch last took " +
        "it in than GitHub lists, so the overlap can't be checked",
    );
  });
});
