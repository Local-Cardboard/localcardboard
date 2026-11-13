#!/usr/bin/env node
// PreToolUse hook for Paper's delete_nodes and write_html (.claude/settings.json):
// stops a delete, or a write_html in `replace` mode, of a layer this session
// hasn't read, and says in one line on stderr what to read (exit 2). A read is a
// get_node_info, get_children or get_tree_summary of that layer, in the same
// file, that Paper answered without an error. Whether the layer is locked or
// Ronny's stays the rule in docs/agents/design.md ("Locks"): this reads only the
// transcript, never Paper. A missing or unreadable transcript lets the call through.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { readCall } from "./call.mjs";

const reads = new Set([
  "mcp__paper__get_node_info",
  "mcp__paper__get_children",
  "mcp__paper__get_tree_summary",
]);

const call = await readCall();
const input = call.tool_input ?? {};
const layers =
  call.tool_name === "mcp__paper__delete_nodes"
    ? Array.isArray(input.nodeIds)
      ? input.nodeIds
      : []
    : input.mode === "replace" && input.targetNodeId
      ? [input.targetNodeId]
      : [];
if (layers.length === 0 || typeof call.transcript_path !== "string") process.exit(0);

const answered = await layersRead(call.transcript_path, input.fileId).catch(() => null);
if (answered === null) process.exit(0);
const unread = layers.filter((layer) => !answered.has(layer));
if (unread.length > 0) {
  process.stderr.write(
    `Read ${unread.join(", ")} first (get_node_info, get_children or get_tree_summary) and ` +
      "compare it with what this session made: a layer replaced or deleted unread can be Ronny's.\n",
  );
  process.exit(2);
}

/**
 * The layers of this file the transcript holds an answered read of. Streams the
 * file a line at a time and parses only lines that can hold a Paper read or its
 * result: a transcript runs to tens of MB.
 */
async function layersRead(path, file) {
  const pending = new Map(); // tool_use id → layer
  const answered = new Set();
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  for await (const line of lines) {
    const isCall = line.includes('"mcp__paper__get_');
    if (!isCall && !(pending.size > 0 && line.includes('"tool_result"'))) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const parts = Array.isArray(record?.message?.content) ? record.message.content : [];
    for (const part of parts) {
      if (record.type === "assistant" && part?.type === "tool_use" && reads.has(part.name)) {
        const { nodeId, fileId } = part.input ?? {};
        if (nodeId && (!file || !fileId || fileId === file)) pending.set(part.id, nodeId);
      } else if (record.type === "user" && part?.type === "tool_result") {
        const layer = pending.get(part.tool_use_id);
        if (layer === undefined) continue;
        pending.delete(part.tool_use_id);
        if (part.is_error !== true) answered.add(layer);
      }
    }
  }
  return answered;
}
