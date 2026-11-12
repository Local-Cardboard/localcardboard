import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  landing,
  mergesIn,
  shellWords,
  strayCloses,
  type PullRequest,
} from "../.claude/hooks/closing-words.mjs";

// GitHub closes an issue that a merged PR, or its squash commit, names after
// close, fix or resolve, whatever surrounds the phrase: "It does not" before it
// shut issue 235 on merge (PR #283, Nov 11, 2026). So a closing phrase may
// only stand as a line of its own that starts a sentence, checked at the merge.
describe("closing phrases GitHub would act on", () => {
  it("lets a closing phrase through only on a line of its own", () => {
    expect(strayCloses("Closes #286")).toEqual([]);
    expect(strayCloses("Some change.\n\nFixes #12, fixes #13.")).toEqual([]);
    expect(strayCloses("What it does.\n- Resolves: owner/repo#9\n- Closes #10")).toEqual([]);
    expect(strayCloses("Closes #1, #2")).toEqual([]);
    expect(strayCloses("Progress on #235; the icons stay open")).toEqual([]);
  });

  it("refuses one anywhere else", () => {
    expect(strayCloses("Progress on #235. It does not close #235.")).toEqual(["#235"]);
    expect(strayCloses("It doesn’t fix #12")).toEqual(["#12"]);
    expect(strayCloses("Progress on #9; the rest will close #9 later")).toEqual(["#9"]);
    expect(strayCloses("Partly fixes #9")).toEqual(["#9"]);
    expect(strayCloses("PR #283's body closed\n#235 that way")).toEqual(["#235"]);
    expect(
      strayCloses("Doesn't close https://github.com/Local-Cardboard/localcardboard/issues/5"),
    ).toEqual(["https://github.com/Local-Cardboard/localcardboard/issues/5"]);
  });

  it("refuses a phrase wrapped onto a line that doesn't start a sentence", () => {
    expect(strayCloses("This PR does not\nclose #235.")).toEqual(["#235"]);
    expect(strayCloses("- This PR does not\n  close #235.")).toEqual(["#235"]);
    expect(strayCloses("This PR does not:\nclose #235")).toEqual(["#235"]);
  });
});

describe("reading a merge out of a command", () => {
  it("splits words as the shell does", () => {
    expect(shellWords(`gh pr merge "7" --squash;gh pr merge 8`)).toEqual([
      "gh",
      "pr",
      "merge",
      "7",
      "--squash",
      ";",
      "gh",
      "pr",
      "merge",
      "8",
    ]);
    expect(shellWords(`x --body $'a\\nb\\x0ac' 'it''s' && y`)).toEqual([
      "x",
      "--body",
      "a\nb\nc",
      "its",
      "&&",
      "y",
    ]);
  });

  it("finds every merge, its PR, repo and own message", () => {
    const merges = mergesIn(
      'cd w && gh -R o/r pr merge --squash --subject "12" https://github.com/o/r/pull/7\ngh pr merge --squash -b "Body"',
    );
    expect(merges).toEqual([
      { pr: "https://github.com/o/r/pull/7", repo: "o/r", subject: "12", body: null },
      { pr: "", repo: "", subject: null, body: "Body" },
    ]);
    expect(mergesIn("gh pr merge 3 --body-file b.md", { cwd: "/w", read: () => "B" })).toEqual([
      { pr: "3", repo: "", subject: null, body: "B" },
    ]);
  });

  it("leaves a merge mentioned in a message alone", () => {
    expect(mergesIn('git commit -m "Document gh pr merge 7"')).toEqual([]);
    expect(mergesIn("echo gh pr merge 7")).toEqual([]);
    expect(mergesIn("gh pr view 7")).toEqual([]);
  });
});

describe("what a merge would leave on main", () => {
  const prs: Record<string, PullRequest> = {
    "7": { title: "Search: more", body: "Body.", commits: ["Title\n\nIt never fixes #5"] },
    "8": { title: "Icons", body: "Closes #3", commits: ["Implement change\n\nCloses #3"] },
    "9": { title: "Partly fixes #6", body: "Body.", commits: [] },
  };
  const stray = (command: string) =>
    landing(command, { github: (pr) => prs[pr] ?? null }).flatMap((t) =>
      t === null ? ["unread"] : strayCloses(t),
    );

  it("checks the PR's title, body and the commits the squash writes", () => {
    expect(stray("gh pr merge 8 --squash")).toEqual([]);
    expect(stray("gh pr merge 7 --squash")).toEqual(["#5"]);
    expect(stray("gh pr merge 9 --squash")).toEqual(["#6", "#6"]);
    expect(stray("gh pr merge 8 --squash && gh pr merge 7 --squash")).toEqual(["#5"]);
  });

  it("takes the merge's own squash message over the commits", () => {
    expect(stray('gh pr merge 7 --squash --body "Search: more."')).toEqual([]);
    expect(stray('gh pr merge 8 --squash --body "It does not close #4"')).toEqual(["#4"]);
  });

  it("refuses a merge whose PR can't be read", () => {
    expect(stray("gh pr merge 404 --squash")).toEqual(["unread"]);
  });

  it("blocks through the hook's own stdin and exit code, and passes anything else", () => {
    const run = (command: string) =>
      spawnSync("node", [".claude/hooks/closing-words.mjs"], {
        input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: process.cwd() }),
        encoding: "utf8",
      });
    expect(run("ls").status).toBe(0);
    expect(run('git commit -m "It does not close #9"').status).toBe(0);
  });
});
