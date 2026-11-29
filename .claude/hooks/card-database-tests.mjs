import { commandWords, shellLine, withoutWrappers } from "./call.mjs";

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

/** Whether a shell line runs the tests in any of its commands. */
export function isTestCommand(command) {
  return commandWords(command).some(isTestArgv);
}

/**
 * Whether a command given as its words, as `lcb-verify.sh run` gets it, runs the
 * tests: the command behind any settings and wrappers in front of it, or each command
 * of the line a shell runs with -c (`bash -c "npm test"`).
 */
export function isTestArgv(argv) {
  const words = withoutWrappers(argv);
  const line = shellLine(words);
  return line === undefined ? isDirectTestInvocation(words) : isTestCommand(line);
}

// Run as a script, as `lcb-verify.sh run` runs it: exit 1 when its arguments run the tests.
if (import.meta.main) process.exit(isTestArgv(process.argv.slice(2)) ? 1 : 0);
