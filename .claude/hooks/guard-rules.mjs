// The shell guard's rules (decision 147): what a shell line would do that this shared
// server can't take back. Each rule reads the line as the shell would run it: past
// wrappers (`env`, `timeout`, `xargs`), into `bash -c`, `eval` and a shell's heredoc, up to
// three shells deep, with the variables, `cd`s, `for` lists and globs the line itself sets.
// A value set outside the line, such as a variable from an earlier tool call, can't be
// seen (docs/agents/agent-guard.md).
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, normalize, resolve } from "node:path";
import { isShell, parseShell, plainWord, shellLine, unwrap } from "./call.mjs";

/** Each rule's name and the reason an agent reads when it stops a call. */
export const RULES = {
  P0: "The guard could not read this call, so it stopped it. Run the command again as plain shell (no more than three shells deep).",
  K1: "Other sessions share this server: kill only a pid you started (kill <pid>, fuser -k <port>/tcp), never by name or pattern (pkill, killall, kill $(pgrep …)), and never pause one with kill -STOP (LOC-127).",
  K2: "T3 Code, the share server and the tmux server are shared: never stop, kill or disable t3code.service or lcb-share.service (a restart of lcb-share is fine), and never run tmux kill-server; end your own session with tmux kill-session -t <name>.",
  G1: "Git hooks check every commit and push here: never skip them (--no-verify, commit -n, SKIP_SIMPLE_GIT_HOOKS) or change them (core.hooksPath, files in .git/hooks). Fix what the hook names and run the command again.",
  G2: "Never force-push (--force, -f, --force-with-lease, --force-if-includes, --mirror, --prune, a +refspec), never delete main, and never turn on auto-merge (gh pr merge --auto). To bring a PR branch up to date, merge origin/main into it (git merge origin/main) and push (decision 21).",
  S1: "That reads or writes a secret (a key, a token, a .env file). Never put a secret's contents in a command or a transcript; ls, stat and test only look at one. For Graphify's model key, run npm run graph:extract.",
  R1: "That deletes a folder this server needs (/, ~, a .git, ~/.t3, ~/.claude, ~/.codex, ~/.gemini, ~/.agents, ~/.config, ~/.ssh, ~/.bun, ~/.mem0, the main checkout or another worktree), or one a variable names that the guard can't see. Delete inside your own worktree by its path, and remove a worktree with git worktree remove.",
  B1: "That deletes a branch or a worktree that may hold unpushed work (git branch -D, git worktree remove --force, git update-ref -d). Use git branch -d, which refuses an unmerged branch, or ask Ronny.",
};

const UNKNOWN = "\u0000";
const MOST_SHELLS = 3;
const MOST_CHOICES = 64;
const MOST_GLOB_ENTRIES = 5000;

/**
 * The rules a shell line breaks, as `{ rule, reason }`, in rule order, run in `cwd`
 * (undefined when unknown) by an account whose home is `home`.
 */
export function checkCommand({ command, cwd, home }) {
  const hits = new Set();
  const state = {
    home,
    cwd,
    vars: new Map([["HOME", [home]]]),
    worktree: cwd && worktreeOf(cwd),
    main: join(home, "localcardboard"),
  };
  checkLine(command, state, 0, hits);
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
  for (const command of commands) checkSimple(command, commands, state, depth, hits);
}

function checkSimple(command, commands, state, depth, hits) {
  const fields = [];
  const choices = [];
  for (const word of command.words) {
    const expanded = expand(word, state);
    const first = expanded[0] ?? [];
    for (const field of first) {
      fields.push(field);
      choices.push(first.length === 1 ? expanded.flat() : [field]);
    }
  }
  const words = fields.map(unescape);
  let settings = 0;
  while (settings < command.words.length && isAssignment(command.words[settings])) {
    assign(command.words[settings++], state, hits);
  }
  checkRedirects(command, state, hits);
  if (settings === command.words.length) return;

  const { words: run, wrappers } = unwrap(words);
  const at = words.length - run.length;
  const program = basename(run[0] ?? "");
  const args = run.slice(1);
  const argFields = fields.slice(at + 1);
  const argChoices = choices.slice(at + 1);
  if (wrappers.includes("env")) {
    for (const word of words.slice(0, at)) {
      if (/^SKIP_SIMPLE_GIT_HOOKS=/.test(word) || /core\.hookspath/i.test(word)) hits.add("G1");
    }
  }

  const line = shellLine(run);
  if (line !== undefined) checkLine(line.replaceAll(UNKNOWN, " "), state, depth + 1, hits);
  else if (isShell(run[0]) && args.every((arg) => arg.startsWith("-"))) {
    if (command.heredoc) checkLine(command.heredoc.body, state, depth + 1, hits);
    for (const { op, word } of command.redirects) {
      if (op === "<<<")
        checkLine(unescape(firstFields(word, state)[0] ?? ""), state, depth + 1, hits);
    }
  }
  if (program === "eval")
    checkLine(args.join(" ").replaceAll(UNKNOWN, " "), state, depth + 1, hits);
  if (DECLARES.has(program)) {
    for (const word of command.words.filter(isAssignment)) assign(word, state, hits);
  }
  if (program === "for" && args[1] === "in") forList(command.words, state);

  if (breaksK1(program, args, wrappers, command, commands)) hits.add("K1");
  if (breaksK2(program, args)) hits.add("K2");
  if (program === "git") checkGit(args, hits);
  if (program === "gh" && breaksAutoMerge(args)) hits.add("G2");
  if (!showsNoContents(program, args)) {
    args.forEach((arg, index) => {
      const skipped = KEY_USERS.has(program) && args[index - 1] === "-i";
      if (!skipped && argChoices[index].some((field) => namesSecret(field, state, true)))
        hits.add("S1");
    });
  }
  for (const index of changedArgs(program, args)) {
    if (argChoices[index].some((field) => inHooks(field, state))) hits.add("G1");
  }
  if (deletes(program, args, argFields, state)) hits.add("R1");
  if (program === "cd" || program === "pushd") state.cwd = changedDirectory(argFields, state);
  if (program === "popd") state.cwd = undefined;
}

const DECLARES = new Set(["export", "declare", "typeset", "local", "readonly"]);
// Programs whose -i names a key they use without showing it.
const KEY_USERS = new Set(["ssh", "scp", "sftp"]);

const KILLS_BY_NAME = new Set(["pkill", "killall"]);
const FINDS_BY_NAME = new Set(["pgrep", "pidof", "ps"]);
const STOP = new Set(["STOP", "SIGSTOP", "19"]);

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

function sendsStop(args) {
  for (let i = 0; i < args.length && args[i] !== "--" && args[i].startsWith("-"); i++) {
    const signal = ["-s", "-n", "--signal"].includes(args[i])
      ? args[++i]
      : args[i].replace(/^--signal=|^-/, "");
    if (STOP.has(signal?.toUpperCase())) return true;
  }
  return false;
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
const STOPS_T3 = new Set([...STOPS_A_UNIT, "restart", "try-restart", "reload-or-restart"]);

function breaksK2(program, args) {
  if (program === "systemctl") {
    const verb = args.find((arg) => !arg.startsWith("-"));
    const units = args.filter((arg) => !arg.startsWith("-") && arg !== verb);
    return units.some(
      (unit) =>
        (/t3code/.test(unit) && STOPS_T3.has(verb)) ||
        (/^lcb-share(\.service)?$/.test(unit) && STOPS_A_UNIT.has(verb)),
    );
  }
  if (program === "tmux") {
    const ownServer = args.some((arg) => /^-[LS]/.test(arg));
    return !ownServer && args.includes("kill-server");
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
  return /^-[A-Za-z]+$/.test(arg) ? arg.slice(1) : "";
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
  const reads = args.some(
    (arg) => /^(--get|--list|-l|--show)/.test(arg) || arg === "get" || arg === "list",
  );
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
  const pr = args.indexOf("pr");
  if (pr >= 0 && args[pr + 1] === "merge" && args.some((arg) => /^--auto(=|$)/.test(arg)))
    return true;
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
  if (name === "api-key") return "name";
  if (inHome.startsWith(DELIVERED)) return undefined;
  if (SECRET_FOLDERS.some((folder) => inHome === folder || inHome.startsWith(`${folder}/`))) {
    const shared =
      inHome.startsWith(".ssh/") &&
      /^(known_hosts(\.old)?|config|authorized_keys|.*\.pub)$/.test(name);
    return shared ? undefined : "path";
  }
  return SECRET_FILES.includes(inHome) ? "path" : undefined;
}

// The files T3's request_secret hands a session to read in the command it asked for.
const DELIVERED = ".t3/userdata/secrets/files/";

const SECRET_FOLDERS = [
  ".ssh",
  ".aws",
  ".config/lcb-github",
  ".cache/lcb-github",
  ".t3/userdata/secrets",
];
const SECRET_FILES = [
  ".config/localcardboard/anthropic-api-key",
  ".config/localcardboard/mem0.env",
  ".transitions-dev.json",
  ".codex/auth.json",
  ".claude/.credentials.json",
];
const HOLDS_SECRETS = [
  ...SECRET_FOLDERS,
  ...SECRET_FILES,
  ".mem0",
  ".claude/plugins/data",
  ".codex/plugins/data",
  ".gemini/antigravity-cli",
  ".t3/userdata/providers",
];

function namesSecret(field, state, argument) {
  const option = /^-[^=]*=(.+)$/s.exec(field);
  if (option && namesSecret(tildeText(option[1], state.home), state, argument)) return true;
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
  const target = args.findIndex((arg) => arg === "-t" || arg.startsWith("--target-directory"));
  if (target >= 0) return [target, target + 1].filter((index) => index < args.length);
  const last = args.findLastIndex((arg) => !arg.startsWith("-"));
  return last < 0 ? [] : [last];
}

function inHooks(field, state) {
  if (field.includes(UNKNOWN) || hasGlob(field)) return false;
  const path = resolve(state.cwd ?? "/", unescape(field));
  return /\/\.git\/hooks(\/|$)/.test(path);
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
    let i = 0;
    while (/^-(H|L|P|O\d?)$/.test(args[i] ?? "") || args[i] === "-D") i += args[i] === "-D" ? 2 : 1;
    const start = args.slice(i).findIndex((arg) => /^[-(!,]/.test(arg));
    const targets = fields.slice(i, start < 0 ? args.length : i + start);
    return (targets.length ? targets : ["."]).some((target) =>
      deletesProtected(target, state, findKeeps(args, target)),
    );
  }
  return false;
}

// find -delete removes its start folder too, and a .git below it, unless a -name or
// -iname test keeps them: every such pattern misses both names, matched as find does.
function findKeeps(args, start) {
  const patterns = args.flatMap((arg, index) =>
    arg === "-name" || arg === "-iname"
      ? [globRegex(args[index + 1] ?? "*", { dots: true, fold: arg === "-iname" })]
      : [],
  );
  const names = [basename(unescape(start)), ".git"];
  return (
    patterns.length > 0 && patterns.every((pattern) => !names.some((name) => pattern.test(name)))
  );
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

function isAssignment(word) {
  const first = word.parts[0];
  return first && "text" in first && !first.quoted && /^[A-Za-z_]\w*=/.test(first.text);
}

function assign(word, state, hits) {
  const [first, ...rest] = word.parts;
  const name = /^[A-Za-z_]\w*/.exec(first.text)[0];
  const head = { text: tildeText(first.text.slice(name.length + 1), state.home), quoted: false };
  const values = valuesOf([head, ...rest], state);
  if (name === "SKIP_SIMPLE_GIT_HOOKS" || values.some((value) => /core\.hookspath/i.test(value))) {
    hits.add("G1");
  }
  state.vars.set(name, values);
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
  state.vars.set(plainWord(name), values.slice(0, MOST_CHOICES));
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
    if (op === "<<<") continue;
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
  return expand(word, state).flat();
}

function expand(word, state) {
  let choices = [[""]];
  word.parts.forEach((part, index) => {
    let pieces;
    if ("text" in part) {
      if (part.quoted) pieces = [[escapeGlob(part.text)]];
      else
        pieces = braces(part.text).map((text) => [
          index === 0 ? tildeText(text, state.home) : text,
        ]);
    } else if ("name" in part) {
      pieces = variable(part, state).map((value) =>
        part.quoted ? [escapeGlob(value)] : value.split(/[ \t\n]+/),
      );
    } else pieces = [[UNKNOWN]];
    const next = [];
    for (const choice of choices) {
      for (const piece of pieces) {
        const joined = [...choice];
        joined[joined.length - 1] += piece[0];
        next.push([...joined, ...piece.slice(1)]);
        if (next.length >= MOST_CHOICES) break;
      }
    }
    choices = next;
  });
  return choices;
}

function variable(part, state) {
  if (part.name === "PWD") return [state.cwd ?? UNKNOWN];
  const values = state.vars.get(part.name) ?? [UNKNOWN];
  return part.fallback === undefined ? values : [...values, tildeText(part.fallback, state.home)];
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
    values = values.flatMap((value) => pieces.map((piece) => value + piece)).slice(0, MOST_CHOICES);
  }
  return values;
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

function tildeText(text, home) {
  return text.replace(/^~(?=\/|$)/, home);
}

function braces(text) {
  const list = /\{([^{}]*,[^{}]*)\}/.exec(text);
  if (!list) return [text];
  return list[1]
    .split(",")
    .flatMap((item) =>
      braces(text.slice(0, list.index) + item + text.slice(list.index + list[0].length)),
    )
    .slice(0, MOST_CHOICES);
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
