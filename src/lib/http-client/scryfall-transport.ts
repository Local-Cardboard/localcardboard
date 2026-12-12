import {
  Agent as HttpAgent,
  request as httpRequest,
  validateHeaderName,
  validateHeaderValue,
  type IncomingMessage,
} from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import type { LookupFunction, Socket } from "node:net";
import { Readable } from "node:stream";

// fetch sends a request again by itself: after a 421 it sends the same one on a new
// connection, and its caller sees one call. To Scryfall that is a second request in one
// turn. So createHttpClient sends to Scryfall's hosts through node:http and node:https,
// which send each request once and follow no redirect (decision 139).

const CONNECT_TIMEOUT_MS = 10_000;
const TIMEOUT_MS = 300_000;

const agents: Record<string, HttpAgent> = {
  "http:": new HttpAgent({ keepAlive: true }),
  "https:": new HttpsAgent({ keepAlive: true }),
};

// Statuses whose answer has no body, which a Response can't be made with.
const NO_BODY = [204, 205, 304];

export function validateRequestHeaders(headers: Record<string, string>): void {
  for (const [name, value] of Object.entries(headers)) {
    validateHeaderName(name);
    validateHeaderValue(name, value);
  }
}

export function scryfallRequestHeaders(headers: Record<string, string>): Record<string, string> {
  return { ...headers, "Accept-Encoding": "identity" };
}

export interface ScryfallStandIn {
  port: number;
  ca?: string | Buffer;
}

const toLoopback: LookupFunction = (_hostname, options, callback) => {
  if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
  else callback(null, "127.0.0.1", 4);
};

function unreadable(problem: string): ReadableStream<Uint8Array> {
  return new ReadableStream(
    { pull: (controller) => controller.error(new Error(problem)) },
    { highWaterMark: 0 },
  );
}

function answerOf(message: IncomingMessage): Response {
  const status = message.statusCode ?? 0;
  const headers = new Headers();
  for (let at = 0; at < message.rawHeaders.length; at += 2) {
    headers.append(message.rawHeaders[at]!, message.rawHeaders[at + 1]!);
  }
  if (NO_BODY.includes(status)) {
    message.resume();
    return new Response(null, { status, headers });
  }
  const encoding = message.headers["content-encoding"]?.trim().toLowerCase();
  if (encoding && encoding !== "identity") {
    message.destroy();
    return new Response(unreadable(`answered in ${encoding}, which was not asked for`), {
      status,
      headers,
    });
  }
  return new Response(Readable.toWeb(message) as ReadableStream<Uint8Array>, { status, headers });
}

export const scryfallTransport = {
  async open(
    url: string,
    headers: Record<string, string>,
    standIn?: ScryfallStandIn,
    unsent?: AbortSignal,
    timeoutMs = TIMEOUT_MS,
  ): Promise<() => Promise<Response>> {
    const target = new URL(url);
    const request = target.protocol === "http:" ? httpRequest : httpsRequest;
    const sent = request(target, {
      headers: scryfallRequestHeaders(headers),
      agent: agents[target.protocol],
      signal: unsent,
      ...(standIn && { port: standIn.port, ca: standIn.ca, lookup: toLoopback }),
    });
    let written = false;
    let answer: IncomingMessage | undefined;
    const answered = new Promise<Response>((resolve, reject) => {
      sent.on("response", (message) => {
        if (!written) {
          sent.destroy(new Error(`answered HTTP ${message.statusCode} before it was sent`));
          return;
        }
        answer = message;
        try {
          resolve(answerOf(message));
        } catch (error) {
          message.destroy();
          reject(error);
        }
      });
      // The body fails with the stall too: one its server ends by closing the connection
      // would otherwise end there, cut short, as if it were whole.
      sent.on("timeout", () => {
        const stalled = new Error(`no answer for ${timeoutMs / 1000} seconds`);
        answer?.destroy(stalled);
        sent.destroy(stalled);
      });
      sent.on("error", reject);
      // A request can close with neither an answer nor an error, as after a 101.
      sent.on("close", () => reject(new Error("closed with no answer")));
    });
    answered.catch(() => {});
    await new Promise<Socket>((opened, failed) => {
      answered.catch(failed);
      sent.on("socket", (socket) => {
        if (sent.reusedSocket) return opened(socket);
        const opening = setTimeout(
          () => sent.destroy(new Error(`no connection in ${CONNECT_TIMEOUT_MS / 1000} seconds`)),
          CONNECT_TIMEOUT_MS,
        );
        socket.once(target.protocol === "http:" ? "connect" : "secureConnect", () => {
          clearTimeout(opening);
          opened(socket);
        });
        socket.once("close", () => clearTimeout(opening));
      });
    });
    return () => {
      if (sent.destroyed) return answered;
      written = true;
      sent.setTimeout(timeoutMs);
      sent.end();
      return answered;
    };
  },
};
