import { commandsOf } from "./call.mjs";

export const CARD_DATABASE_RULE =
  "Tests reset the tables they touch: never point DATABASE_URL at localcardboard. Leave it unset and `npm test` makes a database of its own\n";

// `VAR=x ` settings in front of a command.
const settings = String.raw`(?:\w+=\S*\s+)*`;
// The env wrapper and timeout with its duration, each with its own options
// (`env -i`, `timeout -k 5 600`) and followed by assignments.
const bin = String.raw`(?:\S*\/)?`;
const wrappers = String.raw`(?:${bin}env\s+(?:(?:-[uC]|--unset|--chdir)\s+\S+\s+|-\S+\s+)*${settings}|${bin}timeout\s+(?:(?:-[ks]|--kill-after|--signal)\s+\S+\s+|-\S+\s+)*\S+\s+${settings})*`;
const pmFlags = String.raw`(?:(?:-[Cw]|--prefix|--userconfig|--workspace|--cwd|--dir)\s+\S+\s+|-\S+\s+)*`;
const nodeFlags = String.raw`(?:(?:-[rCe]|--import|--require|--loader|--conditions|--env-file|--eval)\s+\S+\s+|-\S+\s+)*`;
// npm's test command and its aliases, a package manager's test script, and Vitest
// by npx, by node or by its path.
const runners = [
  String.raw`${bin}npm\s+${pmFlags}(?:t|tst)`,
  String.raw`${bin}(?:npm|pnpm|yarn|bun)\s+${pmFlags}(?:run(?:-script)?\s+${pmFlags})?test`,
  String.raw`(?:${bin}npx\s+${pmFlags}|${bin}node\s+${nodeFlags})?(?:\S*\/)?vitest(?:\.mjs)?`,
].join("|");
const testCommand = new RegExp(String.raw`^${settings}${wrappers}(?:${runners})(?=\s|$)`);

/** Whether one simple command, as `commandsOf` gives it, runs the tests. */
export function isTestCommand(command) {
  return testCommand.test(command);
}

/**
 * Whether a command given as its words, as `lcb-verify.sh run` gets it, runs the
 * tests: the command behind any env or timeout in front of it, or each command of
 * the line a shell runs with -c (`bash -c "npm test"`).
 */
export function isTestArgv(argv) {
  const words = withoutWrappers(argv);
  const line = shellLine(words);
  return line === undefined ? isTestCommand(words.join(" ")) : commandsOf(line).some(isTestCommand);
}

// The words after any env, with its options and settings, and timeout, with its
// options and duration.
function withoutWrappers(argv) {
  let i = 0;
  for (;;) {
    const command = argv[i]?.replace(/^.*\//, "");
    if (command === "env") {
      for (i++; argv[i]?.startsWith("-"); i++) {
        if (/^(-[uC]|--unset|--chdir)$/.test(argv[i])) i++;
      }
      while (/^\w+=/.test(argv[i] ?? "")) i++;
    } else if (command === "timeout") {
      for (i++; argv[i]?.startsWith("-"); i++) {
        if (/^(-[ks]|--kill-after|--signal)$/.test(argv[i])) i++;
      }
      i++;
    } else return argv.slice(i);
  }
}

// The line a shell runs with -c, read past its other options (`-euo pipefail -c`).
function shellLine([shell, ...args]) {
  if (!/^(\S*\/)?(ba|da|z)?sh$/.test(shell ?? "")) return undefined;
  let readsLine = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") return readsLine ? args[i + 1] : undefined;
    if (arg.startsWith("--")) continue;
    if (!/^[-+]\w+$/.test(arg)) return readsLine ? arg : undefined;
    readsLine ||= arg.startsWith("-") && arg.includes("c");
    if (/[oO]/.test(arg)) i++;
  }
  return undefined;
}

export function runsTestsOnCardDatabase(line) {
  const commands = commandsOf(line, { preserveAssignments: ["DATABASE_URL"] });
  const cardDatabase = /\bDATABASE_URL=postgres(ql)?:\/\/[^\s/]*\/localcardboard(?=[?\s]|$)/;
  let setAhead = false;
  for (const command of commands) {
    // A value set in front of the test command is the one it gets.
    const own = /\bDATABASE_URL=/.test(command);
    if (isTestCommand(command) && (own ? cardDatabase.test(command) : setAhead)) return true;
    if (/^unset\s+(\S+\s+)*DATABASE_URL\b/.test(command)) setAhead = false;
    // `DATABASE_URL=x` or `export DATABASE_URL=x` alone, for the commands after it.
    const setting = /^(export\s+)?(\w+=\S*\s*)+$/.test(command);
    if (setting && /\bDATABASE_URL=/.test(command)) setAhead = cardDatabase.test(command);
  }
  return false;
}

// Run as a script, as `lcb-verify.sh run` runs it: exit 1 when its arguments run the tests.
if (import.meta.main) process.exit(isTestArgv(process.argv.slice(2)) ? 1 : 0);
