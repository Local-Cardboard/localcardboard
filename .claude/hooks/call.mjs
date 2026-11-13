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
  let text = "";
  for await (const part of process.stdin) text += part;
  try {
    const call = JSON.parse(text);
    if (call && typeof call === "object") return call;
  } catch {}
  process.exit(0);
}

/**
 * The simple commands of a Bash command line, each trimmed, split at `&&`, `||`,
 * `;`, `|`, `&`, newlines and brackets.
 */
export function commandsOf(line) {
  if (typeof line !== "string") return [];
  const commands = [];
  let current = "";
  const end = () => {
    if (current.trim()) commands.push(current.trim());
    current = "";
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\") {
      current += c + (line[i + 1] ?? "");
      i++;
    } else if (";&|\n()".includes(c)) end();
    else current += c;
  }
  end();
  return commands;
}
