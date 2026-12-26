// PreToolUse hook: refuses a Bash call that would hold the thread on a sleep, and says how to be
// woken instead. Agents had the written rule in context and slept as often as those without it.
import { readFileSync } from "node:fs";

type HookInput = {
  tool_input?: { command?: string; run_in_background?: boolean };
  agent_id?: string;
};

// Shorter waits are for a server to start, which nothing reports.
const LONG = 10;
const LONG_IN_A_LOOP = 5;
const UNITS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400 };

// What the shell runs now: no heredoc bodies, quoted text, comments or jobs it sends to the
// background. The script in `bash -c "..."` stays.
const foreground = (command: string) =>
  command
    .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g, "")
    .replace(/(?<!-c\s+)(?:'[^']*'|"(?:\\.|[^"\\])*")/g, '""')
    .replace(/(^|\s)#[^\n]*/g, "$1")
    .replace(/\([^()]*\)\s*&(?!&)/g, "")
    .replace(/\bsleep\s+[\d.]+[smhd]?\s*&(?!&)/g, "");

export function longestSleep(command: string): number {
  const text = foreground(command);
  const loops = /\b(?:while|until|for)\b[\s\S]*?\bdo\b[\s\S]*?\bdone\b/g;
  const inLoops = (text.match(loops) ?? []).join("\n");
  const longest = (part: string, atLeast: number) => {
    const sleeps = part.matchAll(
      /(?:^|[;&|(\n'"]|\b(?:do|then|else|time)\b)\s*sleep\s+(\d+(?:\.\d+)?)([smhd]?)/g,
    );
    const seconds = [...sleeps].map(([, count, unit]) => Number(count) * UNITS[unit || "s"]!);
    return Math.max(0, ...seconds.filter((one) => one >= atLeast));
  };
  return Math.max(longest(text, LONG), longest(inLoops, LONG_IN_A_LOOP));
}

const FOR_A_THREAD = `Let Claude Code wake you, with a Bash call that has \`run_in_background: true\`:
- To start a job: run the job itself there, without \`nohup\` or \`&\`.
- For a job that already runs: \`timeout 3600 tail --pid=<pid> -f /dev/null; cat <its log>\`
- For a server that keeps running, or any line in a log: \`timeout 600 bash -c 'until grep -qE "<ready>|<failed>" <log>; do sleep 1; done'; tail <log>\`
- For a GitHub run: \`gh run watch <id>\`
Then do other work, or end your turn after T3's \`t3_background_wait\` and say when you expect the result.`;

// A subagent's turn ends its work, so nothing can wake it.
const FOR_A_SUBAGENT =
  "Wait for the job itself: `wait <pid>` in the shell that started it, or `timeout 300 tail --pid=<pid> -f /dev/null` from another.";

export function evaluateForegroundWait(input: HookInput) {
  const { command = "", run_in_background: inBackground } = input.tool_input ?? {};
  const seconds = inBackground ? 0 : longestSleep(command);
  if (seconds === 0) return null;
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `Nothing in this command ran, because its \`sleep\` would hold the thread and only guesses when the job ends. ${input.agent_id ? FOR_A_SUBAGENT : FOR_A_THREAD}\nThe rest of the command can run now without the \`sleep\`.`,
    },
  };
}

if (import.meta.main) {
  try {
    const decision = evaluateForegroundWait(JSON.parse(readFileSync(0, "utf8")) as HookInput);
    if (decision) console.log(JSON.stringify(decision));
  } catch (error) {
    console.error(`foreground wait hook skipped: ${String(error)}`); // Fail open.
  }
}
