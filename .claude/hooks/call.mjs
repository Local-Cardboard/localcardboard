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
 * The simple commands of a Bash command line, each trimmed, split at `&&`, `||`,
 * `;`, `|`, `&`, newlines and brackets, without a shell word in front (`do`, `then`). What the line only carries is taken out:
 * a quoted string is left as empty quotes (`-m ""`), and heredoc bodies and
 * comments go. Commands inside a `$( )` count as commands of their own, in
 * double quotes too, where Bash runs them; the rest of the string is text.
 * `commandsOf("cd x && git commit -m 'gh issue view'")` is
 * `["cd x", "git commit -m ''"]`.
 */
export function commandsOf(line) {
  return typeof line === "string" ? scan(line, 0, false).commands : [];
}

const WRAPPERS = new Map([
  ["command", { runsNothingWith: ["-v", "-V"] }],
  ["env", { valueFlags: ["-u", "--unset", "-C", "--chdir", "-S", "--split-string"] }],
  ["exec", { valueFlags: ["-a"] }],
  ["nohup", {}],
  ["timeout", { valueFlags: ["-k", "--kill-after", "-s", "--signal"], operands: 1 }],
]);

/**
 * The words of the command that a command's words run: past its VAR=x settings and
 * each wrapper in front of it, with the wrapper's options, their values and its
 * operands (timeout's duration). None for a wrapper that runs nothing (`command -v`).
 */
export function withoutWrappers(words) {
  let i = 0;
  for (;;) {
    while (/^\w+=/.test(words[i] ?? "")) i++;
    const wrapper = WRAPPERS.get((words[i] ?? "").replace(/^.*\//, ""));
    if (!wrapper) return words.slice(i);
    const { valueFlags = [], operands = 0, runsNothingWith = [] } = wrapper;
    for (i++; words[i]?.startsWith("-"); i++) {
      if (words[i] === "--") {
        i++;
        break;
      }
      if (runsNothingWith.includes(words[i])) return [];
      if (valueFlags.includes(words[i])) i++;
    }
    i += operands;
  }
}

// Reads from `i` to the end of the line, or, inside `$(`, to its closing `)`;
// returns the commands found and where it stopped.
function scan(line, i, inSubstitution) {
  const commands = [];
  let current = "";
  let heredocs = [];
  let depth = 0;
  // A command after a shell word (`do gh …`, `then gh …`) is given without it.
  const end = () => {
    const command = current
      .trim()
      .replace(/^((do|then|else|elif|if|while|until|time|!|\{)\s+)+/, "");
    if (command) commands.push(command);
    current = "";
  };
  while (i < line.length) {
    const c = line[i];
    const heredoc = c === "<" && /^<<(-?)\s*(['"]?)([^\s'"<>;&|()]+)\2/.exec(line.slice(i));
    if (c === "\\") {
      // A backslash before a newline joins two lines, as Bash reads them.
      if (line[i + 1] !== "\n") current += line.slice(i, i + 2);
      i += 2;
    } else if (c === "'") {
      const close = line.indexOf("'", i + 1);
      i = close < 0 ? line.length : close + 1;
      current += "''";
    } else if (c === '"') {
      i = skipDoubleQuoted(line, i + 1, commands);
      current += '""';
    } else if (line.startsWith("<<<", i)) {
      current += "<<<";
      i += 3;
    } else if (heredoc) {
      heredocs.push({ tabs: heredoc[1] === "-", word: heredoc[3] });
      current += "<<";
      i += heredoc[0].length;
    } else if (c === "\n") {
      end();
      i = skipHeredocBodies(line, i + 1, heredocs);
      heredocs = [];
    } else if (c === "#" && /(^|\s)$/.test(current)) {
      const next = line.indexOf("\n", i);
      i = next < 0 ? line.length : next;
    } else if (c === "$" && line[i + 1] === "(") {
      const inner = scan(line, i + 2, true);
      commands.push(...inner.commands);
      current += "$()";
      i = inner.end;
    } else if (c === ")" && depth === 0 && inSubstitution) {
      end();
      return { commands, end: i + 1 };
    } else if (c === "&" && (line[i - 1] === ">" || line[i + 1] === ">")) {
      // `2>&1` and `&>file` are redirections, not the `&` that ends a command.
      current += c;
      i++;
    } else if (";&|()".includes(c)) {
      if (c === "(") depth++;
      if (c === ")") depth = Math.max(0, depth - 1);
      end();
      i++;
    } else {
      current += c;
      i++;
    }
  }
  end();
  return { commands, end: i };
}

// From just after an opening `"`, returns the index after its closing one,
// stepping over a `$( )` inside it whole, so its own quotes don't end the string;
// the commands of that `$( )` are added to `commands`.
function skipDoubleQuoted(line, i, commands) {
  while (i < line.length) {
    if (line[i] === "\\") i += 2;
    else if (line[i] === '"') return i + 1;
    else if (line.startsWith("$(", i)) {
      const inner = scan(line, i + 2, true);
      commands.push(...inner.commands);
      i = inner.end;
    } else i++;
  }
  return line.length;
}

// From the start of the line after `<<WORD`, returns the index after each body's
// closing WORD line, in the order the heredocs were opened.
function skipHeredocBodies(line, i, heredocs) {
  for (const { tabs, word } of heredocs) {
    while (i < line.length) {
      const next = line.indexOf("\n", i);
      const text = line.slice(i, next < 0 ? line.length : next);
      i = next < 0 ? line.length : next + 1;
      if ((tabs ? text.replace(/^\t+/, "") : text) === word) break;
    }
  }
  return Math.min(i, line.length);
}
