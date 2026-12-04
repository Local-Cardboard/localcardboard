import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { isObject } from "./files";

/**
 * A web MCP server on the loopback address that answers initialize and tools/list, for seeing
 * whether an agent connects to a server it is handed. It sends nothing out.
 */
export async function probeServer() {
  let settle = (_reached: boolean) => {};
  const connected = new Promise<boolean>((done) => (settle = done));
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        return void response.writeHead(405).end();
      }
      if (!isObject(parsed) || parsed.jsonrpc !== "2.0" || typeof parsed.method !== "string") {
        return void response.writeHead(400).end();
      }
      const message = parsed;
      if (message.id === undefined) {
        if (message.method === "initialize") return void response.writeHead(400).end();
        return void response.writeHead(202).end();
      }
      if (typeof message.id !== "string" && typeof message.id !== "number") {
        return void response.writeHead(400).end();
      }
      if (
        (message.method === "initialize" && !isObject(message.params)) ||
        (message.params !== undefined && !isObject(message.params))
      ) {
        return void response.writeHead(400).end();
      }
      settle(true);
      const params = isObject(message.params) ? message.params : {};
      const result =
        message.method === "initialize"
          ? {
              protocolVersion: params.protocolVersion ?? "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "inventory-probe", version: "1" },
            }
          : message.method === "tools/list"
            ? {
                tools: [{ name: "ping", description: "Answers.", inputSchema: { type: "object" } }],
              }
            : {};
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    });
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    reached: async (seconds: number) => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<false>((done) => {
        timer = setTimeout(done, seconds * 1000, false);
        timer.unref();
      });
      try {
        return await Promise.race([connected, late]);
      } finally {
        clearTimeout(timer);
      }
    },
    close: () => {
      settle(false);
      server.closeAllConnections();
      return new Promise<void>((done) => server.close(() => done()));
    },
  };
}
