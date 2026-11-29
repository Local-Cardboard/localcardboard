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
import { scryfallTransport, type ScryfallStandIn } from "./scryfall-transport";

// Every request to Scryfall and MTGJSON, API and file download alike, names the
// app, its version and a way to reach us (decision 36), and every one to Scryfall waits
// for the machine's turn, at most one a second (decision 139).
export const userAgent = `LocalCardboard/${appVersion} (+https://localcardboard.com; contact@localcardboard.com)`;

// Retry-After is honoured in full. Asked to wait longer than this, the run stops
// instead, and the next night's run tries again.
const MAX_RETRY_AFTER_MS = 60_000;

// After a 429, Scryfall locks a client out for 30 seconds and says retrying through
// that isn't acceptable, so a 429 is never retried sooner (decision 46).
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
  // gets one retry at most; the next one stops the job (decision 46).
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
  // its lockout. The tag import's two runs share one (decision 46).
  let limitedEarlier = false;
  let stoppedBy429: string | undefined;

  const backoff = (attempt: number) => 1000 * 2 ** attempt;

  async function request(url: string, accept: string, answers: readonly number[] = []) {
    if (!isScryfall(url)) return send(url, accept, answers);
    const turn = previousScryfallRequest.then(() => send(url, accept, answers));
    previousScryfallRequest = turn.catch(() => undefined);
    return turn;
  }

  async function send(
    url: string,
    accept: string,
    answers: readonly number[],
    hops = 0,
  ): Promise<Response> {
    if (isMoxfield(url)) throw new Error(MOXFIELD_REFUSAL);
    if (real && isScryfall(url) && refusesScryfall()) throw new Error(TEST_REFUSAL);
    if (stoppedBy429)
      throw new Error(`${url}: not sent, an HTTP 429 stopped the job (${stoppedBy429})`);
    const paced = isScryfall(url) ? pace : undefined;
    // One try, one request, sent at once in the tick that checked the turn. Scryfall's goes
    // through its transport, which opens its connection first, out of turn, and never
    // sends a request again by itself as fetch does after a 421. A network error comes back
    // as a value, so a failure of the pace itself, which nothing retries, is all that
    // rejects.
    const headers = { "User-Agent": userAgent, Accept: accept };
    const sendOnce = async (): Promise<Sent> => {
      const unsent = new AbortController();
      let send: () => Promise<Response>;
      try {
        send =
          !fake && isScryfall(url)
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
        return send(new URL(location, url).href, accept, answers, hops + 1);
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

// HTTP accepts the IMF-fixdate, RFC 850 and asctime spellings. Compare each to
// the parsed UTC date so Date.parse cannot normalize malformed input into a wait.
function httpDateMs(header: string): number | undefined {
  const asctime = /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/.test(header);
  const date = new Date(asctime ? header + " GMT" : header);
  if (!Number.isFinite(date.getTime())) return undefined;
  const canonical = date.toUTCString();
  if (header === canonical) return date.getTime();
  const [weekday, day, month, year, time] = canonical.split(" ");
  if (!weekday || !day || !year) return undefined;
  const shortDay = weekday.slice(0, 3);
  if (asctime) {
    const spacedDay = day.replace(/^0/, " ");
    return header === `${shortDay} ${month} ${spacedDay} ${time} ${year}`
      ? date.getTime()
      : undefined;
  }
  const fullDay = WEEKDAYS[date.getUTCDay()];
  const obsolete = `${fullDay}, ${day}-${month}-${year.slice(-2)} ${time} GMT`;
  return header === obsolete ? date.getTime() : undefined;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// Seconds too many to count come to Infinity, a wait above the cap.
function retryAfterMs(response: Response): number | undefined {
  const header = response.headers.get("retry-after");
  if (!header) return undefined;
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  const date = httpDateMs(header);
  return date === undefined ? undefined : Math.max(date - Date.now(), 0);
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
