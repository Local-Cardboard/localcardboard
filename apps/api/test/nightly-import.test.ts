import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import type { ImportDb } from "@/db/staging";
import { NIGHTLY_FLAGS } from "@/imports/command";
import { runNightlyCli } from "@/imports/nightly";
import { createHttpClient, createScryfallRateLimitState, type HttpClient } from "@/lib/http-client";
import { isScryfall, type ScryfallPace } from "@/lib/http-client/scryfall-pace";
import { importPrices, type PriceCheckReport, type PriceImportOutcome } from "@/lib/mtgjson/import";
import {
  checkNightlyImports,
  runNightlyImports,
  type NightlyCheckDeps,
  type NightlyImportDeps,
} from "@/lib/nightly-import";
import type { CheckReport, ScryfallOutcome } from "@/lib/scryfall/import";
import type { RulingOutcome } from "@/lib/scryfall/rulings";
import type { SetSymbolOutcome } from "@/lib/scryfall/set-symbols";
import type { TagCheckReport, TagFileOutcome } from "@/lib/scryfall/tag-import";
import { fakeMtgjson } from "./mtgjson-fixtures";

// import-command.test.ts mocks @/db/import-client and @/db/publish-search when importing
// @/imports/command in the same unisolated Vitest worker.
afterAll(() => vi.resetModules());

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function fakeDb(): ImportDb {
  return {
    withSession: async () => {
      throw new Error("unused fake db");
    },
  };
}

function fakeClient(): HttpClient {
  return {
    getJson: async () => ({}),
    getText: async () => "",
    getResponse: async () => new Response(""),
    getBytes: async () => Buffer.alloc(0),
    download: async () => {},
  };
}

type SucceededScryfall = Extract<ScryfallOutcome, { status: "succeeded" }>;

const okScryfall = (overrides: Partial<SucceededScryfall> = {}): SucceededScryfall => ({
  status: "succeeded",
  fileUri: "https://data.scryfall.io/default-cards/default-cards.jsonl.gz",
  counts: {
    printings: { added: 10, changed: 2, markedMissing: 0, returned: 0 },
    sets: { added: 1, changed: 0, markedMissing: 0, returned: 0 },
    types: { "card-types": 19 },
    keywords: 42,
    digitalKept: 5,
    lines: 15,
    kept: 10,
    repeated: 0,
    digitalSkipped: 5,
    withoutTcgplayerProductId: 1,
    oddRecords: [],
    peakMemoryMb: 64,
  },
  ...overrides,
});

const okTagFile = (): TagFileOutcome => ({
  status: "succeeded",
  fileUri: "https://data.scryfall.io/oracle-tags/oracle-tags.jsonl.gz",
  counts: {
    lines: 5,
    tags: 5,
    taggings: 50,
    oddRecords: [],
    tagsAdded: 1,
    tagsChanged: 0,
    tagsRemoved: 0,
    taggingsAdded: 5,
    taggingsRemoved: 0,
    peakMemoryMb: 64,
  },
});

const okTags = () => ({ function: okTagFile(), art: okTagFile() });

const okRulings = (): RulingOutcome => ({
  status: "succeeded",
  fileUri: "https://data.scryfall.io/rulings/rulings.jsonl.gz",
  counts: {
    rulings: 100,
    oddRecords: [],
    cards: 40,
    cardsAdded: 2,
    cardsChanged: 1,
    cardsRemoved: 0,
    peakMemoryMb: 64,
  },
});

const okPrices = (): PriceImportOutcome => ({
  status: "succeeded",
  date: "2026-10-28",
  fileUri: "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz",
  counts: {
    identifierRows: 100,
    withoutScryfallId: 0,
    priceRows: 200,
    tcgplayerRows: 50,
    tcgplayerByFinish: { nonfoil: 30, foil: 18, etched: 2 },
    oddRecords: [],
    mtgjsonVersion: "5.3.0+20261028",
    cardRun: 1,
    notInCatalogue: 0,
    finishNotOnPrinting: 0,
    added: 5,
    changed: 3,
    redated: 42,
    keptFromBefore: 0,
    peakMemoryMb: 64,
  },
});

const okSetSymbols = (problems: { symbol: string; problem: string }[] = []): SetSymbolOutcome => ({
  status: "succeeded",
  counts: {
    wanted: 3,
    added: 3 - problems.length,
    changed: 0,
    problems,
    notAsked: 0,
    peakMemoryMb: 64,
  },
});

function baseDeps(overrides: Partial<NightlyImportDeps> = {}): NightlyImportDeps {
  return {
    connect: () => fakeDb(),
    createScryfallClient: () => fakeClient(),
    createMtgjsonClient: () => fakeClient(),
    createSetSymbolsClient: () => fakeClient(),
    importScryfall: async () => okScryfall(),
    importTagFiles: async () => okTags(),
    importRulings: async () => okRulings(),
    importPrices: async () => okPrices(),
    importSetSymbols: async () => okSetSymbols(),
    publishImports: async () => ({
      status: "published",
      revision: "3",
      refresh: "full",
      generation: "a".repeat(64),
      pending: false,
    }),
    ...overrides,
  };
}

describe("runNightlyImports DAG and isolation", () => {
  it("overlaps Wave 1 lanes and launches Wave 2 immediately when scryfall settles (before tags/rulings finish)", async () => {
    const started: string[] = [];
    const gates = {
      scryfall: deferred<ScryfallOutcome>(),
      tags: deferred<Record<"function" | "art", TagFileOutcome>>(),
      rulings: deferred<RulingOutcome>(),
      prices: deferred<PriceImportOutcome>(),
      setSymbols: deferred<SetSymbolOutcome>(),
    };

    const run = runNightlyImports({
      deps: baseDeps({
        importScryfall: async () => {
          started.push("scryfall");
          return gates.scryfall.promise;
        },
        importTagFiles: async () => {
          started.push("tags");
          return gates.tags.promise;
        },
        importRulings: async () => {
          started.push("rulings");
          return gates.rulings.promise;
        },
        importPrices: async () => {
          started.push("prices");
          return gates.prices.promise;
        },
        importSetSymbols: async () => {
          started.push("set-symbols");
          return gates.setSymbols.promise;
        },
      }),
    });

    await flush();
    // All three Wave 1 lanes start concurrently; neither Wave 2 lane has started yet.
    expect(started).toEqual(["scryfall", "tags", "rulings"]);

    // Resolve scryfall ONLY; tags and rulings are still in flight.
    gates.scryfall.resolve(okScryfall());
    await flush();
    // Both Wave 2 lanes start immediately without waiting for tags or rulings.
    expect(started).toEqual(["scryfall", "tags", "rulings", "prices", "set-symbols"]);

    gates.prices.resolve(okPrices());
    gates.setSymbols.resolve(okSetSymbols());
    gates.tags.resolve(okTags());
    gates.rulings.resolve(okRulings());

    const result = await run;
    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
    expect(result.publish).toBeUndefined();
  });

  it("gives every concurrent lane its own ImportDb handle and isolates MTGJSON & set-symbols HTTP clients", async () => {
    const dbs: ImportDb[] = [];
    const clients = new Map<string, HttpClient>();
    const scryfallClient = fakeClient();
    const mtgjsonClient = fakeClient();
    const setSymbolsClient = fakeClient();

    await runNightlyImports({
      deps: baseDeps({
        connect: () => {
          const db = fakeDb();
          dbs.push(db);
          return db;
        },
        createScryfallClient: () => scryfallClient,
        createMtgjsonClient: () => mtgjsonClient,
        createSetSymbolsClient: () => setSymbolsClient,
        importScryfall: async ({ db, client }) => {
          clients.set("scryfall", client);
          expect(dbs).toContain(db);
          return okScryfall();
        },
        importTagFiles: async ({ client }) => {
          clients.set("tags", client);
          return okTags();
        },
        importRulings: async ({ client }) => {
          clients.set("rulings", client);
          return okRulings();
        },
        importPrices: async ({ client }) => {
          clients.set("prices", client);
          return okPrices();
        },
        importSetSymbols: async ({ client }) => {
          clients.set("set-symbols", client);
          return okSetSymbols();
        },
      }),
    });

    // Five distinct ImportDb instances so runImport's per-handle WeakMap never serializes lanes.
    expect(dbs).toHaveLength(5);
    expect(new Set(dbs).size).toBe(5);

    // Wave 1 Scryfall lanes share the Scryfall client; prices & set-symbols each get dedicated ones.
    expect(clients.get("scryfall")).toBe(scryfallClient);
    expect(clients.get("tags")).toBe(scryfallClient);
    expect(clients.get("rulings")).toBe(scryfallClient);
    expect(clients.get("prices")).toBe(mtgjsonClient);
    expect(clients.get("set-symbols")).toBe(setSymbolsClient);
    expect(mtgjsonClient).not.toBe(scryfallClient);
    expect(setSymbolsClient).not.toBe(scryfallClient);
  });

  it("configures the default set-symbols client to block non-Scryfall hosts", async () => {
    let seenSetSymbolsClient: HttpClient | undefined;
    await runNightlyImports({
      deps: {
        ...baseDeps(),
        createSetSymbolsClient: undefined,
        importSetSymbols: async ({ client }) => {
          seenSetSymbolsClient = client;
          return okSetSymbols();
        },
      },
    });
    expect(seenSetSymbolsClient).toBeDefined();
    await expect(
      seenSetSymbolsClient!.getResponse("https://example.com/set.svg", "image/svg+xml"),
    ).rejects.toThrow(/blocked by allowed host check/);
  });

  it("isolates a failed scryfall lane: Wave 2 still runs, other sources commit, and result.ok is false", async () => {
    const ran: string[] = [];
    const result = await runNightlyImports({
      deps: baseDeps({
        importScryfall: async () => {
          ran.push("scryfall");
          return {
            status: "failed",
            error: "safety brake: cards dropped",
            counts: { peakMemoryMb: 1 },
          };
        },
        importTagFiles: async () => {
          ran.push("tags");
          return okTags();
        },
        importRulings: async () => {
          ran.push("rulings");
          return okRulings();
        },
        importPrices: async () => {
          ran.push("prices");
          return okPrices();
        },
        importSetSymbols: async () => {
          ran.push("set-symbols");
          return okSetSymbols();
        },
      }),
    });

    expect(new Set(ran)).toEqual(new Set(["scryfall", "tags", "rulings", "prices", "set-symbols"]));
    expect(result.ok).toBe(false);
    expect(result.prices.outcome.status).toBe("succeeded");
    expect(result.tags.outcome.function.status).toBe("succeeded");
    expect(result.rulings.outcome.status).toBe("succeeded");
    expect(result.setSymbols.outcome.status).toBe("succeeded");
    expect(result.failures).toEqual(["scryfall: safety brake: cards dropped"]);
  });

  it("catches an unexpected throw from scryfall and still runs Wave 2", async () => {
    const ran: string[] = [];
    const result = await runNightlyImports({
      deps: baseDeps({
        importScryfall: async () => {
          ran.push("scryfall");
          throw new Error("connection refused");
        },
        importPrices: async () => {
          ran.push("prices");
          return okPrices();
        },
        importSetSymbols: async () => {
          ran.push("set-symbols");
          return okSetSymbols();
        },
      }),
    });

    expect(ran).toEqual(["scryfall", "prices", "set-symbols"]);
    expect(result.ok).toBe(false);
    expect(result.scryfall.outcome).toMatchObject({
      status: "failed",
      error: "connection refused",
    });
    expect(result.prices.outcome.status).toBe("succeeded");
    expect(result.setSymbols.outcome.status).toBe("succeeded");
  });

  it("stops Scryfall tags and set-symbols after a Scryfall HTTP 429 lockout while keeping MTGJSON prices running", async () => {
    const fetchedUrls: string[] = [];
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.includes("scryfall.com") || url.includes("scryfall.io")) {
        return new Response("slow down", { status: 429 });
      }
      if (url.includes("mtgjson.com")) return Response.json({ ok: true });
      return new Response("unexpected", { status: 404 });
    };

    const result = await runNightlyImports({
      deps: baseDeps({
        createScryfallClient: (rateLimit) =>
          createHttpClient({
            fetch: fakeFetch,
            sleep: async () => {},
            scryfallRateLimit: rateLimit,
          }),
        createSetSymbolsClient: (rateLimit) =>
          createHttpClient({
            fetch: fakeFetch,
            sleep: async () => {},
            allowUrl: isScryfall,
            scryfallTimeoutMs: 20_000,
            scryfallRateLimit: rateLimit,
          }),
        createMtgjsonClient: () => createHttpClient({ fetch: fakeFetch, sleep: async () => {} }),
        importScryfall: async ({ client }) => {
          try {
            await client.getJson("https://api.scryfall.com/bulk-data/default_cards");
            return okScryfall();
          } catch (error) {
            return {
              status: "failed",
              error: error instanceof Error ? error.message : String(error),
              counts: { peakMemoryMb: 1 },
            };
          }
        },
        importTagFiles: async ({ client }) => {
          try {
            await client.getJson("https://api.scryfall.com/bulk-data/oracle_tags");
            return okTags();
          } catch (error) {
            const failed = {
              status: "failed" as const,
              error: error instanceof Error ? error.message : String(error),
              counts: { peakMemoryMb: 1 },
            };
            return { function: failed, art: failed };
          }
        },
        importSetSymbols: async ({ client }) => {
          try {
            await client.getResponse("https://svgs.scryfall.io/sets/neo.svg?1", "image/svg+xml");
            return okSetSymbols();
          } catch (error) {
            return {
              status: "failed",
              error: error instanceof Error ? error.message : String(error),
              counts: { peakMemoryMb: 1 },
            };
          }
        },
        importPrices: async ({ client }) => {
          // Must succeed on its own dedicated HttpClient even though Scryfall is locked out by 429.
          const payload = (await client.getJson("https://mtgjson.com/api/v5/Meta.json")) as {
            ok: boolean;
          };
          expect(payload.ok).toBe(true);
          return okPrices();
        },
      }),
    });

    expect(result.ok).toBe(false);
    expect(result.scryfall.outcome.status).toBe("failed");
    if (result.scryfall.outcome.status === "failed") {
      expect(result.scryfall.outcome.error).toContain("HTTP 429");
    }
    expect(result.tags.outcome.function.status).toBe("failed");
    expect(result.setSymbols.outcome.status).toBe("failed");
    if (result.setSymbols.outcome.status === "failed") {
      expect(result.setSymbols.outcome.error).toContain("not sent, an HTTP 429 stopped the job");
    }
    expect(fetchedUrls.filter((url) => url.includes("svgs.scryfall.io"))).toEqual([]);
    expect(result.prices.outcome.status).toBe("succeeded");
  });

  it("shares first-429 state so a subsequent 429 on set-symbols stops immediately instead of retrying", async () => {
    let scryfallCalls = 0;
    let symbolCalls = 0;
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("api.scryfall.com")) {
        scryfallCalls += 1;
        return scryfallCalls === 1
          ? new Response("slow down", { status: 429 })
          : Response.json({ ok: true });
      }
      if (url.includes("svgs.scryfall.io")) {
        symbolCalls += 1;
        return new Response("slow down again", { status: 429 });
      }
      return new Response("unexpected", { status: 404 });
    };

    const result = await runNightlyImports({
      deps: baseDeps({
        createScryfallClient: (rateLimit) =>
          createHttpClient({
            fetch: fakeFetch,
            sleep: async () => {},
            scryfallRateLimit: rateLimit,
          }),
        createSetSymbolsClient: (rateLimit) =>
          createHttpClient({
            fetch: fakeFetch,
            sleep: async () => {},
            allowUrl: isScryfall,
            scryfallTimeoutMs: 20_000,
            scryfallRateLimit: rateLimit,
          }),
        importScryfall: async ({ client }) => {
          await client.getJson("https://api.scryfall.com/bulk-data/default_cards");
          return okScryfall();
        },
        importSetSymbols: async ({ client }) => {
          try {
            await client.getResponse("https://svgs.scryfall.io/sets/neo.svg?1", "image/svg+xml");
            return okSetSymbols();
          } catch (error) {
            return {
              status: "failed",
              error: error instanceof Error ? error.message : String(error),
              counts: { peakMemoryMb: 1 },
            };
          }
        },
      }),
    });

    expect(scryfallCalls).toBe(2);
    expect(symbolCalls).toBe(1);
    expect(result.ok).toBe(false);
    expect(result.setSymbols.outcome.status).toBe("failed");
    if (result.setSymbols.outcome.status === "failed") {
      expect(result.setSymbols.outcome.error).toContain(
        "HTTP 429 again after waiting out the lockout",
      );
    }
  });

  it("marks ok=false when set-symbols finishes with partial symbol problems", async () => {
    const result = await runNightlyImports({
      deps: baseDeps({
        importSetSymbols: async () => okSetSymbols([{ symbol: "neo", problem: "HTTP 404" }]),
      }),
    });

    expect(result.ok).toBe(false);
    expect(result.setSymbols.outcome.status).toBe("succeeded");
    expect(result.failures).toEqual(["set-symbols: 1 symbols not read, 0 not asked for"]);
  });

  it("forwards --force and --allow-missing to every lane that accepts them", async () => {
    const seen: Record<string, unknown> = {};
    await runNightlyImports({
      force: true,
      allowMissing: true,
      deps: baseDeps({
        importScryfall: async ({ force, allowMissing }) => {
          seen.scryfall = { force, allowMissing };
          return okScryfall();
        },
        importTagFiles: async ({ force, allowMissing }) => {
          seen.tags = { force, allowMissing };
          return okTags();
        },
        importRulings: async ({ force, allowMissing }) => {
          seen.rulings = { force, allowMissing };
          return okRulings();
        },
        importPrices: async ({ force, allowMissing }) => {
          seen.prices = { force, allowMissing };
          return okPrices();
        },
        importSetSymbols: async ({ force }) => {
          seen.setSymbols = { force };
          return okSetSymbols();
        },
      }),
    });

    expect(seen).toEqual({
      scryfall: { force: true, allowMissing: true },
      tags: { force: true, allowMissing: true },
      rulings: { force: true, allowMissing: true },
      prices: { force: true, allowMissing: true },
      setSymbols: { force: true },
    });
  });

  it("skips publish by default, and with publish=true calls publishImports once right after {scryfall, prices, tags} settle", async () => {
    const publishDefault = vi.fn(async () => undefined);
    const defaultResult = await runNightlyImports({
      deps: baseDeps({ publishImports: publishDefault }),
    });
    expect(defaultResult.ok).toBe(true);
    expect(publishDefault).not.toHaveBeenCalled();

    const events: string[] = [];
    const gates = {
      scryfall: deferred<ScryfallOutcome>(),
      tags: deferred<Record<"function" | "art", TagFileOutcome>>(),
      rulings: deferred<RulingOutcome>(),
      prices: deferred<PriceImportOutcome>(),
      setSymbols: deferred<SetSymbolOutcome>(),
    };
    const publishMock = vi.fn(async () => {
      events.push("publish");
      return {
        status: "published" as const,
        revision: "9",
        refresh: "full" as const,
        generation: "b".repeat(64),
        pending: false,
      };
    });

    const run = runNightlyImports({
      publish: true,
      deps: baseDeps({
        importScryfall: () => gates.scryfall.promise.then((r) => (events.push("scryfall"), r)),
        importTagFiles: () => gates.tags.promise.then((r) => (events.push("tags"), r)),
        importRulings: () => gates.rulings.promise.then((r) => (events.push("rulings"), r)),
        importPrices: () => gates.prices.promise.then((r) => (events.push("prices"), r)),
        importSetSymbols: () =>
          gates.setSymbols.promise.then((r) => (events.push("set-symbols"), r)),
        publishImports: publishMock,
      }),
    });

    gates.scryfall.resolve(okScryfall());
    await flush();
    expect(publishMock).not.toHaveBeenCalled();

    gates.prices.resolve(okPrices());
    await flush();
    expect(publishMock).not.toHaveBeenCalled();

    // Once tags settles too, publish starts immediately without waiting for rulings or set-symbols.
    gates.tags.resolve(okTags());
    await flush();
    expect(publishMock).toHaveBeenCalledTimes(1);
    expect(publishMock).toHaveBeenCalledWith(undefined, { allowFull: true });
    expect(events).toEqual(["scryfall", "prices", "tags", "publish"]);

    gates.rulings.resolve(okRulings());
    gates.setSymbols.resolve(okSetSymbols());
    const result = await run;
    expect(result.ok).toBe(true);
    expect(result.publish).toMatchObject({ status: "succeeded" });
  });

  it("skips publishImports when all search-affecting sources failed, and fails cleanly if publishImports throws", async () => {
    const failed = { status: "failed" as const, error: "boom", counts: { peakMemoryMb: 1 } };
    const publishSkipped = vi.fn(async () => undefined);
    const skippedResult = await runNightlyImports({
      publish: true,
      deps: baseDeps({
        importScryfall: async () => failed,
        importTagFiles: async () => ({ function: failed, art: failed }),
        importPrices: async () => failed,
        publishImports: publishSkipped,
      }),
    });
    expect(publishSkipped).not.toHaveBeenCalled();
    expect(skippedResult.publish).toEqual({
      status: "skipped",
      durationMs: 0,
      reason: "no search source committed",
    });
    expect(skippedResult.ok).toBe(false);

    const unconfiguredPublish = await runNightlyImports({
      publish: true,
      deps: baseDeps({ publishImports: async () => undefined }),
    });
    expect(unconfiguredPublish.ok).toBe(true);
    expect(unconfiguredPublish.publish).toMatchObject({
      status: "skipped",
      reason: "search daemon is not configured",
    });

    const brokenPublish = await runNightlyImports({
      publish: true,
      deps: baseDeps({
        publishImports: async () => {
          throw new Error("reload refused");
        },
      }),
    });
    expect(brokenPublish.ok).toBe(false);
    expect(brokenPublish.publish).toMatchObject({ status: "failed", error: "reload refused" });
    expect(brokenPublish.failures).toEqual(["publish: reload refused"]);
  });

  it("still calls publishImports once when scryfall is unchanged (saveUnchanged can update sets/types) or when one tag file succeeded", async () => {
    const failed = { status: "failed" as const, error: "tag err", counts: { peakMemoryMb: 1 } };
    const publishUnchanged = vi.fn(async () => ({ status: "idle" as const }));
    const unchangedScryfall: ScryfallOutcome = {
      status: "unchanged",
      fileUri: "https://data.scryfall.io/default-cards/default-cards.jsonl.gz",
      counts: {
        printings: null,
        sets: { added: 0, changed: 1, markedMissing: 0, returned: 0 },
        types: { "card-types": 19 },
        peakMemoryMb: 64,
      },
    };
    const unchangedResult = await runNightlyImports({
      publish: true,
      deps: baseDeps({
        importScryfall: async () => unchangedScryfall,
        importPrices: async () => ({
          status: "unchanged",
          date: "2026-10-28",
          fileUri: "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz",
          counts: { peakMemoryMb: 64 },
        }),
        importTagFiles: async () => ({
          function: { status: "unchanged", counts: { peakMemoryMb: 64 } },
          art: { status: "unchanged", counts: { peakMemoryMb: 64 } },
        }),
        publishImports: publishUnchanged,
      }),
    });
    expect(unchangedResult.ok).toBe(true);
    expect(publishUnchanged).toHaveBeenCalledTimes(1);

    const publishPartialTag = vi.fn(async () => ({ status: "idle" as const }));
    const partialTagResult = await runNightlyImports({
      publish: true,
      deps: baseDeps({
        importScryfall: async () => failed,
        importPrices: async () => failed,
        importTagFiles: async () => ({ function: failed, art: okTagFile() }),
        publishImports: publishPartialTag,
      }),
    });
    expect(partialTagResult.ok).toBe(false);
    expect(publishPartialTag).toHaveBeenCalledTimes(1);
    expect(partialTagResult.failures).toContain("Oracle Tags: tag err");
  });
});

describe("checkNightlyImports (--check)", () => {
  const scryfallReport: CheckReport = {
    fileUri: "https://data.scryfall.io/default-cards/default-cards.jsonl.gz",
    fileUpdatedAt: "2026-10-28T09:00:00Z",
    compressedBytes: 1234,
    lines: 10,
    kept: 8,
    repeated: 0,
    digitalSkipped: 2,
    withoutTcgplayerProductId: 1,
    oddRecords: [],
    sets: 3,
    types: { "card-types": 19 },
    setsNotListed: [],
    peakMemoryMb: 32,
  };
  const tagReport: TagCheckReport = {
    function: {
      fileUri: "https://data.scryfall.io/oracle-tags/oracle-tags.jsonl.gz",
      fileUpdatedAt: "2026-10-28T21:00:00Z",
      compressedBytes: 500,
      tags: 5,
      taggings: 50,
      oddRecords: [],
    },
    art: {
      fileUri: "https://data.scryfall.io/art-tags/art-tags.jsonl.gz",
      fileUpdatedAt: "2026-10-28T21:00:00Z",
      compressedBytes: 600,
      tags: 6,
      taggings: 60,
      oddRecords: [],
    },
    peakMemoryMb: 32,
  };
  const rulingReport = {
    fileUri: "https://data.scryfall.io/rulings/rulings.jsonl.gz",
    compressedBytes: 400,
    rulings: 99,
    oddRecords: [],
    peakMemoryMb: 32,
  };
  const priceReport: PriceCheckReport = {
    date: "2026-10-28",
    version: "5.3.0+20261028",
    identifierRows: 100,
    withoutScryfallId: 0,
    priceRows: 200,
    tcgplayerRows: 50,
    tcgplayerByFinish: { nonfoil: 30, foil: 18, etched: 2 },
    oddRecords: [],
    peakMemoryMb: 32,
  };

  function checkDeps(overrides: Partial<NightlyCheckDeps> = {}): NightlyCheckDeps {
    return {
      createScryfallClient: () => fakeClient(),
      createMtgjsonClient: () => fakeClient(),
      checkScryfall: async () => scryfallReport,
      checkTags: async () => tagReport,
      checkRulings: async () => rulingReport,
      checkPrices: async () => priceReport,
      ...overrides,
    };
  }

  it("checks all remote sources concurrently and isolates check failures", async () => {
    const ok = await checkNightlyImports(checkDeps());
    expect(ok.ok).toBe(true);
    expect(ok.failures).toEqual([]);

    const partial = await checkNightlyImports(
      checkDeps({
        checkPrices: async () => {
          throw new Error("MTGJSON 503");
        },
      }),
    );
    expect(partial.ok).toBe(false);
    expect(partial.scryfall.status).toBe("ok");
    expect(partial.tags.status).toBe("ok");
    expect(partial.rulings.status).toBe("ok");
    expect(partial.prices).toMatchObject({ status: "failed", error: "MTGJSON 503" });
    expect(partial.failures).toEqual(["prices: MTGJSON 503"]);
  });
});

describe("nightly CLI and usage comment", () => {
  let out: string[];
  let err: string[];
  const savedExitCode = process.exitCode;

  beforeEach(() => {
    out = [];
    err = [];
    process.exitCode = undefined;
    vi.spyOn(console, "log").mockImplementation((line: string) => void out.push(line));
    vi.spyOn(console, "warn").mockImplementation((line: string) => void err.push(`warn ${line}`));
    vi.spyOn(console, "error").mockImplementation((line: string) => void err.push(`error ${line}`));
  });

  afterEach(() => {
    process.exitCode = savedExitCode;
    vi.restoreAllMocks();
  });

  it("opens src/imports/nightly.ts with a usage comment matching import-command conventions", () => {
    const lines = readFileSync("src/imports/nightly.ts", "utf8").split("\n");
    const usage = lines
      .slice(
        0,
        lines.findIndex((line) => !line.startsWith("//")),
      )
      .join("\n");
    expect(usage).toContain("npm run import:nightly");
    for (const flag of Object.keys(NIGHTLY_FLAGS).map((name) => `--${name}`)) {
      expect(usage).toMatch(new RegExp(`import:nightly -- .*${flag}`));
    }
    expect(usage).toMatch(/import:nightly -- .*--publish/);
  });

  it("prints timing, warnings, elapsed ms, peak memory, and sets exitCode=1 on problems", async () => {
    await runNightlyCli(["--publish"], {
      deps: baseDeps({
        importScryfall: async () =>
          okScryfall({
            counts: {
              ...okScryfall().counts,
              brakeOverridden: [{ what: "printings", wouldGo: 1, outOf: 10 }],
              oddRecords: [{ file: "default-cards.jsonl", line: 2, problem: "not valid JSON" }],
            },
          }),
        importSetSymbols: async () => okSetSymbols([{ symbol: "m11", problem: "HTTP 404" }]),
      }),
    });

    expect(process.exitCode).toBe(1);
    expect(out.some((line) => line.includes("import:nightly: scryfall succeeded"))).toBe(true);
    expect(out.some((line) => line.startsWith("searchd:publish:"))).toBe(true);
    expect(out.some((line) => /^\s+elapsed\s+\d+ ms$/.test(line))).toBe(true);
    expect(out.some((line) => /^\s+peak memory\s+\d+ MB$/.test(line))).toBe(true);
    expect(err.some((line) => line.includes("default-cards.jsonl line 2: not valid JSON"))).toBe(
      true,
    );
    expect(err.some((line) => line.includes("--allow-missing let 1 of 10 printings"))).toBe(true);
    expect(err.some((line) => line.includes("m11: HTTP 404"))).toBe(true);
  });

  it("reports --publish as skipped when the search daemon is not configured", async () => {
    await runNightlyCli(["--publish"], {
      deps: baseDeps({ publishImports: async () => undefined }),
    });

    expect(process.exitCode).toBeUndefined();
    expect(out.some((line) => line.includes("skipped (search daemon is not configured)"))).toBe(
      true,
    );
    expect(out.some((line) => line.startsWith("searchd:publish:"))).toBe(false);
    expect(out.some((line) => line.includes("publish") && line.includes("succeeded"))).toBe(false);
  });

  it("runs --check dry-run mode without connecting and refuses unknown flags", async () => {
    const connect = vi.fn(() => fakeDb());
    await runNightlyCli(["--check"], {
      deps: baseDeps({ connect }),
      checkDeps: {
        createScryfallClient: () => fakeClient(),
        createMtgjsonClient: () => fakeClient(),
        checkScryfall: async () => ({
          fileUri: "https://data.scryfall.io/default-cards/default-cards.jsonl.gz",
          fileUpdatedAt: "2026-10-28T09:00:00Z",
          compressedBytes: 100,
          lines: 1,
          kept: 1,
          repeated: 0,
          digitalSkipped: 0,
          withoutTcgplayerProductId: 0,
          oddRecords: [],
          sets: 1,
          types: { "card-types": 1 },
          setsNotListed: [],
          peakMemoryMb: 10,
        }),
        checkTags: async () => ({
          function: {
            fileUri: "https://data.scryfall.io/oracle-tags/oracle-tags.jsonl.gz",
            fileUpdatedAt: "2026-10-28T21:00:00Z",
            compressedBytes: 100,
            tags: 1,
            taggings: 1,
            oddRecords: [],
          },
          art: {
            fileUri: "https://data.scryfall.io/art-tags/art-tags.jsonl.gz",
            fileUpdatedAt: "2026-10-28T21:00:00Z",
            compressedBytes: 100,
            tags: 1,
            taggings: 1,
            oddRecords: [],
          },
          peakMemoryMb: 10,
        }),
        checkRulings: async () => ({
          fileUri: "https://data.scryfall.io/rulings/rulings.jsonl.gz",
          compressedBytes: 100,
          rulings: 1,
          oddRecords: [],
          peakMemoryMb: 10,
        }),
        checkPrices: async () => ({
          date: "2026-10-28",
          version: "5.3.0",
          identifierRows: 1,
          withoutScryfallId: 0,
          priceRows: 1,
          tcgplayerRows: 1,
          tcgplayerByFinish: { nonfoil: 1, foil: 0, etched: 0 },
          oddRecords: [],
          peakMemoryMb: 10,
        }),
      },
    });
    expect(connect).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
    expect(out[0]).toBe("import:nightly --check (nothing written)");

    out = [];
    err = [];
    await runNightlyCli(["--bogus"]);
    expect(process.exitCode).toBe(1);
    expect(err).toEqual([expect.stringMatching(/^error import:nightly: Unknown option '--bogus'/)]);
  });
});

describe("importPrices parallel download cleanup", () => {
  it("keeps the temporary download folder until all sibling downloads settle after a failure", async () => {
    const fake = fakeMtgjson();
    const siblingGate = deferred<void>();
    const siblingsWaiting = deferred<void>();
    const cardIdsFailed = deferred<void>();
    let waitingCount = 0;

    const delayedFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("cardIdentifiers.csv.gz.sha256")) {
        cardIdsFailed.resolve();
        return new Response("missing", { status: 404 });
      }
      if (url.endsWith("tokenIdentifiers.csv.gz") || url.endsWith("cardPrices.csv.gz")) {
        waitingCount += 1;
        if (waitingCount === 2) siblingsWaiting.resolve();
        await siblingGate.promise;
      }
      return fake.fetch(input, init);
    };

    const realClient = createHttpClient({ fetch: delayedFetch, sleep: async () => {} });
    let tempFolder: string | undefined;
    let completedSiblingWrites = 0;
    const watchedClient: HttpClient = {
      ...realClient,
      async download(url, path, expected) {
        if (url.endsWith(".csv.gz")) tempFolder = dirname(path);
        await realClient.download(url, path, expected);
        if (url.endsWith(".csv.gz")) {
          expect(existsSync(path)).toBe(true);
          completedSiblingWrites += 1;
        }
      },
    };

    const stubDb: ImportDb = {
      withSession: async (work) => {
        const db = {
          execute: async () => ({ rows: [{ at: new Date().toISOString() }] }),
          insert: () => ({
            values: () => ({
              returning: async () => [{ id: 1 }],
            }),
          }),
        } as unknown as Db;
        return work(db, async () => {});
      },
    };

    let settled = false;
    const run = importPrices({ db: stubDb, client: watchedClient, force: true }).finally(() => {
      settled = true;
    });

    await Promise.all([cardIdsFailed.promise, siblingsWaiting.promise]);
    await flush();

    // Even after cardIdentifiers failed, cleanup must wait for the two in-flight siblings.
    expect(settled).toBe(false);
    expect(tempFolder).toBeDefined();
    expect(existsSync(tempFolder!)).toBe(true);

    siblingGate.resolve();
    const outcome = await run;

    expect(outcome.status).toBe("failed");
    if (outcome.status === "failed") {
      expect(outcome.error).toContain("HTTP 404");
    }
    expect(completedSiblingWrites).toBe(2);
    expect(existsSync(tempFolder!)).toBe(false);
  });
});

describe("shared Scryfall 429 lockout concurrency and cleanup edge cases", () => {
  const apiUrl = "https://api.scryfall.com/bulk-data/default_cards";
  const tagsUrl = "https://api.scryfall.com/bulk-data/oracle_tags";
  const symbolUrl = "https://svgs.scryfall.io/sets/neo.svg?1";
  const hopUrl = "https://example.com/scryfall-hop";

  it("serializes overlapping requests across clients sharing rate-limit state and blocks queued symbol requests on lockout", async () => {
    const rateLimit = createScryfallRateLimitState();
    const firstEntered = deferred<void>();
    const releaseFirst = deferred<void>();
    const fetchedUrls: string[] = [];

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url === apiUrl && fetchedUrls.length === 1) {
        firstEntered.resolve();
        await releaseFirst.promise;
      }
      return new Response("slow down", { status: 429 });
    };

    const scryfallClient = createHttpClient({
      fetch: fakeFetch,
      sleep: async () => {},
      scryfallRateLimit: rateLimit,
    });
    const setSymbolsClient = createHttpClient({
      fetch: fakeFetch,
      sleep: async () => {},
      allowUrl: isScryfall,
      scryfallTimeoutMs: 20_000,
      scryfallRateLimit: rateLimit,
    });

    const apiPromise = scryfallClient.getJson(apiUrl);
    await firstEntered.promise;

    // Fire symbol request concurrently while apiPromise is in flight; shared queue holds it.
    const symbolPromise = setSymbolsClient.getResponse(symbolUrl, "image/svg+xml");
    await flush();
    expect(fetchedUrls).toEqual([apiUrl]);

    releaseFirst.resolve();
    await expect(apiPromise).rejects.toThrow("HTTP 429 again after waiting out the lockout");
    await expect(symbolPromise).rejects.toThrow("not sent, an HTTP 429 stopped the job");
    expect(fetchedUrls.filter((url) => url === symbolUrl)).toEqual([]);
  });

  it("takes a fresh symbol turn without spending a retry when a redirect starts a cooldown", async () => {
    const rateLimit = createScryfallRateLimitState();
    const waiting = deferred();
    const turn = deferred();
    const pausing = deferred();
    const publishPause = deferred();
    let apiCalls = 0;
    const api = createHttpClient({
      scryfallRateLimit: rateLimit,
      fetch: async (input) => {
        if (String(input) === hopUrl) return Response.redirect(apiUrl);
        return ++apiCalls === 1 ? new Response(null, { status: 429 }) : new Response("ok");
      },
      scryfallPace: {
        send: (request) => request(),
        async pause() {
          pausing.resolve();
          await publishPause.promise;
        },
      },
      sleep: async () => {},
    });
    let turns = 0;
    let releases = 0;
    let sent = 0;
    const symbols = createHttpClient({
      scryfallRateLimit: rateLimit,
      maxRetries: 1,
      beforeScryfallConnect: async () => () => {
        releases++;
      },
      scryfallPace: {
        async send(request) {
          turns++;
          waiting.resolve();
          await turn.promise;
          return request();
        },
        async pause() {},
      },
      fetch: async () => (++sent === 1 ? new Response(null, { status: 503 }) : new Response("svg")),
      sleep: async () => {},
    });

    const symbol = symbols.getText(symbolUrl);
    await waiting.promise;
    const redirected = api.getText(hopUrl);
    await pausing.promise;
    // The first turn opens before the machine-wide pause marker is visible.
    turn.resolve();
    await flush();
    expect({ turns, releases, sent }).toEqual({ turns: 1, releases: 1, sent: 0 });

    publishPause.resolve();
    expect(await Promise.all([redirected, symbol])).toEqual(["ok", "svg"]);
    expect({ turns, releases, sent }).toEqual({ turns: 3, releases: 3, sent: 2 });
  });

  it("aborts a symbol request waiting on a pacing turn when a second 429 locks out the shared state", async () => {
    const rateLimit = createScryfallRateLimitState();
    const symbolTurnWaiting = deferred<void>();
    const releaseSymbolTurn = deferred<void>();
    const symbolFetches: string[] = [];

    const symbolPace: ScryfallPace = {
      async send(request) {
        symbolTurnWaiting.resolve();
        await releaseSymbolTurn.promise;
        return request();
      },
      async pause() {},
    };

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === hopUrl) {
        return new Response(null, { status: 302, headers: { location: apiUrl } });
      }
      if (url === apiUrl) return new Response("slow down", { status: 429 });
      if (url === symbolUrl) {
        symbolFetches.push(url);
        return new Response("<svg></svg>", { headers: { "Content-Type": "image/svg+xml" } });
      }
      return new Response("unexpected", { status: 404 });
    };

    const scryfallClient = createHttpClient({
      fetch: fakeFetch,
      sleep: async () => {},
      scryfallRateLimit: rateLimit,
    });
    const setSymbolsClient = createHttpClient({
      fetch: fakeFetch,
      sleep: async () => {},
      allowUrl: isScryfall,
      scryfallTimeoutMs: 20_000,
      scryfallPace: symbolPace,
      scryfallRateLimit: rateLimit,
    });

    const symbolPromise = setSymbolsClient.getResponse(symbolUrl, "image/svg+xml");
    await symbolTurnWaiting.promise;

    // While setSymbolsClient is parked waiting for its pacing turn, scryfallClient hits two 429s
    // via a redirect hop into Scryfall, tripping the shared lockout.
    await expect(scryfallClient.getJson(hopUrl)).rejects.toThrow(
      "HTTP 429 again after waiting out the lockout",
    );

    releaseSymbolTurn.resolve();
    await expect(symbolPromise).rejects.toThrow("not sent, an HTTP 429 stopped the job");
    expect(symbolFetches).toEqual([]);
  });

  it("aborts a symbol request sleeping between retries when a second 429 locks out the shared state", async () => {
    const rateLimit = createScryfallRateLimitState();
    const symbolSleeping = deferred<void>();
    const releaseSleep = deferred<void>();
    let symbolFetches = 0;

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === hopUrl) {
        return new Response(null, { status: 302, headers: { location: apiUrl } });
      }
      if (url === apiUrl) return new Response("slow down", { status: 429 });
      if (url === symbolUrl) {
        symbolFetches += 1;
        return new Response("temporary outage", { status: 503 });
      }
      return new Response("unexpected", { status: 404 });
    };

    const scryfallClient = createHttpClient({
      fetch: fakeFetch,
      sleep: async () => {},
      scryfallRateLimit: rateLimit,
    });
    const setSymbolsClient = createHttpClient({
      fetch: fakeFetch,
      sleep: async () => {
        symbolSleeping.resolve();
        await releaseSleep.promise;
      },
      allowUrl: isScryfall,
      scryfallTimeoutMs: 20_000,
      scryfallRateLimit: rateLimit,
    });

    const symbolPromise = setSymbolsClient.getResponse(symbolUrl, "image/svg+xml");
    await symbolSleeping.promise;
    expect(symbolFetches).toBe(1);

    // While setSymbolsClient sleeps before retrying its 503, scryfallClient trips the 429 lockout.
    await expect(scryfallClient.getJson(hopUrl)).rejects.toThrow(
      "HTTP 429 again after waiting out the lockout",
    );

    releaseSleep.resolve();
    await expect(symbolPromise).rejects.toThrow("not sent, an HTTP 429 stopped the job");
    // Only the initial 503 attempt ran; zero post-lockout retry transmissions occurred.
    expect(symbolFetches).toBe(1);
  });

  it("still records the 429 lockout when response.body.cancel() or paced.pause() rejects", async () => {
    for (const failureMode of ["cancel", "pause"] as const) {
      const rateLimit = createScryfallRateLimitState();
      const fetchedUrls: string[] = [];
      let apiCalls = 0;

      const fakeFetch: typeof fetch = async (input) => {
        const url = String(input);
        fetchedUrls.push(url);
        if (url === apiUrl) {
          apiCalls += 1;
          if (apiCalls === 2 && failureMode === "cancel") {
            const brokenBody = new ReadableStream({
              cancel() {
                throw new Error("connection reset during cancel");
              },
            });
            return new Response(brokenBody, { status: 429 });
          }
          return new Response("slow down", { status: 429 });
        }
        return Response.json({ ok: true });
      };

      let pauses = 0;
      const pace: ScryfallPace = {
        send: (request) => request(),
        async pause() {
          pauses += 1;
          if (pauses === 2 && failureMode === "pause") {
            throw new Error("pace folder unavailable");
          }
        },
      };

      const scryfallClient = createHttpClient({
        fetch: fakeFetch,
        sleep: async () => {},
        scryfallPace: pace,
        scryfallRateLimit: rateLimit,
      });
      const setSymbolsClient = createHttpClient({
        fetch: fakeFetch,
        sleep: async () => {},
        allowUrl: isScryfall,
        scryfallTimeoutMs: 20_000,
        scryfallPace: pace,
        scryfallRateLimit: rateLimit,
      });

      await expect(scryfallClient.getJson(apiUrl)).rejects.toThrow(
        failureMode === "cancel" ? "connection reset during cancel" : "pace folder unavailable",
      );
      expect(fetchedUrls).toEqual([apiUrl, apiUrl]);

      // Subsequent requests on both clients must immediately fail locked out with zero transmissions.
      await expect(scryfallClient.getJson(tagsUrl)).rejects.toThrow(
        "not sent, an HTTP 429 stopped the job",
      );
      await expect(setSymbolsClient.getResponse(symbolUrl, "image/svg+xml")).rejects.toThrow(
        "not sent, an HTTP 429 stopped the job",
      );
      expect(fetchedUrls).toEqual([apiUrl, apiUrl]);
    }
  });

  it("locks out queued and subsequent requests if paced.pause() or response.body.cancel() rejects on the first 429", async () => {
    for (const failureMode of ["cancel", "pause"] as const) {
      const rateLimit = createScryfallRateLimitState();
      const firstEntered = deferred<void>();
      const releaseFirst = deferred<void>();
      const fetchedUrls: string[] = [];

      const fakeFetch: typeof fetch = async (input) => {
        const url = String(input);
        fetchedUrls.push(url);
        if (url === apiUrl) {
          firstEntered.resolve();
          await releaseFirst.promise;
          if (failureMode === "cancel") {
            const brokenBody = new ReadableStream({
              cancel() {
                throw new Error("connection reset on first 429");
              },
            });
            return new Response(brokenBody, { status: 429 });
          }
          return new Response("slow down", { status: 429 });
        }
        return new Response("<svg></svg>", { headers: { "Content-Type": "image/svg+xml" } });
      };

      const pace: ScryfallPace = {
        send: (request) => request(),
        async pause() {
          if (failureMode === "pause") throw new Error("pace folder unavailable on first 429");
        },
      };

      const scryfallClient = createHttpClient({
        fetch: fakeFetch,
        sleep: async () => {},
        scryfallPace: pace,
        scryfallRateLimit: rateLimit,
      });
      const setSymbolsClient = createHttpClient({
        fetch: fakeFetch,
        sleep: async () => {},
        allowUrl: isScryfall,
        scryfallTimeoutMs: 20_000,
        scryfallPace: pace,
        scryfallRateLimit: rateLimit,
      });

      const firstPromise = scryfallClient.getJson(apiUrl);
      await firstEntered.promise;

      // Queue a symbol request directly behind the first 429 before its pause/cancel throws.
      const queuedSymbolPromise = setSymbolsClient.getResponse(symbolUrl, "image/svg+xml");
      await flush();
      expect(fetchedUrls).toEqual([apiUrl]);

      releaseFirst.resolve();

      await expect(firstPromise).rejects.toThrow(
        failureMode === "cancel"
          ? "connection reset on first 429"
          : "pace folder unavailable on first 429",
      );
      await expect(queuedSymbolPromise).rejects.toThrow("not sent, an HTTP 429 stopped the job");
      await expect(scryfallClient.getJson(tagsUrl)).rejects.toThrow(
        "not sent, an HTTP 429 stopped the job",
      );
      await expect(setSymbolsClient.getResponse(symbolUrl, "image/svg+xml")).rejects.toThrow(
        "not sent, an HTTP 429 stopped the job",
      );
      expect(fetchedUrls).toEqual([apiUrl]);
    }
  });
});

describe("concurrent MTGJSON 429 burst handling", () => {
  const pricesUrl = "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz.sha256";
  const cardsUrl = "https://mtgjson.com/api/v5/csv/cardIdentifiers.csv.gz.sha256";
  const tokensUrl = "https://mtgjson.com/api/v5/csv/tokenIdentifiers.csv.gz.sha256";

  it("joins one 30s cooldown for two concurrent plain 429s from the same burst and succeeds on retry", async () => {
    const bothInFlight = deferred<void>();
    const releaseBurst = deferred<void>();
    const waited: number[] = [];
    const attempts = new Map<string, number>();

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      const count = (attempts.get(url) ?? 0) + 1;
      attempts.set(url, count);
      if (count === 1) {
        if ((attempts.get(pricesUrl) ?? 0) === 1 && (attempts.get(cardsUrl) ?? 0) === 1) {
          bothInFlight.resolve();
        }
        await releaseBurst.promise;
        return new Response("burst 429", { status: 429 });
      }
      return new Response(`ok:${url}`);
    };

    const client = createHttpClient({
      fetch: fakeFetch,
      now: () => 1_000,
      sleep: async (ms) => {
        waited.push(ms);
        await flush();
      },
    });

    const first = client.getText(pricesUrl);
    const second = client.getText(cardsUrl);
    await bothInFlight.promise;
    releaseBurst.resolve();

    expect(await Promise.all([first, second])).toEqual([`ok:${pricesUrl}`, `ok:${cardsUrl}`]);
    expect(attempts.get(pricesUrl)).toBe(2);
    expect(attempts.get(cardsUrl)).toBe(2);
    expect(waited).toEqual([30_000]);
  });

  it("shares one cooldown across concurrent in-flight 429s and honors Retry-After from each 429's arrival time", async () => {
    const bothInFlight = deferred<void>();
    const releaseFirst = deferred<void>();
    const releaseSecond = deferred<void>();
    const sleepStarted = deferred<void>();
    const releaseSleep = deferred<void>();
    const waited: number[] = [];
    const dispatchTimes = new Map<string, number[]>();
    let clockMs = 1_000;

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      const times = dispatchTimes.get(url) ?? [];
      times.push(clockMs);
      dispatchTimes.set(url, times);
      if (times.length === 1) {
        if (
          (dispatchTimes.get(pricesUrl)?.length ?? 0) === 1 &&
          (dispatchTimes.get(cardsUrl)?.length ?? 0) === 1
        ) {
          bothInFlight.resolve();
        }
        if (url === pricesUrl) {
          await releaseFirst.promise;
          return new Response("burst 429", { status: 429 });
        }
        if (url === cardsUrl) {
          await releaseSecond.promise;
          return new Response("burst 429", { status: 429, headers: { "Retry-After": "45" } });
        }
      }
      return new Response(`ok:${url}`);
    };

    const client = createHttpClient({
      fetch: fakeFetch,
      now: () => clockMs,
      sleep: async (ms) => {
        waited.push(ms);
        if (waited.length === 1) {
          sleepStarted.resolve();
          await releaseSleep.promise;
        } else {
          clockMs += ms;
        }
      },
    });

    const first = client.getText(pricesUrl);
    const second = client.getText(cardsUrl);
    await bothInFlight.promise;

    // First in-flight request returns 429 at t=1_000 (30s cooldown -> deadline 31_000).
    releaseFirst.resolve();
    await sleepStarted.promise;

    // 25 seconds later (t=26_000), sibling responds 429 with Retry-After: 45 -> deadline 71_000
    // (must extend shared deadline to 45s after t=26_000, NOT 45s after t=1_000).
    clockMs = 26_000;
    releaseSecond.resolve();
    await flush();

    // A third request started during the active cooldown must wait until t=71_000 before dispatching.
    const third = client.getText(tokensUrl);
    await flush();
    expect(dispatchTimes.get(tokensUrl)).toBeUndefined();

    // First sleep finishes at t=31_000 (26_000 + 5_000 remaining of initial 30s sleep -> loop advances
    // via max(targetMs=31_000, now)), then extends by 40_000ms to t=71_000!
    clockMs = 31_000;
    releaseSleep.resolve();
    const [firstText, secondText, thirdText] = await Promise.all([first, second, third]);

    expect(firstText).toBe(`ok:${pricesUrl}`);
    expect(secondText).toBe(`ok:${cardsUrl}`);
    expect(thirdText).toBe(`ok:${tokensUrl}`);
    // Initial 30s sleep + 40s extension = 70s total, honoring full 45s from t=26_000 -> t=71_000.
    expect(waited).toEqual([30_000, 40_000]);
    expect(dispatchTimes.get(pricesUrl)).toEqual([1_000, 71_000]);
    expect(dispatchTimes.get(cardsUrl)).toEqual([1_000, 71_000]);
    expect(dispatchTimes.get(tokensUrl)).toEqual([71_000]);
  });

  it("blocks all callers through a late burst 429's full absolute deadline and still trips terminal lockout on post-cooldown 429s", async () => {
    const bothInFlight = deferred<void>();
    const releaseSlowBurst = deferred<void>();
    const lateSleepStarted = deferred<void>();
    const releaseLateSleep = deferred<void>();
    const waited: number[] = [];
    const dispatchTimes = new Map<string, number[]>();
    let clockMs = 1_000;

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      const times = dispatchTimes.get(url) ?? [];
      times.push(clockMs);
      dispatchTimes.set(url, times);
      if (url === pricesUrl) {
        if (times.length === 1) {
          if (dispatchTimes.get(cardsUrl)?.length === 1) bothInFlight.resolve();
          return new Response("burst 429", { status: 429 });
        }
        return new Response("ok:prices");
      }
      if (url === cardsUrl) {
        if (times.length === 1) {
          if (dispatchTimes.get(pricesUrl)?.length === 1) bothInFlight.resolve();
          await releaseSlowBurst.promise;
          return new Response("late burst 429", { status: 429, headers: { "Retry-After": "35" } });
        }
        // Post-cooldown retry returns a second 429 -> must trip terminal lockout!
        return new Response("still throttled", { status: 429 });
      }
      return new Response("ok:tokens");
    };

    const client = createHttpClient({
      fetch: fakeFetch,
      now: () => clockMs,
      sleep: async (ms) => {
        waited.push(ms);
        if (waited.length === 2) {
          lateSleepStarted.resolve();
          await releaseLateSleep.promise;
        }
        clockMs += ms;
      },
    });

    const first = client.getText(pricesUrl);
    const second = client.getText(cardsUrl);
    await bothInFlight.promise;

    // First completes its 30s cooldown (t=1_000 -> t=31_000) and succeeds on retry while second is still in flight.
    expect(await first).toBe("ok:prices");
    expect(waited).toEqual([30_000]);
    expect(clockMs).toBe(31_000);

    // At t=33_000 (2s after first cooldown ended), slow burst sibling returns 429 with Retry-After: 35.
    // Must establish a new shared cooldown until t=68_000 that blocks all new callers too.
    clockMs = 33_000;
    releaseSlowBurst.resolve();
    await lateSleepStarted.promise;

    const thirdDuringLateCooldown = client.getText(tokensUrl);
    await flush();
    expect(dispatchTimes.get(tokensUrl)).toBeUndefined();

    // Release the late cooldown sleep -> clock reaches 68_000; both second's retry and third wake.
    // Second's post-cooldown retry returns 429 -> trips terminal lockout!
    releaseLateSleep.resolve();
    await expect(second).rejects.toThrow("HTTP 429 again after waiting out the lockout");
    expect(waited).toEqual([30_000, 35_000]);
    expect(dispatchTimes.get(cardsUrl)).toEqual([1_000, 68_000]);

    // Third was blocked until 68_000 (either succeeded at 68_000 or was blocked by second's terminal 429).
    await thirdDuringLateCooldown.catch((error: unknown) => {
      expect(String(error)).toContain("not sent, an HTTP 429 stopped the job");
    });
    if (dispatchTimes.get(tokensUrl)) {
      expect(dispatchTimes.get(tokensUrl)).toEqual([68_000]);
    }

    // Subsequent requests on the same client are blocked without transmitting.
    await expect(client.getText("https://mtgjson.com/api/v5/Meta.json")).rejects.toThrow(
      "not sent, an HTTP 429 stopped the job",
    );
    expect(dispatchTimes.get("https://mtgjson.com/api/v5/Meta.json")).toBeUndefined();
  });

  it("wakes sibling waiters with terminal lockout if cooldown sleep rejects", async () => {
    const bothInFlight = deferred<void>();
    const releaseFirst = deferred<void>();
    const releaseSecond = deferred<void>();
    const sleepStarted = deferred<void>();
    const failSleep = deferred<void>();
    let started = 0;

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      started += 1;
      if (started === 2) bothInFlight.resolve();
      if (url === pricesUrl) {
        await releaseFirst.promise;
        return new Response("burst 429", { status: 429 });
      }
      await releaseSecond.promise;
      return new Response("burst 429", { status: 429 });
    };

    const client = createHttpClient({
      fetch: fakeFetch,
      sleep: async () => {
        sleepStarted.resolve();
        await failSleep.promise;
        throw new Error("sleep aborted");
      },
    });

    const first = client.getText(pricesUrl);
    const second = client.getText(cardsUrl);
    await bothInFlight.promise;

    releaseFirst.resolve();
    await sleepStarted.promise;
    releaseSecond.resolve();
    await flush();

    failSleep.resolve();
    await expect(first).rejects.toThrow("sleep aborted");
    await expect(second).rejects.toThrow("not sent, an HTTP 429 stopped the job");
    await expect(client.getText(tokensUrl)).rejects.toThrow(
      "not sent, an HTTP 429 stopped the job",
    );
  });
});
