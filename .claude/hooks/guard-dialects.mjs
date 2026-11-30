/** The agents the guard speaks to, by the `--dialect` each one's registration passes. */
export const DIALECTS = ["claude", "codex", "antigravity"];

/**
 * The shell call in a hook's stdin, as `{ command, cwd }`, with `cwd` undefined when the
 * agent gave none. Throws when the text isn't a call in the dialect's shape.
 */
export function parseCall(dialect, text) {
  const call = callIn(dialect, text);
  // No shell runs a NUL, and the rules keep it for a value they can't see.
  if (call.command.includes("\u0000")) throw new Error("the command holds a NUL");
  return call;
}

function callIn(dialect, text) {
  const call = JSON.parse(text);
  if (!call || typeof call !== "object" || Array.isArray(call))
    throw new Error("not a JSON object");
  const cwd = absolute(call.cwd);
  if (dialect === "claude") {
    if (call.tool_name !== "Bash") throw new Error("not a Bash call");
    return { command: commandText(call.tool_input?.command), cwd };
  }
  if (dialect === "codex") {
    const command = call.tool_input?.command;
    if (
      Array.isArray(command) &&
      command.length > 0 &&
      command.every((word) => typeof word === "string")
    ) {
      return { command: command.map(quote).join(" "), cwd };
    }
    return { command: commandText(command), cwd };
  }
  if (dialect === "antigravity") {
    if (call.toolCall?.name !== "run_command") throw new Error("not a run_command call");
    const args = call.toolCall.args;
    return { command: commandText(args?.CommandLine), cwd: absolute(args?.Cwd) ?? cwd };
  }
  throw new Error(`no dialect ${dialect}`);
}

/**
 * The guard's answer in the dialect: `reason` undefined lets the call run.
 * Antigravity's pass is `{}`: an "allow" would skip its own permission prompt.
 */
export function answer(dialect, reason) {
  if (dialect === "antigravity") {
    const reply = reason === undefined ? {} : { decision: "deny", reason };
    return { code: 0, stdout: JSON.stringify(reply), stderr: "" };
  }
  return reason === undefined
    ? { code: 0, stdout: "", stderr: "" }
    : { code: 2, stdout: "", stderr: `${reason}\n` };
}

function absolute(path) {
  return typeof path === "string" && path.startsWith("/") ? path : undefined;
}

function commandText(command) {
  if (typeof command !== "string") throw new Error("no command");
  return command;
}

function quote(word) {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}
