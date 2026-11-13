import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The guard run as Claude Code runs a PreToolUse hook on Paper's delete_nodes and
// write_html: the tool call as JSON on stdin, with the session's transcript_path,
// exit 2 and one line on stderr to stop it.
const hook = resolve(".claude/hooks/paper-guard.mjs");
const fileId = "01M6VPH36M9F8SEHQ51QRNJCJG";
const passes = { code: 0, said: "" };

// Records shaped as a real transcript holds them (checked against one under
// ~/.claude/projects/ on Nov 12, 2026): the call in an assistant record, its
// result in a later user record, `is_error: true` when it failed.
const call = (id: string, name: string, input: object) => ({
  type: "assistant",
  message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
});
const result = (id: string, failed = false) => ({
  type: "user",
  message: {
    role: "user",
    content: [
      {
        tool_use_id: id,
        type: "tool_result",
        content: [{ type: "text", text: failed ? "No node with that id" : "{}" }],
        ...(failed ? { is_error: true } : {}),
      },
    ],
  },
});

/** Writes these records as a transcript, one JSON record a line; returns its path. */
function transcript(...records: object[]) {
  const path = join(mkdtempSync(join(tmpdir(), "paper-guard-")), "session.jsonl");
  writeFileSync(path, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return path;
}

/** Runs the hook on this Paper tool call with this transcript. */
function paper(tool: string, input: object, transcriptPath?: string) {
  const stdin = JSON.stringify({
    hook_event_name: "PreToolUse",
    transcript_path: transcriptPath,
    tool_name: `mcp__paper__${tool}`,
    tool_input: { fileId, ...input },
  });
  const ran = spawnSync("node", [hook], { input: stdin, encoding: "utf8" });
  return { code: ran.status, said: ran.stdout + ran.stderr };
}

const stopped = (layers: string) => ({
  code: 2,
  said:
    `Read ${layers} first (get_node_info, get_children or get_tree_summary) and compare it ` +
    "with what this session made: a layer replaced or deleted unread can be Ronny's.\n",
});

describe("the paper-guard hook", () => {
  it("stops replacing or deleting a layer the transcript holds no read of", () => {
    const unread = transcript(
      call("toolu_1", "mcp__paper__get_basic_info", { fileId }),
      result("toolu_1"),
      call("toolu_2", "mcp__paper__write_html", {
        fileId,
        targetNodeId: "1-0",
        mode: "insert-children",
        html: "<div>A-0</div>",
      }),
      result("toolu_2"),
    );

    expect(paper("delete_nodes", { nodeIds: ["A-0"] }, unread)).toEqual(stopped("A-0"));
    expect(
      paper("write_html", { targetNodeId: "A-0", mode: "replace", html: "<div/>" }, unread),
    ).toEqual(stopped("A-0"));
    expect(
      paper("write_html", { targetNodeId: "A-0", mode: "insert-children", html: "<div/>" }, unread),
    ).toEqual(passes);
  });

  it("lets through a layer Paper answered a read of, not one whose read failed", () => {
    const read = transcript(
      call("toolu_1", "mcp__paper__get_children", { fileId, nodeId: "A-0" }),
      result("toolu_1"),
      call("toolu_2", "mcp__paper__get_children", { fileId, nodeId: "B-0" }),
      result("toolu_2", true),
      // A read of the same id in another file doesn't count.
      call("toolu_3", "mcp__paper__get_node_info", { fileId: "01OTHERFILE", nodeId: "B-0" }),
      result("toolu_3"),
    );

    expect(paper("delete_nodes", { nodeIds: ["A-0"] }, read)).toEqual(passes);
    expect(paper("delete_nodes", { nodeIds: ["A-0", "B-0"] }, read)).toEqual(stopped("B-0"));
  });

  it("lets the call through, silently, when the transcript is missing", () => {
    const gone = join(mkdtempSync(join(tmpdir(), "paper-guard-")), "gone.jsonl");

    expect(paper("delete_nodes", { nodeIds: ["A-0"] }, gone)).toEqual(passes);
    expect(paper("delete_nodes", { nodeIds: ["A-0"] })).toEqual(passes);
  });
});
