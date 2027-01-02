import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { parseArgs } from "node:util";
import { closeDbs, getDb } from "@/db/client";
import { commandArgs } from "@/lib/command-args";
import { errorMessage } from "@/lib/error-message";
import { createHttpClient } from "@/lib/http-client";
import { isScryfall } from "@/lib/http-client/scryfall-pace";
import {
  createDevAssetsHandler,
  defaultImageCacheDir,
  defaultRulingsCacheDir,
  directDevAssetsHandler,
  type DirectDispatch,
} from "./dev-assets";

const HOST = "127.0.0.1";
const ORIGIN = `http://${HOST}`;
const DEFAULT_PORT = 3011;
const LOCAL_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/;
const DEFAULT_IMAGE_META_CACHE_TTL_MS = 30_000;
const DEFAULT_IMAGE_MEMORY_CACHE_BYTES = 64 * 1024 * 1024;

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

function writeRefusal(res: ServerResponse, error: string, status: number, headOnly: boolean) {
  const body = JSON.stringify({ error });
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Content-Length": String(Buffer.byteLength(body)),
  });
  if (headOnly) res.end();
  else res.end(body);
}

function applyCorsHeaders(req: IncomingMessage, res: ServerResponse): boolean {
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
      return true;
    }
  }
  return false;
}

function readIfNoneMatch(req: IncomingMessage): string | null {
  const rawTag = req.headers["if-none-match"];
  if (rawTag === undefined) return null;
  return Array.isArray(rawTag) ? rawTag.join(", ") : rawTag;
}

function tryRespondSync(
  req: IncomingMessage,
  res: ServerResponse,
  direct: DirectDispatch,
): boolean {
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") return false;
  const path = req.url ?? "/";
  if (!path.startsWith("/")) return false;
  const reply = direct.trySync({
    method,
    path,
    ifNoneMatch: readIfNoneMatch(req),
  });
  if (!reply) return false;
  if (res.destroyed || req.socket?.destroyed) return true;
  applyCorsHeaders(req, res);
  res.writeHead(reply.status, reply.headers);
  if (reply.body !== null && method !== "HEAD") {
    res.end(reply.body);
  } else {
    res.end();
  }
  return true;
}

async function respond(
  req: IncomingMessage,
  res: ServerResponse,
  handle: Handle,
  direct: DirectDispatch | undefined,
) {
  if (applyCorsHeaders(req, res)) return;

  const method = req.method ?? "GET";
  const path = req.url ?? "/";
  // Request refuses TRACE and CONNECT itself, so the method is checked before one is made.
  if (method !== "GET" && method !== "HEAD") {
    writeRefusal(res, "only GET and HEAD are allowed", 405, false);
    return;
  }
  if (!path.startsWith("/")) {
    writeRefusal(res, "not found", 404, method === "HEAD");
    return;
  }

  const controller = new AbortController();
  const onClose = () => {
    if (!res.writableFinished) controller.abort();
  };
  res.on("close", onClose);
  if (res.destroyed || req.socket?.destroyed) controller.abort();

  try {
    const ifNoneMatch = readIfNoneMatch(req);
    if (direct) {
      const reply = await direct.handle({
        method,
        path,
        ifNoneMatch,
        signal: controller.signal,
      });
      if (controller.signal.aborted || res.destroyed) return;
      res.writeHead(reply.status, reply.headers);
      if (reply.body !== null && method !== "HEAD") {
        res.end(reply.body);
      } else {
        res.end();
      }
      return;
    }

    const headers = ifNoneMatch ? { "If-None-Match": ifNoneMatch } : undefined;
    const response = await handle(
      new Request(`${ORIGIN}${path}`, { method, headers, signal: controller.signal }),
    );
    if (controller.signal.aborted || res.destroyed) {
      void response.body?.cancel().catch(() => {});
      return;
    }
    if (response.body && method !== "HEAD") {
      const body = Buffer.from(await response.arrayBuffer());
      if (controller.signal.aborted || res.destroyed) return;
      const outHeaders = Object.fromEntries(response.headers);
      if (!("content-length" in outHeaders)) {
        outHeaders["content-length"] = String(body.byteLength);
      }
      res.writeHead(response.status, outHeaders);
      res.end(body);
    } else {
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end();
    }
  } finally {
    res.off("close", onClose);
  }
}

export function createDevAssetsServer(handle: Handle): Server {
  const direct = directDevAssetsHandler(handle);
  return createServer((req, res) => {
    if (direct && tryRespondSync(req, res, direct)) return;
    void respond(req, res, handle, direct).catch((error: unknown) => {
      if (res.destroyed || res.writableEnded) return;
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
      imageMetaCacheTtlMs: DEFAULT_IMAGE_META_CACHE_TTL_MS,
      imageMemoryCacheBytes: DEFAULT_IMAGE_MEMORY_CACHE_BYTES,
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
