#!/usr/bin/env node
// PreToolUse hook for Bash: report the rule on stderr and stop the call with exit 2.
import { commandsOf, readCall, withoutWrappers } from "./call.mjs";

const KILL_RULE =
  "Other sessions share this server: kill only a pid you started (kill <pid>, fuser -k <port>/tcp), never by name or pattern (pkill, killall, kill $(pgrep …)), and never pause one with kill -STOP (LOC-127)\n";

const KILLS_BY_NAME = new Set(["pkill", "killall"]);
const PGREP_SUBSTITUTION = /^`(?:\S*\/)?(?:pgrep|pidof)$/;
const STOP = new Set(["STOP", "SIGSTOP", "19"]);

function programOf(command) {
  const [path = "", ...args] = withoutWrappers(command.split(/\s+/));
  return { name: path.replace(/^.*\//, ""), args };
}

const inlineSubstitutions = (line) => line.replace(/\$\(\s*|\)/g, "`");

function sendsStop(args) {
  for (let i = 0; i < args.length && args[i] !== "--" && args[i].startsWith("-"); i++) {
    const signal = ["-s", "-n", "--signal"].includes(args[i])
      ? args[++i]
      : args[i].replace(/^--signal=|^-/, "");
    if (STOP.has(signal?.toUpperCase())) return true;
  }
  return false;
}

/** Whether a Bash command line kills processes by name or pattern, or pauses one. */
export function isUnsafeKill(line) {
  if (typeof line !== "string") return false;
  const killsOrStops = commandsOf(line).some((command) => {
    const { name, args } = programOf(command);
    return KILLS_BY_NAME.has(name) || (name === "kill" && sendsStop(args));
  });
  const killsWhatPgrepFinds = commandsOf(inlineSubstitutions(line)).some((command) => {
    const { name, args } = programOf(command);
    return name === "kill" && args.some((arg) => PGREP_SUBSTITUTION.test(arg));
  });
  return killsOrStops || killsWhatPgrepFinds;
}

if (import.meta.main && isUnsafeKill((await readCall()).tool_input?.command)) {
  process.stderr.write(KILL_RULE);
  process.exit(2);
}
