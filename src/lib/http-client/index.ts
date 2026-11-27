import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { setTimeout as delay } from "node:timers/promises";
import { errorMessage } from "@/lib/error-message";
import { appVersion } from "@/lib/version";

// Every request to Scryfall and MTGJSON, API and file download alike, names the
// app, its version and a way to reach us (decision 36).
export const userAgent = `LocalCardboard/${appVersion} (+https://localcardboard.com; contact@localcardboard.com)`;

// Retry-After is honoured in full. Asked to wait longer than this, the run stops
// instead, and the next night's run tries again.
const MAX_RETRY_AFTER_MS = 60_000;

// After a 429, Scryfall locks a client out for 30 seconds and says retrying through
// that isn't acceptable, so a 429 is never retried sooner (decision 46).
const RATE_LIMIT_LOCKOUT_MS = 30_000;

const MOXFIELD_REFUSAL =
  "Not sent: Moxfield calls go through src/lib/http-client/moxfield.ts, not createHttpClient (decision 124)";

function isMoxfield(url: string): boolean {
  const host = new URL(url).hostname.replace(/\.+$/, "");
  return host === "moxfield.com" || host.endsWith(".moxfield.com");
}

export interface HttpClientOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  // Retries after the first try, for 5xx, network errors and bad downloads. A 429
  // gets one retry at most; the next one stops the job (decision 46).
  maxRetries?: number;
  // Requests to this host take turns: each waits until the one before it is done, then
  // until `minIntervalMs` has passed since that one was sent (an API's rate limit).
  spacedHost?: string;
  minIntervalMs?: number;
  // Statuses whose body is the answer rather than a failure, as Scryfall's search
  // answers a search that finds nothing with 404 and one it refuses with 400.
  answerStatuses?: readonly number[];
}

// How a download is checked: by its exact size, or by a published SHA-256.
type ExpectedFile = { bytes: number } | { sha256: string };

export interface HttpClient {
  getJson(url: string): Promise<unknown>;
  // Sent with `accept` as the Accept header, or */* if none is given.
  getText(url: string, accept?: string): Promise<string>;
  getResponse(url: string, accept: string): Promise<Response>;
  // A small file held in memory, such as a card image for a browser check.
  getBytes(url: string, accept: string): Promise<Buffer>;
  // Saves the file at `url` to `path`, retrying until it matches `expected`.
  download(url: string, path: string, expected: ExpectedFile): Promise<void>;
}

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const fetchImpl = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => delay(ms));
  const maxRetries = options.maxRetries ?? 3;
  const minIntervalMs = options.minIntervalMs ?? 0;
  let lastSpacedRequestAt = 0;
  let previousSpacedRequest: Promise<unknown> = Promise.resolve();
  const isSpaced = (url: string) => new URL(url).host === options.spacedHost;
  // A job makes one client, so a second 429 anywhere in the job stops it: that request
  // fails, and every later one fails without being sent, so nothing reaches Scryfall in
  // its lockout. The tag import's two runs share one (decision 46).
  let limitedEarlier = false;
  let stoppedBy429: string | undefined;

  const backoff = (attempt: number) => 1000 * 2 ** attempt;

  async function request(url: string, accept: string): Promise<Response> {
    if (!isSpaced(url)) return send(url, accept);
    const turn = previousSpacedRequest.then(() => send(url, accept));
    previousSpacedRequest = turn.catch(() => undefined);
    return turn;
  }

  async function send(url: string, accept: string): Promise<Response> {
    if (isMoxfield(url)) throw new Error(MOXFIELD_REFUSAL);
    if (stoppedBy429)
      throw new Error(`${url}: not sent, an HTTP 429 stopped the job (${stoppedBy429})`);
    for (let attempt = 0; ; attempt++) {
      if (isSpaced(url) && minIntervalMs > 0) {
        const wait = lastSpacedRequestAt + minIntervalMs - Date.now();
        if (wait > 0) await sleep(wait);
        lastSpacedRequestAt = Date.now();
      }

      let response: Response;
      try {
        response = await fetchImpl(url, { headers: { "User-Agent": userAgent, Accept: accept } });
      } catch (error) {
        if (attempt >= maxRetries) throw failure(url, attempt, errorMessage(error));
        await sleep(backoff(attempt));
        continue;
      }

      if (response.ok || options.answerStatuses?.includes(response.status)) return response;
      const limited = response.status === 429;
      const retryable = limited || response.status >= 500;
      await response.body?.cancel();
      if (!retryable) throw new Error(`${url}: HTTP ${response.status}`);
      // Gives up on this request; a 429 that ends it ends the job's requests too.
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
      const asked = retryAfterMs(response);
      if (asked !== undefined && asked > MAX_RETRY_AFTER_MS) {
        throw giveUp(
          `HTTP ${response.status}, asked to wait ${Math.ceil(asked / 1000)} seconds, ` +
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
      for (let attempt = 0; ; attempt++) {
        const response = await request(url, "*/*");
        let problem: string | undefined;
        try {
          if (!response.body) throw new Error("empty response");
          const body = Readable.fromWeb(response.body as WebReadableStream<Uint8Array>);
          await pipeline(body, createWriteStream(path));
          problem = await mismatch(path, expected);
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

// Why the file at `path` isn't the one expected, or undefined if it is.
async function mismatch(path: string, expected: ExpectedFile): Promise<string | undefined> {
  if ("bytes" in expected) {
    const { size } = await stat(path);
    return size === expected.bytes ? undefined : `got ${size} bytes, expected ${expected.bytes}`;
  }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  const actual = hash.digest("hex");
  return actual === expected.sha256.toLowerCase()
    ? undefined
    : `SHA-256 ${actual} doesn't match the published ${expected.sha256}`;
}

// Retry-After is either whole seconds or an HTTP date.
function retryAfterMs(response: Response): number | undefined {
  const header = response.headers.get("retry-after");
  if (!header) return undefined;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  if (!Number.isFinite(ms)) return undefined;
  return Math.max(ms, 0);
}

function failure(url: string, attempt: number, problem: string): Error {
  const tries = attempt + 1;
  return new Error(`${url}: gave up after ${tries} ${tries === 1 ? "try" : "tries"} (${problem})`);
}

// Hands `work` a folder of its own to download into, then removes the folder and all in
// it, whatever happens. An import downloads first, so a slow or broken download never
// holds the database.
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
