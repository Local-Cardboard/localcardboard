import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The guard run as Claude Code runs a PreToolUse hook on T3 Code's delegate_task:
// the tool call as JSON on stdin, exit 2 and one line on stderr to stop it.
const hook = resolve(".claude/hooks/brief-guard.mjs");

/** Runs the hook on a delegate_task call for this provider with this task. */
function delegate(task: string, providerInstanceId?: string, aim = "providerInstanceId") {
  const target = providerInstanceId
    ? { [aim]: providerInstanceId, model: "gpt-6.1-sol", options: { reasoningEffort: "high" } }
    : undefined;
  const input = JSON.stringify({
    tool_name: "mcp__t3-code__delegate_task",
    tool_input: { title: "Review #386", role: "review", target, task },
  });
  const ran = spawnSync("node", [hook], { input, encoding: "utf8" });
  return { code: ran.status, said: ran.stdout + ran.stderr };
}

const graphifyLine =
  'Run `graphify query "<task question>"` before any grep or file read (run `graphify update .` ' +
  "first if graphify-out/graph.json is missing), and run `graphify update .` after changing code.";
const passes = { code: 0, said: "" };

describe("the brief-guard hook", () => {
  it("stops a Codex task that doesn't open with the graphify line, with the line to add", () => {
    const opening = { code: 2, said: `Open the task with this paragraph: ${graphifyLine}\n` };
    const brief = "You are Sol, reviewing ticket #386.\n\n- Worktree: /x";

    expect(delegate(brief, "codex")).toEqual(opening);
    // The same words further down don't count.
    expect(delegate(`${brief}\n\n${graphifyLine}`, "codex")).toEqual(opening);
    expect(delegate(`${graphifyLine}\n\n${brief}`, "codex")).toEqual(passes);
    expect(delegate(`${graphifyLine}\n${brief}`, "codex")).toEqual(passes);
    // A Claude helper reads CLAUDE.md itself.
    expect(delegate(brief, "claudeAgent")).toEqual(passes);
    expect(delegate(brief)).toEqual(passes);
  });

  it("stops an Antigravity task that doesn't name AGENTS.md", () => {
    const brief = `${graphifyLine}\n\nYou are Hydrogen, reviewing ticket #386.`;

    expect(delegate(brief, "antigravity")).toEqual({
      code: 2,
      said: "Name AGENTS.md in the task (read it first): Antigravity doesn't load it ahead of the task.\n",
    });
    expect(delegate(`${brief} Read \`AGENTS.md\` first.`, "antigravity")).toEqual(passes);
    expect(delegate(brief, "codex")).toEqual(passes);
    // Both are asked of Antigravity: the graphify line first.
    expect(delegate("Read AGENTS.md first.", "antigravity").said).toMatch(/^Open the task with/);
  });

  it("reads a target aimed by driverKind as that provider", () => {
    const brief = `${graphifyLine}\n\nYou are Argon, a council seat.`;

    expect(delegate(brief, "antigravity", "driverKind").said).toMatch(/^Name AGENTS.md/);
    expect(delegate("You are Sol.", "codex", "driverKind").said).toMatch(/^Open the task with/);
    expect(delegate(`${brief} Read AGENTS.md first.`, "antigravity", "driverKind")).toEqual(passes);
    expect(delegate("You are a builder.", "claudeAgent", "driverKind")).toEqual(passes);
  });
});
