#!/usr/bin/env node
// PreToolUse hook for Bash: report the rule on stderr and stop the call with exit 2.
import { commandsOf, programOf, readCall } from "./call.mjs";

const KILL_RULE =
  "Other sessions share this server: kill only a pid you started (kill <pid>, fuser -k <port>/tcp), never by name or pattern (pkill, killall, kill $(pgrep …)), and never pause one with kill -STOP (LOC-127)\n";

const KILLS_BY_NAME = new Set(["pkill", "killall"]);
const FINDS_BY_NAME = /\$\((?:[^)]*;)?(?:pgrep|pidof)[;)]/;
const STOP = new Set(["STOP", "SIGSTOP", "19"]);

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
  return commandsOf(line).some((command) => {
    const { name, args } = programOf(command);
    if (KILLS_BY_NAME.has(name)) return true;
    return name === "kill" && (sendsStop(args) || args.some((arg) => FINDS_BY_NAME.test(arg)));
  });
}

if (import.meta.main && isUnsafeKill((await readCall()).tool_input?.command)) {
  process.stderr.write(KILL_RULE);
  process.exit(2);
}
