#!/usr/bin/env node
// Paper lock guard: a Claude Code PreToolUse hook (registered in .claude/settings.json).
//
// A lock in Paper doesn't stop Paper's MCP tools, so this hook does. Before a Paper tool
// changes a layer, it asks Paper (the same HTTP address the `paper` MCP uses, through
// Ronny's SSH tunnel) whether that layer or any layer above it is locked, and refuses
// the call if so. Deleting, moving or replacing a layer also checks every layer inside it.
// Work on a copy instead: duplicating a locked layer to an unlocked place is allowed.
//
// It fails closed: if Paper can't be asked, the change is refused with the reason
// (the call would have failed anyway with the tunnel down).
//
// Not covered: driving Paper by curl JSON-RPC (the fallback when the MCP failed at
// session start). Use that route for reads only.
//
// Try it by hand:
//   echo '{"tool_name":"mcp__paper__rename_nodes","tool_input":{"fileId":"<file>",
//     "updates":[{"nodeId":"<node>","name":"x"}]}}' | node .claude/hooks/paper-lock-guard.mjs
// Prints a deny decision, or nothing (allowed).

const PAPER_URL = process.env.PAPER_MCP_URL ?? "http://127.0.0.1:29979/mcp";

/** What each Paper tool changes: layers checked upward (`self`), layers checked
 * upward and downward (`subtree`), and parents that receive new children (`into`). */
export function targetsOf(toolName, input) {
  const tool = toolName.replace(/^mcp__paper__/, "");
  const self = [];
  const subtree = [];
  const into = [];
  const intoParentOf = [];
  switch (tool) {
    case "update_styles":
      for (const u of input.updates ?? []) self.push(...(u.nodeIds ?? []));
      break;
    case "rename_nodes":
    case "set_text_content":
      for (const u of input.updates ?? []) self.push(u.nodeId);
      break;
    case "write_html":
      if (input.mode === "replace") subtree.push(input.targetNodeId);
      else into.push(input.targetNodeId);
      break;
    case "delete_nodes":
      subtree.push(...(input.nodeIds ?? []));
      break;
    case "move_nodes":
      for (const m of input.moves ?? []) {
        subtree.push(m.nodeId);
        if (m.parentId) into.push(m.parentId);
        if (m.before) intoParentOf.push(m.before);
        if (m.after) intoParentOf.push(m.after);
      }
      break;
    case "duplicate_nodes":
      for (const n of input.nodes ?? []) {
        if (n.parentId) into.push(n.parentId);
        else intoParentOf.push(n.id);
      }
      break;
    default:
      break;
  }
  const clean = (ids) => [...new Set(ids.filter((id) => id && id !== "root"))];
  return {
    self: clean(self),
    subtree: clean(subtree),
    into: clean(into),
    intoParentOf: clean(intoParentOf),
  };
}

const isPageRoot = (id) => !id || id === "root" || id.startsWith("root_node_");

/** A minimal MCP client over Streamable HTTP: just enough to call get_node_info. */
export async function paperClient() {
  let sessionId;
  let nextId = 1;
  async function post(message) {
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (sessionId) headers["mcp-session-id"] = sessionId;
    const res = await fetch(PAPER_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(10_000),
    });
    sessionId = res.headers.get("mcp-session-id") ?? sessionId;
    if (!("id" in message)) return undefined;
    if (!res.ok) throw new Error(`Paper answered HTTP ${res.status}`);
    const text = await res.text();
    const payloads = (res.headers.get("content-type") ?? "").includes("text/event-stream")
      ? text
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim())
      : [text];
    for (const p of payloads) {
      if (!p) continue;
      const msg = JSON.parse(p);
      if (msg.id === message.id) {
        if (msg.error) throw new Error(msg.error.message ?? JSON.stringify(msg.error));
        return msg.result;
      }
    }
    throw new Error("Paper sent no answer");
  }
  await post({
    jsonrpc: "2.0",
    id: nextId++,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "paper-lock-guard", version: "1" },
    },
  });
  await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  return {
    async nodeInfo(fileId, nodeId) {
      const result = await post({
        jsonrpc: "2.0",
        id: nextId++,
        method: "tools/call",
        params: { name: "get_node_info", arguments: { fileId, nodeId } },
      });
      const texts = (result?.content ?? []).filter((c) => c.type === "text").map((c) => c.text);
      // The first text part is a file header; the error, if any, is the last.
      if (result?.isError) throw new Error(texts.at(-1) ?? `can't read layer ${nodeId}`);
      for (const t of texts) {
        try {
          const json = JSON.parse(t);
          if (json.id === nodeId) return json;
        } catch {
          // a non-JSON text part; keep looking
        }
      }
      throw new Error(`Paper's answer for layer ${nodeId} has no lock state`);
    },
  };
}

/** Returns a reason string if the change must be refused, else null. */
export async function check(toolName, input, client) {
  const t = targetsOf(toolName, input);
  if (!t.self.length && !t.subtree.length && !t.into.length && !t.intoParentOf.length) return null;
  if (!input.fileId) return "the Paper call names no fileId, so its locks can't be checked";
  const fileId = input.fileId;
  const cache = new Map();
  const info = async (id) => {
    if (!cache.has(id)) cache.set(id, await client.nodeInfo(fileId, id));
    return cache.get(id);
  };
  const label = (n) => `"${n.name}"`;

  // The layer itself or any layer above it is locked.
  async function lockedFromAbove(id) {
    const chain = [];
    for (let cur = id; !isPageRoot(cur);) {
      const n = await info(cur);
      chain.push(n);
      if (n.isLocked) {
        const target = chain[0];
        return n.id === target.id
          ? `${label(n)} is locked`
          : `${label(target)} is inside ${label(n)}, which is locked`;
      }
      cur = n.parentId;
    }
    return null;
  }
  // Any layer inside it is locked. Asked a level at a time, several layers at once:
  // each question takes ~60ms through the tunnel, and an artboard holds hundreds.
  async function lockedBelow(id) {
    let level = [...((await info(id)).childIds ?? [])];
    while (level.length) {
      const next = [];
      for (let i = 0; i < level.length; i += 16) {
        const nodes = await Promise.all(level.slice(i, i + 16).map(info));
        const locked = nodes.find((n) => n.isLocked);
        if (locked) return `${label(await info(id))} holds ${label(locked)}, which is locked`;
        for (const n of nodes) next.push(...(n.childIds ?? []));
      }
      level = next;
    }
    return null;
  }

  for (const id of [...t.self, ...t.subtree, ...t.into]) {
    const r = await lockedFromAbove(id);
    if (r) return r;
  }
  for (const id of t.subtree) {
    const r = await lockedBelow(id);
    if (r) return r;
  }
  for (const id of t.intoParentOf) {
    const parent = (await info(id)).parentId;
    if (isPageRoot(parent)) continue;
    const r = await lockedFromAbove(parent);
    if (r) return r;
  }
  return null;
}

function deny(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `Paper lock guard: ${reason}`,
      },
    }),
  );
}

async function main() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  const { tool_name: toolName, tool_input: input } = JSON.parse(raw);
  try {
    const locked = await check(toolName, input ?? {}, await paperClient());
    if (locked) {
      deny(
        `${locked}. Leave it alone, or ask Ronny to unlock it; to build on it, duplicate it to an unlocked place and work on the copy.`,
      );
    }
  } catch (err) {
    deny(`couldn't check locks, so the change is refused. ${err.message}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
