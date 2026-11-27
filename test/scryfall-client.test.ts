import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { connect, createServer, type AddressInfo, type LookupFunction } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchBulkListing, fetchSets, fetchSymbols } from "@/lib/scryfall/api";
import { createHttpClient, userAgent } from "@/lib/http-client";
import { createScryfallClient } from "@/lib/scryfall/client";
import { appVersion } from "@/lib/version";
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
    expect(appVersion).toBe("0.5.2");
    expect(userAgent).toBe(
      "LocalCardboard/0.5.2 (+https://localcardboard.com; contact@localcardboard.com)",
    );
  });

  it("sends our User-Agent and the right Accept header to the API and the file host", async () => {
    const fake = fakeScryfall();
    const client = createScryfallClient({ fetch: fake.fetch, minApiIntervalMs: 0 });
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
    const client = createScryfallClient({ fetch: fake.fetch, minApiIntervalMs: 0 });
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
    const client = createScryfallClient({ fetch, sleep, minApiIntervalMs: 0 });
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
    const client = createScryfallClient({ fetch, sleep, minApiIntervalMs: 0 });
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
    const client = createScryfallClient({ fetch, sleep, minApiIntervalMs: 0 });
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
    const client = createScryfallClient({ fetch, sleep, minApiIntervalMs: 0 });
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
    const client = createScryfallClient({ fetch, sleep, minApiIntervalMs: 0 });
    await expect(client.getJson(url)).rejects.toThrow(
      `${url}: gave up after 1 try (HTTP 429, asked to wait 120 seconds, more than the 60 we allow)`,
    );
    expect(calls).toHaveLength(1);
    expect(waited).toEqual([]);
  });

  it("retries a 503 and a network error with growing waits", async () => {
    const { fetch } = scripted([
      () => new Response("down", { status: 503 }),
      () => Promise.reject(new TypeError("fetch failed")),
      () => Response.json({ ok: true }),
    ]);
    const { waited, sleep } = sleeps();
    const client = createScryfallClient({ fetch, sleep, minApiIntervalMs: 0 });
    expect(await client.getJson(url)).toEqual({ ok: true });
    expect(waited).toEqual([1000, 2000]);
  });

  it("gives up after 3 retries", async () => {
    const { fetch, calls } = scripted(
      Array.from({ length: 5 }, () => () => new Response("down", { status: 503 })),
    );
    const { waited, sleep } = sleeps();
    const client = createScryfallClient({ fetch, sleep, minApiIntervalMs: 0 });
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
    const client = createScryfallClient({ fetch, minApiIntervalMs: 0 });
    await expect(client.getJson(url)).rejects.toThrow("HTTP 404");
    expect(calls).toHaveLength(1);
  });

  it("retries a download of the wrong size, then gives up", async () => {
    const file = "https://data.scryfall.io/default-cards/x.jsonl.gz";
    const dir = await mkdtemp(join(tmpdir(), "lcb-client-"));
    try {
      const short = scripted([() => new Response("abc"), () => new Response("abcdef")]);
      const client = createScryfallClient({ fetch: short.fetch, sleep: async () => {} });
      await client.download(file, join(dir, "a"), { bytes: 6 });
      expect(await readFile(join(dir, "a"), "utf8")).toBe("abcdef");

      const never = scripted(Array.from({ length: 4 }, () => () => new Response("abc")));
      const failing = createScryfallClient({ fetch: never.fetch, sleep: async () => {} });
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
    const client = createScryfallClient({ fetch, minApiIntervalMs: 0 });
    await expect(fetchBulkListing(client, "default_cards")).rejects.toThrow(
      /^Scryfall bulk listing: jsonl_download_uri: /,
    );
  });
});

// The client's 100 ms gap, timed on Vitest's fake clock. That clock doesn't reach the
// client's own sleep (from node:timers/promises), so each client sleeps on it instead.
describe("Scryfall API requests' gap", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const sets = "https://api.scryfall.com/sets";
  const symbols = "https://api.scryfall.com/symbology";

  function timedClient(responses: (() => Response)[] = []) {
    const gaps: number[] = [];
    let lastSentAt: number | undefined;
    const client = createScryfallClient({
      fetch: async () => {
        if (lastSentAt !== undefined) gaps.push(Date.now() - lastSentAt);
        lastSentAt = Date.now();
        return (responses.shift() ?? (() => Response.json({ ok: true })))();
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    return { client, gaps };
  }

  it("keeps requests sent one after another 100 ms apart", async () => {
    const { client, gaps } = timedClient();
    const run = (async () => {
      for (const address of [url, sets, symbols]) await client.getJson(address);
    })();
    await vi.runAllTimersAsync();
    await run;
    expect(gaps).toEqual([100, 100]);
  });

  it("keeps requests sent at the same moment 100 ms apart", async () => {
    const { client, gaps } = timedClient();
    const run = Promise.all([url, sets, symbols].map((address) => client.getJson(address)));
    await vi.runAllTimersAsync();
    await run;
    expect(gaps).toEqual([100, 100]);
  });

  it("holds a waiting request through another's 429 lockout, then doesn't send it once a second 429 stops the job", async () => {
    const slowDown = () => new Response("slow down", { status: 429 });
    const { client, gaps } = timedClient([slowDown, slowDown]);
    const outcomes = Promise.all(
      [url, sets].map((address) =>
        client.getJson(address).then(
          () => "answered",
          (error: Error) => error.message,
        ),
      ),
    );
    await vi.runAllTimersAsync();
    const stop = `${url}: gave up after 2 tries (HTTP 429 again after waiting out the lockout)`;
    expect(await outcomes).toEqual([
      stop,
      `${sets}: not sent, an HTTP 429 stopped the job (${stop})`,
    ]);
    expect(gaps).toEqual([30_000]);
  });
});
