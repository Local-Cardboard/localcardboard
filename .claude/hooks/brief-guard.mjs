#!/usr/bin/env node
// PreToolUse hook for T3 Code's delegate_task (.claude/settings.json): stops a
// brief to Codex or Antigravity that lacks the opening the rules ask for, and
// says in one line on stderr what to add (exit 2). A Claude helper, or a call
// with no target, goes through: it reads CLAUDE.md itself.
import { readCall } from "./call.mjs";

// CLAUDE.md, graphify: "start every task prompt with" this line.
const graphifyLine =
  'Run `graphify query "<task question>"` before any grep or file read (run `graphify update .` ' +
  "first if graphify-out/graph.json is missing), and run `graphify update .` after changing code.";

const call = await readCall();
// A target names its provider by instance, by kind, or both (t3-code.md, the
// delegate_task schema); a brief aimed either way is checked.
const target = call.tool_input?.target ?? {};
const aimedAt = (name) => target.providerInstanceId === name || target.driverKind === name;
const task = typeof call.tool_input?.task === "string" ? call.tool_input.task : "";
const stop = (said) => {
  process.stderr.write(said + "\n");
  process.exit(2);
};

if (aimedAt("codex") || aimedAt("antigravity")) {
  // The first paragraph is the text before the first blank line.
  const first = task.trimStart().split(/\n[ \t]*\n/)[0];
  if (!(first.includes('graphify query "') && first.includes("graphify update .")))
    stop(`Open the task with this paragraph: ${graphifyLine}`);
}
// CLAUDE.local.md, "Other agents": AGENTS.md isn't loaded for Antigravity ahead
// of the task, so the brief names it.
if (aimedAt("antigravity") && !task.includes("AGENTS.md"))
  stop(
    "Name AGENTS.md in the task (read it first): Antigravity doesn't load it ahead of the task.",
  );
