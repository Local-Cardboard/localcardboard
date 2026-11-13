import { spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The guard and the call.mjs it reads the call with, run as Claude Code runs a
// PreToolUse hook: the tool call as JSON on stdin, exit 2 and stderr to stop it.
describe("the bash-guard hook", () => {
  const hook = resolve(".claude/hooks/bash-guard.mjs");
  const run = (input: string) => {
    const ran = spawnSync("node", [hook], { input, encoding: "utf8" });
    return { code: ran.status, said: ran.stdout + ran.stderr };
  };
  const bash = (command: string) =>
    run(JSON.stringify({ tool_name: "Bash", tool_input: { command } }));
  const passes = { code: 0, said: "" };
  const useJson =
    "Read an issue with: gh issue view <n> --json number,title,body,labels,comments,milestone,parent,blockedBy,blocking\n";

  it("stops reading an issue without --json, with the line to use", () => {
    expect(bash("gh issue view 41")).toEqual({ code: 2, said: useJson });
    expect(bash("gh issue view 41 --comments")).toEqual({ code: 2, said: useJson });
    expect(bash("cd /tmp && gh issue view 41 | head -40")).toEqual({ code: 2, said: useJson });
    expect(bash("gh issue view 41 --json title,body,comments")).toEqual(passes);
    // Bash runs a $( ) inside double quotes, so its command is read too.
    expect(bash('body="$(gh issue view 41)"')).toEqual({ code: 2, said: useJson });
    expect(bash("gh issue view 41 \\\n  --json title")).toEqual(passes);
    // Inside a loop or a condition, after a here-string, and with the command's own words continued.
    expect(bash('for n in 41 42; do gh issue view "$n"; done')).toEqual({ code: 2, said: useJson });
    expect(bash("if true; then gh issue view 41; fi")).toEqual({ code: 2, said: useJson });
    expect(bash("cat <<< body\ngh issue view 41")).toEqual({ code: 2, said: useJson });
    expect(bash("gh issue \\\n  view 41")).toEqual({ code: 2, said: useJson });
    expect(bash("for n in 41 42; do gh issue view $n --json title; done")).toEqual(passes);
    expect(bash("cd /some/folder && gh issue view 41 --json title,body,comments")).toEqual(passes);
  });

  it("stops a PR opened without its milestone, and names the flag", () => {
    const useMilestone =
      'Open a PR with its milestone: gh pr create --milestone "<milestone>" …; repo-wide upkeep with none: LCB_NO_MILESTONE=1 gh pr create …\n';
    expect(bash("gh pr create --title x")).toEqual({ code: 2, said: useMilestone });
    expect(bash('gh pr create --title x --milestone "M15: Hooks for written rules"')).toEqual(
      passes,
    );
    expect(bash("gh pr create --title x --milestone=M15")).toEqual(passes);
    expect(bash("LCB_NO_MILESTONE=1 gh pr create --title x")).toEqual(passes);
    expect(bash("GH_TOKEN=x gh pr create --title x")).toEqual({ code: 2, said: useMilestone });
    // The repository named first, and the same prefixes on the issue row.
    expect(bash("gh -R local-cardboard/localcardboard pr create --title x")).toEqual({
      code: 2,
      said: useMilestone,
    });
    expect(bash("GH_TOKEN=x gh issue view 41").code).toBe(2);
    expect(bash("GH_TOKEN=x gh issue view 41 --json title")).toEqual(passes);
  });

  it("stops a PR command that hides its own output, silenced or piped", () => {
    const runBare =
      "Run the PR commands bare, as npm run pr:<name> <n>: no -s or --silent, and no pipe into tail, head or grep (docs/agents/pull-requests.md)\n";
    for (const command of [
      "npm run -s pr:ready 3",
      "npm run --silent pr:findings 3",
      "npm run pr:ready 3 | tail -5",
      "npm run pr:reply 3 f.json | tail -2",
      "cd /w && npm run pr:merge 3 |& grep ready",
      "npm run pr:ready 3 2>&1 | tail -5",
    ]) {
      expect(bash(command)).toEqual({ code: 2, said: runBare });
    }
    expect(bash("npm run pr:ready 3")).toEqual(passes);
    // Only the pipeline the PR command is in counts.
    expect(bash("npm run pr:ready 3 && git log | head -3")).toEqual(passes);
  });

  it("stops tests pointed at the card database, set in front or exported ahead", () => {
    const throwaway =
      "Tests reset the tables they touch: point DATABASE_URL at localcardboard_test or a throwaway database (createdb <worktree name>), never localcardboard\n";
    for (const command of [
      "PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///localcardboard npm test",
      "export DATABASE_URL=postgresql:///localcardboard && npm run test -- test/x.test.ts",
      "DATABASE_URL=postgres://u@localhost:5432/localcardboard?sslmode=disable npx vitest run",
      "DATABASE_URL=postgresql:///localcardboard npm run -s test",
    ]) {
      expect(bash(command)).toEqual({ code: 2, said: throwaway });
    }
    for (const command of [
      "PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///localcardboard_test npm test",
      "PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///t3-719a7555 npm test",
      "PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///localcardboard npm run search -- bolt",
      // The value in front of the test command wins over one exported ahead, and unset clears it.
      "export DATABASE_URL=postgresql:///localcardboard && DATABASE_URL=postgresql:///localcardboard_test npm test",
      "export DATABASE_URL=postgresql:///localcardboard && unset DATABASE_URL && npm test",
      // Set for the search only, then tests on PGlite.
      "DATABASE_URL=postgresql:///localcardboard npm run search -- bolt && npm test",
    ]) {
      expect(bash(command)).toEqual(passes);
    }
  });

  it("lets through a call that only carries the words, in quotes or a heredoc", () => {
    expect(
      bash(`git commit -m "Stop gh issue view; run it with --json" -m 'a | gh issue view 41'`),
    ).toEqual(passes);
    expect(
      bash(
        `git commit -m "$(cat <<'EOF'\nThe hook stops "gh issue view 41" (said "x)").\ngh issue view 41\nEOF\n)"`,
      ),
    ).toEqual(passes);
    expect(bash("gh issue create --body-file - <<EOF\ngh issue view 41\nEOF\necho done")).toEqual(
      passes,
    );
    // A command after the heredoc is still read.
    expect(bash("cat <<-EOF\n\tbody\n\tEOF\ngh issue view 41")).toEqual({ code: 2, said: useJson });
  });

  it("keeps a pipeline whole for a rule about what a command is piped into", async () => {
    const { pipelinesOf } = await import(resolve(".claude/hooks/call.mjs"));
    expect(pipelinesOf("cd x && npm test | tail -5 || echo 'a | b'")).toEqual([
      "cd x",
      "npm test | tail -5",
      "echo ''",
    ]);
    expect(pipelinesOf("gh pr view 41 |& tail -5")).toEqual(["gh pr view 41 |& tail -5"]);
  });

  it("lets a call it can't read through, with no message", () => {
    for (const input of [
      "",
      "gh issue view 41",
      '{"tool_input": {"command": "gh issue',
      "null",
      "{}",
    ]) {
      expect(run(input)).toEqual(passes);
    }
    // A stdin that can't be read at all: one opened for writing only (EBADF).
    const unreadable = openSync("/dev/null", "w");
    const ran = spawnSync("node", [hook], {
      stdio: [unreadable, "pipe", "pipe"],
      encoding: "utf8",
    });
    closeSync(unreadable);
    expect({ code: ran.status, said: ran.stdout + ran.stderr }).toEqual(passes);
  });
});
