#!/usr/bin/env node
// PreToolUse hook for Edit and Write (.claude/settings.json): an edit of a file
// under .github/workflows/, in any checkout, answers "ask", so Ronny gets the
// permission prompt with the reason and decides (plan #382, "Decided"). Any
// other file gets no answer. The hooks reference: for "ask",
// permissionDecisionReason is "shown to the user in the permission prompt".
import { readCall } from "./call.mjs";

const call = await readCall();
const file = call.tool_input?.file_path;

if (typeof file === "string" && /(^|\/)\.github\/workflows\//.test(file))
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason:
          "CLAUDE.md, Workflow: ask Ronny before changing a CI workflow (one workflow, one job; an earlier attempt spent about $48 of Actions minutes in a month).",
      },
    }) + "\n",
  );
