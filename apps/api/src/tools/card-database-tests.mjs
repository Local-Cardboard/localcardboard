import { commandsWithInput, shellInput, unwrap } from "./call.mjs";

// Finds the ways a person or an agent would start the tests. It can't read all of a shell:
// it misses a script file, alias or function from elsewhere, a program named by a variable,
// `npm t{est,}`, a word from xargs' input, find -exec, parallel, trap, su -c, script -c, a
// workspace command of pnpm or yarn, code given to node -e or bun -e, a program in front that
// call.mjs doesn't list (`prlimit npm test`), text a shell reads from a file or from more than
// a plain echo, printf or cat (`bash <(echo npm test)`), and a case inside $(). The tests
// themselves refuse a verification copy's database too (test/test-database.ts).

const flags = (alone, values) => ({
  alone: new Set(alone.split(" ")),
  values: new Set(values.split(" ")),
});
// The flags that take no value and those that take one, for each program that can start the
// tests. A --no-… flag never takes one. Any other flag may do either.
const PM = flags(
  "-s --silent -q --quiet -y --yes -g --global --json --bun --if-present --ignore-scripts --include-workspace-root --offline --recursive --verbose --workspaces",
  "-C -w -F --prefix --userconfig --workspace --cwd --dir --filter --loglevel",
);
// pnpm's -w means the workspace root.
const PNPM = {
  alone: new Set([...PM.alone, "-r", "-w"]),
  values: new Set([...PM.values].filter((flag) => flag !== "-w")),
};
const NPX = { alone: PM.alone, values: new Set([...PM.values, "-p", "--package", "-c", "--call"]) };
const NODE = flags(
  "--enable-source-maps --experimental-strip-types --test --watch",
  "-r -C --import --require --loader --conditions --env-file --run --tsconfig",
);
const NODE_CODE = /^(?:-p?e|-p|--eval|--print)(?:=|$)/;
// Only as Bun's first word: `bun --eval=1 test` and `bun run -e 1 test` run the tests.
const BUN_CODE = /^(?:-e|-p|--eval|--print)$/;

const TEST_SCRIPTS = new Set(["test", "audit:tests"]);
// npm's other names for a command, and how short each can be cut.
const NPM_NAMES = [
  ["test", "tes"],
  ["tst", "ts"],
  ["run-script", "run-"],
  ["rum", "rum"],
  ["urn", "ur"],
  ["exec", "exe"],
  ["install-test", "install-t"],
  ["install-ci-test", "install-ci"],
  ["clean-install-test", "clean-install-"],
  ["sit", "si"],
];
const TESTS = new Set("test install-test install-ci-test clean-install-test".split(" "));
const SHORT_TESTS = new Set("t tst it cit sit".split(" "));
const RUN = new Set("run run-script rum urn".split(" "));
const EXEC = new Set("exec x dlx".split(" "));

const programName = (word) => (word ?? "").replace(/^.*\//s, "");
const isTestProgram = (word) =>
  /^(?:.*\/)?(?:vitest(?:\.mjs|\/dist\/cli\.js)?(?:@[^/]*)?|test-audit\.ts)$/s.test(word ?? "");
// Text that only the shell or env can fill in. It could be anything, so it counts as the tests.
const isUnknown = (word) => /[$\0]/.test(word ?? "");
const isTestScript = (word) => TEST_SCRIPTS.has(word) || isUnknown(word);

// Every index from `start` where the first word that is neither a flag nor a flag's value can be.
function operands(words, start, { alone, values }) {
  const found = new Set();
  const seen = new Set();
  const open = [start];
  for (let i; (i = open.pop()) !== undefined;) {
    if (seen.has(i)) continue;
    seen.add(i);
    const word = words[i];
    if (word === "--") found.add(i + 1);
    else if (!word?.startsWith("-")) found.add(i);
    else {
      if (!values.has(word)) open.push(i + 1);
      if (!alone.has(word) && !/^--no-|=/.test(word)) open.push(i + 2);
    }
  }
  return [...found];
}

const runs = (words, at) => isUnknown(words[at]) || isTestArgv(words.slice(at));

// npx, npm exec and the like: a program and its words, or a line after -c.
function executes(words, start) {
  const lines = words.slice(start).flatMap((word, i, rest) => {
    if (word === "-c" || word === "--call") return rest[i + 1] ?? [];
    return word.startsWith("--call=") ? word.slice("--call=".length) : [];
  });
  return lines.some(isTestCommand) || operands(words, start, NPX).some((at) => runs(words, at));
}

function managerRunsTests(program, words) {
  if (program === "bun" && BUN_CODE.test(words[1])) return false;
  const known = program === "pnpm" ? PNPM : PM;
  return operands(words, 1, known).some((at) => {
    let name = words[at] ?? "";
    if (program === "npm") {
      const full = NPM_NAMES.find(
        ([long, short]) => long.startsWith(name) && name.startsWith(short),
      );
      name = full?.[0] ?? name;
    }
    if (TESTS.has(name)) return true;
    if (SHORT_TESTS.has(name) && (program === "npm" || program === "pnpm")) return true;
    // Only npm needs `run` before a script's name.
    if (TEST_SCRIPTS.has(name) && program !== "npm") return true;
    if (EXEC.has(name)) return executes(words, at + 1);
    if (!RUN.has(name)) return runs(words, at);
    return operands(words, at + 1, known).some(
      (script) => isTestScript(words[script]) || isTestArgv(words.slice(script)),
    );
  });
}

function nodeRunsTests(words, start) {
  return operands(words, start, NODE).some((at) => {
    const before = words.slice(start, at);
    const run = before.findIndex((word) => /^--run(?:=|$)/.test(word));
    if (run >= 0) return isTestScript(before[run].split("=")[1] ?? before[run + 1]);
    return isTestProgram(words[at]) && !before.some((word) => NODE_CODE.test(word));
  });
}

function runsTests(words) {
  if (isTestProgram(words[0])) return true;
  const program = programName(words[0]);
  if (["npm", "pnpm", "yarn", "bun"].includes(program)) return managerRunsTests(program, words);
  if (["npx", "bunx", "pnpx"].includes(program)) return executes(words, 1);
  if (program === "corepack") return isTestArgv(words.slice(1));
  if (program === "node") return nodeRunsTests(words, 1);
  if (program === "tsx") return nodeRunsTests(words, words[1] === "watch" ? 2 : 1);
  return false;
}

/** Whether a shell line runs the tests in any of its commands. */
export function isTestCommand(command) {
  return commandsWithInput(command).some(({ words, input }) => isTestArgv(words, input));
}

/**
 * Whether a command given as its words, as `lcb-verify.sh run` gets it, runs the
 * tests: the command behind any settings and wrappers in front of it, or each command
 * of the lines a shell reads from -c (`bash -c "npm test"`) or from `input`.
 */
export function isTestArgv(argv, input) {
  const { words, line } = unwrap(argv);
  const shell = shellInput(words);
  const nested = line ?? shell.line ?? (shell.stdin ? input : undefined);
  return nested === undefined ? runsTests(words) : isTestCommand(nested);
}

// Run as a script, as `lcb-verify.sh run` runs it: exit 1 when its arguments run the tests.
if (import.meta.main) process.exit(isTestArgv(process.argv.slice(2)) ? 1 : 0);
