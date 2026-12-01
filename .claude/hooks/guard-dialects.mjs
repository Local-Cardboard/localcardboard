import { shellLine } from "./call.mjs";

/** The agents the guard speaks to, by the `--dialect` each one's registration passes. */
export const DIALECTS = ["claude", "codex", "antigravity"];

/**
 * The shell call in a hook's stdin, as `{ command, cwd, shellArgv }`. When present,
 * `shellArgv` says the agent supplied the outer shell and its command as argv.
 * Throws when the text isn't a call in the dialect's shape.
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
      return {
        command: command.map(quote).join(" "),
        cwd,
        shellArgv: shellLine(command) !== undefined,
      };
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
 * The guard's answer in the dialect: `reason` undefined returns exit 0 with empty stdout.
 * For Antigravity, empty stdout gives no opinion so its own permission flow runs; `{}` is
 * read as an empty-reason deny, and the guard never emits `allow` or `auto_approve`.
 */
export function answer(dialect, reason) {
  if (reason === undefined) return { code: 0, stdout: "", stderr: "" };
  if (dialect === "antigravity") {
    return { code: 0, stdout: JSON.stringify({ decision: "deny", reason }), stderr: "" };
  }
  return { code: 2, stdout: "", stderr: `${reason}\n` };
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
