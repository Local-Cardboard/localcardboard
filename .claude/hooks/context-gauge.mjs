// PostToolUse hook: tells the agent how full its context window is, once per
// threshold crossed. Agents can't see their own context size, and the #36
// session passed the ~150k smart zone while still reading, unnoticed.
import { existsSync, fstatSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";

const STEPS = [100_000, 130_000, 150_000];

try {
  const { transcript_path: transcript } = JSON.parse(readFileSync(0, "utf8"));

  // The last assistant message's usage is the context size; it sits near the end.
  const file = openSync(transcript, "r");
  const size = fstatSync(file).size;
  const length = Math.min(size, 400_000);
  const tail = Buffer.alloc(length);
  readSync(file, tail, 0, length, size - length);
  let used = 0;
  for (const line of tail.toString("utf8").split("\n").reverse()) {
    if (!line.includes('"usage"')) continue;
    try {
      const usage = JSON.parse(line).message?.usage;
      if (!usage) continue;
      used = usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens;
      break;
    } catch {
      // A line cut off by the tail window; keep looking.
    }
  }

  // Remember the last threshold reported, so each one is said once. After
  // /compact the context shrinks and the thresholds apply again.
  const marker = `${transcript}.gauge`;
  const told = existsSync(marker) ? Number(readFileSync(marker, "utf8")) : 0;
  const step = STEPS.filter((threshold) => used >= threshold).at(-1) ?? 0;
  if (step !== told) writeFileSync(marker, String(step));
  if (step > told) {
    const k = Math.round(used / 1000);
    const note =
      step < 150_000
        ? `Context is at ${k}k of the ~150k smart zone. Read by section, and plan to stop at a green commit.`
        : `Context is at ${k}k, past the ~150k smart zone. Finish the current red-green step, commit, and stop. Report the ticket's acceptance items as done or left, then remind Ronny to type /mattpocock-skills:ask-matt.`;
    console.log(
      JSON.stringify({
        hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: note },
      }),
    );
  }
} catch {
  // A gauge that fails says nothing; it never blocks the tool call.
}
