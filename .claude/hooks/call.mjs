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
 * `{ words, redirects, pipeline }`. Redirections retain shell order, target descriptor
 * and operand (a word, a source descriptor or a heredoc body). Commands joined by `|`
 * share a pipeline number. A word is its `parts`: text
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

/** @internal The repository documentation check uses the command's source line. */
export function locatedCommandWords(source) {
  const commands = [];
  scan(source, 0, undefined, commands, { next: 0 }, sourceLine(source, 1));
  return commands.map(({ words, redirects }) => {
    const input = redirects.findLast(({ fd }) => fd === 0);
    const stdin =
      input?.op === "<<<" && input.word?.line !== undefined
        ? { body: plainWord(input.word), line: input.word.line }
        : input?.body === undefined
          ? undefined
          : { body: input.body, line: input.line };
    return {
      words: words.map(plainWord),
      lines: words.map((word) => word.line),
      endLines: words.map((word) => word.endLine),
      stdin,
    };
  });
}

function sourceLine(source, firstLine) {
  return (index) => firstLine + (source.slice(0, index).match(/\n/g)?.length ?? 0);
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

const ENV_OPTIONS = new Map([
  ["ignore-environment", ["i", "flag"]],
  ["null", ["0", "flag"]],
  ["debug", ["v", "flag"]],
  ["list-signal-handling", ["", "flag"]],
  ["ignore-signal", ["", "optional"]],
  ["default-signal", ["", "optional"]],
  ["block-signal", ["", "optional"]],
  ["chdir", ["C", "value"]],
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

// env -S produces argv words. An environment expansion contributes one unknown value
// to the current word. The evaluator can still inspect the surrounding literal words.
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

function unwrapEnv(words, fields) {
  const files = [];
  const settings = [];
  let chdir;
  let i = 0;
  let short = 1;
  let splits = 0;
  let unknownSplit = false;
  const unsupported = { words: [], fields: [], unsupported: true, files, settings };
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
    if (name === undefined) return unsupported;
    const [, kind] = ENV_OPTIONS.get(name);
    const attached = long ? equal >= 0 : kind === "value" && short + 1 < arg.length;
    if ((kind === "flag" || kind === "exit") && attached) return unsupported;
    if (kind === "exit") return { words: [], fields: [], files: [], settings: [] };
    if (kind === "value") {
      const offset = long ? equal + 1 : short + 1;
      const value = attached ? arg.slice(offset) : words[++i];
      const field = attached ? fields[i].slice(offset) : fields[i];
      if (value === undefined) return unsupported;
      if (name === "file") files.push(field);
      if (name === "chdir") chdir = field;
      if (name === "split-string") {
        const split = splitEnv(value);
        if (!split || ++splits > 1) return unsupported;
        unknownSplit = split.some((word) => word.includes("\u0000"));
        words = [...split, ...words.slice(i + 1)];
        fields = [
          ...split.map((word) => word.replace(/[*?[\]\\]/g, "\\$&")),
          ...fields.slice(i + 1),
        ];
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
  while (words[i] === "-" || words[i]?.includes("=")) {
    if (words[i] !== "-") settings.push(words[i]);
    i++;
  }
  return {
    words: words.slice(i),
    fields: fields.slice(i),
    files,
    chdir,
    settings,
    unsupported: unknownSplit,
  };
}

/**
 * The words of the command a command's words run, past its VAR=x settings and each
 * wrapper in front of it, with the wrapper's options, their values and its operands
 * (timeout's duration), and the wrappers passed. Each env contributes its file reads
 * and directory change in wrapper order. A wrapper can run nothing (`command -v`) or
 * run a shell line (`flock <file> -c <line>`).
 */
export function unwrap(words, fields = words) {
  const wrappers = [];
  const environments = [];
  let i = 0;
  for (;;) {
    while (/^\w+\+?=/.test(words[i] ?? "")) i++;
    const name = (words[i] ?? "").replace(/^.*\//, "");
    if (name === "busybox" && words[i + 1] === "sh") {
      i++;
      continue;
    }
    if (name === "env") {
      wrappers.push(name);
      const {
        words: child,
        fields: childFields,
        ...environment
      } = unwrapEnv(words.slice(i + 1), fields.slice(i + 1));
      environments.push(environment);
      words = child;
      fields = childFields;
      i = 0;
      continue;
    }
    const wrapper = WRAPPERS.get(name);
    if (!wrapper) return { words: words.slice(i), fields: fields.slice(i), wrappers, environments };
    wrappers.push(name);
    const { valueFlags = [], operands = 0, runsNothingWith = [] } = wrapper;
    for (i++; words[i]?.startsWith("-"); i++) {
      const word = words[i];
      if (word === "--") {
        i++;
        break;
      }
      if (runsNothingWith.includes(word)) return { words: [], fields: [], wrappers, environments };
      if (word.startsWith("--")) {
        const [flag, value] = word.split(/=(.*)/s);
        if (value === undefined && valueFlags.includes(flag)) i++;
        continue;
      }
      for (let at = 1; at < word.length; at++) {
        const flag = `-${word[at]}`;
        const value = word.slice(at + 1) || undefined;
        if (valueFlags.includes(flag)) {
          if (value === undefined) i++;
          break;
        }
      }
    }
    i += operands;
    if (name === "flock" && /^(-c|--command)$/.test(words[i] ?? "")) {
      return { words: [], fields: [], wrappers, environments, line: words[i + 1] ?? "" };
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
  return /^(\S*\/)?(r?ba|da|z)?sh$/.test(program ?? "");
}

function scan(src, i, closer, out, pipelines, lineAt) {
  let command = newCommand();
  let word;
  let redirect;
  let heredocs = [];
  let depth = 0;
  let pipeline = pipelines.next++;

  const endWord = () => {
    if (!word) return;
    if (lineAt) word.endLine = lineAt(i - 1);
    if (redirect) command.redirects.push(redirectWithOperand(redirect, word));
    else command.words.push(word);
    word = undefined;
    redirect = undefined;
  };
  const endCommand = (separator) => {
    endWord();
    if (redirect) command.redirects.push({ ...redirect, word: { parts: [] } });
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
    word ??= lineAt ? { parts: [], line: lineAt(i) } : { parts: [] };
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
      i = doubleQuoted(src, i + 1, part, out, pipelines, lineAt);
    } else if (c === "$" || c === "`") {
      i = dollar(src, i, false, part, out, pipelines, lineAt);
    } else if ((c === "<" || c === ">") && src[i + 1] === "(") {
      const from = out.length;
      i = scan(src, i + 2, ")", out, pipelines, lineAt);
      part({ commands: out.slice(from), quoted: false });
    } else if (c === "<" || c === ">" || (c === "&" && src[i + 1] === ">")) {
      const op = /^(&>>?|<<<|<<-?|<>|>>|>\||>&|<&|<|>)/.exec(src.slice(i))[0];
      let fd = op.startsWith("<") ? 0 : 1;
      if (
        !redirect &&
        word &&
        /^\d+$/.test(plainWord(word)) &&
        word.parts.every((p) => !p.quoted)
      ) {
        fd = Number(plainWord(word));
        word = undefined;
      } else endWord();
      i += op.length;
      if (op === "<<" || op === "<<-") {
        const delimiter = /^[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([^\s'"<>;&|()]+))/.exec(src.slice(i));
        if (delimiter) {
          const target = { op, fd, body: "" };
          command.redirects.push(target);
          heredocs.push({
            target,
            tabs: op === "<<-",
            word: delimiter[1] ?? delimiter[2] ?? delimiter[3],
            quoted: delimiter[3] === undefined || delimiter[0].trimStart().startsWith("\\"),
          });
          i += delimiter[0].length;
        }
      } else {
        redirect = { op, fd };
      }
    } else if (c === "\n") {
      endCommand(";");
      i = heredocBodies(src, i + 1, heredocs, out, pipelines, lineAt);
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
  heredocBodies(src, src.length, heredocs, out, pipelines, lineAt);
  return i;
}

function redirectWithOperand(redirect, word) {
  if (
    (redirect.op === "<&" || redirect.op === ">&") &&
    word.parts.every((part) => "text" in part)
  ) {
    const value = plainWord(word);
    if (value === "-") return { ...redirect, close: true };
    const descriptor = /^(\d+)(-?)$/.exec(value);
    if (descriptor)
      return { ...redirect, source: Number(descriptor[1]), move: descriptor[2] === "-" };
  }
  return { ...redirect, word };
}

function newCommand() {
  return { words: [], redirects: [], pipeline: 0 };
}

function isKeyword(word) {
  if (word.parts.length !== 1 || word.parts[0].quoted || !("text" in word.parts[0])) return false;
  return KEYWORDS.has(word.parts[0].text) || GROUPING.has(word.parts[0].text);
}

function doubleQuoted(src, i, part, out, pipelines, lineAt, close = '"') {
  while (i < src.length && src[i] !== close) {
    if (src[i] === "\\" && `$\`${close ?? ""}\\\n`.includes(src[i + 1] ?? "")) {
      if (src[i + 1] !== "\n") part({ text: src[i + 1], quoted: true });
      i += 2;
    } else if (src[i] === "$" || src[i] === "`") {
      i = dollar(src, i, true, part, out, pipelines, lineAt);
    } else {
      part({ text: src[i], quoted: true });
      i++;
    }
  }
  return i + 1;
}

function dollar(src, i, quoted, part, out, pipelines, lineAt) {
  if (src[i] === "`") {
    let close = i + 1;
    while (close < src.length && src[close] !== "`") close += src[close] === "\\" ? 2 : 1;
    const inner = src.slice(i + 1, close).replace(/\\([`$\\])/g, "$1");
    const from = out.length;
    scan(inner, 0, undefined, out, pipelines, lineAt && sourceLine(inner, lineAt(i + 1)));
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
    const end = scan(src, i + 2, ")", out, pipelines, lineAt);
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
        const escaped = ANSI_C_ESCAPE.exec(src.slice(j - 1))?.[1];
        if (escaped === undefined) break;
        char = ansiC(escaped);
        j += escaped.length;
      }
      ended ||= char === "\u0000";
      if (!ended) text += char;
    }
    part({ text, quoted: true });
    return j + 1;
  }
  if (!quoted && next === '"') return doubleQuoted(src, i + 2, part, out, pipelines, lineAt);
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

function heredocBodies(src, i, heredocs, out, pipelines, lineAt) {
  for (const heredoc of heredocs) {
    const lines = [];
    const bodyStart = i;
    while (i < src.length) {
      const next = src.indexOf("\n", i);
      const text = src.slice(i, next < 0 ? src.length : next);
      i = next < 0 ? src.length : next + 1;
      if ((heredoc.tabs ? text.replace(/^\t+/, "") : text) === heredoc.word) break;
      lines.push(text);
    }
    const body = lines.join("\n");
    heredoc.target.body = body;
    if (lineAt) heredoc.target.line = lineAt(bodyStart);
    if (!heredoc.quoted) {
      doubleQuoted(
        body,
        0,
        () => {},
        out,
        pipelines,
        lineAt && sourceLine(body, lineAt(bodyStart)),
        null,
      );
    }
  }
  return Math.min(i, src.length);
}
