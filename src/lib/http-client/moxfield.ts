import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { request } from "node:https";
import type { LookupFunction } from "node:net";
import { promisify } from "node:util";
import { brotliDecompress, gunzip } from "node:zlib";
import { z } from "zod";
import { errorMessage } from "@/lib/error-message";

// The one module that sends to Moxfield (decision 124). It holds the user-agent Moxfield
// issued us, sends with node:https so its TLS hello carries no ALPN, and opens a new
// connection for every call (agent: false) so every hello is the one Cloudflare let
// through. It sends one request a call: no retry, no redirect. Spacing calls is the
// gate's job (src/lib/moxfield/gate.ts, decision 125).

const MOXFIELD_HOST = "api2.moxfield.com";
const TIMEOUT_MS = 5_000;
const MAX_DECODED_BYTES = 10 * 1024 * 1024;
const MAX_COMPRESSED_BYTES = 4 * 1024 * 1024;

const brotli = promisify(brotliDecompress);
const unzip = promisify(gunzip);

// How each content-encoding Moxfield may answer with is read: deflate is asked for, as
// the tested request did, but never decoded, nor a list of encodings.
const ENCODINGS = {
  br: {
    rawLimit: MAX_COMPRESSED_BYTES,
    decode: (body: Buffer) => brotli(body, { maxOutputLength: MAX_DECODED_BYTES }),
  },
  gzip: {
    rawLimit: MAX_COMPRESSED_BYTES,
    decode: (body: Buffer) => unzip(body, { maxOutputLength: MAX_DECODED_BYTES }),
  },
  identity: { rawLimit: MAX_DECODED_BYTES, decode: async (body: Buffer) => body },
};
type Encoding = keyof typeof ENCODINGS;

// Printable ASCII, 1 to 256 characters, with no space at either end.
const USER_AGENT = /^(?! )[\x20-\x7E]{1,256}(?<! )$/;

// What a deck page's address ends in: 22 characters in every id seen, wider here.
const DECK_ID = /^[A-Za-z0-9_-]{10,40}$/;

export type MoxfieldDeckId = string & { readonly brand: "MoxfieldDeckId" };

export function moxfieldDeckId(text: string): MoxfieldDeckId | undefined {
  return DECK_ID.test(text) ? (text as MoxfieldDeckId) : undefined;
}

export type MoxfieldAnswer =
  | { kind: "deck"; body: unknown }
  | { kind: "not-found" }
  | { kind: "too-large" }
  | { kind: "limited"; retryAfterMs: number | undefined }
  | { kind: "refused" }
  | { kind: "trouble"; problem: string };

// A test's own HTTPS server. The request is the one sent to Moxfield, its host name,
// TLS hello and headers included; only the address it connects to and the certificate
// it trusts change.
export interface LoopbackEndpoint {
  host: "127.0.0.1" | "::1";
  port: number;
  ca: string | Buffer;
}

// Why no request can be sent, without the value itself, or undefined when one can.
export function moxfieldUserAgentProblem(): string | undefined {
  const read = readUserAgent();
  return read.ok ? undefined : read.problem;
}

function readUserAgent(): { ok: true; value: string } | { ok: false; problem: string } {
  const value = process.env.MOXFIELD_USER_AGENT;
  if (!value) {
    return {
      ok: false,
      problem: "MOXFIELD_USER_AGENT is not set, so nothing was sent to Moxfield",
    };
  }
  if (!USER_AGENT.test(value)) {
    return {
      ok: false,
      problem:
        "MOXFIELD_USER_AGENT must be 1 to 256 printable ASCII characters with no space at either end, so nothing was sent to Moxfield",
    };
  }
  return { ok: true, value };
}

// What arrived before the connection closed.
interface Received {
  response?: IncomingMessage;
  head?: Head;
  chunks: Buffer[];
  bytes: number;
  tooLarge: boolean;
  timedOut: boolean;
  error?: string;
}

// The answer the status line and headers already give, or the body still to read.
type Head = { answer: MoxfieldAnswer } | { status: 200 | 404; encoding: Encoding };

export function sendDeckRequest(
  publicId: MoxfieldDeckId,
  options: { endpoint?: LoopbackEndpoint } = {},
): Promise<MoxfieldAnswer> {
  const userAgent = readUserAgent();
  if (!userAgent.ok) throw new Error(userAgent.problem);
  const { endpoint } = options;
  if (endpoint && endpoint.host !== "127.0.0.1" && endpoint.host !== "::1") {
    throw new Error("A test endpoint is 127.0.0.1 or ::1 only");
  }

  return new Promise((resolve) => {
    const received: Received = { chunks: [], bytes: 0, tooLarge: false, timedOut: false };
    const req = request(
      {
        host: MOXFIELD_HOST,
        path: `/v3/decks/all/${publicId}`,
        agent: false,
        headers: {
          "User-Agent": userAgent.value,
          Accept: "application/json",
          "Accept-Encoding": "gzip, deflate, br",
        },
        ...(endpoint && { port: endpoint.port, ca: endpoint.ca, lookup: lookupAt(endpoint.host) }),
      },
      (response) => {
        received.response = response;
        response.on("error", () => {});
        const head = readHead(response.statusCode, response.headers);
        received.head = head;
        if ("answer" in head) {
          req.destroy();
          return;
        }
        const { rawLimit } = ENCODINGS[head.encoding];
        response.on("data", (chunk: Buffer) => {
          received.bytes += chunk.length;
          if (received.bytes > rawLimit) {
            received.tooLarge = true;
            req.destroy();
          } else {
            received.chunks.push(chunk);
          }
        });
      },
    );
    const timer = setTimeout(() => {
      received.timedOut = true;
      req.destroy();
    }, TIMEOUT_MS);
    req.on("error", (error) => {
      received.error ??= errorMessage(error);
    });
    req.on("close", () => {
      clearTimeout(timer);
      resolve(answerOf(received));
    });
    req.end();
  });
}

function lookupAt(address: LoopbackEndpoint["host"]): LookupFunction {
  const family = address === "::1" ? 6 : 4;
  return (_hostname, options, callback) => {
    if (options.all) callback(null, [{ address, family }]);
    else callback(null, address, family);
  };
}

// The status comes first: a 429 or a 403 counts whatever its body is.
function readHead(status: number | undefined, headers: IncomingHttpHeaders): Head {
  if (status === 429) {
    return { answer: { kind: "limited", retryAfterMs: retryAfterMs(headers["retry-after"]) } };
  }
  if (status === 403) return { answer: { kind: "refused" } };
  if (status !== 200 && status !== 404) return { answer: trouble(`HTTP ${status}`) };
  const mediaType = (headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (mediaType !== "application/json")
    return { answer: trouble(`HTTP ${status} that is not JSON`) };
  const encoding = (headers["content-encoding"] ?? "identity").trim().toLowerCase();
  if (!Object.hasOwn(ENCODINGS, encoding)) {
    return { answer: trouble(`HTTP ${status} in an encoding other than br, gzip or none`) };
  }
  return { status, encoding: encoding as Encoding };
}

const utf8 = new TextDecoder("utf-8", { fatal: true });
const notFoundShape = z.object({ status: z.literal(404), title: z.string() });

async function answerOf(received: Received): Promise<MoxfieldAnswer> {
  const { head, response } = received;
  if (head && "answer" in head) return head.answer;
  if (received.tooLarge) return { kind: "too-large" };
  if (received.timedOut) return trouble(`no answer within ${TIMEOUT_MS / 1000} seconds`);
  if (!head || !response) {
    return trouble(received.error ?? "the connection closed before an answer");
  }
  if (!response.complete) return trouble("the answer was cut short");

  let body: unknown;
  try {
    const decoded = await ENCODINGS[head.encoding].decode(Buffer.concat(received.chunks));
    body = JSON.parse(utf8.decode(decoded));
  } catch (error) {
    if (error instanceof RangeError && "code" in error && error.code === "ERR_BUFFER_TOO_LARGE") {
      return { kind: "too-large" };
    }
    return trouble(`the answer would not read: ${errorMessage(error)}`);
  }
  if (head.status === 200) return { kind: "deck", body };
  return notFoundShape.safeParse(body).success
    ? { kind: "not-found" }
    : trouble("HTTP 404 that is not Moxfield's not-found answer");
}

function trouble(problem: string): MoxfieldAnswer {
  return { kind: "trouble", problem };
}

// Whole seconds or an HTTP date; undefined when it says neither.
function retryAfterMs(header: string | undefined): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}
