import { commandsOf } from "./call.mjs";

export const CARD_DATABASE_RULE =
  "Tests reset the tables they touch: never point DATABASE_URL at localcardboard. Leave it unset and `npm test` makes a database of its own\n";

const ENV_VALUE_FLAGS = new Set(["-u", "-C", "--unset", "--chdir", "-S", "--split-string"]);
const TIMEOUT_VALUE_FLAGS = new Set(["-k", "-s", "--kill-after", "--signal"]);
const PM_VALUE_FLAGS = new Set([
  "-C",
  "-w",
  "-F",
  "--prefix",
  "--userconfig",
  "--workspace",
  "--cwd",
  "--dir",
  "--filter",
]);
const NPX_VALUE_FLAGS = new Set([...PM_VALUE_FLAGS, "-p", "--package", "-c", "--call"]);
const NODE_VALUE_FLAGS = new Set([
  "-r",
  "-C",
  "--import",
  "--require",
  "--loader",
  "--conditions",
  "--env-file",
]);
const NODE_CODE_FLAGS = new Set(["-e", "--eval", "-p", "--print"]);

function commandName(token) {
  return token ? token.replace(/^.*\//, "") : "";
}

function isVitestBinary(token) {
  return /^(?:\S*\/)?vitest(?:\.mjs)?$/.test(token ?? "");
}

// Tokenize one simple shell command line into words, unquoting single/double quotes and
// backslash escapes so `"/usr/bin/npm" --prefix '/tmp/Local Cardboard' test` keeps its
// real word boundaries and executable name.
function splitShellWords(line) {
  const words = [];
  let current = "";
  let hasWord = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (/\s/.test(c)) {
      if (hasWord) {
        words.push(current);
        current = "";
        hasWord = false;
      }
    } else if (c === "'") {
      hasWord = true;
      const close = line.indexOf("'", i + 1);
      current += line.slice(i + 1, close < 0 ? line.length : close);
      i = close < 0 ? line.length : close;
    } else if (c === '"') {
      hasWord = true;
      for (i++; i < line.length && line[i] !== '"'; i++) {
        if (line[i] === "\\" && i + 1 < line.length && '"\\$`'.includes(line[i + 1])) i++;
        current += line[i];
      }
    } else if (c === "\\" && i + 1 < line.length) {
      hasWord = true;
      current += line[++i];
    } else {
      hasWord = true;
      current += c;
    }
  }
  if (hasWord) words.push(current);
  return words;
}

// Split a shell script string (as passed to `bash -c`) into its simple commands while
// keeping quotes intact inside each command, stripping comments and skipping heredoc bodies.
function shellSimpleCommands(line) {
  const commands = [];
  let current = "";
  let depth = 0;
  let heredocs = [];
  const flush = () => {
    const trimmed = current
      .trim()
      .replace(/^((do|then|else|elif|if|while|until|time|!|\{)\s+)+/, "");
    if (trimmed) commands.push(trimmed);
    current = "";
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    const heredoc = c === "<" && /^<<(-?)\s*(['"]?)([^\s'"<>;&|()]+)\2/.exec(line.slice(i));
    if (c === "\\") {
      if (line[i + 1] !== "\n") current += line.slice(i, i + 2);
      i++;
    } else if (c === "'") {
      const close = line.indexOf("'", i + 1);
      const end = close < 0 ? line.length : close + 1;
      current += line.slice(i, end);
      i = end - 1;
    } else if (c === '"') {
      const start = i;
      for (i++; i < line.length && line[i] !== '"'; i++) {
        if (line[i] === "\\") {
          i++;
        } else if (line.startsWith("$(", i)) {
          const inner = extractSubstitution(line, i + 2);
          commands.push(...shellSimpleCommands(inner.text));
          i = inner.end - 1;
        }
      }
      current += line.slice(start, Math.min(i + 1, line.length));
    } else if (line.startsWith("<<<", i)) {
      current += "<<<";
      i += 2;
    } else if (heredoc) {
      heredocs.push({ tabs: heredoc[1] === "-", word: heredoc[3] });
      current += "<<";
      i += heredoc[0].length - 1;
    } else if (c === "\n") {
      flush();
      for (const { tabs, word } of heredocs) {
        while (i + 1 < line.length) {
          const next = line.indexOf("\n", i + 1);
          const bodyLine = line.slice(i + 1, next < 0 ? line.length : next);
          i = next < 0 ? line.length - 1 : next;
          if ((tabs ? bodyLine.replace(/^\t+/, "") : bodyLine) === word) break;
        }
      }
      heredocs = [];
    } else if (c === "#" && /(^|\s)$/.test(current)) {
      const next = line.indexOf("\n", i);
      i = next < 0 ? line.length : next - 1;
    } else if (c === "$" && line[i + 1] === "(") {
      const inner = extractSubstitution(line, i + 2);
      commands.push(...shellSimpleCommands(inner.text));
      current += "$()";
      i = inner.end - 1;
    } else if (c === "&" && (line[i - 1] === ">" || line[i + 1] === ">")) {
      current += c;
    } else if (";&|()".includes(c)) {
      if (c === "(") depth++;
      if (c === ")") depth = Math.max(0, depth - 1);
      flush();
    } else {
      current += c;
    }
  }
  flush();
  return commands;
}

function extractSubstitution(line, start) {
  let depth = 1;
  let i = start;
  while (i < line.length && depth > 0) {
    const c = line[i];
    if (c === "\\") {
      i += 2;
    } else if (c === "'") {
      const close = line.indexOf("'", i + 1);
      i = close < 0 ? line.length : close + 1;
    } else if (c === '"') {
      for (i++; i < line.length && line[i] !== '"'; i++) {
        if (line[i] === "\\") i++;
      }
      i++;
    } else {
      if (c === "(") depth++;
      else if (c === ")") depth--;
      i++;
    }
  }
  return { text: line.slice(start, depth === 0 ? i - 1 : i), end: i };
}

// The words after any leading VAR=x settings, env (with its options and settings),
// and timeout (with its options and duration).
function withoutWrappers(argv) {
  let i = 0;
  for (;;) {
    while (/^\w+=/.test(argv[i] ?? "")) i++;
    const cmd = commandName(argv[i]);
    if (cmd === "env") {
      for (i++; argv[i]?.startsWith("-"); i++) {
        if (argv[i] === "--") {
          i++;
          break;
        }
        if (ENV_VALUE_FLAGS.has(argv[i])) i++;
      }
      while (/^\w+=/.test(argv[i] ?? "")) i++;
    } else if (cmd === "timeout") {
      for (i++; argv[i]?.startsWith("-"); i++) {
        if (argv[i] === "--") {
          i++;
          break;
        }
        if (TIMEOUT_VALUE_FLAGS.has(argv[i])) i++;
      }
      i++;
    } else {
      return argv.slice(i);
    }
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

// Advance past flags (and any separate option values they take) to the next positional word.
function skipFlags(tokens, start, valueFlags) {
  let i = start;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token === "--") return i + 1;
    if (!token.startsWith("-")) return i;
    if (valueFlags.has(token)) i++;
    i++;
  }
  return i;
}

function isDirectTestInvocation(words) {
  if (words.length === 0) return false;
  const cmd = commandName(words[0]);
  if (isVitestBinary(words[0])) return true;

  if (cmd === "npm" || cmd === "pnpm" || cmd === "yarn" || cmd === "bun") {
    const subIndex = skipFlags(words, 1, PM_VALUE_FLAGS);
    const sub = words[subIndex];
    if (!sub) return false;
    if (sub === "test") return true;
    if (cmd === "npm" && (sub === "t" || sub === "tst")) return true;
    if (sub === "run" || sub === "run-script") {
      const scriptIndex = skipFlags(words, subIndex + 1, PM_VALUE_FLAGS);
      return words[scriptIndex] === "test";
    }
    return false;
  }

  if (cmd === "npx") {
    const targetIndex = skipFlags(words, 1, NPX_VALUE_FLAGS);
    const target = words[targetIndex];
    if (!target) return false;
    if (isVitestBinary(target)) return true;
    return commandName(target) === "node" && isDirectTestInvocation(words.slice(targetIndex));
  }

  if (cmd === "node") {
    let i = 1;
    while (i < words.length) {
      const token = words[i];
      if (token === "--") {
        i++;
        break;
      }
      if (!token.startsWith("-")) break;
      if (NODE_CODE_FLAGS.has(token)) return false;
      if (NODE_VALUE_FLAGS.has(token)) i++;
      i++;
    }
    return isVitestBinary(words[i]);
  }

  return false;
}

/** Whether one simple command, as `commandsOf` gives it, runs the tests. */
export function isTestCommand(command) {
  return isTestArgv(splitShellWords(command));
}

/**
 * Whether a command given as its words, as `lcb-verify.sh run` gets it, runs the
 * tests: the command behind any env or timeout in front of it, or each command of
 * the line a shell runs with -c (`bash -c "npm test"`).
 */
export function isTestArgv(argv) {
  const words = withoutWrappers(argv);
  const line = shellLine(words);
  if (line !== undefined) {
    return shellSimpleCommands(line).some((cmd) => isTestArgv(splitShellWords(cmd)));
  }
  return isDirectTestInvocation(words);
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
