#!/usr/bin/env node
// PreToolUse hook for Bash: tests reset tables, so never run them against the
// card database. Report the rule on stderr and stop the call with exit 2.
// Commands hidden inside strings, such as bash -c "npm test", are not inspected.
import { readCall } from "./call.mjs";
import { CARD_DATABASE_RULE, runsTestsOnCardDatabase } from "./card-database-tests.mjs";

const call = await readCall();
if (runsTestsOnCardDatabase(call.tool_input?.command)) {
  process.stderr.write(CARD_DATABASE_RULE);
  process.exit(2);
}
