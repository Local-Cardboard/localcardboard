#!/usr/bin/env node
// PreToolUse hook for Bash: tests reset tables, so never run them against the
// card database. Report the rule on stderr and stop the call with exit 2.
// Commands hidden inside strings, such as bash -c "npm test", are not inspected.
import { commandsOf, readCall } from "./call.mjs";

// `VAR=x ` settings in front of a command.
const settings = String.raw`(?:\w+=\S*\s+)*`;
// The env wrapper and timeout with its duration, each with its own options
// (`env -i`, `timeout -k 5 600`) and followed by assignments.
const wrappers = String.raw`(?:env\s+(?:-u\s+\S+\s+|-\S+\s+)*${settings}|timeout\s+(?:-\S+\s+(?:[^-\s]\S*\s+)?)*\S+\s+${settings})*`;

// A DATABASE_URL set in front of a test command, or set or exported ahead of it.
function testsCardDatabase(commands) {
  const cardDatabase = /\bDATABASE_URL=postgres(ql)?:\/\/[^\s/]*\/localcardboard(?=[?\s]|$)/;
  const tests = new RegExp(
    String.raw`^${settings}${wrappers}(npm\s+((run(-script)?\s+)?(-\S+\s+)*test|(-\S+\s+)*(t|tst))|npx\s+vitest)(?=\s|$)`,
  );
  let setAhead = false;
  for (const command of commands) {
    // A value set in front of the test command is the one it gets.
    const own = /\bDATABASE_URL=/.test(command);
    if (tests.test(command) && (own ? cardDatabase.test(command) : setAhead)) return true;
    if (/^unset\s+(\S+\s+)*DATABASE_URL\b/.test(command)) setAhead = false;
    // `DATABASE_URL=x` or `export DATABASE_URL=x` alone, for the commands after it.
    const setting = /^(export\s+)?(\w+=\S*\s*)+$/.test(command);
    if (setting && /\bDATABASE_URL=/.test(command)) setAhead = cardDatabase.test(command);
  }
  return false;
}

const call = await readCall();
if (
  testsCardDatabase(commandsOf(call.tool_input?.command, { preserveAssignments: ["DATABASE_URL"] }))
) {
  process.stderr.write(
    "Tests reset the tables they touch: point DATABASE_URL at localcardboard_test or a throwaway database (createdb <worktree name>), never localcardboard\n",
  );
  process.exit(2);
}
