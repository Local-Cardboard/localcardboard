import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { connect, createServer, type AddressInfo, type LookupFunction } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchBulkListing, fetchSets, fetchSymbols } from "@/lib/scryfall/api";
import { createHttpClient, userAgent } from "@/lib/http-client";
import { SCRYFALL_GAP_MS, scryfallPace } from "@/lib/http-client/scryfall-pace";
import { scryfallTransport } from "@/lib/http-client/scryfall-transport";
import { appVersion } from "@/lib/version";
import { fakeMachine, gaps, paceFolder, paceOn, type FakeMachine } from "./fake-machine";
import { fakeScryfall, PAPER_SETS, SYMBOLS } from "./scryfall-fixtures";

function scripted(responses: (() => Response | Promise<Response>)[]) {
  const calls: string[] = [];
  const fetch = async (input: string | URL | Request) => {
    calls.push(String(input));
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    return next();
  };
  return { fetch, calls };
}

function sleeps() {
  const waited: number[] = [];
  return { waited, sleep: async (ms: number) => void waited.push(ms) };
}

async function closedPort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

const url = "https://api.scryfall.com/bulk-data/default_cards";

describe("Scryfall client", () => {
  it("names the app, its version and a contact in the User-Agent", () => {
    expect(appVersion).toBe("0.5.7");
    expect(userAgent).toBe(
      "LocalCardboard/0.5.7 (+https://localcardboard.com; contact@localcardboard.com)",
    );
  });

  it("sends our User-Agent and the right Accept header to the API and the file host", async () => {
    const fake = fakeScryfall();
    const client = createHttpClient({ fetch: fake.fetch });
    const listing = await fetchBulkListing(client, "default_cards");
    const dir = await mkdtemp(join(tmpdir(), "lcb-client-"));
    try {
      await client.download(listing.jsonl_download_uri, join(dir, "f.gz"), {
        bytes: listing.compressed_size,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    expect(fake.requests).toEqual([
      { url, userAgent, accept: "application/json" },
      { url: listing.jsonl_download_uri, userAgent, accept: "*/*" },
    ]);
  });

  it("follows the set list's pages and leaves out digital-only sets", async () => {
    const fake = fakeScryfall({ pagedSets: true });
    const client = createHttpClient({ fetch: fake.fetch });
    const sets = await fetchSets(client);
    expect(fake.requests.map((r) => r.url)).toEqual([
      "https://api.scryfall.com/sets",
      "https://api.scryfall.com/sets?page=2",
    ]);
    expect(sets).toHaveLength(PAPER_SETS);
    expect(sets.some((set) => set.code === "yone")).toBe(false);
    expect(await fetchSymbols(client)).toHaveLength(SYMBOLS);
  });

  it("waits out Scryfall's 30-second lockout before retrying a 429", async () => {
    const { fetch, calls } = scripted([
      () => new Response("slow down", { status: 429 }),
      () => Response.json({ ok: true }),
    ]);
    const { waited, sleep } = sleeps();
    const client = createHttpClient({ fetch, sleep });
    expect(await client.getJson(url)).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(waited).toEqual([30_000]);
  });

  it("waits as long as Retry-After asks when that's longer than the lockout", async () => {
    const { fetch, calls } = scripted([
      () => new Response("slow down", { status: 429, headers: { "Retry-After": "45" } }),
      () => Response.json({ ok: true }),
    ]);
    const { waited, sleep } = sleeps();
    const client = createHttpClient({ fetch, sleep });
    expect(await client.getJson(url)).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(waited).toEqual([45_000]);
  });

  it("stops at a second 429 instead of retrying through the lockout", async () => {
    const { fetch, calls } = scripted([
      () => new Response("slow down", { status: 429 }),
      () => new Response("slow down", { status: 429 }),
      () => Response.json({ ok: true }),
    ]);
    const { waited, sleep } = sleeps();
    const client = createHttpClient({ fetch, sleep });
    await expect(client.getJson(url)).rejects.toThrow(
      `${url}: gave up after 2 tries (HTTP 429 again after waiting out the lockout)`,
    );
    expect(calls).toHaveLength(2);
    expect(waited).toEqual([30_000]);
  });

  it("stops at a 429 on a later request in the same run", async () => {
    const sets = "https://api.scryfall.com/sets";
    const { fetch, calls } = scripted([
      () => new Response("slow down", { status: 429 }),
      () => Response.json({ ok: true }),
      () => new Response("slow down", { status: 429 }),
      () => Response.json({ ok: true }),
    ]);
    const { waited, sleep } = sleeps();
    const client = createHttpClient({ fetch, sleep });
    expect(await client.getJson(url)).toEqual({ ok: true });
    await expect(client.getJson(sets)).rejects.toThrow(
      `${sets}: gave up after 1 try (HTTP 429 again after waiting out the lockout)`,
    );
    expect(calls).toHaveLength(3);
    expect(waited).toEqual([30_000]);
  });

  it("stops instead of retrying early when Retry-After asks for more than a minute", async () => {
    const { fetch, calls } = scripted([
      () => new Response("slow down", { status: 429, headers: { "Retry-After": "120" } }),
      () => Response.json({ ok: true }),
    ]);
    const { waited, sleep } = sleeps();
    const client = createHttpClient({ fetch, sleep });
    await expect(client.getJson(url)).rejects.toThrow(
      `${url}: gave up after 1 try (HTTP 429, asked to wait 120 seconds, more than the 60 we allow)`,
    );
    expect(calls).toHaveLength(1);
    expect(waited).toEqual([]);
  });

  async function afterFive503s(retryAfter: string, now = "2026-11-28T12:00:00Z") {
    const { fetch, calls } = scripted(
      Array.from(
        { length: 5 },
        () => () => new Response("down", { status: 503, headers: { "Retry-After": retryAfter } }),
      ),
    );
    const { waited, sleep } = sleeps();
    const client = createHttpClient({ fetch, sleep });
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
    try {
      const error = await client.getJson(url).then(
        () => undefined,
        (failed: Error) => failed.message,
      );
      return { error, sends: calls.length, waited };
    } finally {
      clock.mockRestore();
    }
  }

  it.each([
    ["61", "61", "61 seconds"],
    ["306 digits", "1" + "0".repeat(305), "1e+305 seconds"],
    ["307 digits", "1" + "0".repeat(306), "more seconds than we can count"],
    ["more than Number.MAX_VALUE", "2" + "0".repeat(308), "more seconds than we can count"],
  ])("stops at once when Retry-After asks for %s seconds", async (_case, retryAfter, wait) => {
    expect(await afterFive503s(retryAfter)).toEqual({
      error: `${url}: gave up after 1 try (HTTP 503, asked to wait ${wait}, more than the 60 we allow)`,
      sends: 1,
      waited: [],
    });
  });

  it("waits a Retry-After of exactly the minute it allows", async () => {
    expect(await afterFive503s("60")).toMatchObject({ sends: 4, waited: [60_000, 60_000, 60_000] });
  });

  it.each([
    "-5",
    "1.5",
    "0x10",
    "1e3",
    "+5",
    "5s",
    "soon",
    "Sun 1",
    "Sun, 31 Feb 2025 00:00:00 GMT",
    "Sunday 2025-01-01",
    "Sun, 28 Nov 2026 12:00:30 GMT",
    "Sunday, 28-Nov-26 12:00:45 GMT",
    "Sun Nov 28 12:00:30 2026",
    "Sat, 28-Nov-26 12:00:45 GMT",
    "Saturday, 28 Nov 2026 12:00:30 GMT",
    "sat, 28 Nov 2026 12:00:30 GMT",
    "Sat, 28 nov 2026 12:00:30 GMT",
    "Sat, 28 Nov 2026 12:00:30 gmt",
    "SATURDAY, 28-Nov-26 12:00:45 GMT",
    "Sat NOV 28 12:00:30 2026",
    "Sat, 28 Nov 2026 12:00 GMT",
    "Sat, 28 Nov 2026 12:00:30",
    "Sat, 28 Nov 12:00:30 GMT",
    "28 Nov 2026 12:00:30 GMT",
    "Sat 28 Nov 2026 12:00:30 GMT",
    "Saturday, 28-Nov 12:00:45 GMT",
    "Sat Nov 28 12:00:30",
    "Sat Nov 28 12:00:30 2026 GMT",
    "Sat, 28 Nov 2026 12:00:30 UTC",
    "Sat, 28 Nov 2026 12:00:30 +0000",
    "Sat,  28 Nov 2026 12:00:30 GMT",
    "Thu, 5 Nov 2026 12:00:45 GMT",
    "Thu Nov 5 12:00:45 2026",
    "Sat, 00 Nov 2026 12:00:30 GMT",
    "Fri, 31 Apr 2026 00:00:00 GMT",
    "Mon, 29 Feb 2027 00:00:00 GMT",
    "Mon, 29 Feb 2100 00:00:00 GMT",
    "Sun, 28 Nov 2026 24:00:00 GMT",
    "Sat, 28 Nov 2026 12:60:00 GMT",
    "Sat, 28 Nov 2026 12:00:60 GMT",
    "Sat, 28 Nov 2026 23:58:60 GMT",
    "Thu, 31 Dec 2026 23:59:61 GMT",
    "Sun, 31 Dec 1899 23:59:59 GMT",
    "Sat, 01 Jan 10000 00:00:00 GMT",
    "Sunday, 28-Nov-76 12:00:00 GMT",
    "Saturday, 28-Nov-76 12:00:01 GMT",
    "Sunday, 01-Jan-50 00:00:45 GMT",
  ])("retries a Retry-After of %s as if it had none", async (retryAfter) => {
    expect(await afterFive503s(retryAfter)).toEqual({
      error: `${url}: gave up after 4 tries (HTTP 503)`,
      sends: 4,
      waited: [1000, 2000, 4000],
    });
  });

  it.each([
    ["a past date", "2026-11-28T12:00:00Z", "Sat, 28 Nov 2026 11:59:00 GMT", 0],
    ["a date 30 seconds off", "2026-11-28T12:00:00Z", "Sat, 28 Nov 2026 12:00:30 GMT", 30_000],
    ["a date a minute off", "2026-11-28T12:00:00Z", "Sat, 28 Nov 2026 12:01:00 GMT", 60_000],
    ["the asctime form in UTC", "2026-11-28T12:00:00Z", "Sat Nov 28 12:00:30 2026", 30_000],
    ["asctime with a spaced day", "2026-11-05T12:00:00Z", "Thu Nov  5 12:00:45 2026", 45_000],
    ["asctime with a zero-padded day", "2026-11-05T12:00:00Z", "Thu Nov 05 12:00:45 2026", 45_000],
    ["the RFC 850 form", "2026-11-28T12:00:00Z", "Saturday, 28-Nov-26 12:00:45 GMT", 45_000],
    ["RFC 850 '50' in 2050", "2050-01-01T00:00:00Z", "Saturday, 01-Jan-50 00:00:45 GMT", 45_000],
    [
      "RFC 850 '76' a second past 50 years on, so 1976",
      "2026-11-28T12:00:00Z",
      "Sunday, 28-Nov-76 12:00:01 GMT",
      0,
    ],
    ["RFC 850 '77', so 1977", "2026-11-28T12:00:00Z", "Saturday, 01-Jan-77 00:00:00 GMT", 0],
    ["the 2016 leap second", "2026-11-28T12:00:00Z", "Sat, 31 Dec 2016 23:59:60 GMT", 0],
    ["a leap second a minute off", "2026-12-31T23:59:00Z", "Thu, 31 Dec 2026 23:59:60 GMT", 60_000],
    ["29 February in a leap year", "2028-02-29T12:00:00Z", "Tue, 29 Feb 2028 12:00:30 GMT", 30_000],
    ["29 February 2000", "2026-11-28T12:00:00Z", "Tue, 29 Feb 2000 00:00:00 GMT", 0],
    ["the first day of 1900", "2026-11-28T12:00:00Z", "Mon, 01 Jan 1900 00:00:00 GMT", 0],
  ])("waits until a Retry-After that is %s", async (_case, now, retryAfter, wait) => {
    expect(await afterFive503s(retryAfter, now)).toMatchObject({
      sends: 4,
      waited: [wait, wait, wait],
    });
  });

  it.each([
    ["61 seconds off", "2026-11-28T12:00:00Z", "Sat, 28 Nov 2026 12:01:01 GMT", 61],
    ["two minutes off", "2026-11-28T12:00:00Z", "Sat, 28 Nov 2026 12:02:00 GMT", 120],
    ["a leap second 61 seconds off", "2026-12-31T23:58:59Z", "Thu, 31 Dec 2026 23:59:60 GMT", 61],
    ["asctime with a zero-padded day", "2026-11-05T12:00:00Z", "Thu Nov 05 12:02:00 2026", 120],
    [
      "RFC 850 '50', so 2050",
      "2026-11-28T12:00:00Z",
      "Saturday, 01-Jan-50 00:02:00 GMT",
      728_740_920,
    ],
    [
      "RFC 850 '76' exactly 50 years on",
      "2026-11-28T12:00:00Z",
      "Saturday, 28-Nov-76 12:00:00 GMT",
      1_577_923_200,
    ],
    ["RFC 850 '50' in 2050", "2050-01-01T00:00:00Z", "Saturday, 01-Jan-50 00:02:00 GMT", 120],
  ])("stops at once when a Retry-After date is %s", async (_case, now, retryAfter, seconds) => {
    expect(await afterFive503s(retryAfter, now)).toEqual({
      error: `${url}: gave up after 1 try (HTTP 503, asked to wait ${seconds} seconds, more than the 60 we allow)`,
      sends: 1,
      waited: [],
    });
  });

  it("retries a 503 and a network error with growing waits", async () => {
    const { fetch } = scripted([
      () => new Response("down", { status: 503 }),
      () => Promise.reject(new TypeError("fetch failed")),
      () => Response.json({ ok: true }),
    ]);
    const { waited, sleep } = sleeps();
    const client = createHttpClient({ fetch, sleep });
    expect(await client.getJson(url)).toEqual({ ok: true });
    expect(waited).toEqual([1000, 2000]);
  });

  it("gives up after 3 retries", async () => {
    const { fetch, calls } = scripted(
      Array.from({ length: 5 }, () => () => new Response("down", { status: 503 })),
    );
    const { waited, sleep } = sleeps();
    const client = createHttpClient({ fetch, sleep });
    await expect(client.getJson(url)).rejects.toThrow(`${url}: gave up after 4 tries (HTTP 503)`);
    expect(calls).toHaveLength(4);
    expect(waited).toEqual([1000, 2000, 4000]);
  });

  it("says why a request failed before any answer, after the same retries", async () => {
    const port = await closedPort();
    const address = `http://127.0.0.1:${port}/sets`;
    const { waited, sleep } = sleeps();
    await expect(createHttpClient({ sleep }).getJson(address)).rejects.toHaveProperty(
      "message",
      `${address}: gave up after 4 tries (fetch failed: connect ECONNREFUSED 127.0.0.1:${port})`,
    );
    expect(waited).toEqual([1000, 2000, 4000]);
  });

  it("names each address's reason when every address of the host refuses", async () => {
    const port = await closedPort();
    const lookup: LookupFunction = (_host, _options, callback) =>
      callback(null, [
        { address: "127.0.0.1", family: 4 },
        { address: "127.0.0.2", family: 4 },
      ]);
    const socket = connect({ host: "api.scryfall.com", port, lookup, autoSelectFamily: true });
    const [refused] = await once(socket, "error");
    const { fetch } = scripted([
      () => Promise.reject(new TypeError("fetch failed", { cause: refused })),
    ]);
    await expect(createHttpClient({ fetch, maxRetries: 0 }).getJson(url)).rejects.toHaveProperty(
      "message",
      `${url}: gave up after 1 try (fetch failed: ` +
        `connect ECONNREFUSED 127.0.0.1:${port}; connect ECONNREFUSED 127.0.0.2:${port})`,
    );
  });

  it("sends nothing to Moxfield, and leaves the address out of the error (decision 124)", async () => {
    const { fetch, calls } = scripted([]);
    const client = createHttpClient({ fetch });
    for (const address of [
      "https://moxfield.com/decks/aDeckThatIsUnlisted01",
      "https://www.moxfield.com/decks/aDeckThatIsUnlisted01",
      "https://deck.moxfield.com/v3/decks/all/aDeckThatIsUnlisted01",
      "https://MOXFIELD.COM./decks/aDeckThatIsUnlisted01",
      "https://www.moxfield.com../decks/aDeckThatIsUnlisted01",
    ]) {
      const refused = client.getJson(address);
      await expect(refused).rejects.toThrow(/^Not sent: Moxfield calls go through/);
      await expect(refused).rejects.not.toThrow(/aDeckThatIsUnlisted01/);
      await expect(client.download(address, "/nowhere", { bytes: 1 })).rejects.toThrow(/^Not sent/);
    }
    expect(calls).toEqual([]);
  });

  it("sends to a host that only ends in moxfield.com", async () => {
    const { fetch, calls } = scripted([() => Response.json({})]);
    await createHttpClient({ fetch }).getJson("https://notmoxfield.com/x");
    expect(calls).toEqual(["https://notmoxfield.com/x"]);
  });

  it("doesn't retry a 404", async () => {
    const { fetch, calls } = scripted([() => new Response("nope", { status: 404 })]);
    const client = createHttpClient({ fetch });
    await expect(client.getJson(url)).rejects.toThrow("HTTP 404");
    expect(calls).toHaveLength(1);
  });

  it("retries a download of the wrong size, then gives up", async () => {
    const file = "https://data.scryfall.io/default-cards/x.jsonl.gz";
    const dir = await mkdtemp(join(tmpdir(), "lcb-client-"));
    try {
      const short = scripted([() => new Response("abc"), () => new Response("abcdef")]);
      const client = createHttpClient({ fetch: short.fetch, sleep: async () => {} });
      await client.download(file, join(dir, "a"), { bytes: 6 });
      expect(await readFile(join(dir, "a"), "utf8")).toBe("abcdef");

      const never = scripted(Array.from({ length: 4 }, () => () => new Response("abc")));
      const failing = createHttpClient({ fetch: never.fetch, sleep: async () => {} });
      await expect(failing.download(file, join(dir, "b"), { bytes: 6 })).rejects.toThrow(
        "gave up after 4 tries (got 3 bytes, expected 6)",
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("retries a download whose SHA-256 doesn't match the published one, then gives up", async () => {
    const file = "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz";
    const sha256 = "bef57ec7f53a6d40beb640a780a639c83bc29ac8a9816f1fc6c5c6dcd93c4721"; // "abcdef"
    const dir = await mkdtemp(join(tmpdir(), "lcb-client-"));
    try {
      const corrupt = scripted([() => new Response("abcxyz"), () => new Response("abcdef")]);
      const client = createHttpClient({ fetch: corrupt.fetch, sleep: async () => {} });
      await client.download(file, join(dir, "a"), { sha256 });
      expect(await readFile(join(dir, "a"), "utf8")).toBe("abcdef");
      expect(corrupt.calls).toHaveLength(2);

      const never = scripted(Array.from({ length: 4 }, () => () => new Response("abc")));
      const failing = createHttpClient({ fetch: never.fetch, sleep: async () => {} });
      await expect(failing.download(file, join(dir, "b"), { sha256 })).rejects.toThrow(
        `gave up after 4 tries (SHA-256 ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad ` +
          `doesn't match the published ${sha256})`,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("sends our User-Agent to MTGJSON and reads its checksum files as text", async () => {
    const seen: (string | null)[] = [];
    const client = createHttpClient({
      fetch: async (_input, init) => {
        seen.push(new Headers(init?.headers).get("user-agent"));
        return new Response("bef57ec7  \n");
      },
    });
    expect(await client.getText("https://mtgjson.com/api/v5/Meta.json.sha256")).toBe(
      "bef57ec7  \n",
    );
    expect(seen).toEqual([userAgent]);
  });

  it("sends our User-Agent and the asked-for Accept header when reading a file into memory", async () => {
    const seen: (string | null)[][] = [];
    const client = createHttpClient({
      fetch: async (_input, init) => {
        const headers = new Headers(init?.headers);
        seen.push([headers.get("user-agent"), headers.get("accept")]);
        return new Response(new Uint8Array([0xff, 0xd8, 0xff]));
      },
    });
    const bytes = await client.getBytes("https://cards.scryfall.io/normal/front/x.jpg", "image/*");
    expect([...bytes]).toEqual([0xff, 0xd8, 0xff]);
    expect(seen).toEqual([[userAgent, "image/*"]]);
  });

  it("fails clearly when the bulk listing loses a field we rely on", async () => {
    const { fetch } = scripted([
      () =>
        Response.json({
          type: "default_cards",
          updated_at: "2026-10-28T09:05:49.381+00:00",
          download_uri: "https://data.scryfall.io/default-cards/x.json.gz",
          compressed_size: 10,
        }),
    ]);
    const client = createHttpClient({ fetch });
    await expect(fetchBulkListing(client, "default_cards")).rejects.toThrow(
      /^Scryfall bulk listing: jsonl_download_uri: /,
    );
  });
});

// The client on a fake network with a pace of the test's own, all on one fake machine's
// clock (test/fake-machine.ts): a client is a job, and two clients two processes.
describe("Scryfall requests' turns", () => {
  const sets = "https://api.scryfall.com/sets";
  const symbols = "https://api.scryfall.com/symbology";
  const file = "https://data.scryfall.io/default-cards/x.jsonl.gz";
  const prices = "https://mtgjson.com/api/v5/Meta.json";

  function timedClient(machine: FakeMachine, dir: string, responses: (() => Response)[] = []) {
    const sent: number[] = [];
    const client = createHttpClient({
      fetch: async () => {
        sent.push(machine.now());
        return (responses.shift() ?? (() => Response.json({ ok: true })))();
      },
      scryfallPace: paceOn(machine, dir),
      sleep: machine.sleep,
    });
    return { client, sent };
  }

  it("keeps requests sent one after another at least a second apart, the API's and the file host's alike", async () => {
    const machine = fakeMachine();
    const { client, sent } = timedClient(machine, await paceFolder());
    await machine.run(async () => {
      for (const address of [url, sets, file, symbols]) await client.getJson(address);
    });
    expect(sent).toHaveLength(4);
    for (const gap of gaps(sent)) expect(gap).toBeGreaterThanOrEqual(SCRYFALL_GAP_MS);
  });

  it("keeps requests sent at the same moment at least a second apart", async () => {
    const machine = fakeMachine();
    const { client, sent } = timedClient(machine, await paceFolder());
    // One job, so one sender: its requests wait for each other, not for the clock.
    await machine.run(() =>
      Promise.all([url, sets, symbols].map((address) => client.getJson(address))),
    );
    expect(sent).toHaveLength(3);
    for (const gap of gaps(sent)) expect(gap).toBeGreaterThanOrEqual(SCRYFALL_GAP_MS);
  });

  it("keeps two processes' requests at least a second apart", async () => {
    const machine = fakeMachine();
    const dir = await paceFolder();
    const first = timedClient(machine, dir);
    const second = timedClient(machine, dir);
    await Promise.all(
      [first, second].map(({ client }) =>
        machine.run(async () => {
          for (const address of [url, sets, symbols]) await client.getJson(address);
        }),
      ),
    );
    const sent = [...first.sent, ...second.sent];
    expect(sent).toHaveLength(6);
    for (const gap of gaps(sent)) expect(gap).toBeGreaterThanOrEqual(SCRYFALL_GAP_MS);
  });

  it("sends to a host that isn't Scryfall's without waiting for a turn", async () => {
    const machine = fakeMachine();
    const { client, sent } = timedClient(machine, await paceFolder());
    await machine.run(async () => {
      for (const address of [prices, prices]) await client.getJson(address);
    });
    expect(sent).toEqual([0, 0]);
  });

  it("holds every process's requests to Scryfall through a 429's lockout", async () => {
    const machine = fakeMachine();
    const dir = await paceFolder();
    const limited = timedClient(machine, dir, [() => new Response("slow down", { status: 429 })]);
    const other = timedClient(machine, dir);
    await machine.run(async () => {
      await expect(limited.client.getJson(url)).resolves.toEqual({ ok: true });
    });
    await machine.run(() => other.client.getJson(sets));
    expect(limited.sent[0]).toBe(0);
    expect(limited.sent[1]).toBeGreaterThanOrEqual(30_000);
    expect(other.sent[0]).toBeGreaterThanOrEqual(30_000 + SCRYFALL_GAP_MS);
  });

  it("follows a redirect itself, each hop in a turn of its own", async () => {
    const machine = fakeMachine();
    const sent: { url: string; at: number; redirect?: RequestRedirect }[] = [];
    const moved = (location: string) => new Response(null, { status: 302, headers: { location } });
    const answers = [
      () => moved("https://cards.scryfall.io/large/front/x.jpg"),
      () => moved("/large/front/y.jpg"),
      () => new Response("jpeg"),
    ];
    const client = createHttpClient({
      fetch: async (input, init) => {
        sent.push({ url: String(input), at: machine.now(), redirect: init?.redirect });
        return answers.shift()!();
      },
      scryfallPace: paceOn(machine, await paceFolder()),
      sleep: machine.sleep,
    });
    const named = "https://api.scryfall.com/cards/named?exact=Opt&format=image";

    expect(await machine.run(() => client.getText(named))).toBe("jpeg");

    expect(sent.map(({ url, redirect }) => [url, redirect])).toEqual([
      [named, "manual"],
      ["https://cards.scryfall.io/large/front/x.jpg", "manual"],
      ["https://cards.scryfall.io/large/front/y.jpg", "manual"],
    ]);
    for (const gap of gaps(sent.map(({ at }) => at))) {
      expect(gap).toBeGreaterThanOrEqual(SCRYFALL_GAP_MS);
    }
  });

  it("takes a turn for a hop to Scryfall that another host redirects to, and holds every process through its 429", async () => {
    const machine = fakeMachine();
    const dir = await paceFolder();
    const sent: string[] = [];
    const answers: Record<string, () => Response> = {
      "https://example.com/card": () =>
        new Response(null, { status: 302, headers: { location: url } }),
      [url]: () => new Response("slow down", { status: 429, headers: { "Retry-After": "75" } }),
    };
    const client = createHttpClient({
      fetch: async (input) => {
        sent.push(String(input));
        return answers[String(input)]!();
      },
      scryfallPace: paceOn(machine, dir),
      sleep: machine.sleep,
    });
    const other = timedClient(machine, dir);

    await expect(machine.run(() => client.getJson("https://example.com/card"))).rejects.toThrow(
      "asked to wait 75 seconds",
    );
    await machine.run(() => other.client.getJson(sets));

    expect(sent).toEqual(["https://example.com/card", url]);
    expect(other.sent[0]).toBeGreaterThanOrEqual(60_000);
  });

  it("stops after five redirects", async () => {
    const machine = fakeMachine();
    const { client, sent } = timedClient(
      machine,
      await paceFolder(),
      Array.from(
        { length: 7 },
        () => () => new Response(null, { status: 301, headers: { location: url } }),
      ),
    );
    await expect(machine.run(() => client.getJson(url))).rejects.toThrow(
      `${url}: more than 5 redirects`,
    );
    expect(sent).toHaveLength(6);
  });

  it("stops the job at a 429 asking for more seconds than we can count, holding every process a minute", async () => {
    const machine = fakeMachine();
    const dir = await paceFolder();
    const endless = "1" + "0".repeat(306);
    const limited = timedClient(machine, dir, [
      () => new Response("slow down", { status: 429, headers: { "Retry-After": endless } }),
    ]);
    const other = timedClient(machine, dir);

    const stop = `${url}: gave up after 1 try (HTTP 429, asked to wait more seconds than we can count, more than the 60 we allow)`;
    await expect(machine.run(() => limited.client.getJson(url))).rejects.toThrow(stop);
    await expect(machine.run(() => limited.client.getJson(sets))).rejects.toThrow(
      `${sets}: not sent, an HTTP 429 stopped the job (${stop})`,
    );
    await machine.run(() => other.client.getJson(sets));

    expect(limited.sent).toEqual([0]);
    expect(other.sent[0]).toBeGreaterThanOrEqual(60_000);
  });

  it("holds every process through a 429 whose body fails as it is let go", async () => {
    const machine = fakeMachine();
    const dir = await paceFolder();
    const reset = new ReadableStream({
      cancel() {
        throw new Error("connection reset");
      },
    });
    const limited = timedClient(machine, dir, [() => new Response(reset, { status: 429 })]);
    const other = timedClient(machine, dir);

    await expect(machine.run(() => limited.client.getJson(url))).rejects.toThrow(
      "connection reset",
    );
    await machine.run(() => other.client.getJson(sets));

    expect(other.sent[0]).toBeGreaterThanOrEqual(30_000);
  });

  it("holds a waiting request through another's 429 lockout, then doesn't send it once a second 429 stops the job", async () => {
    const machine = fakeMachine();
    const slowDown = () => new Response("slow down", { status: 429 });
    const { client, sent } = timedClient(machine, await paceFolder(), [slowDown, slowDown]);
    const outcomes = machine.run(() =>
      Promise.all(
        [url, sets].map((address) =>
          client.getJson(address).then(
            () => "answered",
            (error: Error) => error.message,
          ),
        ),
      ),
    );
    const stop = `${url}: gave up after 2 tries (HTTP 429 again after waiting out the lockout)`;
    expect(await outcomes).toEqual([
      stop,
      `${sets}: not sent, an HTTP 429 stopped the job (${stop})`,
    ]);
    expect(sent).toHaveLength(2);
    expect(sent[1]! - sent[0]!).toBeGreaterThanOrEqual(30_000);
  });
});

// With no fake network, the client is on the real one: every request to Scryfall takes
// the machine's turns. Here the turns and the network are stubbed, so nothing is sent
// and no turn's file is made, and the refusal every test gets (vitest.config.ts) is
// lifted.
describe("the machine's turns", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("are taken by every request to a Scryfall host, retries and downloads too, and by no other", async () => {
    vi.stubEnv("REFUSE_SCRYFALL", undefined);
    const send = vi.spyOn(scryfallPace, "send").mockImplementation((request) => request());
    const pause = vi.spyOn(scryfallPace, "pause").mockResolvedValue();
    const answers = [
      () => new Response("slow down", { status: 429 }),
      () => Response.json({ ok: true }),
      () => new Response("abc"),
    ];
    const transport = vi
      .spyOn(scryfallTransport, "open")
      .mockImplementation(async () => async () => answers.shift()!());
    vi.stubGlobal("fetch", async () => Response.json({ ok: true }));
    const client = createHttpClient({ sleep: async () => {} });
    const dir = await paceFolder();

    expect(await client.getJson(url)).toEqual({ ok: true });
    await client.download("https://data.scryfall.io/default-cards/x.jsonl.gz", join(dir, "f"), {
      bytes: 3,
    });
    expect(await client.getJson("https://mtgjson.com/api/v5/Meta.json")).toEqual({ ok: true });

    expect(send).toHaveBeenCalledTimes(3);
    expect(transport).toHaveBeenCalledTimes(3);
    expect(pause.mock.calls).toEqual([[30_000]]);
  });
});
