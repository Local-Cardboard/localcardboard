import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { request } from "node:https";
import type { LookupFunction } from "node:net";
import { promisify } from "node:util";
import { brotliDecompress, gunzip } from "node:zlib";
import { z } from "zod";
import { errorMessage } from "@/lib/error-message";

// Sends with node:https so its TLS hello carries no ALPN, and opens a new connection for
// every call (agent: false) so every hello is the one Cloudflare let through (decision
// 124).

const MOXFIELD_HOST = "api2.moxfield.com";
export const TIMEOUT_MS = 5_000;
const MAX_DECODED_BYTES = 10 * 1024 * 1024;
const MAX_COMPRESSED_BYTES = 4 * 1024 * 1024;

const brotli = promisify(brotliDecompress);
const unzip = promisify(gunzip);

// Deflate is asked for, as the tested request did, but never decoded, nor a list of
// encodings.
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

const USER_AGENT = /^(?! )[\x20-\x7E]{1,256}(?<! )$/;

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

type LoopbackAddress = "127.0.0.1" | "::1";

// A test's own HTTPS server. The request is the one sent to Moxfield, its host name,
// TLS hello and headers included; only the addresses it connects to and the certificate
// it trusts change. Moxfield's host has several addresses, and so can a test's.
export interface LoopbackEndpoint {
  addresses: readonly [LoopbackAddress, ...LoopbackAddress[]];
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

interface Received {
  response?: IncomingMessage;
  head?: Head;
  chunks: Buffer[];
  bytes: number;
  tooLarge: boolean;
  timedOut: boolean;
  error?: string;
}

type Head = { answer: MoxfieldAnswer } | { status: 200 | 404; encoding: Encoding };

export function sendDeckRequest(
  publicId: MoxfieldDeckId,
  options: { endpoint?: LoopbackEndpoint } = {},
): Promise<MoxfieldAnswer> {
  const userAgent = readUserAgent();
  if (!userAgent.ok) throw new Error(userAgent.problem);
  const { endpoint } = options;
  if (endpoint?.addresses.some((address) => address !== "127.0.0.1" && address !== "::1")) {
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
        ...(endpoint && {
          port: endpoint.port,
          ca: endpoint.ca,
          lookup: lookupAt(endpoint.addresses),
        }),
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

function lookupAt(addresses: LoopbackEndpoint["addresses"]): LookupFunction {
  const found = addresses.map((address) => ({ address, family: address === "::1" ? 6 : 4 }));
  return (_hostname, options, callback) => {
    if (options.all) callback(null, found);
    else callback(null, found[0]!.address, found[0]!.family);
  };
}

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

  let text: string;
  try {
    text = utf8.decode(await ENCODINGS[head.encoding].decode(Buffer.concat(received.chunks)));
  } catch (error) {
    if (error instanceof RangeError && "code" in error && error.code === "ERR_BUFFER_TOO_LARGE") {
      return { kind: "too-large" };
    }
    return trouble(`the answer would not decode: ${errorMessage(error)}`);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    // JSON.parse quotes the text it stopped at, which can be an unlisted deck's.
    return trouble("the answer is not JSON");
  }
  if (head.status === 200) return { kind: "deck", body };
  return notFoundShape.safeParse(body).success
    ? { kind: "not-found" }
    : trouble("HTTP 404 that is not Moxfield's not-found answer");
}

function trouble(problem: string): MoxfieldAnswer {
  return { kind: "trouble", problem };
}

function retryAfterMs(header: string | undefined): number | undefined {
  if (!header) return undefined;
  const ms = /^\d{1,9}$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}
