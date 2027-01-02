import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { connectForImport } from "@/db/import-client";
import { markPoolSettings, type Db } from "@/db/query";
import { searchPublication, setSymbol } from "@/db/schema";
import { answerSetSymbol } from "@/db/set-symbol-endpoint";
import { getDatabaseUrl } from "@/lib/env";
import { createHttpClient } from "@/lib/http-client";
import { importSetSymbols, type SetSymbolCounts } from "@/lib/scryfall/set-symbols";
import type { CardFound } from "@localcardboard/contracts";
import { inContract } from "./contract-check";
import { hasRealPostgres, resetScryfall } from "./db";
import { fakeSymbolHost, setsWithSymbols, symbolAddress, symbolReply } from "./fake-import-sources";
import { withTestDatabase } from "./import-helpers";
import { fixtureSetList, syntheticId, syntheticPrinting } from "./scryfall-fixtures";
import { loadPrintings, loadSets } from "./search-fixtures";

const database = withTestDatabase(resetScryfall);

const BASE = "https://svgs.scryfall.io/sets/";
const svg = (name: string) => `<svg xmlns="http://www.w3.org/2000/svg"><!-- ${name} --></svg>`;
const fixtureSet = (code: string) => fixtureSetList.data.find((set) => set.code === code)!;

// A made-up set for each symbol name.
const setsWith = (names: string[]) => setsWithSymbols(names.map(symbolAddress));

// Answers for Scryfall's symbol host with `answers`, or a made-up SVG.
function fakeSymbols(answers: Record<string, () => Response> = {}) {
  const { asked, load } = fakeSymbolHost(
    database.db,
    (name) => answers[name]?.() ?? symbolReply(svg(name)),
  );
  return { asked, run: load };
}

async function openCard(printing: string): Promise<CardFound> {
  const request = new Request(`http://localhost/api/printings/${printing}`);
  const { response } = await answerCard(database.db, request, { printingId: printing });
  const body = await response.json();
  return inContract("GET /api/printings/{printingId}", 200, body) as CardFound;
}

const openSymbol = async (path: string, init?: RequestInit) => {
  const url = new URL(path, "http://localhost");
  const file = url.pathname.split("/").at(-1)!;
  return (await answerSetSymbol(database.db, new Request(url, init), file)).response;
};

async function storedSymbols() {
  const symbols = await database.db.select().from(setSymbol);
  return Object.fromEntries(symbols.map(({ name, svg }) => [name, svg]));
}

const noSymbol = syntheticId(200);

describe("set symbols", () => {
  it("copies each symbol once and links every printing of its sets to the copy", async () => {
    await loadSets(database, [
      ...["m11", "m21", "tm21"].map((code) => JSON.stringify(fixtureSet(code))),
      JSON.stringify({
        ...fixtureSet("m11"),
        id: noSymbol,
        code: "none",
        icon_svg_uri: `${BASE}default.svg?1`,
      }),
    ]);
    await loadPrintings(database, [
      syntheticPrinting(1),
      syntheticPrinting(2, { set: "none", set_id: noSymbol }),
    ]);
    const symbols = async () => {
      const card = await openCard(syntheticId(1));
      const listed = card.printings.map((each) => [each.scryfallId, each.setSymbol]);
      return { selected: card.printing.setSymbol, ...Object.fromEntries(listed) };
    };
    const none = { selected: null, [syntheticId(1)]: null, [syntheticId(2)]: null };
    expect(await symbols()).toEqual(none);

    const answers: Record<string, () => Response> = {};
    const { asked, run } = fakeSymbols(answers);
    expect(await run()).toMatchObject({ status: "succeeded", counts: { wanted: 2, added: 2 } });
    expect(asked).toEqual(["m11", "m21"]);

    const first = (await openCard(syntheticId(1))).printing.setSymbol!;
    expect(first).toMatch(/^\/api\/set-symbols\/m11\.svg\?v=[0-9a-f]{8}$/);
    expect(await symbols()).toEqual({ ...none, selected: first, [syntheticId(1)]: first });
    expect((await openCard(syntheticId(2))).printing.setSymbol).toBeNull();

    const shown = await openSymbol(first);
    expect(await shown.text()).toBe(svg("m11"));
    expect(shown.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(shown.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(shown.headers.get("Cache-Control")).toContain("immutable");
    // Repeat versioned reads are served from the in-process cache without querying Postgres.
    const dbReads = vi.spyOn(database.db, "transaction");
    try {
      const cached = await openSymbol(first);
      expect(await cached.text()).toBe(svg("m11"));
      expect(cached.headers.get("Cache-Control")).toContain("immutable");
      expect(dbReads).not.toHaveBeenCalled();
      expect((await openSymbol("/api/set-symbols/m11.svg")).headers.get("Cache-Control")).toBe(
        "no-cache",
      );
      expect(dbReads).toHaveBeenCalledTimes(1);
    } finally {
      dbReads.mockRestore();
    }
    expect((await openSymbol("/api/set-symbols/default.svg")).status).toBe(404);

    // Nothing is missing, so nothing is asked for. --force reads them all again.
    await run();
    expect(asked).toHaveLength(2);
    answers.m11 = () =>
      new Response(svg("redrawn"), { headers: { "Content-Type": "image/svg+xml" } });
    expect(await run(true)).toMatchObject({ counts: { wanted: 2, added: 0, changed: 1 } });
    const redrawn = (await openCard(syntheticId(1))).printing.setSymbol!;
    expect(redrawn).not.toBe(first);
    // The old address must not be kept with the new picture.
    expect((await openSymbol(first)).headers.get("Cache-Control")).toBe("no-cache");

    // The import runs in another process, which can't tell this one to forget. Each address
    // still gets its own picture, and only the address that names the picture keeps it.
    expect(await (await openSymbol(redrawn)).text()).toBe(svg("redrawn"));
    await database.rows(sql`UPDATE set_symbol SET svg = ${svg("again")} WHERE name = 'm11'`);
    const again = (await openCard(syntheticId(1))).printing.setSymbol!;
    expect(again).not.toBe(redrawn);
    const pictures = await Promise.all(
      [again, "/api/set-symbols/m11.svg", redrawn].map(async (address) => {
        const shown = await openSymbol(address);
        return { picture: await shown.text(), caching: shown.headers.get("Cache-Control") };
      }),
    );
    expect(pictures).toEqual([
      { picture: svg("again"), caching: expect.stringContaining("immutable") },
      { picture: svg("again"), caching: "no-cache" },
      { picture: svg("redrawn"), caching: expect.stringContaining("immutable") },
    ]);
    expect(await database.db.select().from(searchPublication)).toEqual([]);
  });

  it("emits ETag and answers 304 Not Modified for matching If-None-Match on GET and HEAD", async () => {
    await loadSets(database, setsWith(["m11"]));
    const answers: Record<string, () => Response> = {};
    const { run } = fakeSymbols(answers);
    expect(await run()).toMatchObject({ status: "succeeded", counts: { added: 1 } });
    const [stored] = await database.db.select().from(setSymbol);
    const version = stored!.version;
    const etag = `"${version}"`;
    const versioned = `/api/set-symbols/m11.svg?v=${version}`;
    const unversioned = "/api/set-symbols/m11.svg";

    const full = await openSymbol(versioned);
    expect(full.status).toBe(200);
    expect(full.headers.get("ETag")).toBe(etag);
    expect(full.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(await full.text()).toBe(svg("m11"));

    // Matching If-None-Match forms per RFC 9110 §13.1.2 (strong, weak, list, comma in tag, wildcard).
    for (const header of [
      etag,
      `W/${etag}`,
      `"00000000", ${etag}`,
      `"00000000", W/${etag}, "ffffffff"`,
      `"a,b", ${etag}`,
      "*",
    ]) {
      const hit = await openSymbol(versioned, { headers: { "If-None-Match": header } });
      expect(hit.status, header).toBe(304);
      expect(hit.headers.get("ETag"), header).toBe(etag);
      expect(hit.headers.get("Cache-Control"), header).toBe("public, max-age=31536000, immutable");
      expect(await hit.text(), header).toBe("");
    }

    // Unversioned path preserves no-cache on 304 too.
    const unversionedHit = await openSymbol(unversioned, { headers: { "If-None-Match": etag } });
    expect(unversionedHit.status).toBe(304);
    expect(unversionedHit.headers.get("ETag")).toBe(etag);
    expect(unversionedHit.headers.get("Cache-Control")).toBe("no-cache");

    // Non-matching or malformed tags return 200 with full SVG.
    for (const header of ['"00000000"', version, `w/${etag}`, `${etag}extra`, `"a,${version}"`]) {
      const miss = await openSymbol(versioned, { headers: { "If-None-Match": header } });
      expect(miss.status, header).toBe(200);
      expect(miss.headers.get("ETag"), header).toBe(etag);
      expect(await miss.text(), header).toBe(svg("m11"));
    }

    // HEAD returns empty body with headers on 200 and 304.
    const headOk = await openSymbol(versioned, { method: "HEAD" });
    expect(headOk.status).toBe(200);
    expect(headOk.headers.get("ETag")).toBe(etag);
    expect(headOk.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(await headOk.text()).toBe("");
    const headNotMod = await openSymbol(versioned, {
      method: "HEAD",
      headers: { "If-None-Match": etag },
    });
    expect(headNotMod.status).toBe(304);
    expect(headNotMod.headers.get("ETag")).toBe(etag);
    expect(await headNotMod.text()).toBe("");

    // After the symbol changes, the old ETag no longer matches and returns 200 with the new ETag.
    answers.m11 = () =>
      new Response(svg("redrawn"), { headers: { "Content-Type": "image/svg+xml" } });
    expect(await run(true)).toMatchObject({ counts: { changed: 1 } });
    const updated = await openSymbol(unversioned, { headers: { "If-None-Match": etag } });
    expect(updated.status).toBe(200);
    expect(updated.headers.get("ETag")).not.toBe(etag);
    expect(await updated.text()).toBe(svg("redrawn"));
  });

  it("caches unversioned lookups within TTL, refreshes after expiry, and deduplicates cold bursts", async () => {
    await loadSets(database, setsWith(["m11", "m21"]));
    const { run } = fakeSymbols();
    expect(await run()).toMatchObject({ status: "succeeded", counts: { added: 2 } });

    vi.useFakeTimers({ toFake: ["performance"] });
    onTestFinished(() => void vi.useRealTimers());

    // Repeat unversioned reads (200 and 304) hit the in-process cache without re-querying Postgres.
    const dbReads = vi.spyOn(database.db, "transaction");
    try {
      const first = await openSymbol("/api/set-symbols/m11.svg");
      expect(first.status).toBe(200);
      expect(first.headers.get("Cache-Control")).toBe("no-cache");
      const etag = first.headers.get("ETag")!;
      expect(await first.text()).toBe(svg("m11"));
      expect(dbReads).toHaveBeenCalledTimes(1);

      const second = await openSymbol("/api/set-symbols/m11.svg");
      expect(second.status).toBe(200);
      expect(second.headers.get("Cache-Control")).toBe("no-cache");
      expect(await second.text()).toBe(svg("m11"));

      const notMod = await openSymbol("/api/set-symbols/m11.svg", {
        headers: { "If-None-Match": etag },
      });
      expect(notMod.status).toBe(304);
      expect(notMod.headers.get("Cache-Control")).toBe("no-cache");
      expect(dbReads).toHaveBeenCalledTimes(1);

      // Out-of-process update becomes visible once the unversioned TTL expires.
      await database.rows(
        sql`UPDATE set_symbol SET svg = ${svg("out-of-proc")} WHERE name = 'm11'`,
      );
      vi.advanceTimersByTime(31_000);
      const refreshed = await openSymbol("/api/set-symbols/m11.svg");
      expect(refreshed.status).toBe(200);
      expect(await refreshed.text()).toBe(svg("out-of-proc"));
      expect(dbReads).toHaveBeenCalledTimes(2);

      // Concurrent cold requests for one symbol coalesce into a single Postgres read.
      dbReads.mockClear();
      const burst = await Promise.all(
        Array.from({ length: 20 }, () => openSymbol("/api/set-symbols/m21.svg")),
      );
      expect(dbReads).toHaveBeenCalledTimes(1);
      for (const reply of burst) {
        expect(reply.status).toBe(200);
        expect(await reply.text()).toBe(svg("m21"));
      }
    } finally {
      dbReads.mockRestore();
    }
  });

  it("isolates per-caller aborts during shared cold reads and cancels when the last waiter leaves", async () => {
    await loadSets(database, setsWith(["neo", "zen"]));
    const { run } = fakeSymbols();
    expect(await run()).toMatchObject({ status: "succeeded", counts: { added: 2 } });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const originalTx = database.db.transaction.bind(database.db);
    let started = 0;
    const txSpy = vi.spyOn(database.db, "transaction").mockImplementation(async (work, ...rest) => {
      started++;
      await gate;
      return originalTx(work, ...rest);
    });
    try {
      const leaving = new AbortController();
      const first = openSymbol("/api/set-symbols/neo.svg", { signal: leaving.signal });
      const second = openSymbol("/api/set-symbols/neo.svg");
      await vi.waitFor(() => expect(started).toBe(1));
      leaving.abort();
      expect((await first).status).toBe(499);
      release();
      const stayed = await second;
      expect(stayed.status).toBe(200);
      expect(await stayed.text()).toBe(svg("neo"));
      expect(started).toBe(1);
    } finally {
      txSpy.mockRestore();
    }

    // When the sole waiter aborts a cold read, the shared DB read is aborted and no stale
    // in-flight entry blocks a subsequent request.
    let releaseZen!: () => void;
    const zenGate = new Promise<void>((resolve) => {
      releaseZen = resolve;
    });
    const zenSpy = vi
      .spyOn(database.db, "transaction")
      .mockImplementationOnce(async (work, ...rest) => {
        await zenGate;
        return originalTx(work, ...rest);
      });
    try {
      const sole = new AbortController();
      const dropped = openSymbol("/api/set-symbols/zen.svg", { signal: sole.signal });
      await vi.waitFor(() => expect(zenSpy).toHaveBeenCalledTimes(1));
      sole.abort();
      expect((await dropped).status).toBe(499);
      // Release the blocked mock slot and confirm a fresh caller starts a new read cleanly.
      releaseZen();
      const fresh = await openSymbol("/api/set-symbols/zen.svg");
      expect(fresh.status).toBe(200);
      expect(await fresh.text()).toBe(svg("zen"));
      expect(zenSpy).toHaveBeenCalledTimes(2);
    } finally {
      releaseZen();
      zenSpy.mockRestore();
    }
  });

  it("evicts a stale unversioned cache entry once a versioned read observes a newer version", async () => {
    await loadSets(database, setsWith(["m11"]));
    const { run } = fakeSymbols();
    expect(await run()).toMatchObject({ status: "succeeded", counts: { added: 1 } });

    const initial = await openSymbol("/api/set-symbols/m11.svg");
    expect(initial.status).toBe(200);
    const oldEtag = initial.headers.get("ETag")!;
    expect(await initial.text()).toBe(svg("m11"));

    // Out-of-process update changes the symbol without bumping symbolCacheGeneration.
    await database.rows(
      sql`UPDATE set_symbol SET svg = ${svg("out-of-proc-v2")} WHERE name = 'm11'`,
    );
    const [updatedRow] = await database.db.select({ version: setSymbol.version }).from(setSymbol);
    const newVersion = updatedRow!.version;

    // A versioned read for the new version must evict the stale unversioned entry.
    const versioned = await openSymbol(`/api/set-symbols/m11.svg?v=${newVersion}`);
    expect(versioned.status).toBe(200);
    expect(await versioned.text()).toBe(svg("out-of-proc-v2"));

    // Subsequent unversioned request with the old ETag must return 200 (not stale 304).
    const unversioned = await openSymbol("/api/set-symbols/m11.svg", {
      headers: { "If-None-Match": oldEtag },
    });
    expect(unversioned.status).toBe(200);
    expect(unversioned.headers.get("ETag")).toBe(`"${newVersion}"`);
    expect(await unversioned.text()).toBe(svg("out-of-proc-v2"));
  });

  it.runIf(hasRealPostgres)(
    "invalidates cached unversioned symbols after commit even when read during an uncommitted import",
    async () => {
      await loadSets(database, setsWith(["m11"]));
      const answers: Record<string, () => Response> = {};
      const { run } = fakeSymbols(answers);
      expect(await run()).toMatchObject({ status: "succeeded", counts: { added: 1 } });

      const initial = await openSymbol("/api/set-symbols/m11.svg");
      const oldEtag = initial.headers.get("ETag")!;
      expect(await initial.text()).toBe(svg("m11"));

      // Hold an EXCLUSIVE lock on import_run so importSetSymbols runs saveSetSymbols(tx)
      // inside its transaction and pauses on logRun(tx) right before COMMIT.
      const locker = postgres(getDatabaseUrl(), { max: 1, onnotice: () => {} });
      let pendingImport!: Promise<Awaited<ReturnType<typeof importSetSymbols>>>;
      try {
        await locker.begin(async (lockTx) => {
          await lockTx`LOCK TABLE import_run IN EXCLUSIVE MODE`;
          const client = createHttpClient({
            fetch: async () => symbolReply(svg("committed-v2")),
            sleep: async () => {},
          });
          pendingImport = importSetSymbols({
            db: connectForImport(),
            client,
            force: true,
          });
          await vi.waitFor(
            async () => {
              const [waiting] = await database.rows<{ n: number }>(sql`
                SELECT count(*)::int AS n FROM pg_locks
                WHERE relation = 'import_run'::regclass AND NOT granted
                  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
              expect(waiting!.n).toBe(1);
            },
            { timeout: 5_000 },
          );
          // Concurrent unversioned read while the import transaction is uncommitted sees old v1.
          const during = await openSymbol("/api/set-symbols/m11.svg");
          expect(during.status).toBe(200);
          expect(await during.text()).toBe(svg("m11"));
        });

        expect(await pendingImport).toMatchObject({ status: "succeeded", counts: { changed: 1 } });
      } finally {
        await locker.end();
      }

      // After commit, an unversioned request with the old ETag must return 200 with the new SVG.
      const after = await openSymbol("/api/set-symbols/m11.svg", {
        headers: { "If-None-Match": oldEtag },
      });
      expect(after.status).toBe(200);
      expect(after.headers.get("ETag")).not.toBe(oldEtag);
      expect(await after.text()).toBe(svg("committed-v2"));
    },
  );

  it("lets a late singleflight waiter retry within its own deadline when an earlier caller's flight times out", async () => {
    await loadSets(database, setsWith(["m11"]));
    const { run } = fakeSymbols();
    expect(await run()).toMatchObject({ status: "succeeded", counts: { added: 1 } });

    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());

    // Two-slot stand-in Db whose first transaction hangs forever (timing out at 1,000 ms)
    // while the second transaction succeeds immediately from Postgres.
    let calls = 0;
    let releaseHung!: () => void;
    const hung = new Promise<never>(() => {});
    const twoSlotDb = {
      $client: { options: { max: 2 } },
      transaction: (work: Parameters<Db["transaction"]>[0], ...rest: unknown[]) => {
        calls++;
        if (calls === 1) {
          return new Promise((resolve, reject) => {
            releaseHung = () => reject(new Error("aborted"));
            void hung.then(resolve, reject);
          });
        }
        return (database.db.transaction as (...args: unknown[]) => Promise<unknown>)(work, ...rest);
      },
    } as unknown as Db;

    try {
      const first = answerSetSymbol(
        twoSlotDb,
        new Request("http://localhost/api/set-symbols/m11.svg"),
        "m11.svg",
      );
      await vi.advanceTimersByTimeAsync(900);
      // Arrives 900 ms after the blocked first caller; shares its flight briefly, then retries
      // cleanly with its remaining ~900 ms budget once the first flight times out at 1,000 ms.
      const second = answerSetSymbol(
        twoSlotDb,
        new Request("http://localhost/api/set-symbols/m11.svg"),
        "m11.svg",
      );
      await vi.advanceTimersByTimeAsync(101);
      const [firstAnswer, secondAnswer] = await Promise.all([first, second]);
      expect(firstAnswer.response.status).toBe(503);
      expect(firstAnswer.late).toBe(true);
      expect(secondAnswer.response.status).toBe(200);
      expect(secondAnswer.late).toBe(false);
      expect(await secondAnswer.response.text()).toBe(svg("m11"));
      expect(calls).toBe(2);
    } finally {
      releaseHung?.();
    }
  });

  it("detaches a late waiter at the shared deadline without losing its retry budget to cancellation grace", async () => {
    await loadSets(database, setsWith(["m11"]));
    const { run } = fakeSymbols();
    expect(await run()).toMatchObject({ status: "succeeded", counts: { added: 1 } });

    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());

    // Direct-read two-slot pool matching production "shops" (250 ms cancel grace after 1,000 ms).
    // First read stalls past cancellation; second read succeeds immediately from Postgres.
    let calls = 0;
    let releaseStalled!: () => void;
    const directDb = Object.assign(Object.create(database.db) as Db, {
      $client: { options: { max: 2 } },
      select(...args: Parameters<Db["select"]>) {
        calls++;
        if (calls === 1) {
          return {
            from: () => ({
              where: () =>
                new Promise<unknown[]>((_, reject) => {
                  releaseStalled = () => reject(new Error("stalled"));
                }),
            }),
          } as unknown as ReturnType<Db["select"]>;
        }
        return database.db.select(...args);
      },
    });
    markPoolSettings(directDb, { jit: "off", statement_timeout: "1000" }, true);

    try {
      const first = answerSetSymbol(
        directDb,
        new Request("http://localhost/api/set-symbols/m11.svg"),
        "m11.svg",
      );
      await vi.advanceTimersByTimeAsync(100);
      // Arrives 100 ms after the stalled first read: remaining budget is 100 ms at t=1,000 ms,
      // which would be exhausted if it waited out the first read's 250 ms cancel grace (t=1,250 ms).
      const second = answerSetSymbol(
        directDb,
        new Request("http://localhost/api/set-symbols/m11.svg"),
        "m11.svg",
      );
      await vi.advanceTimersByTimeAsync(900);
      const secondAnswer = await second;
      expect(secondAnswer.response.status).toBe(200);
      expect(secondAnswer.late).toBe(false);
      expect(await secondAnswer.response.text()).toBe(svg("m11"));
      expect(calls).toBe(2);

      await vi.advanceTimersByTimeAsync(250);
      const firstAnswer = await first;
      expect(firstAnswer.response.status).toBe(503);
      expect(firstAnswer.late).toBe(true);
    } finally {
      releaseStalled?.();
    }
  });

  it("does not coalesce a new versioned request onto a delayed pre-commit flight for the same symbol", async () => {
    await loadSets(database, setsWith(["m11"]));
    const { run } = fakeSymbols();
    expect(await run()).toMatchObject({ status: "succeeded", counts: { added: 1 } });

    // Start an unversioned read on a two-slot pool that fetches the pre-commit row and pauses
    // before returning, leaving the second connection available for concurrent requests.
    let readOld!: () => void;
    const oldReadDone = new Promise<void>((resolve) => {
      readOld = resolve;
    });
    let deliverOld!: () => void;
    const oldDeliveryGate = new Promise<void>((resolve) => {
      deliverOld = resolve;
    });
    const originalTx = database.db.transaction.bind(database.db);
    let txCount = 0;
    const twoSlotDb = {
      $client: { options: { max: 2 } },
      transaction: async (work: Parameters<Db["transaction"]>[0], ...rest: unknown[]) => {
        const call = ++txCount;
        const result = await (originalTx as (...args: unknown[]) => Promise<unknown>)(
          work,
          ...rest,
        );
        if (call === 1) {
          readOld();
          await oldDeliveryGate;
        }
        return result;
      },
    } as unknown as Db;
    const ask = async (path: string, init?: RequestInit) => {
      const url = new URL(path, "http://localhost");
      const file = url.pathname.split("/").at(-1)!;
      return (await answerSetSymbol(twoSlotDb, new Request(url, init), file)).response;
    };

    try {
      const [initialRow] = await database.db.select({ version: setSymbol.version }).from(setSymbol);
      const oldEtag = `"${initialRow!.version}"`;

      const delayedOld = ask("/api/set-symbols/m11.svg");
      await oldReadDone;

      // External update commits a new SVG while the pre-commit read is still in flight.
      await database.rows(sql`UPDATE set_symbol SET svg = ${svg("new-v2")} WHERE name = 'm11'`);
      const [updated] = await database.db.select({ version: setSymbol.version }).from(setSymbol);
      const newVersion = updated!.version;

      // A concurrent request for the new versioned URL must run its own flight and return new-v2.
      const versioned = await ask(`/api/set-symbols/m11.svg?v=${newVersion}`);
      expect(versioned.status).toBe(200);
      expect(versioned.headers.get("ETag")).toBe(`"${newVersion}"`);
      expect(versioned.headers.get("Cache-Control")).toContain("immutable");
      expect(await versioned.text()).toBe(svg("new-v2"));

      // Before releasing the delayed pre-commit flight, a new unversioned request with v1's
      // If-None-Match must NOT join the superseded flight (which would return stale 304).
      const concurrentUnversioned = await ask("/api/set-symbols/m11.svg", {
        headers: { "If-None-Match": oldEtag },
      });
      expect(concurrentUnversioned.status).toBe(200);
      expect(concurrentUnversioned.headers.get("ETag")).toBe(`"${newVersion}"`);
      expect(await concurrentUnversioned.text()).toBe(svg("new-v2"));

      // Completing the delayed pre-commit read afterward must not poison the unversioned cache.
      deliverOld();
      const oldReply = await delayedOld;
      expect(oldReply.status).toBe(200);
      expect(await oldReply.text()).toBe(svg("m11"));

      const freshUnversioned = await ask("/api/set-symbols/m11.svg");
      expect(freshUnversioned.status).toBe(200);
      expect(freshUnversioned.headers.get("ETag")).toBe(`"${newVersion}"`);
      expect(await freshUnversioned.text()).toBe(svg("new-v2"));
    } finally {
      deliverOld();
    }
  });

  it("rechecks the cache before retrying a late waiter whose stalled versioned flight timed out", async () => {
    await loadSets(database, setsWith(["m11"]));
    const { run } = fakeSymbols();
    expect(await run()).toMatchObject({ status: "succeeded", counts: { added: 1 } });

    const [row] = await database.db.select({ version: setSymbol.version }).from(setSymbol);
    const currentVersion = row!.version;

    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());

    // Call 1 (cold versioned flight) stalls; call 2 (unversioned) succeeds and populates
    // cache.versioned; call 3+ simulates a saturated pool that would hang until 503 if queried.
    let calls = 0;
    const pendingReleases: (() => void)[] = [];
    const twoSlotDb = {
      $client: { options: { max: 2 } },
      transaction: (work: Parameters<Db["transaction"]>[0], ...rest: unknown[]) => {
        calls++;
        if (calls === 2) {
          return (database.db.transaction as (...args: unknown[]) => Promise<unknown>)(
            work,
            ...rest,
          );
        }
        return new Promise((_resolve, reject) => {
          pendingReleases.push(() => reject(new Error("stalled")));
        });
      },
    } as unknown as Db;

    try {
      const versionedUrl = `http://localhost/api/set-symbols/m11.svg?v=${currentVersion}`;
      const first = answerSetSymbol(twoSlotDb, new Request(versionedUrl), "m11.svg");
      await vi.advanceTimersByTimeAsync(100);
      const second = answerSetSymbol(twoSlotDb, new Request(versionedUrl), "m11.svg");

      // While both versioned callers wait on the stalled flight, an unversioned read succeeds
      // on connection #2 and populates cache.versioned with currentVersion.
      const unversioned = await answerSetSymbol(
        twoSlotDb,
        new Request("http://localhost/api/set-symbols/m11.svg"),
        "m11.svg",
      );
      expect(unversioned.response.status).toBe(200);
      expect(calls).toBe(2);

      // At t=1,000 ms the stalled flight expires and the late waiter retries; it must hit
      // cache.versioned immediately instead of issuing call #3 against the busy pool.
      await vi.advanceTimersByTimeAsync(900);
      const [firstAnswer, secondAnswer] = await Promise.all([first, second]);
      expect(firstAnswer.response.status).toBe(503);
      expect(firstAnswer.late).toBe(true);
      expect(secondAnswer.response.status).toBe(200);
      expect(secondAnswer.late).toBe(false);
      expect(secondAnswer.response.headers.get("ETag")).toBe(`"${currentVersion}"`);
      expect(secondAnswer.response.headers.get("Cache-Control")).toContain("immutable");
      expect(await secondAnswer.response.text()).toBe(svg("m11"));
      expect(calls).toBe(2);
    } finally {
      for (const release of pendingReleases) release();
    }
  });

  it("evicts a stale unversioned entry when a versioned flight started earlier takes a post-import snapshot", async () => {
    await loadSets(database, setsWith(["m11"]));
    const { run } = fakeSymbols();
    expect(await run()).toMatchObject({ status: "succeeded", counts: { added: 1 } });

    const [initialRow] = await database.db.select({ version: setSymbol.version }).from(setSymbol);
    const oldEtag = `"${initialRow!.version}"`;
    const v2Svg = svg("new-v2");
    const expectedV2Version = createHash("md5").update(v2Svg).digest("hex").slice(0, 8);

    // Call 1 (versioned) starts FIRST but waits before taking its database snapshot; call 2
    // (unversioned) runs immediately and caches pre-import v1; call 1 then takes its snapshot
    // after v2 commits and observes the conflicting version.
    let versionedStarted!: () => void;
    const versionedWaiting = new Promise<void>((resolve) => {
      versionedStarted = resolve;
    });
    let allowVersionedSnapshot!: () => void;
    const versionedSnapshotGate = new Promise<void>((resolve) => {
      allowVersionedSnapshot = resolve;
    });
    const originalTx = database.db.transaction.bind(database.db);
    let txCount = 0;
    const twoSlotDb = {
      $client: { options: { max: 2 } },
      transaction: async (work: Parameters<Db["transaction"]>[0], ...rest: unknown[]) => {
        const call = ++txCount;
        if (call === 1) {
          versionedStarted();
          await versionedSnapshotGate;
        }
        return (originalTx as (...args: unknown[]) => Promise<unknown>)(work, ...rest);
      },
    } as unknown as Db;
    const ask = async (path: string, init?: RequestInit) => {
      const url = new URL(path, "http://localhost");
      const file = url.pathname.split("/").at(-1)!;
      return (await answerSetSymbol(twoSlotDb, new Request(url, init), file)).response;
    };

    try {
      const versionedFirst = ask(`/api/set-symbols/m11.svg?v=${expectedV2Version}`);
      await versionedWaiting;

      // Started AFTER versionedFirst, reads pre-import v1 and warms cache.unversioned.
      const preImportUnversioned = await ask("/api/set-symbols/m11.svg");
      expect(preImportUnversioned.status).toBe(200);
      expect(preImportUnversioned.headers.get("ETag")).toBe(oldEtag);
      expect(await preImportUnversioned.text()).toBe(svg("m11"));
      expect(txCount).toBe(2);

      // External import commits v2 before versionedFirst takes its snapshot.
      await database.rows(sql`UPDATE set_symbol SET svg = ${v2Svg} WHERE name = 'm11'`);
      const [updated] = await database.db.select({ version: setSymbol.version }).from(setSymbol);
      expect(updated!.version).toBe(expectedV2Version);

      // Releasing versionedFirst lets it read v2; even though its flight started first, the
      // conflicting version must evict the stale v1 entry from cache.unversioned.
      allowVersionedSnapshot();
      const versionedReply = await versionedFirst;
      expect(versionedReply.status).toBe(200);
      expect(versionedReply.headers.get("ETag")).toBe(`"${expectedV2Version}"`);
      expect(versionedReply.headers.get("Cache-Control")).toContain("immutable");
      expect(await versionedReply.text()).toBe(v2Svg);

      // Revalidating the unversioned URL with v1's ETag must return 200 with v2 (not stale 304).
      const revalidated = await ask("/api/set-symbols/m11.svg", {
        headers: { "If-None-Match": oldEtag },
      });
      expect(revalidated.status).toBe(200);
      expect(revalidated.headers.get("ETag")).toBe(`"${expectedV2Version}"`);
      expect(await revalidated.text()).toBe(v2Svg);
      expect(txCount).toBe(3);

      // Subsequent revalidation with v2's ETag hits the refreshed unversioned cache (no new query).
      const cachedV2 = await ask("/api/set-symbols/m11.svg", {
        headers: { "If-None-Match": `"${expectedV2Version}"` },
      });
      expect(cachedV2.status).toBe(304);
      expect(cachedV2.headers.get("ETag")).toBe(`"${expectedV2Version}"`);
      expect(txCount).toBe(3);
    } finally {
      allowVersionedSnapshot();
    }
  });

  it("keeps the symbols it read, reports the rest and asks for them next time", async () => {
    await loadSets(database, [
      ...setsWith(["good", "gone", "page", "empty", "huge"]),
      JSON.stringify({ ...fixtureSet("m21"), icon_svg_uri: "https://example.com/m21.svg" }),
    ]);
    // Six times what a symbol may hold. A reader that stops in time takes only the start,
    // and says so, which frees the connection.
    let sent = 0;
    let cancelled = 0;
    const oversized = (type: string) => {
      let left = 30;
      return new Response(
        new ReadableStream({
          pull(controller) {
            if (left-- === 0) return controller.close();
            sent += 1;
            controller.enqueue(new Uint8Array(100_000).fill(0x20));
          },
          cancel() {
            cancelled += 1;
          },
        }),
        { headers: { "Content-Type": type } },
      );
    };
    const { asked, run } = fakeSymbols({
      gone: () => new Response("no", { status: 404 }),
      page: () => oversized("text/html"),
      empty: () => new Response("", { headers: { "Content-Type": "image/svg+xml" } }),
      huge: () => oversized("image/svg+xml"),
    });
    const outcome = await run();
    expect(outcome.status).toBe("succeeded");
    const { problems, ...counts } = outcome.counts as SetSymbolCounts;
    expect(counts).toMatchObject({ wanted: 6, added: 1, notAsked: 0 });
    expect(sent).toBeLessThan(12);
    expect(cancelled).toBe(2);
    expect(problems).toEqual([
      { symbol: "empty", problem: "holds no <svg>" },
      { symbol: "gone", problem: `${BASE}gone.svg?1: HTTP 404` },
      { symbol: "huge", problem: "larger than 500000 bytes" },
      { symbol: "page", problem: "sent as text/html, not image/svg+xml" },
      { symbol: "https://example.com/m21.svg", problem: "not an address we know how to read" },
    ]);
    expect(await database.db.select({ name: setSymbol.name }).from(setSymbol)).toEqual([
      { name: "good" },
    ]);
    asked.length = 0;
    expect(await run()).toMatchObject({ status: "failed" });
    expect(asked).toEqual(["empty", "gone", "huge", "page"]);
  });

  it("asks last for those that failed last, so twenty that never load keep no other out", async () => {
    const gone = Array.from({ length: 20 }, (_, i) => `a${String(i).padStart(2, "0")}`);
    await loadSets(database, setsWith([...gone, "neo"]));
    const missing = () => new Response("no", { status: 404 });
    const { asked, run } = fakeSymbols(Object.fromEntries(gone.map((name) => [name, missing])));
    const nights: string[][] = [];
    for (let night = 1; night <= 4; night++) {
      expect(await run()).toMatchObject({ counts: { notAsked: night < 3 ? 11 : 10 } });
      nights.push(asked.splice(0));
    }
    expect(nights).toEqual([
      gone.slice(0, 10),
      gone.slice(10),
      ["neo", ...gone.slice(0, 10)],
      gone.slice(10),
    ]);
    expect(await storedSymbols()).toEqual({ neo: svg("neo") });
  });

  // Scryfall dates each address anew, so the log never knows one we can't read again.
  it("asks for a symbol that failed once before ten addresses it can't read", async () => {
    let up = false;
    const { asked, run } = fakeSymbols({
      neo: () =>
        up
          ? new Response(svg("neo"), { headers: { "Content-Type": "image/svg+xml" } })
          : new Response("no", { status: 404 }),
    });
    for (const night of [1, 2]) {
      await database.rows(sql`DELETE FROM card_set`);
      const sets = setsWith(["neo", ...Array.from({ length: 10 }, (_, i) => `new-${i}`)]);
      await loadSets(
        database,
        sets.map((set) => set.replace(".svg?1", `.svg?${night}`)),
      );
      await run();
      up = true;
    }
    expect(asked).toEqual(["neo", "neo"]);
    expect(await storedSymbols()).toEqual({ neo: svg("neo") });
  });

  it("takes only a whole SVG, and keeps the copy it has of a symbol that comes as anything else", async () => {
    const good = {
      plain: svg("plain"),
      spaced: svg("spaced").replace(/>$/, "\n>"),
      // As drawing programs write one.
      full: `\ufeff<?xml version="1.0"?>\n<!-- made -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "svg11.dtd" [<!ENTITY a "b">]>\n${svg("full")}\n<!-- end -->\n`,
    };
    const odd = {
      cut: svg("cut").slice(0, 50),
      emptied: "",
      // A pattern that tries each </svg> takes nearly a minute over this.
      flooded: "<svg></svg><!--".repeat(30_000),
      page: "<html><!-- <svg > --><body>Down for maintenance</body></html>",
      inlined: `<!doctype html><p>Down</p>${svg("logo")}`,
      latin: Buffer.from(svg("é"), "latin1"),
    };
    await loadSets(database, setsWith([...Object.keys(good), ...Object.keys(odd)]));
    await fakeSymbols().run();
    const before = await storedSymbols();
    const reply = (body: string | Buffer) => () =>
      new Response(new Uint8Array(Buffer.from(body)), {
        headers: { "Content-Type": "image/svg+xml" },
      });
    const { run } = fakeSymbols(
      Object.fromEntries(
        Object.entries({ ...good, ...odd }).map(([name, body]) => [name, reply(body)]),
      ),
    );
    expect(await run(true)).toMatchObject({
      status: "succeeded",
      counts: {
        problems: [
          { symbol: "cut", problem: "is cut short" },
          { symbol: "emptied", problem: "holds no <svg>" },
          { symbol: "flooded", problem: "is cut short" },
          { symbol: "inlined", problem: "holds no <svg>" },
          { symbol: "latin", problem: expect.stringContaining("utf-8") },
          { symbol: "page", problem: "holds no <svg>" },
        ],
      },
    });
    const now = await storedSymbols();
    expect(now).toEqual({ ...before, spaced: good.spaced, full: good.full.slice(1) });
  });

  it("gives up on a symbol that takes over 20 seconds, however steadily it comes", async () => {
    await loadSets(database, setsWith(["drips", "neo"]));
    vi.useFakeTimers({ toFake: ["performance"] });
    onTestFinished(() => void vi.useRealTimers());
    let sent = 0;
    const drips = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            sent += 1;
            vi.advanceTimersByTime(3000);
            controller.enqueue(new Uint8Array([0x20]));
            if (sent === 30) controller.close();
          },
        }),
        { headers: { "Content-Type": "image/svg+xml" } },
      );
    expect(await fakeSymbols({ drips }).run()).toMatchObject({
      counts: { added: 1, problems: [{ symbol: "drips", problem: "took over 20 seconds" }] },
    });
    expect(sent).toBeLessThan(10);
  });

  // Its session holds the lock that keeps a second run from asking for the same symbols.
  it.runIf(hasRealPostgres)("asks for nothing more once Postgres ends its session", async () => {
    await loadSets(database, setsWith(["neo", "one", "zen"]));
    const asked: string[] = [];
    const fetch = async (input: string | URL | Request) => {
      asked.push(String(input));
      await database.rows(sql`
        SELECT pg_terminate_backend(pid, 5000) FROM pg_locks
        WHERE locktype = 'advisory' AND pid <> pg_backend_pid()
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
      return new Response(svg("neo"), { headers: { "Content-Type": "image/svg+xml" } });
    };
    const client = createHttpClient({ fetch, sleep: async () => {} });
    const outcome = await importSetSymbols({ db: connectForImport(), client });
    expect(outcome.status).toBe("failed");
    expect(asked).toEqual([`${BASE}neo.svg?1`]);
  });
});
