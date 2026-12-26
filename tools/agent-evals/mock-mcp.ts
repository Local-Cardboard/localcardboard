// An MCP server over stdio that lists a real server's tools and gives canned replies.
// Usage: node mock-mcp.ts <server> <captured catalog.json> <replies.json>
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import type { Reply } from "./types.ts";

const [server = "", catalogFile = "", repliesFile = ""] = process.argv.slice(2);
type Catalog = { instructions?: string; tools: { name: string }[] };
const catalog = JSON.parse(readFileSync(catalogFile, "utf8")) as Catalog;
const replies = (
  existsSync(repliesFile) ? JSON.parse(readFileSync(repliesFile, "utf8")) : {}
) as Record<string, Reply[]>;

function answer(tool: string, input: unknown) {
  const asked = JSON.stringify(input ?? {});
  const found = replies[tool]?.find((reply) => !reply.when || asked.includes(reply.when));
  const reply = found?.reply ?? { ok: true };
  const text = typeof reply === "string" ? reply : JSON.stringify(reply);
  return { content: [{ type: "text", text }], isError: found?.error ?? false };
}

type Request = { id?: number | string; method: string; params?: Record<string, unknown> };
function result({ method, params = {} }: Request) {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: server, version: "0.0.0" },
        instructions: catalog.instructions,
      };
    case "tools/list":
      return { tools: catalog.tools };
    case "tools/call":
      return answer(String(params.name), params.arguments);
    case "ping":
      return {};
    default:
      return undefined;
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const request = JSON.parse(line) as Request;
  if (request.id === undefined) continue;
  const found = result(request);
  const body = found ? { result: found } : { error: { code: -32601, message: "Method not found" } };
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: request.id, ...body })}\n`);
}
