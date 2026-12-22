import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";

// Runs `work` while a server listens on a socket file, as the search daemon does. The folder
// is in /tmp because macOS allows 103 bytes for a socket's path, and its own temporary folder
// takes half of them.
export async function withSocketServer(
  onConnection: (connection: Socket) => void,
  work: (socket: string) => Promise<void>,
) {
  const folder = mkdtempSync("/tmp/lcb-socket-");
  const connections = new Set<Socket>();
  const server = createServer((connection) => {
    connections.add(connection);
    onConnection(connection);
  });
  try {
    const socket = join(folder, "search.sock");
    server.listen(socket);
    await once(server, "listening");
    await work(socket);
  } finally {
    for (const connection of connections) connection.destroy();
    await new Promise((resolve) => server.close(resolve));
    rmSync(folder, { recursive: true, force: true });
  }
}
