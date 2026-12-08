import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { constants, brotliCompressSync, createBrotliCompress, gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  moxfieldDeckId,
  moxfieldUserAgentProblem,
  sendDeckRequest,
  type MoxfieldDeckId,
} from "@/lib/http-client/moxfield";
import { startMoxfieldStandIn, type MoxfieldStandIn } from "./moxfield-server";

const USER_AGENT = "LocalCardboardTest/1.0 (+https://localcardboard.com)";
const DECK_ID = moxfieldDeckId("testDeck00000000000001")!;
const DECK = readFileSync("test/fixtures/moxfield-deck.json");
const MiB = 1024 * 1024;

// The hello Cloudflare let through from node:https, measured with Node 24.22.1
// (docs/research/moxfield-api.md, "What Cloudflare blocks"): no ALPN (16), and no
// pre_shared_key (41) on a second connection.
const TESTED_HELLO = { ciphers: 52, extensions: [65281, 0, 11, 10, 35, 22, 23, 13, 43, 45, 51] };

let standIn: MoxfieldStandIn;
const send = (id: MoxfieldDeckId = DECK_ID) => sendDeckRequest(id, { endpoint: standIn.endpoint });

beforeAll(async () => {
  standIn = await startMoxfieldStandIn();
});
afterAll(() => standIn.close());
beforeEach(() => {
  vi.stubEnv("MOXFIELD_USER_AGENT", USER_AGENT);
  standIn.hellos.length = 0;
  standIn.arrivals.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
});

function answerWith(status: number, headers: Record<string, string>, body: Buffer | string = "") {
  standIn.answer((_request, response) => response.writeHead(status, headers).end(body));
}

const json = { "content-type": "application/json; charset=utf-8" };

async function brotliBomb(): Promise<Buffer> {
  const compress = createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
  const chunks: Buffer[] = [];
  compress.on("data", (chunk: Buffer) => chunks.push(chunk));
  const zeros = Buffer.alloc(MiB);
  for (let written = 0; written < 200; written++) {
    if (!compress.write(zeros)) await new Promise((resolve) => compress.once("drain", resolve));
  }
  await new Promise((resolve) => compress.end(resolve));
  return Buffer.concat(chunks);
}

describe("the request", () => {
  it("sends the tested TLS hello on every call, each on a new connection", async () => {
    answerWith(200, json, DECK);
    expect((await send()).kind).toBe("deck");
    expect((await send()).kind).toBe("deck");
    expect(standIn.hellos).toEqual([TESTED_HELLO, TESTED_HELLO]);
  });

  it("asks for the deck with the user-agent, JSON and the tested encodings, and closes", async () => {
    answerWith(200, json, DECK);
    await send();
    const [arrival] = standIn.arrivals;
    expect(arrival).toMatchObject({ method: "GET", path: `/v3/decks/all/${DECK_ID}` });
    const host = `${arrival!.servername}:${standIn.endpoint.port}`;
    expect(arrival!.servername).toMatch(/\.moxfield\.com$/);
    expect(arrival!.rawHeaders).toEqual([
      ...["User-Agent", USER_AGENT, "Accept", "application/json"],
      ...["Accept-Encoding", "gzip, deflate, br", "Host", host, "Connection", "close"],
    ]);
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["started with a space", " LocalCardboard"],
    ["ended with a space", "LocalCardboard "],
    ["holding a line break", "LocalCardboard\r\nX-Injected: 1"],
    ["holding a tab", "Local\tCardboard"],
    ["holding a letter outside ASCII", "LocalCardböard"],
    ["over 256 characters", "x".repeat(257)],
  ])("refuses to send with a user-agent %s, and never repeats it", async (_case, value) => {
    vi.stubEnv("MOXFIELD_USER_AGENT", value);
    const problem = moxfieldUserAgentProblem();
    expect(problem).toMatch(/so nothing was sent to Moxfield$/);
    expect(() => send()).toThrow(problem);
    if (value) expect(problem).not.toContain(value.trim());
    expect(standIn.hellos).toEqual([]);
  });

  it("takes a user-agent of 256 printable characters", () => {
    vi.stubEnv("MOXFIELD_USER_AGENT", "~".repeat(256));
    expect(moxfieldUserAgentProblem()).toBeUndefined();
  });

  it("connects to a test endpoint on loopback addresses only", () => {
    const outside = "10.0.0.1" as "127.0.0.1";
    for (const addresses of [[outside], ["127.0.0.1", outside]] as const) {
      const endpoint = { ...standIn.endpoint, addresses };
      expect(() => sendDeckRequest(DECK_ID, { endpoint })).toThrow(/127\.0\.0\.1 or ::1/);
    }
    expect(standIn.hellos).toEqual([]);
  });

  it("knows a deck id by its letters and length", () => {
    expect(moxfieldDeckId("testDeck00000000000001")).toBe("testDeck00000000000001");
    for (const text of ["short", "x".repeat(41), "../../v2/users", "a deck id with space"]) {
      expect(moxfieldDeckId(text)).toBeUndefined();
    }
  });
});

describe("the answer", () => {
  it.each([
    ["421", 421, {}],
    ["a redirect", 301, { location: "/v3/decks/all/another00000000000000" }],
  ])("takes a %s as trouble, without a second request", async (_case, status, headers) => {
    answerWith(status, headers);
    expect(await send()).toEqual({ kind: "trouble", problem: `HTTP ${status}` });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(standIn.arrivals).toHaveLength(1);
  });

  it("counts a 429 whatever its body, before its content type", async () => {
    answerWith(429, { "content-type": "text/html", "retry-after": "5" }, "<html>slow down</html>");
    expect(await send()).toEqual({ kind: "limited", retryAfterMs: 5_000 });
    answerWith(429, { "retry-after": new Date(Date.now() + 120_000).toUTCString() });
    const dated = await send();
    expect(dated.kind === "limited" && dated.retryAfterMs).toBeGreaterThan(110_000);
    answerWith(429, { "retry-after": "999999999" });
    expect(await send()).toEqual({ kind: "limited", retryAfterMs: 999_999_999_000 });
    for (const unreadable of ["soon", "1e300", "-5", "9999999999"]) {
      answerWith(429, { "retry-after": unreadable });
      expect(await send(), unreadable).toEqual({ kind: "limited", retryAfterMs: undefined });
    }
  });

  it("takes Cloudflare's 403 page as a refusal", async () => {
    answerWith(403, { "content-type": "text/html; charset=UTF-8" }, "Sorry, you have been blocked");
    expect(await send()).toEqual({ kind: "refused" });
  });

  it("takes a 5xx as trouble", async () => {
    answerWith(503, json, "{}");
    expect(await send()).toEqual({ kind: "trouble", problem: "HTTP 503" });
  });

  it("gives up 5 seconds after it starts", { timeout: 10_000 }, async () => {
    standIn.answer(() => {});
    const started = performance.now();
    expect(await send()).toEqual({ kind: "trouble", problem: "no answer within 5 seconds" });
    expect(performance.now() - started).toBeGreaterThanOrEqual(5_000);
    expect(performance.now() - started).toBeLessThan(6_000);
  });

  it("takes an answer cut short as trouble", async () => {
    standIn.answer((_request, response) => {
      response.writeHead(200, json);
      response.write('{"publicId": "testDeck0');
      setTimeout(() => response.socket?.destroy(), 50);
    });
    expect(await send()).toEqual({ kind: "trouble", problem: "the answer was cut short" });
  });

  it.each([
    ["plain", "identity", 10 * MiB + 1],
    ["Brotli", "br", 4 * MiB + 1],
    ["gzip", "gzip", 4 * MiB + 1],
  ])("stops reading a %s body past its cap", async (_case, encoding, bytes) => {
    answerWith(200, { ...json, "content-encoding": encoding }, randomBytes(bytes));
    expect(await send()).toEqual({ kind: "too-large" });
  });

  it("reads a plain body at the cap", async () => {
    const padded = Buffer.concat([DECK, Buffer.alloc(10 * MiB - DECK.length, " ")]);
    answerWith(200, json, padded);
    expect((await send()).kind).toBe("deck");
  });

  it("refuses a Brotli or gzip body that decodes past 10 MiB", async () => {
    const bomb = await brotliBomb();
    expect(bomb.length).toBeLessThan(400);
    answerWith(200, { ...json, "content-encoding": "br" }, bomb);
    expect(await send()).toEqual({ kind: "too-large" });
    answerWith(200, { ...json, "content-encoding": "gzip" }, gzipSync(Buffer.alloc(11 * MiB)));
    expect(await send()).toEqual({ kind: "too-large" });
  });

  it.each([
    ["Brotli", "br", brotliCompressSync(DECK)],
    ["gzip", "gzip", gzipSync(DECK)],
    ["no", "identity", DECK],
  ])("reads a deck in %s encoding", async (_case, encoding, body) => {
    answerWith(
      200,
      { "content-type": " Application/JSON ;charset=UTF-8", "content-encoding": encoding },
      body,
    );
    expect(await send()).toEqual({ kind: "deck", body: JSON.parse(DECK.toString("utf8")) });
  });

  it.each([
    ["deflate", { ...json, "content-encoding": "deflate" }],
    ["two encodings", { ...json, "content-encoding": "gzip, br" }],
    ["an unknown encoding", { ...json, "content-encoding": "zstd" }],
  ])("takes a body in %s as trouble", async (_case, headers) => {
    answerWith(200, headers, gzipSync(DECK));
    expect(await send()).toEqual({
      kind: "trouble",
      problem: "HTTP 200 in an encoding other than br, gzip or none",
    });
  });

  it("takes a 200 that is not JSON as trouble", async () => {
    answerWith(200, { "content-type": "text/html" }, "<html>Just a moment</html>");
    expect(await send()).toEqual({ kind: "trouble", problem: "HTTP 200 that is not JSON" });
  });

  it("takes a body that won't read as trouble, without repeating it", async () => {
    for (const body of [
      '{"name": "an unlisted deck"',
      "an unlisted deck",
      '{"name": "an unlisted deck"} and more',
    ]) {
      answerWith(200, json, body);
      expect(await send(), body).toEqual({ kind: "trouble", problem: "the answer is not JSON" });
    }
    answerWith(200, json, Buffer.from([0x7b, 0xff, 0x7d]));
    expect(await send()).toMatchObject({
      kind: "trouble",
      problem: expect.stringMatching(/^the answer would not decode: /),
    });
  });

  it("knows Moxfield's not-found answer, and nothing else, as a 404", async () => {
    const notFound = { type: "about:blank", title: "Not Found", status: 404, traceId: "00-1" };
    answerWith(404, json, JSON.stringify(notFound));
    expect(await send()).toEqual({ kind: "not-found" });
    answerWith(404, json, JSON.stringify({ status: 404 }));
    expect(await send()).toEqual({
      kind: "trouble",
      problem: "HTTP 404 that is not Moxfield's not-found answer",
    });
    answerWith(404, { "content-type": "text/html" }, "<html>Not Found</html>");
    expect(await send()).toEqual({ kind: "trouble", problem: "HTTP 404 that is not JSON" });
  });
});
