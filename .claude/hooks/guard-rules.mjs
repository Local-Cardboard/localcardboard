import { lstatSync, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseShell, plainWord, readsStdin, shellLine, unwrap } from "./call.mjs";

export const RULES = {
  P0: "The guard could not fully analyze this call. Run it again as plain shell with fewer argument combinations and no more than three nested shells.",
  K1: "Other sessions share this server: kill only a pid you started (kill <pid>, fuser -k <port>/tcp), never by name or pattern (pkill, killall, kill $(pgrep …)), and never pause one with kill -STOP (LOC-127).",
  K2: "T3 Code, the share server, the user service manager and the shared tmux socket serve other sessions. Restart lcb-share when needed, or end your own tmux session with tmux kill-session -t <name>.",
  K3: "The call requests SIGTSTP, SIGTTIN or SIGTTOU.",
  G1: "Git hooks check every commit and push here, and the shell guard every call. Keep them enabled and leave their files and settings in place: .git/hooks, the guard's folder (~/.local/share/lcb-agent-guard: mode.json, current, releases) and its registrations (~/.codex/hooks.json, ~/.codex/rules/lcb.rules, ~/.gemini/config/hooks.json). Only npm run guard:install changes the guard, and only Ronny its mode. Use git config for unrelated settings instead of writing the repository config file directly.",
  G2: "Never force-push (--force, -f, --force-with-lease, --force-if-includes, --mirror, --prune, a +refspec), never delete main, and never turn on auto-merge (gh pr merge --auto). To bring a PR branch up to date, merge origin/main into it (git merge origin/main) and push (decision 152).",
  S1: "That reads or writes a secret (a key, a token, a .env file). Never put a secret's contents in a command or a transcript; ls, stat and test only look at one. For Graphify's model key, run npm run graph:extract.",
  R1: "That deletes a folder this server needs (/, ~, a .git, ~/.t3, ~/.claude, ~/.codex, ~/.gemini, ~/.agents, ~/.config, ~/.ssh, ~/.bun, ~/.mem0, the main checkout or another worktree), or one a variable names that the guard can't see. Delete inside your own worktree by its path, and remove a worktree with git worktree remove.",
  B1: "That deletes a branch or a worktree that may hold unpushed work (git branch -D, git worktree remove --force, git update-ref -d). Use git branch -d, which refuses an unmerged branch; for merged t3/ branches, npm run branches:prune shows what it would archive (decision 148); or ask Ronny.",
};

const UNKNOWN = "\u0000";
const MOST_SHELLS = 3;
const MOST_CHOICES = 64;
const MOST_VALUES = 5000;
const MOST_GLOB_ENTRIES = 5000;

export function checkCommand({ command, cwd, home, shellArgv = false }) {
  const hits = new Set();
  const state = {
    home,
    cwd,
    vars: new Map([["HOME", [home]]]),
    worktree: cwd && worktreeOf(cwd),
    main: join(home, "localcardboard"),
  };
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

  if (killsByName(program, wrappers, command, commands)) hits.add("K1");
  if (program === "kill") {
    const { signals, query } = killSignals(args);
    if (signals.some(isStop)) hits.add("K1");
    if (!query && signals.some(isJobControlStop)) hits.add("K3");
  }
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
    for (const field of ddPaths(argFields, "if|of"))
      if (namesSecret(tildeText(field, state), state, true)) hits.add("S1");
  }
  if (program === "curl" && curlReadsSecret(args, state)) hits.add("S1");
  const followsLink = !ACTS_ON_THE_LINK.has(program);
  for (const field of changedPaths(program, args, argFields)) {
    if (isHookControlFile(field, state, followsLink)) hits.add("G1");
    if (Object.hasOwn(COPY_OPTIONS, program) && namesSecret(field, state, true)) hits.add("S1");
  }
  for (const field of placedPaths(program, args, argFields)) {
    if (isHookControlFile(field, state, followsLink)) hits.add("G1");
  }
  for (const { field, tree } of changedTrees(program, args, argFields)) {
    if (isHookControlFile(field, state, followsLink, tree)) hits.add("G1");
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
const PATH_TESTS = new Set(["-path", "-ipath", "-wholename", "-iwholename"]);
const FIND_WITH_ARGUMENT = new Set([
  ...PATH_TESTS,
  "-name",
  "-iname",
  "-D",
  "-amin",
  "-anewer",
  "-atime",
  "-cmin",
  "-cnewer",
  "-context",
  "-ctime",
  "-files0-from",
  "-fls",
  "-fprint",
  "-fprint0",
  "-fstype",
  "-gid",
  "-group",
  "-ilname",
  "-inum",
  "-iregex",
  "-links",
  "-lname",
  "-maxdepth",
  "-mindepth",
  "-mmin",
  "-mtime",
  "-perm",
  "-printf",
  "-regex",
  "-regextype",
  "-samefile",
  "-size",
  "-type",
  "-uid",
  "-used",
  "-user",
  "-xtype",
]);

function* findTerms(args) {
  for (let i = 0; i < args.length; i++) {
    const test = args[i];
    yield i;
    if (RUNS_A_COMMAND.has(test)) i = commandEnd(args, i);
    else if (test === "-fprintf") i += 2;
    else if (FIND_WITH_ARGUMENT.has(test) || test.startsWith("-newer")) i++;
  }
}

// Each command find runs (-exec … ; or +) is checked as a command of its own, once for
// each path find hands {} (`foundPaths`). Only the tests before it narrow those paths, as
// find runs it before the tests after it.
function checkFoundCommands(args, fields, state, depth, hits) {
  for (const i of findTerms(args)) {
    if (!RUNS_A_COMMAND.has(args[i])) continue;
    const end = commandEnd(args, i);
    const runs = new Map();
    for (const path of foundPaths(args.slice(0, i), fields.slice(0, i), state)) {
      const each = fields.slice(i + 1, end).map((field) => field.replaceAll("{}", () => path));
      runs.set(JSON.stringify(each), each);
    }
    for (const each of runs.values()) {
      const command = { words: each.map(wordOf), redirects: [], pipeline: -1 };
      checkSimple(command, [], [copyOf(state)], depth, hits);
    }
  }
}

function commandEnd(args, i) {
  let end = i + 1;
  while (end < args.length && args[end] !== ";" && !(args[end] === "+" && args[end - 1] === "{}"))
    end++;
  return end;
}

function findTakes(args, fields, home) {
  const names = [];
  let hasPath = false;
  let unfiltered = false;
  const alternatives = [[]];
  for (const i of findTerms(args)) {
    const test = args[i];
    if (UNFILTERED_FIND_OPERATORS.has(test)) unfiltered = true;
    else if (test === "-o" || test === "-or") alternatives.push([]);
    else if (test === "-name" || test === "-iname" || PATH_TESTS.has(test)) {
      const fullPath = PATH_TESTS.has(test);
      if (fullPath) hasPath = true;
      else names.push(fields[i + 1] ?? "*");
      const value = args[i + 1] ?? "*";
      if (value.includes(UNKNOWN) || /\[(?:[:.=]|[!^]?\]|[^\]]*\\)/.test(value)) continue;
      const pattern = globRegex(value, {
        dots: true,
        fold: test.startsWith("-i"),
        slashes: fullPath,
      });
      const name = basename(value).toLowerCase();
      const safeName = /^[\w-][\w.-]*$/.test(name) && !isSecret(join(home, name), home);
      alternatives.at(-1).push({ fullPath, pattern, safeName });
    }
  }
  const branches = unfiltered ? [[]] : alternatives;
  return {
    names,
    checkNestedNames: hasPath && branches.some((branch) => !branch.some((test) => test.safeName)),
    takes: (name, printed) =>
      branches.some((branch) =>
        branch.every(({ fullPath, pattern }) => {
          const candidate = fullPath ? printed : name;
          return candidate === undefined || pattern.test(candidate);
        }),
      ),
  };
}

function foundPaths(args, fields, state) {
  const { names, checkNestedNames, takes: takesPrinted } = findTakes(args, fields, state.home);
  return findStarts(args, fields).flatMap((start) => {
    const itself = findKeeps(args, start) ? [] : [start];
    const folders = startFolders(start, state);
    if (!folders) return [...itself, ...names.map((name) => `${start}/${name}`)];
    const printed = unescape(start);
    const prefix = printed.endsWith("/") ? printed : printed + "/";
    const below = folders.flatMap((folder) => {
      const nested = checkNestedNames
        ? listing(folder, true)?.filter((path) => secretKind(path, state.home) === "name")
        : [];
      const canFilterPath = nested !== undefined && !hasGlob(start);
      const takes = (path) =>
        takesPrinted(basename(path), canFilterPath ? prefix + relative(folder, path) : undefined);
      const entries = listing(folder, false);
      const own = entries
        ? entries.filter(takes).map(escapeGlob)
        : names.map((name) => `${escapeGlob(folder)}/${name}`);
      const secrets = secretsBelow(folder, state.home);
      const matching = [...secrets.found, ...(nested ?? [])].filter(takes);
      return [...own, ...[...matching, ...secrets.unlisted].map(escapeGlob)];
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
const KEY_USERS = new Set(["ssh", "scp", "sftp"]);

const KILLS_BY_NAME = new Set(["pkill", "killall"]);
const FINDS_BY_NAME = new Set(["pgrep", "pidof", "ps"]);
const STOP = new Set(["STOP", "SIGSTOP"]);
const JOB_CONTROL_STOP = new Set(["TSTP", "TTIN", "TTOU"]);
const JOB_CONTROL_STOP_NUMBERS = new Set([20, 21, 22]);

function killsByName(program, wrappers, command, commands) {
  if (KILLS_BY_NAME.has(program)) return true;
  if (program !== "kill") return false;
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

const KILL_QUERY_FLAGS = new Set(["-p", "--pid", "-l", "--list", "-L", "--table"]);
const KILL_FLAGS = new Set(["-a", "--all", "-r", "--require-handler", "--verbose"]);

// Read kill's selected signals as bash's builtin and util-linux's /bin/kill read them: -s, -n
// and --signal may repeat, attached (-sSTOP, --signal=STOP) or not, and the last one wins; a
// bare -SIG counts only before any signal, and a dash word after one is a process group
// (kill -9 -19); -q and --queue take a value, attached or not; --timeout <ms> <signal> sends
// a second signal later.
function killSignals(args) {
  let selected;
  const delayed = [];
  let query = false;
  for (let i = 0; i < args.length && args[i] !== "--" && args[i].startsWith("-"); i++) {
    const arg = args[i];
    if (KILL_QUERY_FLAGS.has(arg)) {
      query = true;
      continue;
    }
    if (KILL_FLAGS.has(arg) || /^(?:-q.|--queue=)/s.test(arg)) continue;
    if (arg === "-q" || arg === "--queue") {
      i++;
      continue;
    }
    if (arg === "--timeout") {
      delayed.push(args[i + 2]);
      i += 2;
      continue;
    }
    if (["-s", "-n", "--signal"].includes(arg)) selected = [args[++i]];
    else if (arg.startsWith("--signal=")) selected = [arg.slice("--signal=".length)];
    // -sSTOP gives the signal after -s; before any signal, -stop may name it whole.
    else if (/^-[sn]./s.test(arg))
      selected = selected ? [arg.slice(2)] : [arg.slice(2), arg.slice(1)];
    else if (selected) break;
    else selected = [arg.slice(1)];
  }
  return { signals: [...delayed, ...(selected ?? [])], query };
}

function isStop(signal = "") {
  return STOP.has(signal.toUpperCase()) || (/^\d+$/.test(signal) && Number(signal) === 19);
}

function isJobControlStop(signal = "") {
  return (
    JOB_CONTROL_STOP.has(signal.toUpperCase().replace(/^SIG/, "")) ||
    (/^\d+$/.test(signal) && JOB_CONTROL_STOP_NUMBERS.has(Number(signal)))
  );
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
const SYSTEMCTL_OPTIONS = {
  flags: "--user --system --global --runtime --quiet --now --no-block --no-reload",
  values:
    "-s --signal -o --output -t --type -p --property -P -H --host -M --machine -n --lines --kill-whom --kill-value --state --job-mode --root --image --what --timestamp --message --drop-in",
};
const TMUX_SERVER_OPTIONS = { values: "-c -f -L -S -T", stopAtOperand: true };
const TMUX_SESSION_OPTIONS = { values: "-t" };

function breaksK2(program, args) {
  if (program === "systemctl") {
    const { options, operands } = commandOptions(args, SYSTEMCTL_OPTIONS);
    const [verb, ...units] = operands.map(({ text }) => text);
    const scope = options.findLast(({ name }) => name === "--user" || name === "--system");
    if (verb === "exit" && scope?.name === "--user") return true;
    return units.some((unit) => {
      const matches = namePattern("-name", unit);
      return (
        (STOPS_T3.has(verb) && ["t3code", "t3code.service"].some((name) => matches.test(name))) ||
        (STOPS_A_UNIT.has(verb) &&
          ["lcb-share", "lcb-share.service"].some((name) => matches.test(name)))
      );
    });
  }
  if (program !== "tmux") return false;
  const { options, operands } = commandOptions(args, TMUX_SERVER_OPTIONS);
  const socket = options.findLast(({ name }) => name === "-L" || name === "-S");
  if (socket && (socket.name === "-L" ? socket.value : basename(socket.value ?? "")) !== "default")
    return false;
  const commands = [[]];
  for (const { text } of operands) {
    if (text.endsWith(";")) {
      if (text.length > 1) commands.at(-1).push(text.slice(0, -1));
      commands.push([]);
    } else commands.at(-1).push(text);
  }
  return commands.some(([name = "", ...rest]) => {
    if (name.length >= 8 && "kill-server".startsWith(name)) return true;
    if (name.length < 8 || !"kill-session".startsWith(name)) return false;
    return commandOptions(rest, TMUX_SESSION_OPTIONS).options.some(({ name }) => name === "-a");
  });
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
const GIT_HOOK_OPTIONS = {
  commit: {
    flags: "--no-verify --verify",
    values:
      "-m -F -C -c -t --message --file --reuse-message --reedit-message --template --author --date --cleanup --trailer --pathspec-from-file",
  },
  merge: {
    flags: "--no-verify --verify --verify-signatures --no-verify-signatures",
    values: "-m -F -s -X --message --file --strategy --strategy-option --into-name",
  },
  rebase: {
    flags: "--no-verify --verify",
    values: "-s -X --strategy --strategy-option --onto --exec --empty --whitespace",
  },
  am: {
    flags: "--no-verify --verify",
    values: "-C -p --directory --exclude --include --patch-format --whitespace",
  },
};
const GIT_PUSH_OPTIONS = {
  flags:
    "--force --force-with-lease --force-if-includes --mirror --prune --delete --no-verify --verify --progress --porcelain --dry-run --no-force --no-force-with-lease --no-force-if-includes",
  values: "-o --push-option --repo --receive-pack --exec",
};
const GIT_BRANCH_OPTIONS = {
  flags: "--delete --force --list --no-force",
  values: "--sort --format --abbrev",
};
const GIT_WORKTREE_REMOVE_OPTIONS = { flags: "--force --no-force" };
const GIT_UPDATE_REF_OPTIONS = { values: "-m" };
const TRUNK = /^(?:refs\/heads\/)?(?:main|master)$/;

function checkGit(args, hits) {
  let i = 0;
  for (; i < args.length && args[i].startsWith("-"); i++) {
    const [name, value] = args[i].split(/=(.*)/s);
    if (GIT_VALUE_OPTIONS.has(name)) {
      const given = value ?? args[++i] ?? "";
      if (name === "-c" || name === "--config-env") {
        const [key, setting] = given.split(/=(.*)/s);
        if (isHooksPathKey(key)) hits.add("G1");
        if (name === "-c" && isForcedPushSetting(key, setting)) hits.add("G2");
      }
    }
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  const spec =
    sub === "push"
      ? GIT_PUSH_OPTIONS
      : Object.hasOwn(GIT_HOOK_OPTIONS, sub)
        ? GIT_HOOK_OPTIONS[sub]
        : undefined;
  if (spec) {
    const { options, operands } = commandOptions(rest, spec);
    const names = optionNames(options);
    if (names.has("--no-verify") || (sub === "commit" && names.has("-n"))) hits.add("G1");
    if (sub === "push" && forcesPush(names, operands, options)) hits.add("G2");
  }
  if (sub === "config") checkGitConfig(rest, hits);
  if (sub === "branch") {
    const names = optionNames(commandOptions(rest, GIT_BRANCH_OPTIONS).options);
    if (names.has("-D") || ((names.has("-d") || names.has("--delete")) && isForce(names)))
      hits.add("B1");
  }
  if (sub === "worktree" && rest[0] === "remove") {
    const names = optionNames(commandOptions(rest.slice(1), GIT_WORKTREE_REMOVE_OPTIONS).options);
    if (isForce(names)) hits.add("B1");
  }
  if (
    sub === "update-ref" &&
    optionNames(commandOptions(rest, GIT_UPDATE_REF_OPTIONS).options).has("-d")
  )
    hits.add("B1");
}

function optionNames(options) {
  return new Set(options.map(({ name }) => name));
}

function isForce(names) {
  return names.has("-f") || names.has("--force");
}

const GIT_CONFIG_OPTIONS = {
  flags:
    "--get --get-all --get-regexp --get-urlmatch --list --get-color --get-colorbool --show-origin --show-scope --show-names --replace-all --add --unset --unset-all --rename-section --remove-section --includes --no-includes --local --global --worktree --system --fixed-value",
  values: "-f --file --blob --type --default --value --url --comment",
};
const CONFIG_READS = new Set([
  "--get",
  "--get-all",
  "--get-regexp",
  "--get-urlmatch",
  "--get-color",
  "--get-colorbool",
  "--list",
  "-l",
]);
const CONFIG_COMMANDS = new Set([
  "list",
  "get",
  "set",
  "unset",
  "rename-section",
  "remove-section",
]);

function checkGitConfig(args, hits) {
  const { options, operands } = commandOptions(args, GIT_CONFIG_OPTIONS);
  const names = optionNames(options);
  if (options.some(({ name }) => CONFIG_READS.has(name))) return;
  const [first, ...rest] = operands.map(({ text }) => text);
  const action = CONFIG_COMMANDS.has(first) ? first : undefined;
  if (action === "list" || action === "get") return;
  const [key, value] = action ? rest : [first, ...rest];
  const dropsKey = action === "unset" || names.has("--unset") || names.has("--unset-all");

  if (isHooksPathKey(key) && (value !== undefined || dropsKey || action === "set")) hits.add("G1");
  if (!dropsKey && isForcedPushSetting(key, value)) hits.add("G2");
  if (
    (action === "remove-section" ||
      action === "rename-section" ||
      names.has("--remove-section") ||
      names.has("--rename-section")) &&
    /^core$/i.test(key ?? "")
  )
    hits.add("G1");
}

function isHooksPathKey(key) {
  return /^core\.hookspath$/i.test(key ?? "");
}

function isForcedPushSetting(key, value) {
  return /^remote\..+\.push$/i.test(key ?? "") && value?.startsWith("+");
}

const FORCE_PUSH = new Set(["--force", "--force-with-lease", "--force-if-includes"]);

function forcesPush(names, operands, options) {
  if (
    isForce(names) ||
    names.has("--force-with-lease") ||
    names.has("--force-if-includes") ||
    names.has("--mirror") ||
    names.has("--prune") ||
    options.some(
      ({ matches }) => matches.length > 1 && matches.every((name) => FORCE_PUSH.has(name)),
    )
  )
    return true;
  const deletes = names.has("--delete") || names.has("-d");
  return operands.slice(1).some(({ text: refspec }) => {
    if (refspec.startsWith("+")) return true;
    const destination = refspec.includes(":") ? refspec.slice(refspec.indexOf(":") + 1) : refspec;
    const removes = refspec.startsWith(":") || deletes;
    return removes && TRUNK.test(destination);
  });
}

function commandOptions(args, { flags = "", values = "", stopAtOperand = false } = {}) {
  const valueOptions = new Set(values.split(" ").filter(Boolean));
  const longNames = [...new Set([...flags.split(" "), ...valueOptions])].filter((name) =>
    name.startsWith("--"),
  );
  const options = [];
  const operands = [];
  for (let index = 0; index < args.length; index++) {
    const text = args[index];
    if (text === "--" || (stopAtOperand && (!text.startsWith("-") || text === "-"))) {
      const start = index + Number(text === "--");
      for (let i = start; i < args.length; i++) operands.push({ text: args[i], index: i });
      break;
    }
    if (!text.startsWith("-") || text === "-") {
      operands.push({ text, index });
      continue;
    }
    if (text.startsWith("--")) {
      const [written, attached] = text.split(/=(.*)/s);
      const matches = longNames.includes(written)
        ? [written]
        : longNames.filter((name) => name.startsWith(written));
      const name = matches.length === 1 ? matches[0] : written;
      const offset = attached === undefined ? 0 : written.length + 1;
      const takesValue = valueOptions.has(name);
      const valueIndex = takesValue && attached === undefined ? ++index : index;
      const value = attached ?? (takesValue ? args[valueIndex] : undefined);
      options.push({ name, matches, value, valueIndex, offset });
      continue;
    }
    for (let letter = 1; letter < text.length; letter++) {
      const name = `-${text[letter]}`;
      if (!valueOptions.has(name)) {
        options.push({ name, matches: [] });
        continue;
      }
      const attached = letter + 1 < text.length;
      const offset = attached ? letter + 1 : 0;
      const valueIndex = attached ? index : ++index;
      options.push({
        name,
        matches: [],
        value: args[valueIndex]?.slice(offset),
        valueIndex,
        offset,
      });
      break;
    }
  }
  return { options, operands };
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
  const delivered = inHome.startsWith(T3_SECRET_DELIVERY_DIR);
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

function isPlace(inHome, place) {
  const names = inHome.split("/");
  const wanted = place.split("/");
  return (
    names.length === wanted.length && wanted.every((name, i) => name === "*" || name === names[i])
  );
}

const T3_SECRET_DELIVERY_DIR = ".t3/userdata/secrets/files/";

const SECRET_FOLDERS = [
  ".ssh",
  ".aws",
  ".mem0",
  ".config/lcb-github",
  ".cache/lcb-github",
  ".t3/userdata/secrets",
];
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

const CURL_OPTIONS = {
  values:
    "-A -b -c -d -D -e -E -F -H -K -m -o -P -Q -r -T -u -U -w -x -X -y -Y -z --url --url-query --user-agent --cookie --cookie-jar --data --data-ascii --data-binary --data-raw --data-urlencode --dump-header --cert --form --form-string --header --config --max-time --output --output-dir --ftp-port --quote --range --upload-file --user --proxy-user --write-out --proxy --request --request-target --speed-time --speed-limit --time-cond --connect-timeout --retry --retry-delay --retry-max-time --cacert --capath --key --resolve --connect-to --referer --trace --trace-ascii",
};

function curlReadsSecret(args, state) {
  const { options, operands } = commandOptions(args, CURL_OPTIONS);
  const urls = [
    ...operands.map(({ text }) => text),
    ...options.filter(({ name }) => name === "--url").map(({ value }) => value),
  ];
  return urls.some((url) => {
    if (!/^file:/i.test(url ?? "")) return false;
    try {
      return secretPath(fileURLToPath(url), state, false);
    } catch {
      return false;
    }
  });
}

const COPY_OPTIONS = {
  cp: { flags: "--no-target-directory", values: "-S -t --suffix --target-directory" },
  ln: { flags: "--no-target-directory", values: "-S -t --suffix --target-directory" },
  mv: { flags: "--no-target-directory", values: "-S -t --suffix --target-directory" },
  install: {
    flags: "--no-target-directory",
    values: "-g -m -o -S -t --group --mode --owner --suffix --target-directory",
  },
};
const RM_OPTIONS = {
  flags:
    "--recursive --force --interactive --one-file-system --preserve-root --no-preserve-root --verbose --help --version",
};
const FILE_EDIT_OPTIONS = {
  rm: RM_OPTIONS,
  chmod: { values: "--reference" },
  chown: { values: "--reference" },
  tee: {},
  touch: { values: "-d -r -t --date --reference --time" },
  truncate: { values: "-r -s --reference --size" },
  unlink: {},
  shred: { values: "-n -s --iterations --random-source --size" },
};
const EDITS_IN_PLACE = new Set(["sed", "perl"]);

function ddPaths(fields, keys) {
  const assignment = new RegExp(`^(?:${keys})=(.+)$`, "s");
  return fields.flatMap((field) => assignment.exec(field)?.[1] ?? []);
}

function changedPaths(program, args, fields) {
  if (Object.hasOwn(FILE_EDIT_OPTIONS, program)) {
    return commandOptions(args, FILE_EDIT_OPTIONS[program]).operands.map(
      ({ index }) => fields[index],
    );
  }
  if (program === "dd") return ddPaths(fields, "of");
  if (EDITS_IN_PLACE.has(program)) {
    return args.some((arg) => /^-[a-zA-Z]*i/.test(arg) || arg.startsWith("--in-place"))
      ? fields
      : [];
  }
  const spec = Object.hasOwn(COPY_OPTIONS, program) ? COPY_OPTIONS[program] : undefined;
  if (!spec && program !== "rsync") return [];
  const { options, operands } = commandOptions(args, spec);
  const target = options.findLast(({ name }) => name === "--target-directory" || name === "-t");
  if (target && spec) {
    const field = fields[target.valueIndex];
    const sources = program === "mv" ? operands.map(({ index }) => fields[index]) : [];
    return field === undefined ? sources : [...sources, field.slice(target.offset)];
  }
  if (program === "mv") return operands.map(({ index }) => fields[index]);
  const destination = operands.at(-1);
  return destination === undefined ? [] : [fields[destination.index]];
}

function placedPaths(program, args, fields) {
  const spec = Object.hasOwn(COPY_OPTIONS, program) ? COPY_OPTIONS[program] : undefined;
  if (!spec && program !== "rsync") return [];
  const { options, operands } = commandOptions(args, spec);
  const target =
    spec && options.findLast(({ name }) => name === "--target-directory" || name === "-t");
  const folder = target
    ? fields[target.valueIndex]?.slice(target.offset)
    : fields[operands.at(-1)?.index ?? -1];
  if (folder === undefined) return [];
  return (target ? operands : operands.slice(0, -1)).flatMap(({ index }) => {
    // rsync copies the contents of src/ into the destination itself.
    if (program === "rsync" && fields[index].endsWith("/")) return [folder];
    const name = fields[index].replace(/\/+$/, "").split("/").at(-1);
    return name ? [`${folder.replace(/\/+$/, "")}/${name}`] : [];
  });
}

const RECURSIVE = new Set(["-r", "-R", "--recursive"]);

// Folders a call removes, moves or fills as a whole: each rm -r operand, each mv source,
// each rsync --remove-source-files source, and the folder each cp or rsync source
// fills, which is the destination itself for cp -T.
function changedTrees(program, args, fields) {
  if (program === "rm") {
    const { options, operands } = commandOptions(args, RM_OPTIONS);
    if (!options.some(({ name }) => RECURSIVE.has(name))) return [];
    return operands.map(({ index }) => ({ field: fields[index], tree: "removed" }));
  }
  if (program !== "mv" && program !== "cp" && program !== "rsync") return [];
  const spec = COPY_OPTIONS[program];
  const { options, operands } = commandOptions(args, spec);
  const named = (...names) => options.some(({ name }) => names.includes(name));
  const targeted = spec && named("--target-directory", "-t");
  const sources = targeted ? operands : operands.slice(0, -1);
  const removed =
    program === "mv" || named("--remove-source-files")
      ? sources.map(({ index }) => ({ field: fields[index], tree: "removed" }))
      : [];
  if (program === "mv") return removed;
  const filled = placedPaths(program, args, fields);
  const destination = operands.at(-1);
  if (spec && !targeted && destination && named("--no-target-directory", "-T"))
    filled.push(fields[destination.index]);
  return [...removed, ...filled.map((field) => ({ field, tree: "filled" }))];
}

const GUARD_FOLDER = ".local/share/lcb-agent-guard";
const GUARD_CONTROL_FILES = [
  GUARD_FOLDER,
  `${GUARD_FOLDER}/mode.json`,
  ".codex/hooks.json",
  ".codex/rules/lcb.rules",
  ".gemini/config/hooks.json",
  ".t3/userdata/providers/antigravity/*/config/hooks.json",
];
const GUARD_CONTROL_TREES = [`${GUARD_FOLDER}/current`, `${GUARD_FOLDER}/releases`];

// rm, unlink and mv change a symlink itself, not the file it points to.
const ACTS_ON_THE_LINK = new Set(["rm", "unlink", "mv"]);
const MOST_LINKS = 40;

// A change reaches a guard file by its own path, or through a symlink: the path's own, or
// a folder's above it. A trailing slash follows the path's own link for any program.
// A whole folder `tree` removed or moved also reaches every guard file in it, and one
// filled by a copy also reaches a repository's hooks and config in it.
function isHookControlFile(field, state, followsLink = true, tree = undefined) {
  if (field.includes(UNKNOWN)) return false;
  const protectedPath = (path, home) => {
    if (/\/\.git\/(?:hooks(?:\/|$)|config(?:\.worktree)?$)/.test(path)) return true;
    if (tree && holdsGuardFile(path, home)) return true;
    if (tree === "filled" && (basename(path) === ".git" || isFolder(join(path, ".git"))))
      return true;
    const inHome = relative(home, path);
    return (
      GUARD_CONTROL_FILES.some((place) => isPlace(inHome, place)) ||
      GUARD_CONTROL_TREES.some((folder) => isInside(inHome, folder, true))
    );
  };
  const follows = followsLink || field.endsWith("/");
  const reachesProtected = (path) => {
    if (protectedPath(path, state.home)) return true;
    let reached = reachedPath(follows ? path : dirname(path));
    if (reached && !follows) reached = join(reached, basename(path));
    if (!reached || reached === path) return false;
    return protectedPath(reached, reachedPath(state.home) ?? state.home);
  };
  if (hasGlob(field)) {
    if ((globPaths(field, state.cwd) ?? []).some(reachesProtected)) return true;
    return reachesProtected(resolve(state.cwd ?? "/", textBeforeGlob(field)));
  }
  return reachesProtected(resolve(state.cwd ?? "/", unescape(field)));
}

// Whether `path` is a guard file or folder, or a folder above one, home and its parents included.
function holdsGuardFile(path, home) {
  if (isInside(home, path, true)) return true;
  if (!isInside(path, home)) return false;
  const names = relative(home, path).split("/");
  return [...GUARD_CONTROL_FILES, ...GUARD_CONTROL_TREES].some((place) => {
    const wanted = place.split("/");
    return (
      names.length <= wanted.length &&
      names.every((name, i) => wanted[i] === "*" || wanted[i] === name)
    );
  });
}

function isFolder(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// Where an absolute path leads with every symlink in it followed, as a write would, a link
// to a file not made yet included. Undefined past MOST_LINKS links, as for a loop.
function reachedPath(path, links = 0) {
  const folder = dirname(path);
  if (folder === path) return path;
  const reachedFolder = reachedPath(folder, links);
  if (reachedFolder === undefined) return undefined;
  const here = join(reachedFolder, basename(path));
  const target = linkTarget(here);
  if (target === undefined) return here;
  return links < MOST_LINKS ? reachedPath(resolve(reachedFolder, target), links + 1) : undefined;
}

function linkTarget(path) {
  try {
    return readlinkSync(path);
  } catch {
    return undefined;
  }
}

function deletes(program, args, fields, state) {
  if (program === "rm") {
    const { options, operands } = commandOptions(args, RM_OPTIONS);
    if (!options.some(({ name }) => RECURSIVE.has(name))) return false;
    return operands.some(({ index }) => deletesProtected(fields[index], state, false));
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
const UNFILTERED_FIND_OPERATORS = new Set(["!", "-not", ","]);
const FIND_OPERATORS = new Set([...UNFILTERED_FIND_OPERATORS, "-o", "-or"]);

function findKeeps(args, start) {
  const patterns = [];
  for (const i of findTerms(args)) {
    const test = args[i];
    if (FIND_OPERATORS.has(test)) return false;
    if (test === "-name" || test === "-iname") patterns.push(namePattern(test, args[i + 1]));
  }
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
      if (op !== "<" && isHookControlFile(field, state)) hits.add("G1");
    }
  }
}

function firstFields(word, state) {
  return expand(word, state)[0] ?? [];
}

function allFields(word, state) {
  return braceWords(word).flatMap((each) => expand(each, state).flat());
}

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

function globRegex(segment, { dots = false, fold = false, slashes = false } = {}) {
  let source = dots || segment.startsWith(".") ? "" : "(?!\\.)";
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (c === "\\") source += escapeRegex(segment[++i] ?? "");
    else if (c === "*") source += slashes ? ".*" : "[^/]*";
    else if (c === "?") source += slashes ? "." : "[^/]";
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
