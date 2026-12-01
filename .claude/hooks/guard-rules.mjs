// The shell guard's rules (decision 147): what a shell line would do that this shared
// server can't take back. Each rule reads the line as the shell would run it: past
// wrappers (`env`, `timeout`, `xargs`), into `bash -c`, `eval` and a shell's heredoc, up to
// three shells deep, with the variables, `cd`s, `for` lists and globs the line itself sets.
// A value set outside the line, such as a variable from an earlier tool call, can't be
// seen (docs/agents/agent-guard.md).
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, normalize, resolve } from "node:path";
import { parseShell, plainWord, readsStdin, shellLine, unwrap } from "./call.mjs";

/** Each rule's name and the reason an agent reads when it stops a call. */
export const RULES = {
  P0: "The guard could not fully analyze this call. Run it again as plain shell with fewer argument combinations and no more than three nested shells.",
  K1: "Other sessions share this server: kill only a pid you started (kill <pid>, fuser -k <port>/tcp), never by name or pattern (pkill, killall, kill $(pgrep …)), and never pause one with kill -STOP (LOC-127).",
  K2: "T3 Code, the share server and the tmux server are shared: never stop, kill or disable t3code.service or lcb-share.service (a restart of lcb-share is fine), and never run tmux kill-server; end your own session with tmux kill-session -t <name>.",
  G1: "Git hooks check every commit and push here: never skip them (--no-verify, commit -n, SKIP_SIMPLE_GIT_HOOKS) or change them (core.hooksPath, files in .git/hooks). Fix what the hook names and run the command again.",
  G2: "Never force-push (--force, -f, --force-with-lease, --force-if-includes, --mirror, --prune, a +refspec), never delete main, and never turn on auto-merge (gh pr merge --auto). To bring a PR branch up to date, merge origin/main into it (git merge origin/main) and push (decision 152).",
  S1: "That reads or writes a secret (a key, a token, a .env file). Never put a secret's contents in a command or a transcript; ls, stat and test only look at one. For Graphify's model key, run npm run graph:extract.",
  R1: "That deletes a folder this server needs (/, ~, a .git, ~/.t3, ~/.claude, ~/.codex, ~/.gemini, ~/.agents, ~/.config, ~/.ssh, ~/.bun, ~/.mem0, the main checkout or another worktree), or one a variable names that the guard can't see. Delete inside your own worktree by its path, and remove a worktree with git worktree remove.",
  B1: "That deletes a branch or a worktree that may hold unpushed work (git branch -D, git worktree remove --force, git update-ref -d). Use git branch -d, which refuses an unmerged branch; for merged t3/ branches, npm run branches:prune shows what it would archive (decision 148); or ask Ronny.",
};

const UNKNOWN = "\u0000";
const MOST_SHELLS = 3;
// A command's words are checked in every combination of their values up to this many;
// past it, in enough combinations to take each value of each word once.
const MOST_CHOICES = 64;
// The values one word or variable takes before the rest count as unknown.
const MOST_VALUES = 5000;
const MOST_GLOB_ENTRIES = 5000;

/**
 * The rules a shell line breaks, as `{ rule, reason }`, in rule order, run in `cwd`
 * (undefined when unknown) by an account whose home is `home`.
 */
export function checkCommand({ command, cwd, home, shellArgv = false }) {
  const hits = new Set();
  const state = {
    home,
    cwd,
    vars: new Map([["HOME", [home]]]),
    worktree: cwd && worktreeOf(cwd),
    main: join(home, "localcardboard"),
  };
  // The explicit outer shell in argv carries the same command a string supplies directly.
  checkLine(command, state, shellArgv ? -1 : 0, hits);
  return Object.keys(RULES)
    .filter((rule) => hits.has(rule))
    .map((rule) => ({ rule, reason: RULES[rule] }));
}

function checkLine(line, state, depth, hits) {
  if (depth > MOST_SHELLS) {
    hits.add("P0");
    return;
  }
  const commands = parseShell(line);
  let states = [state];
  for (const command of commands) states = checkSimple(command, commands, states, depth, hits);
}

function checkSimple(command, commands, states, depth, hits) {
  let settings = 0;
  while (settings < command.words.length && isAssignment(command.words[settings])) settings++;
  const runs = states.map((state) => {
    // Bash never splits, globs or brace-expands the value of a setting before the command.
    const lists = command.words.flatMap((word, index) =>
      index < settings
        ? [[[plainWord(word)]]]
        : braceWords(word).map((each) => expand(each, state)),
    );
    for (const word of command.words.slice(0, settings)) assign(word, state, hits);
    checkRedirects(command, state, hits);
    const variants = settings === command.words.length ? [] : variantsOf(lists, hits);
    return { state, variants, before: variants.length > 1 ? copyOf(state) : state };
  });
  const ran = runs.filter(({ variants }) => variants.length > 0);
  const after = runs.filter(({ variants }) => variants.length === 0).map(({ state }) => state);
  for (const [state, fields] of commandVariants(ran, hits)) {
    checkRun(fields, command, commands, state, depth, hits);
    after.push(state);
  }
  const byFolder = new Map();
  for (const state of after) if (!byFolder.has(state.cwd)) byFolder.set(state.cwd, state);
  return [...byFolder.values()];
}

function* commandVariants(runs, hits) {
  for (const { state, variants } of runs) yield [state, variants[0]];
  const count = runs.reduce((sum, { variants }) => sum + variants.length, 0);
  let remaining = runs;
  if (count > MOST_CHOICES) {
    const widest = runs.reduce((best, run) =>
      run.variants.length > best.variants.length ? run : best,
    );
    if (runs.some((run) => run !== widest && run.variants.length > 1)) hits.add("P0");
    remaining = [widest];
  }
  for (const { variants, before } of remaining) {
    for (const fields of variants.slice(1)) yield [copyOf(before), fields];
  }
}

function checkRun(fields, command, commands, state, depth, hits) {
  const words = fields.map(unescape);
  const {
    words: run,
    fields: runFields,
    wrappers,
    environments,
    line: wrapped,
  } = unwrap(words, fields);
  const program = basename(run[0] ?? "");
  const args = run.slice(1);
  const argFields = runFields.slice(1);
  const caller = state;
  if (environments.length) {
    state = copyOf(caller);
    for (const env of environments) {
      if (env.unsupported) hits.add("P0");
      // env opens its own input files before changing directory for the child.
      for (const file of env.files) {
        if (file.includes(UNKNOWN)) hits.add("P0");
        if (namesSecret(file, state)) hits.add("S1");
      }
      if (env.chdir !== undefined) {
        state.cwd = envDirectory(env.chdir, state.cwd);
        if (state.cwd === undefined) hits.add("P0");
      }
      for (const word of env.settings) {
        if (/^SKIP_SIMPLE_GIT_HOOKS=/.test(word) || /core\.hookspath/i.test(word)) hits.add("G1");
      }
    }
  }

  const line = wrapped ?? shellLine(run);
  if (line !== undefined) checkLine(line.replaceAll(UNKNOWN, " "), state, depth + 1, hits);
  else if (readsStdin(run)) {
    if (hasOpaqueShellStdin(command, commands)) hits.add("P0");
    for (const { body, op, word } of command.redirects) {
      if (body !== undefined) checkLine(body, state, depth + 1, hits);
      if (op === "<<<")
        checkLine(unescape(firstFields(word, caller)[0] ?? ""), state, depth + 1, hits);
    }
  }
  if (program === "eval") {
    const evaluated = args.slice(args[0] === "--" ? 1 : 0).join(" ");
    checkLine(evaluated.replaceAll(UNKNOWN, " "), state, depth + 1, hits);
  }
  if (DECLARES.has(program)) {
    for (const word of command.words.filter((word) => isAssignment(word, true))) {
      assign(word, state, hits);
    }
  }
  if (program === "for" && args[1] === "in") forList(command.words, state);
  if (program === "find") checkFoundCommands(args, argFields, state, depth, hits);

  if (breaksK1(program, args, wrappers, command, commands)) hits.add("K1");
  if (breaksK2(program, args)) hits.add("K2");
  if (program === "git") checkGit(args, hits);
  if (program === "gh" && breaksAutoMerge(args)) hits.add("G2");
  if (!showsNoContents(program, args)) {
    args.forEach((arg, index) => {
      const skipped = KEY_USERS.has(program) && args[index - 1] === "-i";
      if (!skipped && namesSecret(argFields[index], state, true)) hits.add("S1");
    });
  }
  if (program === "dd") {
    for (const field of argFields) {
      const file = /^(?:if|of)=(.+)$/s.exec(field)?.[1];
      if (file && namesSecret(tildeText(file, state), state, true)) hits.add("S1");
    }
  }
  for (const index of changedArgs(program, args)) {
    if (inHooks(argFields[index], state)) hits.add("G1");
  }
  if (deletes(program, args, argFields, state)) hits.add("R1");
  if (program === "cd" || program === "pushd") state.cwd = changedDirectory(argFields, state);
  if (program === "popd") state.cwd = undefined;
}

// The shell connects its pipeline first and applies redirections from left to right.
function hasOpaqueShellStdin(command, commands) {
  const piped = commands
    .slice(0, commands.indexOf(command))
    .some((other) => other.pipeline === command.pipeline);
  const opaque = new Map([[0, piped]]);
  for (const { fd, op, source, move, close, word } of command.redirects) {
    let unreadable = false;
    if (source !== undefined) unreadable = opaque.get(source) ?? true;
    else if (op === "<&" || op === ">&") unreadable = !close;
    else if (op === "<" || op === "<>") unreadable = word.parts.some((part) => "commands" in part);
    opaque.set(fd, unreadable);
    if (move) opaque.set(source, false);
    if (op.startsWith("&>")) opaque.set(2, unreadable);
  }
  return opaque.get(0);
}

function envDirectory(field, cwd) {
  if (!field || field.includes(UNKNOWN) || (!cwd && !field.startsWith("/"))) return undefined;
  let text = unescape(field);
  if (hasGlob(field)) {
    const paths = globPaths(field, cwd);
    if (!paths || paths.length > 1) return undefined;
    text = paths[0] ?? text;
  }
  const absolute = text.startsWith("/") ? text : `${cwd}/${text}`;
  try {
    return realpathSync(absolute);
  } catch {
    return normalize(absolute);
  }
}

function copyOf(state) {
  return { ...state, vars: new Map(state.vars) };
}

function variantsOf(lists, hits) {
  const count = lists.reduce((product, choices) => product * choices.length, 1);
  if (count <= MOST_CHOICES) {
    return lists.reduce(
      (variants, choices) =>
        variants.flatMap((fields) => choices.map((choice) => [...fields, ...choice])),
      [[]],
    );
  }
  const most = Math.max(...lists.map((choices) => choices.length));
  if (count > most) hits.add("P0");
  return Array.from({ length: most }, (_, k) =>
    lists.flatMap((choices) => choices[k % choices.length]),
  );
}

const RUNS_A_COMMAND = new Set(["-exec", "-execdir", "-ok", "-okdir"]);

// Each command find runs (-exec … ; or +) is checked as a command of its own, once for
// each path find hands {} (`foundPaths`).
function checkFoundCommands(args, fields, state, depth, hits) {
  for (let i = 0; i < args.length; i++) {
    if (!RUNS_A_COMMAND.has(args[i])) continue;
    const end = commandEnd(args, i);
    const runs = new Map();
    for (const path of foundPaths(args, fields, state)) {
      const each = fields.slice(i + 1, end).map((field) => field.replaceAll("{}", () => path));
      runs.set(JSON.stringify(each), each);
    }
    for (const each of runs.values()) {
      const command = { words: each.map(wordOf), redirects: [], pipeline: -1 };
      checkSimple(command, [], [copyOf(state)], depth, hits);
    }
    i = end;
  }
}

function commandEnd(args, i) {
  let end = i + 1;
  while (end < args.length && args[end] !== ";" && !(args[end] === "+" && args[end - 1] === "{}"))
    end++;
  return end;
}

// find's words past the commands it runs (-exec … ;), so none of theirs reads as a test.
function findTests(args) {
  const tests = [];
  for (let i = 0; i < args.length; i++) {
    if (RUNS_A_COMMAND.has(args[i])) i = commandEnd(args, i);
    else tests.push(args[i]);
  }
  return tests;
}

// Whether a name can pass find's -name tests: all of them, or with -o all of one
// alternative's; any name with !, -not or ,.
function findTakes(args) {
  const tests = findTests(args);
  if (tests.some((test) => ANY_NAME.has(test))) return () => true;
  const alternatives = [[]];
  for (let i = 0; i < tests.length; i++) {
    if (tests[i] === "-o" || tests[i] === "-or") alternatives.push([]);
    else if (tests[i] === "-name" || tests[i] === "-iname") {
      alternatives.at(-1).push(namePattern(tests[i], tests[++i]));
    }
  }
  return (name) => alternatives.some((patterns) => patterns.every((pattern) => pattern.test(name)));
}

// The paths find hands {}: each start folder, unless every -name test misses it, and what
// below it the tests can take: the start's own entries and each secret the guard knows of at
// any depth.
function foundPaths(args, fields, state) {
  const names = args.flatMap((arg, index) =>
    arg === "-name" || arg === "-iname" ? [fields[index + 1] ?? "*"] : [],
  );
  const takesName = findTakes(args);
  const takes = (path) => takesName(basename(path));
  return findStarts(args, fields).flatMap((start) => {
    const itself = findKeeps(args, start) ? [] : [start];
    const folders = startFolders(start, state);
    if (!folders) return [...itself, ...names.map((name) => `${start}/${name}`)];
    const below = folders.flatMap((folder) => {
      const entries = listing(folder, false);
      const own = entries
        ? entries.filter(takes).map(escapeGlob)
        : names.map((name) => `${escapeGlob(folder)}/${name}`);
      const secrets = secretsBelow(folder, state.home);
      return [...own, ...[...secrets.found.filter(takes), ...secrets.unlisted].map(escapeGlob)];
    });
    return [...itself, ...below];
  });
}

function startFolders(start, state) {
  if (start.includes(UNKNOWN)) return undefined;
  if (hasGlob(start)) return globPaths(start, state.cwd);
  const text = unescape(start);
  if (!state.cwd && !text.startsWith("/")) return undefined;
  return [resolve(state.cwd ?? "/", text)];
}

// The secrets the guard knows of below a folder: each secret file, and what each secret
// folder holds, or the folder itself when it holds more than MOST_GLOB_ENTRIES.
function secretsBelow(folder, home) {
  const found = SECRET_FILES.flatMap((place) => globPaths(join(home, place), undefined) ?? []);
  const unlisted = [];
  for (const place of SECRET_FOLDERS) {
    const secret = join(home, place);
    const top = isInside(folder, secret, true) ? folder : secret;
    if (!isInside(top, folder, true)) continue;
    const paths = listing(top, true);
    if (paths) found.push(top, ...paths);
    else unlisted.push(top);
  }
  return { found: found.filter((path) => isInside(path, folder)), unlisted };
}

// The paths in a folder, and in each folder below it when `deep`, as find walks them
// without following a link; undefined past MOST_GLOB_ENTRIES.
function listing(folder, deep) {
  const paths = [];
  const folders = [folder];
  for (let next = 0; next < folders.length; next++) {
    let entries;
    try {
      entries = readdirSync(folders[next], { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const path = join(folders[next], entry.name);
      if (paths.push(path) > MOST_GLOB_ENTRIES) return undefined;
      if (deep && entry.isDirectory()) folders.push(path);
    }
  }
  return paths;
}

function findStarts(args, fields) {
  let i = 0;
  while (/^-(H|L|P|O\d?)$/.test(args[i] ?? "") || args[i] === "-D") i += args[i] === "-D" ? 2 : 1;
  if (args[i] === "--") i++;
  const end = args.slice(i).findIndex((arg) => /^[-(!,]/.test(arg));
  const starts = fields.slice(i, end < 0 ? args.length : i + end);
  return starts.length ? starts : ["."];
}

// A field as a word whose expansion gives the field back: its globs unquoted, the rest
// quoted, so no brace, tilde or setting is read into it again.
function wordOf(field) {
  const parts = [];
  for (let i = 0; i < field.length; i++) {
    const char = field[i];
    if (char === UNKNOWN) parts.push({ unknown: true, quoted: true });
    else if (char === "\\") parts.push({ text: field[++i] ?? "", quoted: true });
    else parts.push({ text: char, quoted: !"*?[".includes(char) });
  }
  return { parts };
}

const DECLARES = new Set(["export", "declare", "typeset", "local", "readonly"]);
// Programs whose -i names a key they use without showing it.
const KEY_USERS = new Set(["ssh", "scp", "sftp"]);

const KILLS_BY_NAME = new Set(["pkill", "killall"]);
const FINDS_BY_NAME = new Set(["pgrep", "pidof", "ps"]);
const STOP = new Set(["STOP", "SIGSTOP"]);

function breaksK1(program, args, wrappers, command, commands) {
  if (KILLS_BY_NAME.has(program)) return true;
  if (program !== "kill") return false;
  if (sendsStop(args)) return true;
  if (command.words.some((word) => runsFinder(word))) return true;
  return (
    wrappers.includes("xargs") &&
    commands.some(
      (other) =>
        other !== command &&
        other.pipeline === command.pipeline &&
        FINDS_BY_NAME.has(programOf(other)),
    )
  );
}

// kill's options that take no signal.
const KILL_FLAGS = new Set([
  "-a",
  "--all",
  "-p",
  "--pid",
  "-l",
  "--list",
  "-L",
  "--table",
  "-r",
  "--require-handler",
  "--verbose",
]);

// Whether kill sends STOP, read as bash's builtin and util-linux's /bin/kill read it: -s, -n
// and --signal may repeat, attached (-sSTOP, --signal=STOP) or not, and the last one wins; a
// bare -SIG counts only before any signal, and a dash word after one is a process group
// (kill -9 -19); -q and --queue take a value, attached or not; --timeout <ms> <signal> sends
// a second signal later.
function sendsStop(args) {
  let readings;
  for (let i = 0; i < args.length && args[i] !== "--" && args[i].startsWith("-"); i++) {
    const arg = args[i];
    if (KILL_FLAGS.has(arg) || /^(?:-q.|--queue=)/s.test(arg)) continue;
    if (arg === "-q" || arg === "--queue") {
      i++;
      continue;
    }
    if (arg === "--timeout") {
      if (isStop(args[i + 2])) return true;
      i += 2;
      continue;
    }
    if (["-s", "-n", "--signal"].includes(arg)) readings = [args[++i]];
    else if (arg.startsWith("--signal=")) readings = [arg.slice("--signal=".length)];
    // -sSTOP gives the signal after -s; before any signal, -stop may name it whole.
    else if (/^-[sn]./s.test(arg))
      readings = readings ? [arg.slice(2)] : [arg.slice(2), arg.slice(1)];
    else if (readings) break;
    else readings = [arg.slice(1)];
  }
  return (readings ?? []).some(isStop);
}

function isStop(signal = "") {
  return STOP.has(signal.toUpperCase()) || (/^\d+$/.test(signal) && Number(signal) === 19);
}

function runsFinder(word) {
  return word.parts.some(
    (part) =>
      "commands" in part && part.commands.some((inner) => FINDS_BY_NAME.has(programOf(inner))),
  );
}

function programOf(command) {
  return basename(unwrap(command.words.map(plainWord)).words[0] ?? "");
}

const STOPS_A_UNIT = new Set(["stop", "kill", "disable", "mask"]);
const STOPS_T3 = new Set([
  ...STOPS_A_UNIT,
  "restart",
  "try-restart",
  "condrestart",
  "reload-or-restart",
  "try-reload-or-restart",
]);
const SYSTEMCTL_VALUE_OPTIONS = new Set([
  "-s",
  "--signal",
  "-o",
  "--output",
  "-t",
  "--type",
  "-p",
  "--property",
  "-P",
  "-H",
  "--host",
  "-M",
  "--machine",
  "-n",
  "--lines",
  "--kill-whom",
  "--kill-value",
  "--state",
  "--job-mode",
  "--root",
  "--image",
  "--what",
  "--timestamp",
  "--message",
  "--drop-in",
]);

function breaksK2(program, args) {
  if (program === "systemctl") {
    const words = args.filter(
      (arg, index) => !arg.startsWith("-") && !SYSTEMCTL_VALUE_OPTIONS.has(args[index - 1]),
    );
    const [verb, ...units] = words;
    return units.some(
      (unit) =>
        (/t3code/.test(unit) && STOPS_T3.has(verb)) ||
        (/^lcb-share(\.service)?$/.test(unit) && STOPS_A_UNIT.has(verb)),
    );
  }
  if (program === "tmux") {
    let shared = true;
    let i = 0;
    for (; i < args.length && args[i].startsWith("-"); i++) {
      const option = /^-[2CDhlNuVv]*([cfLST])(.*)$/s.exec(args[i]);
      if (!option) continue;
      const value = option[2] || (args[++i] ?? "");
      if (option[1] === "L") shared = value === "default";
      if (option[1] === "S") shared = basename(value) === "default";
    }
    const commands = args
      .slice(i)
      .join(" ")
      .split(/(?:^|\s);(?:\s|$)|;(?=\s|$)/)
      .map((each) => each.trim().split(/\s+/)[0] ?? "");
    // tmux takes a command by any prefix no other command shares: kill-ser on.
    return shared && commands.some((name) => name.length >= 8 && "kill-server".startsWith(name));
  }
  return false;
}

const GIT_VALUE_OPTIONS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
  "--super-prefix",
  "--exec-path",
]);
const SKIPS_HOOKS = new Set(["commit", "push", "merge", "rebase", "am"]);
const COMMIT_VALUE_LETTERS = "mFCct";
const PUSH_VALUE_OPTIONS = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);
const TRUNK = /^(?:refs\/heads\/)?(?:main|master)$/;

function checkGit(args, hits) {
  let i = 0;
  const configs = [];
  for (; i < args.length && args[i].startsWith("-"); i++) {
    const [name, value] = args[i].split(/=(.*)/s);
    if (GIT_VALUE_OPTIONS.has(name)) {
      const given = value ?? args[++i] ?? "";
      if (name === "-c" || name === "--config-env") configs.push(given);
    }
  }
  if (configs.some((config) => /^core\.hookspath/i.test(config))) hits.add("G1");
  const sub = args[i];
  const rest = args.slice(i + 1);
  const options = rest.slice(0, endOfOptions(rest));
  if (SKIPS_HOOKS.has(sub) && options.includes("--no-verify")) hits.add("G1");
  if (sub === "commit" && commitSkipsHooks(options)) hits.add("G1");
  if (sub === "config" && setsHooksPath(rest)) hits.add("G1");
  if (sub === "push" && forcesPush(rest)) hits.add("G2");
  if (sub === "branch" && forcesBranchDelete(options)) hits.add("B1");
  if (sub === "worktree" && rest[0] === "remove" && rest.slice(1).some(isForce)) hits.add("B1");
  if (sub === "update-ref" && rest.includes("-d")) hits.add("B1");
}

function endOfOptions(args) {
  const end = args.indexOf("--");
  return end < 0 ? args.length : end;
}

function shortCluster(arg) {
  return /^-[A-Za-z0-9]+$/.test(arg) ? arg.slice(1) : "";
}

function commitSkipsHooks(options) {
  for (let i = 0; i < options.length; i++) {
    for (const letter of shortCluster(options[i])) {
      if (letter === "n") return true;
      if (COMMIT_VALUE_LETTERS.includes(letter)) {
        if (options[i].endsWith(letter)) i++;
        break;
      }
    }
  }
  return false;
}

function setsHooksPath(args) {
  const key = args.findIndex((arg) => /^core\.hookspath$/i.test(arg));
  if (key < 0) return false;
  // A read names itself before the key: git config --get core.hooksPath, git config get …
  const reads = args
    .slice(0, key)
    .some((arg) => /^(--get|--list|-l|--show)/.test(arg) || arg === "get" || arg === "list");
  return !reads && (key < args.length - 1 || args.some((arg) => /^(--unset|unset)/.test(arg)));
}

function forcesPush(args) {
  const positionals = [];
  let deletes = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (/^--(force|force-with-lease|force-if-includes|mirror|prune)(=|$)/.test(arg)) return true;
    if (arg === "--delete") deletes = true;
    else if (PUSH_VALUE_OPTIONS.has(arg)) i++;
    else if (shortCluster(arg).includes("f")) return true;
    else if (shortCluster(arg).includes("d")) deletes = true;
    else if (!arg.startsWith("-")) positionals.push(arg);
  }
  return positionals.slice(1).some((refspec) => {
    if (refspec.startsWith("+")) return true;
    const destination = refspec.includes(":") ? refspec.slice(refspec.indexOf(":") + 1) : refspec;
    const removes = refspec.startsWith(":") || deletes;
    return removes && TRUNK.test(destination);
  });
}

function isForce(arg) {
  return arg === "--force" || shortCluster(arg).includes("f");
}

function forcesBranchDelete(options) {
  if (options.some((arg) => shortCluster(arg).includes("D"))) return true;
  const deletes = options.some((arg) => arg === "--delete" || shortCluster(arg).includes("d"));
  return deletes && options.some(isForce);
}

function breaksAutoMerge(args) {
  let sub = args.indexOf("pr") + 1;
  while (sub > 0 && /^(-R|--repo)/.test(args[sub] ?? ""))
    sub += /^(-R|--repo)$/.test(args[sub]) ? 2 : 1;
  if (sub > 0 && args[sub] === "merge" && args.some((arg) => /^--auto(=|$)/.test(arg))) return true;
  return args[0] === "api" && args.some((arg) => /enablePullRequestAutoMerge/.test(arg));
}

const SHOWS_NO_CONTENTS = new Set([
  "ls",
  "stat",
  "test",
  "[",
  "[[",
  "readlink",
  "realpath",
  "chmod",
  "dirname",
  "basename",
  "echo",
  "printf",
  "cd",
  "pushd",
  "mkdir",
  "true",
  "false",
  ":",
  "du",
  "file",
  "wc",
  "for",
]);
const FIND_ACTIONS = /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/;

function showsNoContents(program, args) {
  return (
    SHOWS_NO_CONTENTS.has(program) ||
    (program === "find" && !args.some((arg) => FIND_ACTIONS.test(arg)))
  );
}

/** Whether a path, as the guard reads one, names a secret: `~` is `home`. */
export function isSecret(path, home) {
  return secretKind(path, home) !== undefined;
}

function secretKind(path, home) {
  const name = basename(path);
  if (/^\/proc\/[^/]+\/(task\/[^/]+\/)?environ$/.test(path)) return "path";
  if (name === ".env" || (name.startsWith(".env.") && name !== ".env.example")) return "name";
  if (name === "mcp_oauth_tokens.json" || name === "antigravity-oauth-token") return "name";
  if (!path.startsWith(`${home}/`)) return undefined;
  const inHome = path.slice(home.length + 1);
  const delivered = inHome.startsWith(DELIVERED);
  if (
    !delivered &&
    SECRET_FOLDERS.some((folder) => inHome === folder || inHome.startsWith(`${folder}/`))
  ) {
    const shared =
      inHome.startsWith(".ssh/") &&
      /^(known_hosts(\.old)?|config|authorized_keys|.*\.pub)$/.test(name);
    return shared ? undefined : "path";
  }
  if (name === "api-key") return "name";
  if (delivered) return undefined;
  return SECRET_FILES.some((place) => isPlace(inHome, place)) ? "path" : undefined;
}

// Whether a path in the home is a secret file's place, where a * stands for one folder.
function isPlace(inHome, place) {
  const names = inHome.split("/");
  const wanted = place.split("/");
  return (
    names.length === wanted.length && wanted.every((name, i) => name === "*" || name === names[i])
  );
}

// The files T3's request_secret hands a session to read in the command it asked for.
const DELIVERED = ".t3/userdata/secrets/files/";

const SECRET_FOLDERS = [
  ".ssh",
  ".aws",
  ".mem0",
  ".config/lcb-github",
  ".cache/lcb-github",
  ".t3/userdata/secrets",
];
// Each secret file the guard knows the place of; find -exec looks for them below its start.
const SECRET_FILES = [
  ".config/localcardboard/anthropic-api-key",
  ".config/localcardboard/mem0.env",
  ".transitions-dev.json",
  ".codex/auth.json",
  ".codex/.credentials.json",
  ".claude/.credentials.json",
  ".claude/plugins/data/*/api-key",
  ".codex/plugins/data/*/api-key",
  ".gemini/antigravity-cli/antigravity-oauth-token",
  ".gemini/antigravity-cli/mcp_oauth_tokens.json",
  ".t3/userdata/providers/antigravity/*/antigravity-acp/antigravity-oauth-token",
  ".t3/userdata/providers/antigravity/*/antigravity-acp/acp_token.json",
  ".t3/userdata/providers/antigravity/*/antigravity-acp/mcp_oauth_tokens.json",
];
const HOLDS_SECRETS = [
  ...SECRET_FOLDERS,
  ...SECRET_FILES,
  ".claude/plugins/data",
  ".codex/plugins/data",
  ".gemini/antigravity-cli",
  ".t3/userdata/providers",
];

function namesSecret(field, state, argument) {
  const option = /^-[^=]*=(.+)$/s.exec(field);
  if (option && namesSecret(tildeText(option[1], state), state, argument)) return true;
  if (field.includes(UNKNOWN)) return partlySeenNamesSecret(field, state);
  if (hasGlob(field))
    return (globPaths(field, state.cwd) ?? []).some((path) => secretPath(path, state, false));
  const text = unescape(field);
  if (!state.cwd && !text.startsWith("/")) return isSecret(`/${basename(text)}`, state.home);
  return secretPath(resolve(state.cwd ?? "/", text), state, argument);
}

function secretPath(path, state, argument) {
  const kind = secretKind(path, state.home);
  if (kind === "path" || (kind === "name" && (!argument || exists(path)))) return true;
  if (path.length > 4096 || path.includes("\n")) return false;
  try {
    return isSecret(realpathSync(path), state.home);
  } catch {
    return false;
  }
}

function partlySeenNamesSecret(field, state) {
  if (field.startsWith(UNKNOWN)) return false;
  const paths = globPaths(field.replaceAll(UNKNOWN, "*"), state.cwd);
  if (paths) return paths.some((path) => secretPath(path, state, false));
  const folder = knownFolder(field, state);
  if (!folder?.startsWith(`${state.home}/`)) return false;
  const inHome = folder.slice(state.home.length + 1);
  return HOLDS_SECRETS.some(
    (secret) =>
      secret === inHome || secret.startsWith(`${inHome}/`) || inHome.startsWith(`${secret}/`),
  );
}

const CHANGES_FILES = new Set([
  "rm",
  "mv",
  "chmod",
  "chown",
  "tee",
  "touch",
  "truncate",
  "unlink",
  "shred",
]);
const WRITES_LAST = new Set(["cp", "ln", "install", "rsync"]);
const EDITS_IN_PLACE = new Set(["sed", "perl"]);

function changedArgs(program, args) {
  const all = args.map((_, index) => index);
  if (CHANGES_FILES.has(program)) return all;
  if (EDITS_IN_PLACE.has(program)) {
    return args.some((arg) => /^-[a-zA-Z]*i/.test(arg) || arg.startsWith("--in-place")) ? all : [];
  }
  if (!WRITES_LAST.has(program)) return [];
  const target =
    program === "rsync"
      ? -1
      : args.findIndex((arg) => arg.startsWith("-t") || arg.startsWith("--target-directory"));
  if (target >= 0) return [target, target + 1].filter((index) => index < args.length);
  const last = args.findLastIndex((arg) => !arg.startsWith("-"));
  return last < 0 ? [] : [last];
}

function inHooks(field, state) {
  if (field.includes(UNKNOWN)) return false;
  const target = field.replace(/^(?:-t|--target-directory=)(?=.)/, "");
  const text = hasGlob(target) ? textBeforeGlob(target) : unescape(target);
  return /\/\.git\/hooks(\/|$)/.test(resolve(state.cwd ?? "/", text));
}

function deletes(program, args, fields, state) {
  if (program === "rm") {
    const end = endOfOptions(args);
    const options = args.slice(0, end).filter((arg) => arg.startsWith("-"));
    if (!options.some((arg) => arg === "--recursive" || /^-[a-zA-Z]*[rR]/.test(arg))) return false;
    const targets = [
      ...fields.slice(0, end).filter((_, index) => !args[index].startsWith("-")),
      ...fields.slice(end + 1),
    ];
    return targets.some((target) => deletesProtected(target, state, false));
  }
  if (program === "find" && args.includes("-delete")) {
    return findStarts(args, fields).some((start) =>
      deletesProtected(start, state, findKeeps(args, start)),
    );
  }
  return false;
}

// find -delete removes its start folder too, and a .git below it, unless a -name or
// -iname test keeps them: every such pattern misses both names, matched as find does,
// and no !, -not, -o or , turns a test around.
const ANY_NAME = new Set(["!", "-not", ","]);
const FIND_OPERATORS = new Set([...ANY_NAME, "-o", "-or"]);

function findKeeps(args, start) {
  const tests = findTests(args);
  if (tests.some((test) => FIND_OPERATORS.has(test))) return false;
  const patterns = tests.flatMap((test, index) =>
    test === "-name" || test === "-iname" ? [namePattern(test, tests[index + 1])] : [],
  );
  const names = [basename(unescape(start)), ".git"];
  return (
    patterns.length > 0 && patterns.every((pattern) => !names.some((name) => pattern.test(name)))
  );
}

// A -name or -iname test as find matches a name: a leading dot is no exception.
function namePattern(test, value = "*") {
  return globRegex(value, { dots: true, fold: test === "-iname" });
}

function deletesProtected(field, state, within) {
  if (field.startsWith(UNKNOWN)) return true;
  if (field.includes(UNKNOWN)) {
    const folder = knownFolder(field, state);
    return folder === undefined || isProtected(folder, state, true);
  }
  if (hasGlob(field)) {
    const paths = globPaths(field, state.cwd);
    if (paths === undefined)
      return isProtected(resolve(state.cwd ?? "/", textBeforeGlob(field)), state, true);
    return paths.some((path) => isProtected(path, state, within));
  }
  const text = unescape(field);
  if (!state.cwd && !text.startsWith("/")) return true;
  return isProtected(resolve(state.cwd ?? "/", text), state, within);
}

function isProtected(path, state, within = false) {
  const target = normalize(path).replace(/(.)\/$/, "$1");
  if (target.split("/").includes(".git")) return true;
  const { worktree, home } = state;
  const inOtherSessionsWorktree =
    worktree === state.main && isInside(target, join(worktree, ".claude/worktrees"), true);
  if (worktree && isInside(target, worktree, within) && !inOtherSessionsWorktree) return false;
  if (worktree && isInside(worktree, target, true)) return true;
  const kept = [...KEPT_WITH_THEIR_CHILDREN, ...KEPT_WITH_EVERYTHING_IN_THEM].map((folder) =>
    join(home, folder),
  );
  if (isInside(home, target, true) || kept.some((folder) => isInside(folder, target, true)))
    return true;
  if (KEPT_WITH_THEIR_CHILDREN.some((folder) => dirname(target) === join(home, folder)))
    return true;
  return [state.main, ...KEPT_WITH_EVERYTHING_IN_THEM.map((folder) => join(home, folder))].some(
    (folder) => isInside(target, folder, true),
  );
}

const KEPT_WITH_THEIR_CHILDREN = [
  ".t3",
  ".t3/userdata",
  ".claude",
  ".codex",
  ".gemini",
  ".agents",
  ".config",
  ".bun",
  ".local/bin",
];
const KEPT_WITH_EVERYTHING_IN_THEM = [
  ".ssh",
  ".mem0",
  ".local/share/lcb-agent-guard",
  ".t3/worktrees",
];

function isInside(path, folder, orSame) {
  return path.startsWith(`${folder}/`) || (orSame && path === folder) || folder === "/";
}

function isAssignment(word, acceptsQuoted = false) {
  const first = word.parts[0];
  return (
    first &&
    "text" in first &&
    (acceptsQuoted || !first.quoted) &&
    /^[A-Za-z_]\w*\+?=/.test(first.text)
  );
}

function assign(word, state, hits) {
  const [first, ...rest] = word.parts;
  const [setting, name, appends] = /^([A-Za-z_]\w*)(\+?)=/.exec(first.text);
  const text = first.text.slice(setting.length);
  const head = { text: first.quoted ? text : tildeText(text, state), quoted: first.quoted };
  const values = valuesOf([head, ...rest], state);
  if (name === "SKIP_SIMPLE_GIT_HOOKS" || values.some((value) => /core\.hookspath/i.test(value))) {
    hits.add("G1");
  }
  const before = appends ? (state.vars.get(name) ?? ["", UNKNOWN]) : [""];
  state.vars.set(name, joined(before, values));
}

function forList([, name, , ...list], state) {
  const values = [];
  for (const word of list) {
    for (const field of allFields(word, state)) {
      const matches =
        hasGlob(field) && !field.includes(UNKNOWN) ? globPaths(field, state.cwd) : undefined;
      values.push(...(matches?.length ? matches : [unescape(field)]));
    }
  }
  state.vars.set(plainWord(name), atMost(values));
}

function changedDirectory(fields, state) {
  const target = fields.find((field) => !/^-[LPe@]+$/.test(field));
  if (target === undefined) return state.home;
  if (target === "-" || target.includes(UNKNOWN)) return undefined;
  const text = hasGlob(target) ? globPaths(target, state.cwd)?.[0] : unescape(target);
  if (text === undefined || (!state.cwd && !text.startsWith("/"))) return undefined;
  return resolve(state.cwd ?? "/", text);
}

function knownFolder(field, state) {
  const text = textBeforeGlob(field.slice(0, field.indexOf(UNKNOWN)));
  if (!text.includes("/")) return undefined;
  const folder = text.endsWith("/") ? text : dirname(text);
  if (!state.cwd && !folder.startsWith("/")) return undefined;
  return resolve(state.cwd ?? "/", folder);
}

function textBeforeGlob(field) {
  const glob = field.search(/(?<!\\)[*?[]/);
  return unescape(glob < 0 ? field : field.slice(0, glob));
}

function checkRedirects(command, state, hits) {
  for (const { op, word } of command.redirects) {
    if (!word || op === "<<<") continue;
    for (const field of allFields(word, state)) {
      if (namesSecret(field, state)) hits.add("S1");
      if (op !== "<" && inHooks(field, state)) hits.add("G1");
    }
  }
}

function firstFields(word, state) {
  return expand(word, state)[0] ?? [];
}

function allFields(word, state) {
  return braceWords(word).flatMap((each) => expand(each, state).flat());
}

// A word's values, each as the fields it splits into: `$NAME` takes each value the line
// gave it, so a word with a `for` variable has one value a choice.
function expand(word, state) {
  let choices = [[""]];
  word.parts.forEach((part, index) => {
    let pieces;
    if ("text" in part) {
      if (part.quoted) pieces = [[escapeGlob(part.text)]];
      else pieces = [[index === 0 ? tildeText(part.text, state) : part.text]];
    } else if ("name" in part) {
      pieces = variable(part, state).map((value) =>
        part.quoted ? [escapeGlob(value)] : value.split(/[ \t\n]+/),
      );
    } else pieces = [[UNKNOWN]];
    const next = [];
    for (const choice of choices) {
      for (const piece of pieces) {
        if (next.length === MOST_VALUES) {
          choices = [...next, [UNKNOWN]];
          return;
        }
        next.push([...choice.slice(0, -1), choice.at(-1) + piece[0], ...piece.slice(1)]);
      }
    }
    choices = next;
  });
  return choices;
}

function variable(part, state) {
  if (part.name === "PWD") return [state.cwd ?? UNKNOWN];
  const values = state.vars.get(part.name) ?? [UNKNOWN];
  return part.fallback === undefined ? values : [...values, tildeText(part.fallback, state)];
}

// A value as an assignment stores it: no globs matched, no fields split.
function valuesOf(parts, state) {
  let values = [""];
  for (const part of parts) {
    const made =
      "commands" in part && part.commands.length === 1
        ? printedPath(part.commands[0], state)
        : undefined;
    const pieces =
      "text" in part ? [part.text] : "name" in part ? variable(part, state) : [made ?? UNKNOWN];
    values = joined(values, pieces);
  }
  return values;
}

function joined(values, pieces) {
  const next = [];
  for (const value of values) {
    for (const piece of pieces) next.push(value + piece);
    if (next.length > MOST_VALUES) break;
  }
  return atMost(next);
}

function atMost(values) {
  return values.length > MOST_VALUES ? [...values.slice(0, MOST_VALUES), UNKNOWN] : values;
}

function printedPath(command, state) {
  const words = command.words.map((word) => unescape(firstFields(word, state)[0] ?? UNKNOWN));
  if (words.length === 1 && words[0] === "pwd") return state.cwd ?? UNKNOWN;
  if (basename(words[0] ?? "") !== "mktemp") return undefined;
  let folder;
  let template;
  for (let i = 1; i < words.length; i++) {
    const [name, value] = words[i].split(/=(.*)/s);
    if (name === "-p" || name === "--tmpdir")
      folder = value ?? (name === "-p" ? words[++i] : "/tmp");
    else if (name === "-t") folder ??= "/tmp";
    else if (!words[i].startsWith("-")) template = words[i];
  }
  if (template === undefined) return join(folder ?? "/tmp", "tmp.XXXXXXXXXX");
  if (folder !== undefined || template.startsWith("/")) return resolve(folder ?? "/", template);
  return state.cwd ? resolve(state.cwd, template) : UNKNOWN;
}

// ~ is the home, ~+ the folder the line is in, and ~name that account's home beside it.
function tildeText(text, state) {
  return text.replace(/^~([\w.-]*|[+-])(?=\/|$)/, (_, name) => {
    if (name === "") return state.home;
    if (name === "+") return state.cwd ?? UNKNOWN;
    return name === "-" ? UNKNOWN : join(dirname(state.home), name);
  });
}

// A word's brace lists expanded, as bash does first: each item of `{a,b}` its own word.
// A quoted brace or comma, and `{}`, stay as they are.
function braceWords(word) {
  const tokens = word.parts.flatMap((part) =>
    "text" in part && !part.quoted ? [...part.text].map((char) => ({ char })) : [{ part }],
  );
  return braceTokens(tokens).map((each) => ({ parts: partsOf(each) }));
}

function braceTokens(tokens) {
  for (let open = 0; open < tokens.length; open++) {
    if (tokens[open].char !== "{") continue;
    const commas = [];
    let depth = 0;
    for (let close = open + 1; close < tokens.length; close++) {
      const { char } = tokens[close];
      if (char === "{") depth++;
      else if (char === "}" && depth > 0) depth--;
      else if (char === "," && depth === 0) commas.push(close);
      else if (char === "}") {
        if (!commas.length) break;
        const bounds = [open, ...commas, close];
        const items = bounds
          .slice(1)
          .map((end, index) => [
            ...tokens.slice(0, open),
            ...tokens.slice(bounds[index] + 1, end),
            ...tokens.slice(close + 1),
          ]);
        return items.flatMap(braceTokens).slice(0, MOST_VALUES);
      }
    }
  }
  return [tokens];
}

// Unquoted text comes back as a part of its own: every other part is a token whole.
function partsOf(tokens) {
  const parts = [];
  for (const token of tokens) {
    const last = parts.at(-1);
    if (token.part) parts.push(token.part);
    else if (last && "text" in last && !last.quoted) last.text += token.char;
    else parts.push({ text: token.char, quoted: false });
  }
  return parts;
}

function escapeGlob(text) {
  return text.replace(/[*?[\]\\]/g, "\\$&");
}

function unescape(field) {
  return field.replace(/\\(.)/gs, "$1");
}

function hasGlob(field) {
  return /(?<!\\)[*?[]/.test(field);
}

function globPaths(field, cwd) {
  if (!field.startsWith("/") && !cwd) return [];
  const absolute = field.startsWith("/") ? field : `${cwd}/${field}`;
  let paths = ["/"];
  let read = 0;
  for (const segment of absolute.split("/").filter(Boolean)) {
    if (!hasGlob(segment)) {
      paths = paths.map((path) => join(path, unescape(segment)));
      continue;
    }
    const pattern = globRegex(segment);
    const next = [];
    for (const path of paths) {
      let names;
      try {
        names = readdirSync(path);
      } catch {
        continue;
      }
      read += names.length;
      if (read > MOST_GLOB_ENTRIES) return undefined;
      for (const name of names) if (pattern.test(name)) next.push(join(path, name));
    }
    paths = next;
  }
  return paths.filter(exists);
}

function exists(path) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function globRegex(segment, { dots = false, fold = false } = {}) {
  let source = dots || segment.startsWith(".") ? "" : "(?!\\.)";
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (c === "\\") source += escapeRegex(segment[++i] ?? "");
    else if (c === "*") source += "[^/]*";
    else if (c === "?") source += "[^/]";
    else if (c === "[") {
      const close = segment.indexOf("]", i + 2);
      if (close < 0) source += "\\[";
      else {
        const inside = segment
          .slice(i + 1, close)
          .replace(/^!/, "^")
          .replace(/\\/g, "\\\\");
        source += `[${inside}]`;
        i = close;
      }
    } else source += escapeRegex(c);
  }
  try {
    return new RegExp(`^${source}$`, fold ? "si" : "s");
  } catch {
    // A bracket the shell can't read as a set, such as [z-a], matches only itself.
    return new RegExp(`^${escapeRegex(unescape(segment))}$`, fold ? "si" : "s");
  }
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

function worktreeOf(cwd) {
  for (let folder = cwd; ; folder = dirname(folder)) {
    if (exists(join(folder, ".git"))) return folder;
    if (folder === dirname(folder)) return undefined;
  }
}
