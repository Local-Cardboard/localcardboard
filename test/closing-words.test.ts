import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import {
  mergesIn,
  plainShell,
  shellWords,
  strayCloses,
  verdict,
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
    expect(strayCloses("This PR does not <<NOTE\nCloses #9")).toEqual(["#9"]);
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
  const texts = (c: string) => shellWords(c).map((w) => w.text);

  it("splits words as the shell does", () => {
    expect(texts(`gh pr merge "7" --squash;gh pr merge 8 \\\n  --body 'it''s' # done`)).toEqual([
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
      "--body",
      "its",
    ]);
  });

  it("reads a plain merge: its PR, repo, folder and own message", () => {
    expect(
      mergesIn('cd w && gh -R o/r pr merge --squash --subject "12" https://github.com/o/r/pull/7', {
        cwd: "/x",
      }),
    ).toEqual({
      merges: [
        {
          pr: "https://github.com/o/r/pull/7",
          repo: "o/r",
          subject: "12",
          body: null,
          squash: true,
          cwd: "/x/w",
        },
      ],
      problem: null,
    });
    expect(mergesIn("GH_REPO=o/r gh pr merge 7 --squash").merges[0]?.repo).toBe("o/r");
    // Quoting the subcommand doesn't hide it; a keyword as a message is a message.
    expect(mergesIn("gh -R o/r \"pr\" 'merge' 7 --squash").merges[0]?.pr).toBe("7");
    expect(mergesIn("gh pr merge 7 --squash --body done").merges[0]?.body).toBe("done");
    expect(mergesIn('gh pr merge 7 --body "It does not clo\\\nse #9"').merges[0]?.body).toBe(
      "It does not close #9",
    );
    expect(mergesIn("cd w &&\n  gh pr merge 7", { cwd: "/x" }).merges[0]?.cwd).toBe("/x/w");
    expect(mergesIn("cd ~/w && gh pr merge 7").merges[0]?.cwd).toBe(`${homedir()}/w`);
    // Repo flags between pr and merge, and a quoted GH_REPO, still name the repo.
    expect(mergesIn("gh pr -R o/r merge 7").merges[0]?.repo).toBe("o/r");
    expect(mergesIn("gh pr -Ro/r merge 7").merges[0]?.repo).toBe("o/r");
    expect(mergesIn("GH_REPO=o/r ~/.local/bin/gh pr merge 7").merges[0]?.repo).toBe("o/r");
    expect(mergesIn('cd "~/w" && gh pr merge 7', { cwd: "/x" }).merges[0]?.cwd).toBe("/x/~/w");
    expect(mergesIn('gh pr merge -b"Fixes the (thing)."').merges[0]?.body).toBe(
      "Fixes the (thing).",
    );
    const read = (p: string) => (p === "/w/b.md" ? "B" : "");
    expect(mergesIn("gh pr merge 3 --body-file b.md", { cwd: "/w", read }).merges[0]?.body).toBe(
      "B",
    );
  });

  it("refuses a merge in any form it can't read for certain", () => {
    for (const command of [
      'BODY="It does not close #9"; gh pr merge 8 --squash --body "$BODY"',
      "gh pr merge 7 --squash --body-file - <<'EOF'\nIt does not close #4\nEOF",
      "if gh pr checks 7; then gh pr merge 7 --squash; fi",
      "(cd ../other && gh pr merge --squash)",
      "timeout 60 gh pr merge 7 --squash",
      "gh pr merge 7 --squash && gh pr merge 8 --squash",
      "gh pr merge 7 --body `cat b.md`",
      "gh pr merge 7 --squash --body-file /nowhere/b.md",
      "bash -c 'gh pr merge 7 --squash'",
      "gh pr merge 7 --auto --squash",
      "export GH_REPO=o/r; gh pr merge 7 --squash",
      "GH_HOST=x gh pr merge 7 --squash",
      "cd ../other | gh pr merge 7 --squash",
      "cd ../other; gh pr merge 7 --squash",
      "git fetch && gh pr merge 7 --squash",
      "gh pr merge 7 --squash | cat",
      'gh pr merge 7 --squash & gh pr edit 7 --body "It does not close #9"',
      "echo $(gh pr merge 7 --squash)",
      "x=`gh pr merge 7`",
      "bash -c 'gh pr -R o/r merge 7 --squash'",
      'GH_REPO="o/r" gh pr merge 7',
    ])
      expect(
        mergesIn(command, {
          read: () => {
            throw new Error();
          },
        }).problem,
      ).not.toBeNull();
  });

  it("leaves a command alone that only mentions a merge", () => {
    expect(mergesIn('git commit -m "Document gh pr merge 7"')).toEqual({
      merges: [],
      problem: null,
    });
    expect(mergesIn("gh pr view 7 $(echo x)")).toEqual({ merges: [], problem: null });
    expect(mergesIn("echo pr merge")).toEqual({ merges: [], problem: null });
    expect(plainShell("gh pr merge 7 --body 'a $b (c)'")).toBe(true);
    expect(plainShell('gh pr merge 7 --body "a $b"')).toBe(false);
  });
});

describe("what a merge would leave on main", () => {
  const prs: Record<string, PullRequest> = {
    "7": { title: "Search: more", body: "Body.", commits: ["Title\n\nIt never fixes #5"] },
    "8": { title: "Icons", body: "Closes #3", commits: ["Implement change\n\nCloses #3"] },
    "9": { title: "Partly fixes #6", body: "Body.", commits: [] },
  };
  const why = (command: string) => verdict(command, { github: (pr) => prs[pr] ?? null });

  it("checks the PR's title, body and the commits the squash writes", () => {
    expect(why("gh pr merge 8 --squash --delete-branch --match-head-commit abc")).toBeNull();
    expect(why("gh pr merge 7 --squash")).toContain("would close #5");
    expect(why("gh pr merge 9 --squash")).toContain("would close #6");
  });

  it("takes the merge's own squash message over the commits, but not for a merge commit", () => {
    expect(why('gh pr merge 7 --squash --body "Search: more."')).toBeNull();
    expect(why('gh pr merge 8 --squash --body "It does not close #4"')).toContain("#4");
    expect(why('gh pr merge 7 --merge --body "Clean."')).toContain("#5");
  });

  it("refuses a merge whose PR can't be read", () => {
    expect(why("gh pr merge 404 --squash")).toContain("couldn't read");
  });

  it("blocks through the hook's own stdin and exit code, and passes anything else", () => {
    const run = (command: string) =>
      spawnSync("node", [".claude/hooks/closing-words.mjs"], {
        input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: process.cwd() }),
        encoding: "utf8",
        env: { ...process.env, CLOSING_WORDS_PRS: JSON.stringify(prs) },
      });
    expect(run("ls").status).toBe(0);
    expect(run('git commit -m "It does not close #9"').status).toBe(0);
    expect(run("gh pr merge 8 --squash").status).toBe(0);
    const blocked = run("gh pr merge 7 --squash --delete-branch");
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toContain("would close #5");
    expect(run("gh pr merge 404 --squash").stderr).toContain("couldn't read");
    expect(run('gh pr merge 8 --body "$X"').stderr).toContain("plain command");
  });
});
