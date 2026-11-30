/** Reads the tool call from stdin. Unreadable input lets the call through (plan #382). */
export async function readCall() {
  try {
    let text = "";
    for await (const part of process.stdin) text += part;
    const call = JSON.parse(text);
    if (call && typeof call === "object") return call;
  } catch {}
  process.exit(0);
}

/**
 * The simple commands of a shell line, in the order the shell reaches them: the commands
 * of a substitution (`$( )`, backticks, `<( )`), in double quotes and unquoted heredocs
 * too, come before the command they are part of. Each is
 * `{ words, redirects, pipeline, heredocs }`: `words` before the redirections are taken out,
 * `redirects` as `{ op, word }` (`>`, `<`, `>>`, `<<<`…), a `pipeline` number the commands
 * joined by `|` share, and the body of each heredoc it reads. A word is its `parts`: text
 * (`{ text, quoted }`), a variable (`{ name, quoted, fallback }`), a substitution
 * (`{ commands, quoted }`) or a value no rule can know (`{ unknown: true, quoted }`).
 * Shell words that only open a command (`do`, `then`, `!`, `{`) are left out.
 */
export function parseShell(line) {
  const out = [];
  if (typeof line === "string") scan(line, 0, undefined, out, { next: 0 });
  return out;
}

/** Each simple command of a line as its words, unquoted (`$NAME` and `$()` left as text). */
export function commandWords(line) {
  return parseShell(line).map((command) => command.words.map(plainWord));
}

/** A word's text with its quotes taken out, a variable as `$NAME` and a substitution as `$()`. */
export function plainWord(word) {
  return word.parts
    .map((part) => ("text" in part ? part.text : "name" in part ? `$${part.name}` : "$()"))
    .join("");
}

const KEYWORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "time", "!"]);
const GROUPING = new Set(["{", "}", "done", "fi", "esac"]);

const WRAPPERS = new Map([
  ["builtin", {}],
  ["command", { runsNothingWith: ["-v", "-V"] }],
  [
    "env",
    {
      valueFlags: ["-u", "--unset", "-C", "--chdir", "-a", "--argv0", "-f", "--file"],
      splitsLine: ["-S", "--split-string"],
    },
  ],
  ["exec", { valueFlags: ["-a"] }],
  [
    "flock",
    { valueFlags: ["-w", "--wait", "--timeout", "-E", "--conflict-exit-code"], operands: 1 },
  ],
  ["ionice", { valueFlags: ["-c", "--class", "-n", "--classdata"] }],
  ["nice", { valueFlags: ["-n", "--adjustment"] }],
  ["nohup", {}],
  ["setsid", {}],
  ["stdbuf", { valueFlags: ["-i", "-o", "-e"] }],
  ["sudo", { valueFlags: ["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U"] }],
  ["timeout", { valueFlags: ["-k", "--kill-after", "-s", "--signal"], operands: 1 }],
  [
    "xargs",
    {
      valueFlags: ["-a", "--arg-file", "-d", "--delimiter", "-E", "-I", "-L", "-n", "-P", "-s"],
    },
  ],
]);

/**
 * The words of the command a command's words run, past its VAR=x settings and each
 * wrapper in front of it, with the wrapper's options, their values and its operands
 * (timeout's duration), and the wrappers passed. Short options may share a word, the
 * last one's value attached or in the next word (`env -iu NAME`, `env -uNAME`). No words
 * for a wrapper that runs nothing (`command -v`), and the `line` for a wrapper that runs
 * a shell line (`env -S <line>`, `env '-S<line>'`, `flock <file> -c <line>`).
 */
export function unwrap(words) {
  const wrappers = [];
  let i = 0;
  for (;;) {
    while (/^\w+\+?=/.test(words[i] ?? "")) i++;
    const name = (words[i] ?? "").replace(/^.*\//, "");
    const wrapper = WRAPPERS.get(name);
    if (!wrapper) return { words: words.slice(i), wrappers };
    wrappers.push(name);
    const { valueFlags = [], operands = 0, runsNothingWith = [], splitsLine = [] } = wrapper;
    const splitLine = (value, next) => {
      const rest = words.slice(next + (value === undefined ? 1 : 0));
      return { words: [], wrappers, line: [value ?? words[next] ?? "", ...rest].join(" ") };
    };
    for (i++; words[i]?.startsWith("-"); i++) {
      const word = words[i];
      if (word === "--") {
        i++;
        break;
      }
      if (runsNothingWith.includes(word)) return { words: [], wrappers };
      if (word.startsWith("--")) {
        const [flag, value] = word.split(/=(.*)/s);
        if (splitsLine.includes(flag)) return splitLine(value, i + 1);
        if (value === undefined && valueFlags.includes(flag)) i++;
        continue;
      }
      for (let at = 1; at < word.length; at++) {
        const flag = `-${word[at]}`;
        const value = word.slice(at + 1) || undefined;
        if (splitsLine.includes(flag)) return splitLine(value, i + 1);
        if (valueFlags.includes(flag)) {
          if (value === undefined) i++;
          break;
        }
      }
    }
    i += operands;
    if (name === "flock" && /^(-c|--command)$/.test(words[i] ?? "")) {
      return { words: [], wrappers, line: words[i + 1] ?? "" };
    }
    if (operands && words[i] === "--") i++;
  }
}

/** The words of the command a command's words run (`unwrap`'s words). */
export function withoutWrappers(words) {
  return unwrap(words).words;
}

/** The line a shell runs with -c, read past its other options (`-euo pipefail -c`). */
export function shellLine([shell, ...args]) {
  return isShell(shell) ? shellInput(args).line : undefined;
}

/** Whether a shell reads its commands from stdin: no -c and no script, or -s. */
export function readsStdin([shell, ...args]) {
  return isShell(shell) && shellInput(args).stdin;
}

function shellInput(args) {
  let readsLine = false;
  let readsStdin = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--" || arg === "-") {
      return readsLine ? { line: args[i + 1] } : { stdin: readsStdin || i + 1 === args.length };
    }
    if (arg === "--rcfile" || arg === "--init-file") i++;
    else if (arg.startsWith("--")) continue;
    else if (!/^[-+]\w+$/.test(arg)) return readsLine ? { line: arg } : { stdin: readsStdin };
    else {
      readsLine ||= arg.startsWith("-") && arg.includes("c");
      readsStdin ||= arg.startsWith("-") && arg.includes("s");
      if (/[oO]/.test(arg)) i++;
    }
  }
  return { stdin: !readsLine };
}

/** Whether a program is a POSIX shell (`bash`, `/bin/sh`, `dash`, `zsh`). */
export function isShell(program) {
  return /^(\S*\/)?(ba|da|z)?sh$/.test(program ?? "");
}

function scan(src, i, closer, out, pipelines) {
  let command = newCommand();
  let word;
  let redirect;
  let heredocs = [];
  let depth = 0;
  let pipeline = pipelines.next++;

  const endWord = () => {
    if (!word) return;
    if (redirect) command.redirects.push({ op: redirect, word });
    else command.words.push(word);
    word = undefined;
    redirect = undefined;
  };
  const endCommand = (separator) => {
    endWord();
    if (redirect) command.redirects.push({ op: redirect, word: { parts: [] } });
    redirect = undefined;
    while (command.words.length > 0 && isKeyword(command.words[0])) command.words.shift();
    if (command.words.length > 0 || command.redirects.length > 0) {
      command.pipeline = pipeline;
      out.push(command);
    }
    if (separator !== "|") pipeline = pipelines.next++;
    command = newCommand();
  };
  const part = (next) => {
    word ??= { parts: [] };
    const last = word.parts.at(-1);
    if ("text" in next && last && "text" in last && last.quoted === next.quoted)
      last.text += next.text;
    else word.parts.push(next);
  };

  while (i < src.length) {
    const c = src[i];
    if (c === "\\") {
      if (src[i + 1] !== "\n" && i + 1 < src.length) part({ text: src[i + 1], quoted: true });
      i += 2;
    } else if (c === "'") {
      const close = src.indexOf("'", i + 1);
      part({ text: src.slice(i + 1, close < 0 ? src.length : close), quoted: true });
      i = close < 0 ? src.length : close + 1;
    } else if (c === '"') {
      i = doubleQuoted(src, i + 1, part, out, pipelines);
    } else if (c === "$" || c === "`") {
      i = dollar(src, i, false, part, out, pipelines);
    } else if ((c === "<" || c === ">") && src[i + 1] === "(") {
      const from = out.length;
      i = scan(src, i + 2, ")", out, pipelines);
      part({ commands: out.slice(from), quoted: false });
    } else if (c === "<" || c === ">" || (c === "&" && src[i + 1] === ">")) {
      if (word && /^\d+$/.test(plainWord(word)) && word.parts.every((p) => !p.quoted))
        word = undefined;
      else endWord();
      const op = /^(&>>?|<<<|<<-?|<>|>>|>\||>&|<&|<|>)/.exec(src.slice(i))[0];
      i += op.length;
      if (op === "<<" || op === "<<-") {
        const delimiter = /^[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([^\s'"<>;&|()]+))/.exec(src.slice(i));
        if (delimiter) {
          heredocs.push({
            command,
            tabs: op === "<<-",
            word: delimiter[1] ?? delimiter[2] ?? delimiter[3],
            quoted: delimiter[3] === undefined || delimiter[0].trimStart().startsWith("\\"),
          });
          i += delimiter[0].length;
        }
      } else if ((op === ">&" || op === "<&") && /^\s*(\d+|-)(?![^\s;&|()<>])/.test(src.slice(i))) {
        i += /^\s*(\d+|-)/.exec(src.slice(i))[0].length;
      } else {
        redirect = op;
      }
    } else if (c === "\n") {
      endCommand(";");
      i = heredocBodies(src, i + 1, heredocs, out, pipelines);
      heredocs = [];
    } else if (c === "#" && !word) {
      const next = src.indexOf("\n", i);
      i = next < 0 ? src.length : next;
    } else if (c === " " || c === "\t") {
      endWord();
      i++;
    } else if (c === ")" && closer === ")" && depth === 0) {
      endCommand(";");
      return i + 1;
    } else if (";&|()".includes(c)) {
      if (c === "(") depth++;
      if (c === ")") depth = Math.max(0, depth - 1);
      const pipe = c === "|" && src[i + 1] !== "|";
      endCommand(pipe ? "|" : ";");
      i += pipe && src[i + 1] === "&" ? 2 : 1;
    } else {
      part({ text: c, quoted: false });
      i++;
    }
  }
  endCommand(";");
  heredocBodies(src, src.length, heredocs, out, pipelines);
  return i;
}

function newCommand() {
  return { words: [], redirects: [], pipeline: 0, heredocs: [] };
}

function isKeyword(word) {
  if (word.parts.length !== 1 || word.parts[0].quoted || !("text" in word.parts[0])) return false;
  return KEYWORDS.has(word.parts[0].text) || GROUPING.has(word.parts[0].text);
}

function doubleQuoted(src, i, part, out, pipelines, close = '"') {
  while (i < src.length && src[i] !== close) {
    if (src[i] === "\\" && `$\`${close ?? ""}\\\n`.includes(src[i + 1] ?? "")) {
      if (src[i + 1] !== "\n") part({ text: src[i + 1], quoted: true });
      i += 2;
    } else if (src[i] === "$" || src[i] === "`") {
      i = dollar(src, i, true, part, out, pipelines);
    } else {
      part({ text: src[i], quoted: true });
      i++;
    }
  }
  return i + 1;
}

function dollar(src, i, quoted, part, out, pipelines) {
  if (src[i] === "`") {
    let close = i + 1;
    while (close < src.length && src[close] !== "`") close += src[close] === "\\" ? 2 : 1;
    const inner = src.slice(i + 1, close).replace(/\\([`$\\])/g, "$1");
    const from = out.length;
    scan(inner, 0, undefined, out, pipelines);
    part({ commands: out.slice(from), quoted });
    return close + 1;
  }
  const next = src[i + 1];
  if (next === "(" && src[i + 2] === "(") {
    let depth = 0;
    let j = i + 1;
    for (; j < src.length; j++) {
      if (src[j] === "(") depth++;
      else if (src[j] === ")" && --depth === 0) break;
    }
    part({ unknown: true, quoted });
    return j + 1;
  }
  if (next === "(") {
    const from = out.length;
    const end = scan(src, i + 2, ")", out, pipelines);
    part({ commands: out.slice(from), quoted });
    return end;
  }
  if (next === "{") {
    const close = src.indexOf("}", i + 2);
    const inside = src.slice(i + 2, close < 0 ? src.length : close);
    const plain = /^([A-Za-z_]\w*)(?:(:?[-=?])(.*))?$/s.exec(inside);
    if (plain && (plain[2] === undefined || !plain[3].includes("$"))) {
      const fallback = plain[2] && !plain[2].endsWith("?") ? plain[3] : undefined;
      part({ name: plain[1], quoted, fallback });
    } else part({ unknown: true, quoted });
    return close < 0 ? src.length : close + 1;
  }
  const name = /^[A-Za-z_]\w*/.exec(src.slice(i + 1));
  if (name) {
    part({ name: name[0], quoted });
    return i + 1 + name[0].length;
  }
  if (next && /[0-9@*#?$!-]/.test(next)) {
    part({ unknown: true, quoted });
    return i + 2;
  }
  if (!quoted && next === "'") {
    let j = i + 2;
    let text = "";
    let ended = false;
    while (j < src.length && src[j] !== "'") {
      let char = src[j++];
      if (char === "\\") {
        const escaped = ANSI_C_ESCAPE.exec(src.slice(j - 1))[1];
        char = ansiC(escaped);
        j += escaped.length;
      }
      ended ||= char === "\u0000";
      if (!ended) text += char;
    }
    part({ text, quoted: true });
    return j + 1;
  }
  if (!quoted && next === '"') return doubleQuoted(src, i + 2, part, out, pipelines);
  part({ text: "$", quoted });
  return i + 1;
}

const ANSI_C = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", f: "\f", v: "\v" };
// In $'…', a NUL ends the text, as bash keeps it as a C string.
const ANSI_C_ESCAPE = /^\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|.)/s;

function ansiC(escaped) {
  if (/^[xuU]./.test(escaped)) {
    const code = parseInt(escaped.slice(1), 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : "";
  }
  if (/^[0-7]/.test(escaped)) return String.fromCharCode(parseInt(escaped, 8));
  return ANSI_C[escaped] ?? escaped;
}

function heredocBodies(src, i, heredocs, out, pipelines) {
  for (const heredoc of heredocs) {
    const lines = [];
    while (i < src.length) {
      const next = src.indexOf("\n", i);
      const text = src.slice(i, next < 0 ? src.length : next);
      i = next < 0 ? src.length : next + 1;
      if ((heredoc.tabs ? text.replace(/^\t+/, "") : text) === heredoc.word) break;
      lines.push(text);
    }
    const body = lines.join("\n");
    heredoc.command.heredocs.push({ body, quoted: heredoc.quoted });
    if (!heredoc.quoted) doubleQuoted(body, 0, () => {}, out, pipelines, null);
  }
  return Math.min(i, src.length);
}
