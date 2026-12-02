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
import { isScryfall, scryfallPace, type ScryfallPace } from "./scryfall-pace";
import { refusesScryfall } from "./scryfall-refusal";
import {
  scryfallTransport,
  validateRequestHeaders,
  type ScryfallStandIn,
} from "./scryfall-transport";

// Every request to Scryfall and MTGJSON, API and file download alike, names the
// app, its version and a way to reach us (decision 36), and every one to Scryfall waits
// for the machine's turn, at most one a second (decision 139).
export const userAgent = `LocalCardboard/${appVersion} (+https://localcardboard.com; contact@localcardboard.com)`;

// Retry-After is honoured in full. Asked to wait longer than this, the run stops
// instead, and the next night's run tries again.
const MAX_RETRY_AFTER_MS = 60_000;

// After a 429, Scryfall locks a client out for 30 seconds and says retrying through
// that isn't acceptable, so a 429 is never retried sooner (decision 139).
const RATE_LIMIT_LOCKOUT_MS = 30_000;

// fetch would follow a redirect itself: a second request to Scryfall in the same turn, or
// one with no turn at all when another host sends it there. So the client follows each
// hop, and a hop to Scryfall takes a turn of its own.
const REDIRECTS = [301, 302, 303, 307, 308];
const MAX_REDIRECTS = 5;

const MOXFIELD_REFUSAL =
  "Not sent: Moxfield calls go through src/lib/http-client/moxfield.ts, not createHttpClient (decision 124)";

function isMoxfield(url: string): boolean {
  const host = new URL(url).hostname.replace(/\.+$/, "");
  return host === "moxfield.com" || host.endsWith(".moxfield.com");
}

// In a test, and in each command a test runs, the real network sends nothing to Scryfall
// (scryfall-refusal.ts): a test that forgot its fake network fails at once, before it
// takes a turn.
const TEST_REFUSAL =
  "Not sent: a test reaches Scryfall only through a fake network or a stand-in server (REFUSE_SCRYFALL)";

// The real network, a test's fake one, or the real one with Scryfall's hosts sent to a
// stand-in, a test's own server on this machine. The last two reach no Scryfall, so they
// are paced only when the test gives a pace of its own; the real network always takes
// the machine's turns. No code under src passes any of them
// (test/scryfall-fences.test.ts).
type Network =
  | { fetch?: undefined; scryfallStandIn?: undefined; scryfallPace?: undefined }
  | { fetch: typeof fetch; scryfallStandIn?: undefined; scryfallPace?: ScryfallPace }
  | { fetch?: undefined; scryfallStandIn: ScryfallStandIn; scryfallPace?: ScryfallPace };

export type HttpClientOptions = Network & {
  sleep?: (ms: number) => Promise<void>;
  // Retries after the first try, for 5xx, network errors and bad downloads. A 429
  // gets one retry at most; the next one stops the job (decision 139).
  maxRetries?: number;
};

// What one try came to: an answer, or the error fetch rejected with.
type Sent = { response: Response } | { error: unknown };

// How a download is checked: by its exact size, or by a published SHA-256.
type ExpectedFile = { bytes: number } | { sha256: string };

export interface HttpClient {
  getJson(url: string): Promise<unknown>;
  // Sent with `accept` as the Accept header, or */* if none is given.
  getText(url: string, accept?: string): Promise<string>;
  // A status in `answers` is read as the answer rather than a failure, as Scryfall's
  // search answers a search that finds nothing with 404 and one it refuses with 400.
  getResponse(url: string, accept: string, answers?: readonly number[]): Promise<Response>;
  // A small file held in memory, such as a card image for a browser check.
  getBytes(url: string, accept: string): Promise<Buffer>;
  // Saves the file at `url` to `path`, retrying until it matches `expected`.
  download(url: string, path: string, expected: ExpectedFile): Promise<void>;
}

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const { fetch: fake, scryfallStandIn } = options;
  const real = !fake && !scryfallStandIn;
  const pace = real ? scryfallPace : options.scryfallPace;
  const sleep = options.sleep ?? ((ms: number) => delay(ms));
  const maxRetries = options.maxRetries ?? 3;
  // A job's requests to Scryfall take turns: each waits until the one before it is done.
  let previousScryfallRequest: Promise<unknown> = Promise.resolve();
  // A job makes one client, so a second 429 anywhere in the job stops it: that request
  // fails, and every later one fails without being sent, so nothing reaches Scryfall in
  // its lockout. The tag import's two runs share one (decision 139).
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
      let send: () => Promise<Response>;
      try {
        send =
          !fake && scryfall
            ? await scryfallTransport.open(url, headers, scryfallStandIn, unsent.signal)
            : () => (fake ?? fetch)(url, { headers, redirect: "manual" });
      } catch (error) {
        return { error };
      }
      const inTurn = async (): Promise<Sent> => {
        try {
          return { response: await send() };
        } catch (error) {
          return { error };
        }
      };
      if (!paced) return inTurn();
      // A pace that fails gives no turn: the connection opened for it closes unused.
      return paced.send(inTurn).catch((error: unknown) => {
        unsent.abort();
        throw error;
      });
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
        // Scryfall locks out our address, not one process: every process here waits it out.
        if (limited && paced) await paced.pause(Math.max(asked ?? 0, RATE_LIMIT_LOCKOUT_MS));
      } finally {
        await response.body?.cancel();
      }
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

// The three HTTP-date forms of RFC 9110 section 5.6.7, all in UTC. Names are checked
// against the lists below, so they match only with the RFC's exact case.
const TIME = String.raw`(?<hour>\d\d):(?<minute>\d\d):(?<second>\d\d)`;
const HTTP_DATES = [
  new RegExp(
    String.raw`^(?<weekday>\w{3}), (?<day>\d\d) (?<month>\w{3}) (?<year>\d{4}) ${TIME} GMT$`,
  ),
  new RegExp(String.raw`^(?<weekday>\w+), (?<day>\d\d)-(?<month>\w{3})-(?<yy>\d\d) ${TIME} GMT$`),
  new RegExp(
    String.raw`^(?<weekday>\w{3}) (?<month>\w{3}) (?<day>\d\d| \d) ${TIME} (?<year>\d{4})$`,
  ),
];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// The fields mean what RFC 5322 section 3.3 says: a year from 1900, a day the month has,
// the weekday of that date, and a time up to 23:59:60, a leap second.
function httpDateMs(header: string, now: number): number | undefined {
  const date = HTTP_DATES.map((form) => form.exec(header)?.groups).find(Boolean);
  if (!date) return undefined;
  const month = MONTHS.indexOf(date.month!);
  const day = Number(date.day);
  const hour = Number(date.hour);
  const minute = Number(date.minute);
  const second = Number(date.second);
  const at = (year: number) => Date.UTC(year, month, day, hour, minute, second);
  let year = Number(date.year);
  if (date.yy) {
    // RFC 9110: a two-digit year that puts the date more than 50 years ahead means the
    // latest past year with those digits.
    const thisYear = new Date(now).getUTCFullYear();
    year = thisYear + ((Number(date.yy) - (thisYear % 100) + 100) % 100);
    if (at(year) > new Date(now).setUTCFullYear(thisYear + 50)) year -= 100;
  }
  const midnight = new Date(Date.UTC(year, month, day));
  const weekday = WEEKDAYS[midnight.getUTCDay()]!;
  const valid =
    month >= 0 &&
    year >= 1900 &&
    midnight.getUTCDate() === day &&
    date.weekday === (date.yy ? weekday : weekday.slice(0, 3)) &&
    hour <= 23 &&
    minute <= 59 &&
    (second <= 59 || (second === 60 && hour === 23 && minute === 59));
  return valid ? at(year) : undefined;
}

// Seconds too many to count come to Infinity, a wait above the cap.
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
