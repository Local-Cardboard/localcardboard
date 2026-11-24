// The rule bash-guard holds a Bash call to: tests reset tables, so never run them
// against the card database. Apart from the hook, so a test can ask it without
// starting a process for each command.
import { commandsOf } from "./call.mjs";

export const CARD_DATABASE_RULE =
  "Tests reset the tables they touch: never point DATABASE_URL at localcardboard. Leave it unset and `npm test` makes a database of its own\n";

// `VAR=x ` settings in front of a command.
const settings = String.raw`(?:\w+=\S*\s+)*`;
// The env wrapper and timeout with its duration, each with its own options
// (`env -i`, `timeout -k 5 600`) and followed by assignments.
const wrappers = String.raw`(?:env\s+(?:-u\s+\S+\s+|-\S+\s+)*${settings}|timeout\s+(?:-\S+\s+(?:[^-\s]\S*\s+)?)*\S+\s+${settings})*`;

// Whether the command line runs tests with a DATABASE_URL for the card database, set
// in front of the test command or set or exported ahead of it.
export function runsTestsOnCardDatabase(line) {
  const commands = commandsOf(line, { preserveAssignments: ["DATABASE_URL"] });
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
