import { createWriteStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { setTimeout as delay } from "node:timers/promises";
import { appVersion } from "@/lib/version";

// Scryfall asks every request, API and file download alike, to name the app,
// its version and a way to reach us.
export const userAgent = `LocalCardboard/${appVersion} (+https://localcardboard.com; contact@localcardboard.com)`;

const API_HOST = "api.scryfall.com";
// Retry-After is honoured in full. Asked to wait longer than this, the run stops
// instead, and the next night's run tries again.
const MAX_RETRY_AFTER_MS = 60_000;

export interface ScryfallClientOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  // Retries after the first try, for 429, 5xx, network errors and short downloads.
  maxRetries?: number;
  // Gap kept between API requests; file hosts have no rate limit.
  minApiIntervalMs?: number;
}

export interface ScryfallClient {
  getJson(url: string): Promise<unknown>;
  // Saves the file at `url` to `path` and checks it is exactly `expectedBytes` long.
  download(url: string, path: string, expectedBytes: number): Promise<void>;
}

export function createScryfallClient(options: ScryfallClientOptions = {}): ScryfallClient {
  const fetchImpl = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => delay(ms));
  const maxRetries = options.maxRetries ?? 3;
  const minApiIntervalMs = options.minApiIntervalMs ?? 100;
  let lastApiRequestAt = 0;

  const backoff = (attempt: number) => 1000 * 2 ** attempt;

  async function request(url: string, accept: string): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      if (new URL(url).host === API_HOST && minApiIntervalMs > 0) {
        const wait = lastApiRequestAt + minApiIntervalMs - Date.now();
        if (wait > 0) await sleep(wait);
        lastApiRequestAt = Date.now();
      }

      let response: Response;
      try {
        response = await fetchImpl(url, { headers: { "User-Agent": userAgent, Accept: accept } });
      } catch (error) {
        if (attempt >= maxRetries) throw failure(url, attempt, describe(error));
        await sleep(backoff(attempt));
        continue;
      }

      if (response.ok) return response;
      const retryable = response.status === 429 || response.status >= 500;
      await response.body?.cancel();
      if (!retryable) throw new Error(`${url}: HTTP ${response.status}`);
      if (attempt >= maxRetries) throw failure(url, attempt, `HTTP ${response.status}`);
      const asked = retryAfterMs(response);
      if (asked !== undefined && asked > MAX_RETRY_AFTER_MS) {
        throw failure(
          url,
          attempt,
          `HTTP ${response.status}, asked to wait ${Math.ceil(asked / 1000)} seconds, ` +
            `more than the ${MAX_RETRY_AFTER_MS / 1000} we allow`,
        );
      }
      await sleep(asked ?? backoff(attempt));
    }
  }

  return {
    async getJson(url) {
      const response = await request(url, "application/json");
      return response.json();
    },

    async download(url, path, expectedBytes) {
      for (let attempt = 0; ; attempt++) {
        const response = await request(url, "*/*");
        let problem: string;
        try {
          if (!response.body) throw new Error("empty response");
          const body = Readable.fromWeb(response.body as WebReadableStream<Uint8Array>);
          await pipeline(body, createWriteStream(path));
          const { size } = await stat(path);
          if (size === expectedBytes) return;
          problem = `got ${size} bytes, expected ${expectedBytes}`;
        } catch (error) {
          problem = describe(error);
        }
        if (attempt >= maxRetries) throw failure(url, attempt, problem);
        await sleep(backoff(attempt));
      }
    },
  };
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

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
