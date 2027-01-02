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

export interface ScryfallRateLimitState {
  previousScryfallRequest: Promise<unknown>;
  limitedEarlier: boolean;
  stoppedBy429?: string;
  cooldownEpoch: number;
  activeCooldown?: Promise<void>;
  cooldownUntilMs: number;
  cooldownSleptUntilMs: number;
}

export function createScryfallRateLimitState(): ScryfallRateLimitState {
  return {
    previousScryfallRequest: Promise.resolve(),
    limitedEarlier: false,
    cooldownEpoch: 0,
    cooldownUntilMs: 0,
    cooldownSleptUntilMs: 0,
  };
}

export type HttpClientOptions = Network & {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  maxRetries?: number;
  allowUrl?: (url: string) => boolean;
  beforeScryfallConnect?: () => Promise<() => void>;
  scryfallTimeoutMs?: number;
  scryfallRateLimit?: ScryfallRateLimitState;
};

type Sent = { response: Response; dispatchEpoch: number } | { error: unknown };

// A download gives the file's size, or its SHA-256 and the most bytes it may hold.
type ExpectedFile = { bytes: number } | { sha256: string; maxBytes: number };

export interface HttpClient {
  getJson(url: string): Promise<unknown>;
  getText(url: string, accept?: string): Promise<string>;
  // A status in `answers` is read as the answer rather than a failure, as Scryfall's
  // search answers a search that finds nothing with 404 and one it refuses with 400.
  getResponse(
    url: string,
    accept: string,
    answers?: readonly number[],
    signal?: AbortSignal,
  ): Promise<Response>;
  getBytes(url: string, accept: string): Promise<Buffer>;
  download(url: string, path: string, expected: ExpectedFile): Promise<void>;
}

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const { fetch: fake, scryfallStandIn, allowUrl } = options;
  const real = !fake && !scryfallStandIn;
  const pace = real ? scryfallPace : options.scryfallPace;
  const sleep = options.sleep ?? ((ms: number) => delay(ms));
  const now = options.now ?? Date.now;
  const maxRetries = options.maxRetries ?? 3;
  const rateLimit = options.scryfallRateLimit ?? createScryfallRateLimitState();

  const backoff = (attempt: number) => 1000 * 2 ** attempt;
  const checkStoppedBy429 = (url: string) => {
    if (rateLimit.stoppedBy429) {
      throw new Error(`${url}: not sent, an HTTP 429 stopped the job (${rateLimit.stoppedBy429})`);
    }
  };

  const sleepWithAbort = (ms: number, signal?: AbortSignal) => {
    if (!signal) return sleep(ms);
    if (signal.aborted) return Promise.reject(abortError(signal));
    if (!options.sleep) return delay(ms, undefined, { signal });
    return awaitWithAbort(sleep(ms), signal);
  };

  async function request(
    url: string,
    accept: string,
    answers: readonly number[] = [],
    signal?: AbortSignal,
  ): Promise<Response> {
    if (signal?.aborted) throw abortError(signal);
    const headers = { "User-Agent": userAgent, Accept: accept };
    if (!isScryfall(url)) return send(url, headers, answers, 0, signal);
    validateRequestHeaders(headers);
    if (!signal) {
      const turn = rateLimit.previousScryfallRequest.then(() => send(url, headers, answers));
      rateLimit.previousScryfallRequest = turn.catch(() => undefined);
      return turn;
    }
    let started = false;
    const run = rateLimit.previousScryfallRequest.then(async () => {
      if (signal.aborted) return undefined;
      started = true;
      const response = await send(url, headers, answers, 0, signal);
      if (signal.aborted) {
        await response.body?.cancel().catch(() => {});
        return undefined;
      }
      return response;
    });
    rateLimit.previousScryfallRequest = run.catch(() => undefined);
    const response = await new Promise<Response | undefined>((resolve, reject) => {
      const onAbort = () => {
        if (!started) reject(abortError(signal));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      run.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
    if (signal.aborted) {
      await response?.body?.cancel().catch(() => {});
      throw abortError(signal);
    }
    if (!response) throw abortError(signal);
    return response;
  }

  async function send(
    url: string,
    headers: Record<string, string>,
    answers: readonly number[],
    hops = 0,
    signal?: AbortSignal,
  ): Promise<Response> {
    if (signal?.aborted) throw abortError(signal);
    if (isMoxfield(url)) throw new Error(MOXFIELD_REFUSAL);
    if (allowUrl && !allowUrl(url)) throw new Error(`${url}: blocked by allowed host check`);
    const scryfall = isScryfall(url);
    if (real && scryfall && refusesScryfall()) throw new Error(TEST_REFUSAL);
    checkStoppedBy429(url);
    const paced = scryfall ? pace : undefined;
    // One try, one request, sent at once in the tick that checked the turn. Scryfall's goes
    // through its transport, which opens its connection first, out of turn, and never
    // sends a request again by itself as fetch does after a 421. A network error comes back
    // as a value, so a failure of the pace itself, which nothing retries, is all that
    // rejects.
    const sendOnce = async (): Promise<Sent | undefined> => {
      if (signal?.aborted) throw abortError(signal);
      checkStoppedBy429(url);
      const unsent = new AbortController();
      const requestSignal = signal ? AbortSignal.any([unsent.signal, signal]) : unsent.signal;
      let advance: (() => void) | undefined;
      let advanced = false;
      const release = () => {
        if (advanced) return;
        advanced = true;
        advance?.();
      };
      if (scryfall && options.beforeScryfallConnect) {
        const pendingAdvance = options.beforeScryfallConnect();
        if (signal) {
          pendingAdvance.then(
            (fn) => {
              advance = fn;
              if (advanced) fn();
            },
            () => {},
          );
          try {
            advance = await awaitWithAbort(pendingAdvance, signal);
          } catch (error) {
            release();
            throw error;
          }
        } else {
          advance = await pendingAdvance;
        }
      }
      if (signal?.aborted) {
        release();
        throw abortError(signal);
      }
      if (rateLimit.stoppedBy429 || rateLimit.activeCooldown) {
        release();
        checkStoppedBy429(url);
        return;
      }
      let sendRequest: () => Promise<Response>;
      try {
        if (!fake && scryfall) {
          const opening = scryfallTransport.open(
            url,
            headers,
            scryfallStandIn,
            requestSignal,
            options.scryfallTimeoutMs,
          );
          sendRequest = signal ? await awaitWithAbort(opening, signal) : await opening;
        } else {
          sendRequest = () =>
            (fake ?? fetch)(url, {
              headers,
              redirect: "manual",
              ...(signal ? { signal: requestSignal } : {}),
            });
        }
      } catch (error) {
        release();
        unsent.abort();
        if (signal?.aborted) throw abortError(signal);
        return { error };
      }
      if (signal?.aborted) {
        release();
        unsent.abort();
        throw abortError(signal);
      }
      const inTurn = async (): Promise<Sent | undefined> => {
        release();
        if (signal?.aborted) {
          unsent.abort();
          return;
        }
        // A redirect can start a cooldown while we connect or wait for this turn,
        // before the shared pace directory reflects it. Never hold the turn open.
        if (rateLimit.stoppedBy429 || rateLimit.activeCooldown) {
          unsent.abort();
          checkStoppedBy429(url);
          return;
        }
        const dispatchEpoch = rateLimit.cooldownEpoch;
        try {
          const pending = sendRequest();
          if (signal) {
            pending.then(
              (late) => {
                if (signal.aborted) void late.body?.cancel().catch(() => {});
              },
              () => {},
            );
          }
          const response = signal ? await awaitWithAbort(pending, signal) : await pending;
          if (signal?.aborted) {
            await response.body?.cancel().catch(() => {});
            throw abortError(signal);
          }
          return { response, dispatchEpoch };
        } catch (error) {
          if (signal?.aborted) {
            unsent.abort();
            throw abortError(signal);
          }
          return { error };
        }
      };
      if (!paced) {
        const sent = await inTurn();
        if (signal?.aborted) throw abortError(signal);
        return sent;
      }
      try {
        const pacedAttempt = paced.send(inTurn, signal);
        const sent =
          signal && paced.send.length < 2
            ? await awaitWithAbort(pacedAttempt, signal)
            : await pacedAttempt;
        if (signal?.aborted) {
          release();
          unsent.abort();
          throw abortError(signal);
        }
        return sent;
      } catch (error) {
        release();
        unsent.abort();
        throw error;
      }
    };
    for (let attempt = 0; ; attempt++) {
      // An abandoned connection didn't send a request or spend a retry.
      let sent: Sent | undefined;
      do {
        if (signal?.aborted) throw abortError(signal);
        checkStoppedBy429(url);
        while (rateLimit.activeCooldown) {
          if (signal) await awaitWithAbort(rateLimit.activeCooldown, signal);
          else await rateLimit.activeCooldown;
          if (signal?.aborted) throw abortError(signal);
          checkStoppedBy429(url);
        }
        sent = await sendOnce();
      } while (!sent);
      if ("error" in sent) {
        if (signal?.aborted) throw abortError(signal);
        if (attempt >= maxRetries) throw failure(url, attempt, errorMessage(sent.error));
        checkStoppedBy429(url);
        await sleepWithAbort(backoff(attempt), signal);
        if (signal?.aborted) throw abortError(signal);
        checkStoppedBy429(url);
        continue;
      }

      const { response, dispatchEpoch } = sent;
      const location = REDIRECTS.includes(response.status) && response.headers.get("location");
      if (location) {
        await response.body?.cancel();
        if (signal?.aborted) throw abortError(signal);
        if (hops >= MAX_REDIRECTS) throw new Error(`${url}: more than ${MAX_REDIRECTS} redirects`);
        const target = new URL(location, url).href;
        if (!scryfall && isScryfall(target)) validateRequestHeaders(headers);
        return send(target, headers, answers, hops + 1, signal);
      }
      if (response.ok || answers.includes(response.status)) {
        if (signal?.aborted) {
          await response.body?.cancel().catch(() => {});
          throw abortError(signal);
        }
        return response;
      }
      const limited = response.status === 429;
      const retryable = limited || response.status >= 500;
      const responseAtMs = retryable ? now() : 0;
      const asked = retryAfterMs(response, responseAtMs);
      // Record 429 state synchronously before awaiting pause or body cancel so a throwing
      // cancel/pause or an overlapping request never loses the job-level lockout. Concurrent
      // requests already in flight from the initial burst share one absolute cooldown deadline
      // (`max(existing, responseAtMs + waitMs)`) that blocks all dispatches, even if a late
      // burst response extends it after the initial cooldown completed.
      let stopError: Error | undefined;
      let finishCooldown: (() => void) | undefined;
      let joinedCooldown: Promise<void> | undefined;
      if (limited) {
        const waitMs = Math.max(asked ?? 0, RATE_LIMIT_LOCKOUT_MS);
        const sameBurst = rateLimit.limitedEarlier && dispatchEpoch === 0;
        if (rateLimit.stoppedBy429) {
          // Another request already stopped the job; cancel body and abort before retrying.
        } else if (!sameBurst && rateLimit.limitedEarlier) {
          stopError = failure(url, attempt, "HTTP 429 again after waiting out the lockout");
        } else if (attempt >= maxRetries) {
          rateLimit.limitedEarlier = true;
          rateLimit.cooldownEpoch = Math.max(rateLimit.cooldownEpoch, 1);
          stopError = failure(url, attempt, `HTTP ${response.status}`);
        } else if (asked !== undefined && asked > MAX_RETRY_AFTER_MS) {
          rateLimit.limitedEarlier = true;
          rateLimit.cooldownEpoch = Math.max(rateLimit.cooldownEpoch, 1);
          const wait = Number.isFinite(asked)
            ? `${Math.ceil(asked / 1000)} seconds`
            : "more seconds than we can count";
          stopError = failure(
            url,
            attempt,
            `HTTP ${response.status}, asked to wait ${wait}, ` +
              `more than the ${MAX_RETRY_AFTER_MS / 1000} we allow`,
          );
        } else {
          rateLimit.limitedEarlier = true;
          rateLimit.cooldownEpoch = Math.max(rateLimit.cooldownEpoch, 1);
          rateLimit.cooldownUntilMs = Math.max(rateLimit.cooldownUntilMs, responseAtMs + waitMs);
          if (rateLimit.activeCooldown) {
            joinedCooldown = rateLimit.activeCooldown;
          } else if (
            rateLimit.cooldownUntilMs > Math.max(responseAtMs, rateLimit.cooldownSleptUntilMs)
          ) {
            let resolveCooldown: () => void = () => {};
            const cooldownPromise = new Promise<void>((resolve) => {
              resolveCooldown = resolve;
            });
            rateLimit.activeCooldown = cooldownPromise;
            finishCooldown = () => {
              if (rateLimit.activeCooldown === cooldownPromise) {
                rateLimit.activeCooldown = undefined;
              }
              resolveCooldown();
            };
          }
        }
        if (stopError) rateLimit.stoppedBy429 ??= stopError.message;
      }
      try {
        try {
          try {
            // Share the lockout with other callers using the same pace directory.
            if (limited && paced) await paced.pause(Math.max(asked ?? 0, RATE_LIMIT_LOCKOUT_MS));
          } finally {
            await response.body?.cancel();
          }
        } catch (cleanupError) {
          if (limited) {
            rateLimit.stoppedBy429 ??= failure(
              url,
              attempt,
              `HTTP 429, failed while handling lockout (${errorMessage(cleanupError)})`,
            ).message;
          }
          throw cleanupError;
        }
        if (!retryable) throw new Error(`${url}: HTTP ${response.status}`);
        if (stopError) throw stopError;
        if (attempt >= maxRetries) throw failure(url, attempt, `HTTP ${response.status}`);
        if (asked !== undefined && asked > MAX_RETRY_AFTER_MS) {
          const wait = Number.isFinite(asked)
            ? `${Math.ceil(asked / 1000)} seconds`
            : "more seconds than we can count";
          throw failure(
            url,
            attempt,
            `HTTP ${response.status}, asked to wait ${wait}, ` +
              `more than the ${MAX_RETRY_AFTER_MS / 1000} we allow`,
          );
        }
        checkStoppedBy429(url);
        try {
          if (finishCooldown) {
            const finish = finishCooldown;
            finishCooldown = undefined;
            const cooldown = (async () => {
              try {
                let sleptUntil = Math.max(responseAtMs, rateLimit.cooldownSleptUntilMs);
                while (sleptUntil < rateLimit.cooldownUntilMs) {
                  checkStoppedBy429(url);
                  const targetMs = rateLimit.cooldownUntilMs;
                  const remainingMs = targetMs - sleptUntil;
                  if (remainingMs <= 0) break;
                  await sleep(remainingMs);
                  sleptUntil = Math.max(targetMs, now());
                  rateLimit.cooldownSleptUntilMs = Math.max(
                    rateLimit.cooldownSleptUntilMs,
                    sleptUntil,
                  );
                }
              } catch (sleepError) {
                rateLimit.stoppedBy429 ??= failure(
                  url,
                  attempt,
                  `HTTP 429, failed while waiting out lockout (${errorMessage(sleepError)})`,
                ).message;
                throw sleepError;
              } finally {
                finish();
              }
            })();
            if (signal) await awaitWithAbort(cooldown, signal);
            else await cooldown;
          } else if (joinedCooldown) {
            if (signal) await awaitWithAbort(joinedCooldown, signal);
            else await joinedCooldown;
          } else if (!limited) {
            if (signal?.aborted) throw abortError(signal);
            await sleepWithAbort(asked ?? backoff(attempt), signal);
          }
        } catch (sleepError) {
          if (signal?.aborted) throw abortError(signal);
          if (limited) {
            rateLimit.stoppedBy429 ??= failure(
              url,
              attempt,
              `HTTP 429, failed while waiting out lockout (${errorMessage(sleepError)})`,
            ).message;
          }
          throw sleepError;
        }
      } finally {
        finishCooldown?.();
      }
      if (signal?.aborted) throw abortError(signal);
      checkStoppedBy429(url);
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
        checkStoppedBy429(url);
        await sleep(backoff(attempt));
        checkStoppedBy429(url);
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

function abortError(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}

function awaitWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(abortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function retryAfterMs(response: Response, nowMs: number): number | undefined {
  const header = response.headers.get("retry-after");
  if (!header) return undefined;
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  const date = httpDateMs(header, nowMs);
  return date === undefined ? undefined : Math.max(date - nowMs, 0);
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
