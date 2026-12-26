import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { setTimeout as delay } from "node:timers/promises";
import { errorMessage } from "@/lib/error-message";
import { appVersion } from "@/lib/version";
import { httpDateMs } from "./http-date";
import { isScryfall, scryfallPace, type ScryfallPace } from "./scryfall-pace";
import { refusesScryfall } from "./scryfall-refusal";
import {
  scryfallTransport,
  validateRequestHeaders,
  type ScryfallStandIn,
} from "./scryfall-transport";

export const userAgent = `LocalCardboard/${appVersion} (+https://localcardboard.com; contact@localcardboard.com)`;

const MAX_RETRY_AFTER_MS = 60_000;

// After a 429, Scryfall locks a client out for 30 seconds and says retrying through
// that isn't acceptable, so a 429 is never retried sooner.
const RATE_LIMIT_LOCKOUT_MS = 30_000;

// fetch would follow a redirect itself: a second request to Scryfall in the same turn, or
// one with no turn at all when another host sends it there. So the client follows each
// hop, and a hop to Scryfall takes a turn of its own.
const REDIRECTS = [301, 302, 303, 307, 308];
const MAX_REDIRECTS = 5;

const MOXFIELD_REFUSAL =
  "Not sent: Moxfield calls go through apps/api/src/lib/http-client/moxfield.ts, not createHttpClient";

function isMoxfield(url: string): boolean {
  const host = new URL(url).hostname.replace(/\.+$/, "");
  return host === "moxfield.com" || host.endsWith(".moxfield.com");
}

const TEST_REFUSAL =
  "Not sent: a test reaches Scryfall only through a fake network or a stand-in server (REFUSE_SCRYFALL)";

type Network =
  | { fetch?: undefined; scryfallStandIn?: undefined; scryfallPace?: undefined }
  | { fetch: typeof fetch; scryfallStandIn?: undefined; scryfallPace?: ScryfallPace }
  | { fetch?: undefined; scryfallStandIn: ScryfallStandIn; scryfallPace?: ScryfallPace };

export type HttpClientOptions = Network & {
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  allowUrl?: (url: string) => boolean;
  beforeScryfallConnect?: () => Promise<() => void>;
  scryfallTimeoutMs?: number;
};

type Sent = { response: Response } | { error: unknown };

// A download gives the file's size, or its SHA-256 and the most bytes it may hold.
type ExpectedFile = { bytes: number } | { sha256: string; maxBytes: number };

export interface HttpClient {
  getJson(url: string): Promise<unknown>;
  getText(url: string, accept?: string): Promise<string>;
  // A status in `answers` is read as the answer rather than a failure, as Scryfall's
  // search answers a search that finds nothing with 404 and one it refuses with 400.
  getResponse(url: string, accept: string, answers?: readonly number[]): Promise<Response>;
  getBytes(url: string, accept: string): Promise<Buffer>;
  download(url: string, path: string, expected: ExpectedFile): Promise<void>;
}

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const { fetch: fake, scryfallStandIn, allowUrl } = options;
  const real = !fake && !scryfallStandIn;
  const pace = real ? scryfallPace : options.scryfallPace;
  const sleep = options.sleep ?? ((ms: number) => delay(ms));
  const maxRetries = options.maxRetries ?? 3;
  let previousScryfallRequest: Promise<unknown> = Promise.resolve();
  let limitedEarlier = false;
  let stoppedBy429: string | undefined;

  const backoff = (attempt: number) => 1000 * 2 ** attempt;

  async function request(url: string, accept: string, answers: readonly number[] = []) {
    const headers = { "User-Agent": userAgent, Accept: accept };
    if (!isScryfall(url)) return send(url, headers, answers);
    validateRequestHeaders(headers);
    const turn = previousScryfallRequest.then(() => send(url, headers, answers));
    previousScryfallRequest = turn.catch(() => undefined);
    return turn;
  }

  async function send(
    url: string,
    headers: Record<string, string>,
    answers: readonly number[],
    hops = 0,
  ): Promise<Response> {
    if (isMoxfield(url)) throw new Error(MOXFIELD_REFUSAL);
    if (allowUrl && !allowUrl(url)) throw new Error(`${url}: blocked by allowed host check`);
    const scryfall = isScryfall(url);
    if (real && scryfall && refusesScryfall()) throw new Error(TEST_REFUSAL);
    if (stoppedBy429)
      throw new Error(`${url}: not sent, an HTTP 429 stopped the job (${stoppedBy429})`);
    const paced = scryfall ? pace : undefined;
    // One try, one request, sent at once in the tick that checked the turn. Scryfall's goes
    // through its transport, which opens its connection first, out of turn, and never
    // sends a request again by itself as fetch does after a 421. A network error comes back
    // as a value, so a failure of the pace itself, which nothing retries, is all that
    // rejects.
    const sendOnce = async (): Promise<Sent> => {
      const unsent = new AbortController();
      const advance =
        scryfall && options.beforeScryfallConnect
          ? await options.beforeScryfallConnect()
          : undefined;
      let send: () => Promise<Response>;
      try {
        send =
          !fake && scryfall
            ? await scryfallTransport.open(
                url,
                headers,
                scryfallStandIn,
                unsent.signal,
                options.scryfallTimeoutMs,
              )
            : () => (fake ?? fetch)(url, { headers, redirect: "manual" });
      } catch (error) {
        advance?.();
        return { error };
      }
      const inTurn = async (): Promise<Sent> => {
        advance?.();
        try {
          return { response: await send() };
        } catch (error) {
          return { error };
        }
      };
      if (!paced) return inTurn();
      try {
        return await paced.send(inTurn);
      } catch (error) {
        advance?.();
        unsent.abort();
        throw error;
      }
    };
    for (let attempt = 0; ; attempt++) {
      const sent = await sendOnce();
      if ("error" in sent) {
        if (attempt >= maxRetries) throw failure(url, attempt, errorMessage(sent.error));
        await sleep(backoff(attempt));
        continue;
      }

      const { response } = sent;
      const location = REDIRECTS.includes(response.status) && response.headers.get("location");
      if (location) {
        await response.body?.cancel();
        if (hops >= MAX_REDIRECTS) throw new Error(`${url}: more than ${MAX_REDIRECTS} redirects`);
        const target = new URL(location, url).href;
        if (!scryfall && isScryfall(target)) validateRequestHeaders(headers);
        return send(target, headers, answers, hops + 1);
      }
      if (response.ok || answers.includes(response.status)) return response;
      const limited = response.status === 429;
      const retryable = limited || response.status >= 500;
      const asked = retryAfterMs(response);
      try {
        // Share the lockout with other callers using the same pace directory.
        if (limited && paced) await paced.pause(Math.max(asked ?? 0, RATE_LIMIT_LOCKOUT_MS));
      } finally {
        await response.body?.cancel();
      }
      if (!retryable) throw new Error(`${url}: HTTP ${response.status}`);
      const giveUp = (problem: string) => {
        const error = failure(url, attempt, problem);
        if (limited) stoppedBy429 = error.message;
        return error;
      };
      if (limited) {
        if (limitedEarlier) throw giveUp("HTTP 429 again after waiting out the lockout");
        limitedEarlier = true;
      }
      if (attempt >= maxRetries) throw giveUp(`HTTP ${response.status}`);
      if (asked !== undefined && asked > MAX_RETRY_AFTER_MS) {
        const wait = Number.isFinite(asked)
          ? `${Math.ceil(asked / 1000)} seconds`
          : "more seconds than we can count";
        throw giveUp(
          `HTTP ${response.status}, asked to wait ${wait}, ` +
            `more than the ${MAX_RETRY_AFTER_MS / 1000} we allow`,
        );
      }
      await sleep(
        limited ? Math.max(asked ?? 0, RATE_LIMIT_LOCKOUT_MS) : (asked ?? backoff(attempt)),
      );
    }
  }

  return {
    async getJson(url) {
      const response = await request(url, "application/json");
      return response.json();
    },

    async getText(url, accept = "*/*") {
      const response = await request(url, accept);
      return response.text();
    },

    getResponse: request,

    async getBytes(url, accept) {
      const response = await request(url, accept);
      return Buffer.from(await response.arrayBuffer());
    },

    async download(url, path, expected) {
      const maxBytes = "bytes" in expected ? expected.bytes : expected.maxBytes;
      for (let attempt = 0; ; attempt++) {
        const response = await request(url, "*/*");
        let problem: string | undefined;
        try {
          if (!response.body) throw new Error("empty response");
          const body = Readable.fromWeb(response.body as WebReadableStream<Uint8Array>);
          const meter = capAt(maxBytes, "sha256" in expected);
          await pipeline(body, meter.stream, createWriteStream(path));
          problem = mismatch(meter.done(), expected);
          if (!problem) return;
        } catch (error) {
          problem = errorMessage(error);
        }
        if (attempt >= maxRetries) throw failure(url, attempt, problem);
        await sleep(backoff(attempt));
      }
    },
  };
}

// Stops a download once more bytes arrive than its file may hold, so a source that sends
// too much can't fill the disk. The chunk that passes the cap is never written.
function capAt(maxBytes: number, hashSha256: boolean) {
  let read = 0;
  const hash = hashSha256 ? createHash("sha256") : undefined;
  const stream = new Transform({
    transform(chunk: Uint8Array, _encoding, done) {
      read += chunk.length;
      if (read > maxBytes) {
        done(new Error(`sent more than the ${maxBytes} bytes the file may hold`));
        return;
      }
      hash?.update(chunk);
      done(null, chunk);
    },
  });
  return {
    stream,
    done: () => ({ bytes: read, sha256: hash?.digest("hex") }),
  };
}

function mismatch(
  actual: { bytes: number; sha256?: string },
  expected: ExpectedFile,
): string | undefined {
  if ("bytes" in expected) {
    return actual.bytes === expected.bytes
      ? undefined
      : `got ${actual.bytes} bytes, expected ${expected.bytes}`;
  }
  return actual.sha256 === expected.sha256.toLowerCase()
    ? undefined
    : `SHA-256 ${actual.sha256} doesn't match the published ${expected.sha256}`;
}

function retryAfterMs(response: Response): number | undefined {
  const header = response.headers.get("retry-after");
  if (!header) return undefined;
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  const now = Date.now();
  const date = httpDateMs(header, now);
  return date === undefined ? undefined : Math.max(date - now, 0);
}

function failure(url: string, attempt: number, problem: string): Error {
  const tries = attempt + 1;
  return new Error(`${url}: gave up after ${tries} ${tries === 1 ? "try" : "tries"} (${problem})`);
}

export async function withDownloadFolder<T>(
  name: string,
  work: (folder: string) => Promise<T>,
): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), `localcardboard-${name}-`));
  try {
    return await work(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
