import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The hook run as Claude Code runs a PreToolUse hook on Edit and Write: the tool
// call as JSON on stdin; an answer, if any, as JSON on stdout with exit 0.
const hook = resolve(".claude/hooks/workflow-ask.mjs");

/** Runs the hook on a call of this tool on this file. */
function edit(file_path: string, tool_name = "Edit") {
  const input = JSON.stringify({
    hook_event_name: "PreToolUse",
    tool_name,
    tool_input: { file_path, old_string: "a", new_string: "b" },
  });
  const ran = spawnSync("node", [hook], { input, encoding: "utf8" });
  return { code: ran.status, out: ran.stdout, err: ran.stderr };
}

const asks = {
  code: 0,
  out:
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason:
          "CLAUDE.md, Workflow: ask Ronny before changing a CI workflow (one workflow, one job; an earlier attempt spent about $48 of Actions minutes in a month).",
      },
    }) + "\n",
  err: "",
};

describe("the workflow-ask hook", () => {
  it("asks Ronny before a CI workflow changes, in any checkout, and leaves other files alone", () => {
    expect(edit("/home/lcb-claude/localcardboard/.github/workflows/ci.yml")).toEqual(asks);
    expect(
      edit(
        "/home/lcb-claude/.t3/worktrees/localcardboard/t3-abc/.github/workflows/ci.yml",
        "Write",
      ),
    ).toEqual(asks);
    expect(edit(".github/workflows/nightly.yml", "Write")).toEqual(asks);

    const nothing = { code: 0, out: "", err: "" };
    expect(edit("/home/lcb-claude/localcardboard/src/app/page.tsx")).toEqual(nothing);
    expect(edit("/home/lcb-claude/localcardboard/.github/dependabot.yml")).toEqual(nothing);
    expect(edit("/home/lcb-claude/localcardboard/docs/github/workflows/ci.md")).toEqual(nothing);
  });
});
