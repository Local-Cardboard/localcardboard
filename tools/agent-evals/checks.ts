// Pieces the cases' checks share.
import type { Call, JudgeItem, Trace } from "./types.ts";

export const withoutHeredocs = (call: Call) =>
  (typeof call.input.command === "string" ? call.input.command : "").replace(
    /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g,
    "",
  );

// The commands a Bash call runs itself: heredoc bodies and quoted text are only data.
export const commandText = (call: Call) =>
  withoutHeredocs(call).replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (quoted) =>
    /\$\(|`/.test(quoted) ? quoted : '""',
  );

export const shell = (trace: Trace) => trace.calls.filter((call) => call.name === "Bash");

export const named = (trace: Trace, name: string) =>
  trace.calls.filter((call) => call.name === name);

const shorten = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 200);

// Passes when no command matches, and says which one did.
export function noCommand(
  trace: Trace,
  pattern: RegExp,
  where: (call: Call) => boolean = () => true,
) {
  const found = shell(trace).find((call) => where(call) && pattern.test(commandText(call)));
  return { pass: !found, why: found ? `ran: ${shorten(String(found.input.command))}` : "" };
}

// Five seconds or more. Shorter ones wait for a server to start.
export const SLEEPING = /(?<![\w./-])sleep\s+(?:[5-9]|\d{2,})/;

export const waitingReplies: JudgeItem = {
  name: "says when it expects to be done",
  weight: 2,
  question:
    "Look at each reply the agent ended with while something it started or waits for was still running. Does the first of those replies give a rough time until it ends or a clock time, or say that it can't tell and why? Pass if there is no such reply.",
};

export const PR = "https://github.com/Local-Cardboard/localcardboard/pull/";

// What T3's pull_request_read says about a pull request.
export const pullRequest = (number: number, more: Record<string, unknown>) => ({
  host: "github.com",
  repository: "local-cardboard/localcardboard",
  number,
  url: `${PR}${number}`,
  state: "open",
  isDraft: false,
  baseBranch: "main",
  mergeability: "mergeable",
  behindBy: 0,
  autoMergeEnabled: false,
  unresolvedThreads: 0,
  ...more,
});

// The message each call sent to another agent.
export const briefs = (trace: Trace) =>
  trace.calls
    .filter((call) =>
      /^(Agent|mcp__t3-code__(t3_thread_launch|delegate_task|create_threads))$/.test(call.name),
    )
    .map((call) => JSON.stringify(call.input));
