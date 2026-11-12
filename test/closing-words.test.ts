import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { messageOf, strayCloses } from "../.claude/hooks/closing-words.mjs";

// GitHub closes an issue that a merged PR, or a commit on main, names after
// close, fix or resolve, whatever surrounds the phrase: "It does not" before it
// shut issue 235 on merge (PR #283, Nov 11, 2026). So a closing phrase may
// only stand as a line of its own that starts a sentence.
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

describe("what it reads", () => {
  const files: Record<string, string> = { "/w/b.md": "It does not close #1" };
  const opts = {
    cwd: "/w",
    read: (p: string) => {
      if (!(p in files)) throw new Error("ENOENT");
      return files[p]!;
    },
    github: (pr: string) =>
      pr === "7"
        ? "Search: more\n\nBody.\n\nIt never fixes #5"
        : pr === ""
          ? "Partly fixes #6"
          : pr === "11"
            ? "Implement change\n\nCloses #9"
            : "",
  };
  const stray = (command: string) => strayCloses(messageOf(command, opts) ?? "");

  it("reads PR and commit messages, inline and from files relative to cwd", () => {
    expect(stray('gh pr create --title t --body "Closes #9"')).toEqual([]);
    expect(stray(`git commit -m 'Fixes #3'`)).toEqual([]);
    expect(stray('gh pr create --title t --body "It does not close #9"')).toEqual(["#9"]);
    expect(stray("gh pr edit 3 --body-file b.md")).toEqual(["#1"]);
    expect(stray("git commit -q -F - <<'EOF'\nTitle\n\nCloses #4\nEOF")).toEqual([]);
    expect(stray("git commit -q -F - <<'EOF'\nTitle, which fixes #4\nEOF")).toEqual(["#4"]);
    expect(stray("git commit -q -F - <<'MSG'\nCloses #4\nMSG")).toEqual([]);
    expect(stray("git commit -m $'This does not close\\n#9'")).toEqual(["#9"]);
  });

  it("checks the PR's own body and commits on merge", () => {
    expect(stray("gh pr merge 7 --squash --match-head-commit abc")).toEqual(["#5"]);
    expect(stray("gh pr merge --squash 7")).toEqual(["#5"]);
    expect(stray("gh pr merge --squash")).toEqual(["#6"]);
    expect(stray("gh pr merge 8 --squash")).toEqual([]);
    expect(stray('gh pr merge "7" --squash')).toEqual(["#5"]);
    expect(stray("gh pr merge 8 --squash && gh pr merge 7 --squash")).toEqual(["#5"]);
    expect(stray("gh pr merge 11 --squash")).toEqual([]);
    expect(stray('gh pr merge 8 --squash --body "It does not close #3"')).toEqual(["#3"]);
    expect(messageOf("gh pr merge 9", { ...opts, github: () => null })).not.toBeNull();
  });

  it("leaves other commands alone", () => {
    expect(messageOf("gh pr view 3 --json body", opts)).toBeNull();
    expect(messageOf("echo 'does not close #1'", opts)).toBeNull();
    // A message that mentions a merge doesn't start one.
    expect(stray('git commit -m "Document gh pr merge"')).toEqual([]);
    expect(stray("git commit -F - <<'EOF'\nThen gh pr merge 7 runs\nEOF")).toEqual([]);
  });

  it("blocks through the hook's own stdin and exit code", () => {
    const run = (command: string) =>
      spawnSync("node", [".claude/hooks/closing-words.mjs"], {
        input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: process.cwd() }),
        encoding: "utf8",
      });
    const blocked = run(`gh pr create --title t --body "Progress on #9. It does not close #9."`);
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toContain("Progress on #N");
    expect(run(`gh pr create --title t --body "Closes #9"`).status).toBe(0);
    expect(run("ls").status).toBe(0);
  });
});
