// What every hook in .claude/hooks/ needs to read the tool call it was given.
//
//   import { readCall, commandsOf } from "./call.mjs";
//   const call = await readCall();            // the call's JSON from stdin
//   for (const command of commandsOf(call.tool_input?.command)) { ... }
//
// readCall() ends the hook with exit 0 and no message when stdin isn't JSON:
// a guard that can't read its call lets the call through (plan #382, "Decided").

/** The tool call Claude Code sent on stdin, parsed; exits 0 silently if it can't be read. */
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
 * `preserveAssignments` names assignments whose quoted values must be kept;
 * quoted arguments still become empty quotes, as they do for every hook that reads a command.
 */
export function commandsOf(line, { preserveAssignments = [] } = {}) {
  return typeof line === "string" ? scan(line, 0, false, preserveAssignments).commands : [];
}

// Reads from `i` to the end of the line, or, inside `$(`, to its closing `)`;
// returns the commands found and where it stopped.
function scan(line, i, inSubstitution, preserveAssignments) {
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
      const value = line.slice(i + 1, close < 0 ? line.length : close);
      i = close < 0 ? line.length : close + 1;
      current += preserveAssignments.includes(/(?:^|\s)(\w+)=$/.exec(current)?.[1]) ? value : "''";
    } else if (c === '"') {
      const start = i + 1;
      i = skipDoubleQuoted(line, start, commands, preserveAssignments);
      current += preserveAssignments.includes(/(?:^|\s)(\w+)=$/.exec(current)?.[1])
        ? line.slice(start, i - 1)
        : '""';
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
      const inner = scan(line, i + 2, true, preserveAssignments);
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
function skipDoubleQuoted(line, i, commands, preserveAssignments) {
  while (i < line.length) {
    if (line[i] === "\\") i += 2;
    else if (line[i] === '"') return i + 1;
    else if (line.startsWith("$(", i)) {
      const inner = scan(line, i + 2, true, preserveAssignments);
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
