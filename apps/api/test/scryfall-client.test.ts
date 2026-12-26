import { once } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { connect, createServer, type AddressInfo, type LookupFunction } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchBulkListing, fetchSets } from "@/lib/scryfall/api";
import { createHttpClient, userAgent } from "@/lib/http-client";
import { scryfallPace } from "@/lib/http-client/scryfall-pace";
import { scryfallTransport } from "@/lib/http-client/scryfall-transport";
import { appVersion } from "@/lib/version";
import { fakeMachine, paceFolder, paceOn, type FakeMachine } from "./fake-machine";
import { fakeScryfall, PAPER_SETS } from "./scryfall-fixtures";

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
    expect(appVersion).toBe("0.5.12");
    expect(userAgent).toBe(
      "LocalCardboard/0.5.12 (+https://localcardboard.com; contact@localcardboard.com)",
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
  });

  const slowDown =
    (headers: Record<string, string> = {}) =>
    () =>
      new Response("slow down", { status: 429, headers });
  const ok = () => Response.json({ ok: true });
  const down = () => new Response("down", { status: 503 });

  // What one request answers, or the message it fails with, after `responses`.
  async function attempt(responses: (() => Response | Promise<Response>)[], now?: string) {
    const { fetch, calls } = scripted(responses);
    const { waited, sleep } = sleeps();
    const client = createHttpClient({ fetch, sleep });
    const clock = now && vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
    try {
      const answer = await client.getJson(url).then(
        (value) => ({ value }),
        (failed: Error) => ({ error: failed.message }),
      );
      return { ...answer, sends: calls.length, waited };
    } finally {
      if (clock) clock.mockRestore();
    }
  }

  it.each([
    ["waits out Scryfall's 30-second lockout before retrying a 429", [slowDown(), ok], 2, [30_000]],
    [
      "waits as long as Retry-After asks when that's longer than the lockout",
      [slowDown({ "Retry-After": "45" }), ok],
      2,
      [45_000],
    ],
    [
      "retries a 503 and a network error with growing waits",
      [down, () => Promise.reject(new TypeError("fetch failed")), ok],
      3,
      [1000, 2000],
    ],
  ])("%s", async (_, responses, sends, waited) => {
    expect(await attempt(responses)).toEqual({ value: { ok: true }, sends, waited });
  });

  it.each([
    [
      "stops at a second 429 instead of retrying through the lockout",
      [slowDown(), slowDown(), ok],
      `${url}: gave up after 2 tries (HTTP 429 again after waiting out the lockout)`,
      2,
      [30_000],
    ],
    [
      "stops instead of retrying early when Retry-After asks for more than a minute",
      [slowDown({ "Retry-After": "120" }), ok],
      `${url}: gave up after 1 try (HTTP 429, asked to wait 120 seconds, more than the 60 we allow)`,
      1,
      [],
    ],
    [
      "gives up after 3 retries",
      Array.from({ length: 5 }, () => down),
      `${url}: gave up after 4 tries (HTTP 503)`,
      4,
      [1000, 2000, 4000],
    ],
    ["doesn't retry a 404", [() => new Response("nope", { status: 404 })], "HTTP 404", 1, []],
  ])("%s", async (_, responses, error, sends, waited) => {
    expect(await attempt(responses)).toEqual({
      error: expect.stringContaining(error),
      sends,
      waited,
    });
  });

  it("stops at a 429 on a later request in the same run", async () => {
    const sets = "https://api.scryfall.com/sets";
    const { fetch, calls } = scripted([slowDown(), ok, slowDown(), ok]);
    const { waited, sleep } = sleeps();
    const client = createHttpClient({ fetch, sleep });
    expect(await client.getJson(url)).toEqual({ ok: true });
    await expect(client.getJson(sets)).rejects.toThrow(
      `${sets}: gave up after 1 try (HTTP 429 again after waiting out the lockout)`,
    );
    expect(calls).toHaveLength(3);
    expect(waited).toEqual([30_000]);
  });

  const afterFive503s = (retryAfter: string, now = "2026-11-28T12:00:00Z") =>
    attempt(
      Array.from(
        { length: 5 },
        () => () => new Response("down", { status: 503, headers: { "Retry-After": retryAfter } }),
      ),
      now,
    );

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
        { address: "0.0.0.0", family: 4 },
      ]);
    const socket = connect({ host: "api.scryfall.com", port, lookup, autoSelectFamily: true });
    const [refused] = await once(socket, "error");
    const { fetch } = scripted([
      () => Promise.reject(new TypeError("fetch failed", { cause: refused })),
    ]);
    await expect(createHttpClient({ fetch, maxRetries: 0 }).getJson(url)).rejects.toHaveProperty(
      "message",
      `${url}: gave up after 1 try (fetch failed: ` +
        `connect ECONNREFUSED 127.0.0.1:${port}; connect ECONNREFUSED 0.0.0.0:${port})`,
    );
  });

  it("sends nothing to Moxfield, and leaves the address out of the error", async () => {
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
      await client.download(file, join(dir, "a"), { sha256, maxBytes: 6 });
      expect(await readFile(join(dir, "a"), "utf8")).toBe("abcdef");
      expect(corrupt.calls).toHaveLength(2);

      const never = scripted(Array.from({ length: 4 }, () => () => new Response("abc")));
      const failing = createHttpClient({ fetch: never.fetch, sleep: async () => {} });
      await expect(failing.download(file, join(dir, "b"), { sha256, maxBytes: 6 })).rejects.toThrow(
        `gave up after 4 tries (SHA-256 ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad ` +
          `doesn't match the published ${sha256})`,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("stops a download that sends more than its listed size, and never writes past it", async () => {
    const file = "https://data.scryfall.io/default-cards/x.jsonl.gz";
    const dir = await mkdtemp(join(tmpdir(), "lcb-client-"));
    const path = join(dir, "a");
    const onDisk = async () => (await stat(path).catch(() => undefined))?.size ?? 0;
    // A body that never ends: each read hands over 4 more bytes. It waits until the bytes
    // it sent before are on disk, so a chunk that passes the cap would land there too.
    let sent = 0;
    const endless = () => {
      let given = 0;
      let stopped = false;
      return new Response(
        new ReadableStream({
          pull: async (body) => {
            while (given > 0 && !stopped && (await onDisk()) !== given) {
              await new Promise((done) => setImmediate(done));
            }
            if (stopped) return;
            given += 4;
            sent += 4;
            body.enqueue(new TextEncoder().encode("abcd"));
          },
          cancel: () => {
            stopped = true;
          },
        }),
      );
    };
    try {
      const flood = scripted(Array.from({ length: 4 }, () => endless));
      const client = createHttpClient({ fetch: flood.fetch, sleep: async () => {} });
      await expect(client.download(file, path, { bytes: 10 })).rejects.toThrow(
        `${file}: gave up after 4 tries (sent more than the 10 bytes the file may hold)`,
      );
      expect(flood.calls).toHaveLength(4);
      // Each try stops reading a few chunks past the cap, so a loose cap fails here too.
      expect(sent).toBeLessThanOrEqual(4 * 64);
      expect(await onDisk()).toBe(8);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("stops an MTGJSON download past its cap, and takes one of exactly the cap", async () => {
    const file = "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz";
    const sha256 = "bef57ec7f53a6d40beb640a780a639c83bc29ac8a9816f1fc6c5c6dcd93c4721"; // "abcdef"
    const dir = await mkdtemp(join(tmpdir(), "lcb-client-"));
    try {
      const over = scripted(Array.from({ length: 4 }, () => () => new Response("abcdefg")));
      const failing = createHttpClient({ fetch: over.fetch, sleep: async () => {} });
      await expect(failing.download(file, join(dir, "a"), { sha256, maxBytes: 6 })).rejects.toThrow(
        `${file}: gave up after 4 tries (sent more than the 6 bytes the file may hold)`,
      );
      expect((await stat(join(dir, "a"))).size).toBeLessThanOrEqual(6);

      const exact = scripted([() => new Response("abcdef")]);
      const client = createHttpClient({ fetch: exact.fetch, sleep: async () => {} });
      await client.download(file, join(dir, "b"), { sha256, maxBytes: 6 });
      expect(await readFile(join(dir, "b"), "utf8")).toBe("abcdef");

      // Multi-chunk stream with uppercase published SHA-256 and empty 0-byte download.
      const multi = scripted([
        () =>
          new Response(
            new ReadableStream({
              start(controller) {
                const enc = new TextEncoder();
                controller.enqueue(enc.encode("ab"));
                controller.enqueue(enc.encode("cd"));
                controller.enqueue(enc.encode("ef"));
                controller.close();
              },
            }),
          ),
        () => new Response(new Uint8Array(0)),
      ]);
      const multiClient = createHttpClient({ fetch: multi.fetch, sleep: async () => {} });
      await multiClient.download(file, join(dir, "c"), {
        sha256: sha256.toUpperCase(),
        maxBytes: 6,
      });
      expect(await readFile(join(dir, "c"), "utf8")).toBe("abcdef");
      await multiClient.download(file, join(dir, "empty"), {
        sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        maxBytes: 6,
      });
      expect((await stat(join(dir, "empty"))).size).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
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
