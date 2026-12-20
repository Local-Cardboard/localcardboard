import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { parseArgs } from "node:util";
import { closeDbs, getDb } from "@/db/client";
import { commandArgs } from "@/lib/command-args";
import { errorMessage } from "@/lib/error-message";
import { createHttpClient } from "@/lib/http-client";
import { isScryfall } from "@/lib/http-client/scryfall-pace";
import { createDevAssetsHandler, defaultImageCacheDir, defaultRulingsCacheDir } from "./dev-assets";

const HOST = "127.0.0.1";
const ORIGIN = `http://${HOST}`;
const DEFAULT_PORT = 3011;
const LOCAL_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/;

type Handle = (request: Request) => Promise<Response>;

function parsePort(raw: string): number {
  if (!/^\d+$/.test(raw))
    throw new RangeError(`--port takes a port number from 1 to 65535, not ${raw}`);
  const port = Number(raw);
  if (port < 1 || port > 65535) {
    throw new RangeError(`--port takes a port number from 1 to 65535, not ${raw}`);
  }
  return port;
}

function refusal(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

async function answer(req: IncomingMessage, handle: Handle): Promise<Response> {
  const method = req.method ?? "GET";
  const path = req.url ?? "/";
  // Request refuses TRACE and CONNECT itself, so the method is checked before one is made.
  if (method !== "GET" && method !== "HEAD") return refusal("only GET and HEAD are allowed", 405);
  if (!path.startsWith("/")) return refusal("not found", 404);
  const tag = req.headers["if-none-match"];
  const headers = tag ? { "If-None-Match": tag } : undefined;
  return handle(new Request(`${ORIGIN}${path}`, { method, headers }));
}

async function respond(req: IncomingMessage, res: ServerResponse, handle: Handle) {
  const { origin } = req.headers;
  res.setHeader("Vary", "Origin");
  if (origin && LOCAL_ORIGIN.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Expose-Headers", "ETag, X-Image-Cache, X-Rulings-Cache");
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Methods": "GET, HEAD",
        "Access-Control-Allow-Headers": "Content-Type, Cache-Control, If-None-Match",
      });
      res.end();
      return;
    }
  }
  const response = await answer(req, handle);
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  res.writeHead(response.status, headers);
  if (response.body) {
    const body = Buffer.from(await response.arrayBuffer());
    res.end(body);
  } else {
    res.end();
  }
}

export function createDevAssetsServer(handle: Handle): Server {
  return createServer((req, res) => {
    void respond(req, res, handle).catch((error: unknown) => {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      }
      res.end(JSON.stringify({ error: errorMessage(error) }));
    });
  });
}

function main() {
  const { values } = parseArgs({
    args: commandArgs(),
    options: {
      port: { type: "string", default: process.env.LCB_DEV_ASSETS_PORT ?? String(DEFAULT_PORT) },
      "cache-dir": {
        type: "string",
        default: process.env.LCB_IMAGE_CACHE_DIR ?? defaultImageCacheDir(),
      },
      "rulings-cache-dir": {
        type: "string",
        default: process.env.LCB_RULINGS_CACHE_DIR ?? defaultRulingsCacheDir(),
      },
    },
  });

  const port = parsePort(values.port);
  const cacheDir = values["cache-dir"];
  const rulingsCacheDir = values["rulings-cache-dir"];
  const server = createDevAssetsServer(
    createDevAssetsHandler({
      db: getDb(),
      searchDb: getDb("search"),
      nameDb: getDb("suggest"),
      createClient: (options) =>
        createHttpClient({
          ...options,
          allowUrl: isScryfall,
          scryfallTimeoutMs: 10_000,
          maxRetries: 1,
        }),
      cacheDir,
      rulingsCacheDir,
    }),
  );

  let shutdownAt = 0;
  const shutdown = () => {
    const now = Date.now();
    if (shutdownAt !== 0) {
      if (now - shutdownAt >= 500) server.closeAllConnections();
      return;
    }
    shutdownAt = now;
    server.close(() => {
      void closeDbs().finally(() => {
        process.exit(0);
      });
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  server.listen(port, HOST, () => {
    console.log(
      `dev-assets: listening on ${ORIGIN}:${port} (image cache: ${cacheDir}, rulings cache: ${rulingsCacheDir})`,
    );
  });
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(`dev-assets: ${errorMessage(error)}`);
    process.exit(1);
  }
}
