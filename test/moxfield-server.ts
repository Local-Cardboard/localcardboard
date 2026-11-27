import { once } from "node:events";
import { createServer as createHttpsServer } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createTcpServer, connect, type AddressInfo, type Socket } from "node:net";
import type { TLSSocket } from "node:tls";
import type { LoopbackEndpoint } from "@/lib/http-client/moxfield";
import { selfSigned } from "./self-signed";

interface Hello {
  ciphers: number;
  extensions: number[];
}

interface Arrival {
  at: number;
  method: string;
  path: string;
  rawHeaders: string[];
  servername: string | false | null;
}

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

export interface MoxfieldStandIn {
  endpoint: LoopbackEndpoint;
  hellos: Hello[];
  arrivals: Arrival[];
  answer(handler: Handler): void;
  close(): Promise<void>;
}

// The cipher count and extension types of a ClientHello record (RFC 8446, 4.1.2).
function helloOf(record: Buffer): Hello {
  let at = 5 + 4 + 2 + 32;
  at += 1 + record[at]!;
  const cipherBytes = record.readUInt16BE(at);
  at += 2 + cipherBytes;
  at += 1 + record[at]!;
  const end = at + 2 + record.readUInt16BE(at);
  at += 2;
  const extensions: number[] = [];
  while (at < end) {
    extensions.push(record.readUInt16BE(at));
    at += 4 + record.readUInt16BE(at + 2);
  }
  return { ciphers: cipherBytes / 2, extensions };
}

export async function refusedPort(): Promise<number> {
  const ipv4 = createTcpServer().listen(0, "127.0.0.1");
  await once(ipv4, "listening");
  const { port } = ipv4.address() as AddressInfo;
  const ipv6 = createTcpServer().listen(port, "::1");
  await once(ipv6, "listening");
  await Promise.all([ipv4, ipv6].map((server) => new Promise((resolve) => server.close(resolve))));
  return port;
}

export async function startMoxfieldStandIn(): Promise<MoxfieldStandIn> {
  const { key, cert } = selfSigned("moxfield stand-in", ["*.moxfield.com"]);
  const hellos: Hello[] = [];
  const arrivals: Arrival[] = [];
  const sockets = new Set<Socket>();
  let handler: Handler = (_request, response) => response.writeHead(500).end();

  const https = createHttpsServer({ key, cert }, (request, response) => {
    arrivals.push({
      at: Date.now(),
      method: request.method ?? "",
      path: request.url ?? "",
      rawHeaders: request.rawHeaders,
      servername: (request.socket as TLSSocket).servername,
    });
    handler(request, response);
  });
  https.on("connection", (socket: Socket) => sockets.add(socket));
  await new Promise<void>((resolve) => https.listen(0, "127.0.0.1", resolve));

  const proxy = createTcpServer((client) => {
    const upstream = connect((https.address() as AddressInfo).port, "127.0.0.1");
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => sockets.delete(socket));
    }
    client.once("data", (record: Buffer) => hellos.push(helloOf(record)));
    client.pipe(upstream);
    upstream.pipe(client);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));

  return {
    endpoint: {
      addresses: ["127.0.0.1"],
      port: (proxy.address() as AddressInfo).port,
      ca: cert,
    },
    hellos,
    arrivals,
    answer(next) {
      handler = next;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await Promise.all(
        [proxy, https].map(
          (server) => new Promise((resolve) => server.close(() => resolve(undefined))),
        ),
      );
    },
  };
}
