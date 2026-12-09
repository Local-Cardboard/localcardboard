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
      if (quoted || src[j + 1] !== "'") {
        add("$", j);
        return j + 1;
      }
      // $'…', where \n and \t are a newline and a tab.
      for (j += 2, add("", j); j < src.length && src[j] !== "'"; j++) {
        const escaped = src[j] === "\\" ? (src[++j] ?? "") : undefined;
        add(escaped === undefined ? src[j] : (ANSI_C[escaped] ?? escaped), j);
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
const ANSI_C = { n: "\n", t: "\t", r: "\r" };
const REDIRECT = /^(&>>?|<<<|<<-?|<>|>>|>\||>&|<&|<|>)/;
const HEREDOC = /^[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([^\s'"<>;&|()]+))/;

// Each wrapper's flags that take a value.
const WRAPPERS = new Map(
  Object.entries({
    builtin: "",
    command: "",
    env: "-u --unset -C --chdir -a --argv0 -f --file -S --split-string",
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
      const value = attached ?? ((at > 0 && word.slice(at + 1)) || words[++i]);
      // env -S splits its value, quotes and all, into the words env reads next.
      if (flag === "-S" || flag === "--split-string") {
        words = [
          ...words.slice(0, i + 1),
          ...commandWords(value ?? "").flat(),
          ...words.slice(i + 1),
        ];
      }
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
