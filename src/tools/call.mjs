/** Each simple command of a shell line as its words, unquoted (`$NAME` and `$()` left as text). */
export function commandWords(line) {
  return locatedCommandWords(line).map(({ words }) => words);
}

/**
 * The simple commands of a shell source, in the order the shell reaches them: a
 * substitution's commands come before the command they are part of. `lines` and
 * `endLines` give the source line each word starts and ends on. `stdin` is the heredoc
 * or here-string the command reads.
 * @internal The repository documentation check uses the command's source line.
 */
export function locatedCommandWords(src) {
  const out = [];
  const lineAt = (i) => src.slice(0, i).split("\n").length;

  // Reads commands from `i` to `closer` (`)` or a backtick), and returns the index past it.
  function scan(i, closer) {
    let command = { words: [], lines: [], endLines: [] };
    let word, redirect;
    let heredocs = [];
    let depth = 0;
    const add = (text, at) => {
      word ??= { text: "", line: lineAt(at), start: at };
      word.text += text;
    };
    const endWord = (at) => {
      if (word && redirect === "<<<") command.stdin = { body: word.text, line: word.line };
      else if (word && !redirect) {
        command.words.push(word.text);
        command.lines.push(word.line);
        command.endLines.push(lineAt(at - 1));
      }
      if (word) word = redirect = undefined;
    };
    const endCommand = (at) => {
      endWord(at);
      redirect = undefined;
      while (KEYWORDS.has(command.words[0])) for (const list of LISTS) command[list].shift();
      if (command.words.length > 0) out.push(command);
      command = { words: [], lines: [], endLines: [] };
    };
    const doubleQuoted = (j) => {
      for (add("", j); j < src.length && src[j] !== '"'; j++) {
        if (src[j] === "\\" && '$`"\\\n'.includes(src[j + 1])) {
          if (src[++j] !== "\n") add(src[j], j);
        } else if (src[j] === "$" || src[j] === "`") j = dollar(j, true) - 1;
        else add(src[j], j);
      }
      return j + 1;
    };
    const dollar = (j, quoted) => {
      if (src[j] === "`" || src[j + 1] === "(") {
        const end = src[j] === "`" ? scan(j + 1, "`") : scan(j + 2, ")");
        add("$()", j);
        return end;
      }
      if (!quoted && src[j + 1] === '"') return doubleQuoted(j + 2);
      if (quoted || src[j + 1] !== "'") {
        add("$", j);
        return j + 1;
      }
      j += 2;
      add("", j);
      let ended = false;
      while (j < src.length && src[j] !== "'") {
        let char = src[j++];
        if (char === "\\") {
          const escaped = ANSI_C_ESCAPE.exec(src.slice(j - 1))?.[1];
          if (escaped === undefined) break;
          char = ansiC(escaped);
          j += escaped.length;
        }
        ended ||= char === "\u0000";
        if (!ended) add(char, j);
      }
      return j + 1;
    };

    while (i < src.length) {
      const c = src[i];
      if (c === closer && depth === 0) {
        endCommand(i);
        return i + 1;
      } else if (c === "\\") {
        if (src[i + 1] !== "\n" && i + 1 < src.length) add(src[i + 1], i);
        i += 2;
      } else if (c === "'") {
        const close = src.indexOf("'", i + 1);
        add(src.slice(i + 1, close < 0 ? src.length : close), i);
        i = close < 0 ? src.length : close + 1;
      } else if (c === '"') i = doubleQuoted(i + 1);
      else if (c === "$" || c === "`") i = dollar(i, false);
      else if ((c === "<" || c === ">") && src[i + 1] === "(") {
        i = scan(i + 2, ")");
        add("$()", i);
      } else if (c === "<" || c === ">" || (c === "&" && src[i + 1] === ">")) {
        const op = REDIRECT.exec(src.slice(i))[0];
        // Unquoted digits just before the operator name the descriptor (2>/dev/null).
        if (word && !redirect && /^\d+$/.test(src.slice(word.start, i))) word = undefined;
        else endWord(i);
        i += op.length;
        if (op.startsWith("<")) command.stdin = undefined;
        const delimiter = op.startsWith("<<") && op !== "<<<" && HEREDOC.exec(src.slice(i));
        if (!delimiter) redirect = op;
        else {
          command.stdin = { body: "", line: 0 };
          const end = delimiter.slice(1).join("");
          const expands = !/^[ \t]*['"\\]/.test(delimiter[0]);
          heredocs.push({ target: command.stdin, tabs: op === "<<-", end, expands });
          i += delimiter[0].length;
        }
      } else if (c === "\n") {
        endCommand(i++);
        for (const { target, tabs, end, expands } of heredocs) {
          const body = [];
          const start = i;
          target.line = lineAt(i);
          for (let text; i < src.length; i += text.length + 1) {
            text = src.slice(i).split("\n", 1)[0];
            if ((tabs ? text.replace(/^\t+/, "") : text) === end) {
              i += text.length + 1;
              break;
            }
            body.push(text);
          }
          target.body = body.join("\n");
          // A heredoc with an unquoted end word runs the substitutions in its body.
          for (let j = start; expands && j < start + target.body.length; j++) {
            if (src[j] === "\\") j++;
            else if (src[j] === "`") j = scan(j + 1, "`") - 1;
            else if (src.startsWith("$(", j)) j = scan(j + 2, ")") - 1;
          }
        }
        heredocs = [];
      } else if (c === "#" && !word) {
        i = src.indexOf("\n", i) < 0 ? src.length : src.indexOf("\n", i);
      } else if (c === " " || c === "\t") endWord(i++);
      else if (";&|()".includes(c)) {
        if (c === "(") depth++;
        if (c === ")") depth = Math.max(0, depth - 1);
        endCommand(i);
        i += c === "|" && src[i + 1] === "&" ? 2 : 1;
      } else add(c, i++);
    }
    endCommand(i);
    return i;
  }

  scan(0, undefined);
  return out;
}

const LISTS = ["words", "lines", "endLines"];
// Keywords and grouping words that lead a command.
const KEYWORDS = new Set("do then else elif if while until time ! { } done fi esac".split(" "));
const ANSI_C = {
  n: "\n",
  t: "\t",
  r: "\r",
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  v: "\v",
};
// In $'…', a NUL ends the text, as bash keeps it as a C string.
const ANSI_C_ESCAPE = /^\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|.)/s;

function ansiC(escaped) {
  if (/^[xuU]./.test(escaped)) {
    const code = parseInt(escaped.slice(1), 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : "";
  }
  if (/^[0-7]/.test(escaped)) return String.fromCharCode(parseInt(escaped, 8) & 0xff);
  return ANSI_C[escaped] ?? escaped;
}
const REDIRECT = /^(&>>?|<<<|<<-?|<>|>>|>\||>&|<&|<|>)/;
const HEREDOC = /^[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([^\s'"<>;&|()]+))/;

// Each wrapper's flags that take a value.
const WRAPPERS = new Map(
  Object.entries({
    builtin: "",
    command: "",
    exec: "-a",
    flock: "-w --wait --timeout -E --conflict-exit-code",
    ionice: "-c --class -n --classdata",
    nice: "-n --adjustment",
    nohup: "",
    setsid: "",
    stdbuf: "-i -o -e",
    sudo: "-u -g -C -D -h -p -r -t -U",
    timeout: "-k --kill-after -s --signal",
    xargs: "-a --arg-file -d --delimiter -E -I -L -n -P -s",
  }).map(([name, flags]) => [name, flags.split(" ")]),
);
// The wrappers that take operands before the command they run: a lock file, a duration.
const OPERANDS = { flock: 1, timeout: 1 };

const ENV_OPTIONS = new Map([
  ["ignore-environment", ["i", "flag"]],
  ["null", ["0", "flag"]],
  ["debug", ["v", "flag"]],
  ["list-signal-handling", ["", "flag"]],
  ["ignore-signal", ["", "optional"]],
  ["default-signal", ["", "optional"]],
  ["block-signal", ["", "optional"]],
  ["chdir", ["C", "value"]],
  ["env0-from", ["", "value"]],
  ["file", ["f", "value"]],
  ["unset", ["u", "value"]],
  ["argv0", ["a", "value"]],
  ["split-string", ["S", "value"]],
  ["help", ["h", "exit"]],
  ["version", ["V", "exit"]],
]);
const ENV_SHORT = new Map(
  [...ENV_OPTIONS].filter(([, [short]]) => short).map(([name, [short]]) => [short, name]),
);

function envLong(prefix) {
  if (ENV_OPTIONS.has(prefix)) return prefix;
  const matches = [...ENV_OPTIONS.keys()].filter((name) => name.startsWith(prefix));
  return matches.length === 1 ? matches[0] : undefined;
}

const ENV_SPLIT_ESCAPES = new Map([
  ["r", "\r"],
  ["n", "\n"],
  ["t", "\t"],
  ["f", "\f"],
  ["v", "\v"],
  ["_", " "],
  ...[..."#'\"$\\"].map((char) => [char, char]),
]);

// env -S splits its value into argv words. A ${VAR} in it becomes one unknown
// character of its word.
function splitEnv(value) {
  const words = [];
  let word = "";
  let started = false;
  let quote;
  const finishWord = () => {
    if (started) words.push(word);
    started = false;
    word = "";
  };
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (char === "\\") {
      const next = value[i + 1];
      if (next === undefined) return;
      if (next === "\n") i++;
      else if (quote === "'" && next !== "'" && next !== "\\") word += char;
      else if (!quote && next === "_") {
        finishWord();
        i++;
      } else if (!quote && next === "c") break;
      else {
        if (!ENV_SPLIT_ESCAPES.has(next) || (quote === '"' && next === "'")) return;
        word += ENV_SPLIT_ESCAPES.get(next);
        started = true;
        i++;
      }
    } else if (char === "$" && quote !== "'") {
      const variable = /^\$\{[A-Za-z_]\w*\}/.exec(value.slice(i));
      if (!variable) return;
      word += "\u0000";
      started = true;
      i += variable[0].length - 1;
    } else if (quote) {
      if (char === quote) quote = undefined;
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (/[ \t\r\n\f\v]/.test(char)) finishWord();
    else if (char === "#" && !started) {
      const end = value.indexOf("\n", i + 1);
      if (end < 0) break;
      i = end;
    } else {
      word += char;
      started = true;
    }
  }
  if (quote) return;
  finishWord();
  return words;
}

// The words of the command env runs, past its options and NAME=value settings. An
// option it can't read runs nothing known.
function unwrapEnv(words) {
  let i = 0;
  let short = 1;
  let splits = 0;
  for (; words[i]?.startsWith("-") && words[i] !== "-";) {
    const arg = words[i];
    if (arg === "--") {
      i++;
      break;
    }
    const long = arg.startsWith("--");
    const equal = long ? arg.indexOf("=") : -1;
    const name = long
      ? envLong(arg.slice(2, equal < 0 ? undefined : equal))
      : ENV_SHORT.get(arg[short]);
    if (name === undefined) return [];
    const [, kind] = ENV_OPTIONS.get(name);
    const attached = long ? equal >= 0 : kind === "value" && short + 1 < arg.length;
    if (kind === "exit" || (kind === "flag" && attached)) return [];
    if (kind === "value") {
      const value = attached ? arg.slice(long ? equal + 1 : short + 1) : words[++i];
      if (value === undefined) return [];
      if (name === "split-string") {
        const split = splitEnv(value);
        if (!split || ++splits > 1) return [];
        words = [...split, ...words.slice(i + 1)];
        i = 0;
        short = 1;
        continue;
      }
    }
    if (long || kind === "value" || ++short === arg.length) {
      short = 1;
      i++;
    }
  }
  while (words[i] === "-" || words[i]?.includes("=")) i++;
  return words.slice(i);
}

/**
 * The words of the command a command's words run, past its VAR=x settings and each wrapper
 * in front of it. `command -v` runs nothing, and `flock <file> -c <line>` runs a shell line.
 */
export function unwrap(words) {
  for (let i = 0; ;) {
    while (/^\w+\+?=/.test(words[i] ?? "")) i++;
    const name = (words[i] ?? "").replace(/^.*\//, "");
    if (name === "busybox" && words[i + 1] === "sh") {
      i++;
      continue;
    }
    if (name === "env") {
      words = unwrapEnv(words.slice(i + 1));
      i = 0;
      continue;
    }
    const flags = WRAPPERS.get(name);
    if (!flags) return { words: words.slice(i) };
    for (i++; words[i]?.startsWith("-"); i++) {
      const word = words[i];
      if (word === "--") {
        i++;
        break;
      }
      if (name === "command" && /^-[vV]$/.test(word)) return { words: [] };
      // A long flag takes its value after = or in the next word (--chdir=/x, --chdir /x).
      const [long, attached] = word.startsWith("--") ? word.split(/=(.*)/s) : [];
      // Short flags end at the first that takes a value: the rest (-k5) or the next word (-iu FOO).
      const at = long ? -1 : [...word].findIndex((c, k) => k > 0 && flags.includes(`-${c}`));
      const flag = at > 0 ? `-${word[at]}` : (long ?? word);
      if (!flags.includes(flag)) continue;
      if (attached === undefined && !(at > 0 && word.slice(at + 1))) i++;
    }
    const operands = OPERANDS[name] ?? 0;
    i += operands;
    if (name === "flock" && /^(-c|--command)$/.test(words[i] ?? "")) {
      return { words: [], line: words[i + 1] ?? "" };
    }
    if (operands && words[i] === "--") i++;
  }
}

/** The line a shell runs with -c, read past its other options (`-euo pipefail -c`). */
export function shellLine(words) {
  return shellInput(words).line;
}

/**
 * Whether a shell reads its commands from stdin: no -c and no script, or -s.
 * @internal The repository documentation check reads a heredoc a shell runs.
 */
export function readsStdin(words) {
  return Boolean(shellInput(words).stdin);
}

// Where a POSIX shell (`bash`, `/bin/sh`, `dash`, `zsh`) reads its commands.
function shellInput([shell, ...args]) {
  if (!/^(\S*\/)?(r?ba|da|z)?sh$/.test(shell ?? "")) return {};
  let readsLine = false;
  let forcesStdin = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--" || arg === "-") {
      return readsLine ? { line: args[i + 1] } : { stdin: forcesStdin || i + 1 === args.length };
    }
    if (arg === "--rcfile" || arg === "--init-file") i++;
    else if (arg.startsWith("--")) continue;
    else if (!/^[-+]\w+$/.test(arg)) return readsLine ? { line: arg } : { stdin: forcesStdin };
    else {
      readsLine ||= arg.startsWith("-") && arg.includes("c");
      forcesStdin ||= arg.startsWith("-") && arg.includes("s");
      if (/[oO]/.test(arg)) i++;
    }
  }
  return { stdin: !readsLine };
}
