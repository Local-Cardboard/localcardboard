import { commandWords, shellLine, unwrap } from "./call.mjs";

// The flags that take a value, for each program that can start the tests.
const PM_VALUES = new Set(
  "-C -w -F --prefix --userconfig --workspace --cwd --dir --filter".split(" "),
);
const NPX_VALUES = new Set([...PM_VALUES, "-p", "--package", "-c", "--call"]);
const NODE_VALUES = new Set("-r -C --import --require --loader --conditions --env-file".split(" "));
const NODE_CODE = new Set(["-e", "--eval", "-p", "--print"]);

const isVitest = (word) => /^(?:\S*\/)?vitest(?:\.mjs)?$/.test(word ?? "");
const programName = (word) => (word ?? "").replace(/^.*\//, "");

// The index of the first word from `start` that is neither a flag nor a flag's value.
function operand(words, start, values) {
  let i = start;
  while (words[i]?.startsWith("-")) {
    if (words[i] === "--") return i + 1;
    i += values.has(words[i]) ? 2 : 1;
  }
  return i;
}

function runsTests(words) {
  const program = programName(words[0]);
  if (isVitest(words[0])) return true;
  if (["npm", "pnpm", "yarn", "bun"].includes(program)) {
    const verb = operand(words, 1, PM_VALUES);
    const sub = words[verb];
    if (sub === "run" || sub === "run-script") {
      return words[operand(words, verb + 1, PM_VALUES)] === "test";
    }
    return sub === "test" || (program === "npm" && (sub === "t" || sub === "tst"));
  }
  if (program === "npx") {
    const target = operand(words, 1, NPX_VALUES);
    if (isVitest(words[target])) return true;
    return programName(words[target]) === "node" && runsTests(words.slice(target));
  }
  if (program === "node") {
    const script = operand(words, 1, NODE_VALUES);
    return isVitest(words[script]) && !words.slice(1, script).some((word) => NODE_CODE.has(word));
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
  const { words, line } = unwrap(argv);
  const nested = line ?? shellLine(words);
  return nested === undefined ? runsTests(words) : isTestCommand(nested);
}

// Run as a script, as `lcb-verify.sh run` runs it: exit 1 when its arguments run the tests.
if (import.meta.main) process.exit(isTestArgv(process.argv.slice(2)) ? 1 : 0);
