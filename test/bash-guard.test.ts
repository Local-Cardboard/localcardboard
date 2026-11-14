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
  it("lets through what the removed rules used to stop", () => {
    for (const command of [
      "gh issue view 41",
      "gh pr create --title x",
      "npm run -s lint",
      "npm run lint | tail -5",
    ]) {
      expect(bash(command), command).toEqual(passes);
    }
  });

  it("stops tests pointed at the card database, set in front or exported ahead", () => {
    const throwaway =
      "Tests reset the tables they touch: point DATABASE_URL at localcardboard_test or a throwaway database (createdb <worktree name>), never localcardboard\n";
    for (const command of [
      "PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///localcardboard npm test",
      "export DATABASE_URL=postgresql:///localcardboard && npm run test -- test/x.test.ts",
      "DATABASE_URL=postgres://u@localhost:5432/localcardboard?sslmode=disable npx vitest run",
      "DATABASE_URL=postgresql:///localcardboard npm run -s test",
      "DATABASE_URL=postgresql:///localcardboard npm t",
      "DATABASE_URL=postgresql:///localcardboard npm t -- test/x.test.ts",
      'DATABASE_URL="postgresql:///localcardboard" npm test',
      "DATABASE_URL='postgresql:///localcardboard' npx vitest",
      'export DATABASE_URL="postgresql:///localcardboard" && npm test',
      "export DATABASE_URL='postgresql:///localcardboard' && npx vitest",
      "env DATABASE_URL=postgresql:///localcardboard npm test",
      "PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///localcardboard timeout 600 npm test",
      "DATABASE_URL=postgresql:///localcardboard timeout -k 5 600 npm test",
      "DATABASE_URL=postgresql:///localcardboard timeout --signal=KILL 600 npm test",
      "env -i DATABASE_URL=postgresql:///localcardboard npm test",
      "env -u FOO DATABASE_URL=postgresql:///localcardboard npm test",
      "DATABASE_URL=postgresql:///localcardboard npm tst",
      "DATABASE_URL=postgresql:///localcardboard npm run-script test",
    ]) {
      expect.soft(bash(command), command).toEqual({ code: 2, said: throwaway });
    }
    for (const command of [
      "PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///localcardboard_test npm test",
      "DATABASE_URL=postgresql:///localcardboard_test npm t",
      'DATABASE_URL="postgresql:///t3-412" npm test',
      "env DATABASE_URL=postgresql:///localcardboard_test npm test",
      "DATABASE_URL=postgresql:///t3-412 timeout 600 npm test",
      "DATABASE_URL=postgresql:///t3-412 timeout -k 5 600 npm test",
      "env -i DATABASE_URL=postgresql:///localcardboard_test npm test",
      "DATABASE_URL=postgresql:///localcardboard npm t-shirt",
      "DATABASE_URL=postgresql:///localcardboard npm run t",
      'export NOTE="DATABASE_URL=postgresql:///localcardboard" && npm test',
      'export DATABASE_URL="postgresql:///localcardboard" && env DATABASE_URL="postgresql:///localcardboard_test" npm test',
      "export DATABASE_URL='postgresql:///localcardboard' && unset DATABASE_URL && npm t",
      'DATABASE_URL="postgresql:///localcardboard" npm run search -- bolt',
      'DATABASE_URL="postgresql:///localcardboard" npm run search -- bolt && npm t',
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

  // main-guard reads commands through the same call.mjs, so how it reads quotes,
  // heredocs and $( ) is held here.
  it("reads a command inside $( ) or after a heredoc, and not one that is only quoted words", () => {
    const cardTests = "DATABASE_URL=postgresql:///localcardboard npm test";
    expect(bash(`git commit -m "${cardTests}" -m 'a | ${cardTests}'`)).toEqual(passes);
    expect(bash(`gh issue create --body-file - <<EOF\n${cardTests}\nEOF\necho done`)).toEqual(
      passes,
    );
    expect(bash(`x="$(${cardTests})"`).code).toBe(2);
    expect(bash(`cat <<-EOF\n\tbody\n\tEOF\n${cardTests}`).code).toBe(2);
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
