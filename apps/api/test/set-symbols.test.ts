import { sql } from "drizzle-orm";
import postgres from "postgres";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { connectForImport } from "@/db/import-client";
import { DeadlineExceeded, type Db } from "@/db/query";
import { searchPublication, setSymbol } from "@/db/schema";
import { answerSetSymbol } from "@/db/set-symbol-endpoint";
import { invalidateSetSymbolCache, readWantedSymbols } from "@/db/set-symbols";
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

  it("serves repeat versioned GET/HEAD/304 from pre-encoded cache and reads unversioned or mismatched versions fresh", async () => {
    await loadSets(database, setsWith(["m11"]));
    const { run } = fakeSymbols();
    expect(await run()).toMatchObject({ status: "succeeded", counts: { added: 1 } });

    const [initialRow] = await database.db.select({ version: setSymbol.version }).from(setSymbol);
    const oldVersion = initialRow!.version;
    const oldEtag = `"${oldVersion}"`;
    const versioned = `/api/set-symbols/m11.svg?v=${oldVersion}`;

    const dbReads = vi.spyOn(database.db, "transaction");
    try {
      // Cold versioned miss populates the pre-encoded immutable cache in 1 DB read.
      const cold = await openSymbol(versioned);
      expect(cold.status).toBe(200);
      expect(cold.headers.get("ETag")).toBe(oldEtag);
      expect(cold.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
      expect(await cold.text()).toBe(svg("m11"));
      expect(dbReads).toHaveBeenCalledTimes(1);

      // Repeat versioned GET, HEAD, and 304 all hit the in-process cache without querying Postgres.
      const warmGet = await openSymbol(versioned);
      expect(warmGet.status).toBe(200);
      expect(await warmGet.text()).toBe(svg("m11"));

      const warmHead = await openSymbol(versioned, { method: "HEAD" });
      expect(warmHead.status).toBe(200);
      expect(warmHead.headers.get("ETag")).toBe(oldEtag);
      expect(await warmHead.text()).toBe("");

      const warm304 = await openSymbol(versioned, { headers: { "If-None-Match": oldEtag } });
      expect(warm304.status).toBe(304);
      expect(warm304.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
      expect(dbReads).toHaveBeenCalledTimes(1);

      // Out-of-process update becomes visible immediately on unversioned and mismatched ?v= reads.
      await database.rows(
        sql`UPDATE set_symbol SET svg = ${svg("out-of-proc-v2")} WHERE name = 'm11'`,
      );
      const [updatedRow] = await database.db.select({ version: setSymbol.version }).from(setSymbol);
      const newVersion = updatedRow!.version;
      expect(newVersion).not.toBe(oldVersion);

      const unversioned = await openSymbol("/api/set-symbols/m11.svg", {
        headers: { "If-None-Match": oldEtag },
      });
      expect(unversioned.status).toBe(200);
      expect(unversioned.headers.get("ETag")).toBe(`"${newVersion}"`);
      expect(unversioned.headers.get("Cache-Control")).toBe("no-cache");
      expect(await unversioned.text()).toBe(svg("out-of-proc-v2"));
      expect(dbReads).toHaveBeenCalledTimes(2);

      const mismatched = await openSymbol("/api/set-symbols/m11.svg?v=00000000", {
        headers: { "If-None-Match": oldEtag },
      });
      expect(mismatched.status).toBe(200);
      expect(mismatched.headers.get("ETag")).toBe(`"${newVersion}"`);
      expect(mismatched.headers.get("Cache-Control")).toBe("no-cache");
      expect(await mismatched.text()).toBe(svg("out-of-proc-v2"));
      expect(dbReads).toHaveBeenCalledTimes(3);
    } finally {
      dbReads.mockRestore();
    }
  });

  it("extracts set symbol names identically to the regex form across edge-case URIs", async () => {
    const uris = [
      `${BASE}m11.svg?1`,
      `${BASE}a25_0.svg`,
      `${BASE}m12.svg?extra=.svg`,
      `${BASE}default.svg?1`,
      `${BASE}M11.svg?1`,
      `${BASE}m-11.svg?1`,
      `${BASE}.svg?1`,
      `${BASE}sub/m11.svg?1`,
      `${BASE}m11.png?1`,
      `${BASE}m11?foo=.svg`,
      "https://example.com/sets/m11.svg?1",
      "http://svgs.scryfall.io/sets/m11.svg?1",
    ];
    await loadSets(database, setsWithSymbols(uris));

    const wanted = await readWantedSymbols(database.db, { force: true });
    const expected = await database.rows<{ name: string | null; uri: string }>(sql`
      SELECT name, min(uri) AS uri
      FROM (
        SELECT substring(
          icon_svg_uri FROM '^https://svgs[.]scryfall[.]io/sets/([a-z0-9_]+)[.]svg(?:[?]|$)'
        ) AS name, icon_svg_uri AS uri
        FROM card_set WHERE missing_since IS NULL
      ) listed
      WHERE name IS DISTINCT FROM 'default'
      GROUP BY name, CASE WHEN name IS NULL THEN uri END
      ORDER BY name, uri
    `);
    expect(wanted).toEqual(expected);
    expect(wanted.filter((row) => row.name !== null).map((row) => row.name)).toEqual([
      "a25_0",
      "m11",
      "m12",
    ]);
  });

  it.runIf(hasRealPostgres)(
    "invalidates cached versioned symbols after commit even when read during an uncommitted import",
    async () => {
      await loadSets(database, setsWith(["m11"]));
      const answers: Record<string, () => Response> = {};
      const { run } = fakeSymbols(answers);
      expect(await run()).toMatchObject({ status: "succeeded", counts: { added: 1 } });

      const [initialRow] = await database.db.select({ version: setSymbol.version }).from(setSymbol);
      const oldVersion = initialRow!.version;
      const oldEtag = `"${oldVersion}"`;
      const oldVersioned = `/api/set-symbols/m11.svg?v=${oldVersion}`;
      expect(await (await openSymbol(oldVersioned)).text()).toBe(svg("m11"));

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
          // Concurrent read while the import transaction is uncommitted still sees old v1.
          const during = await openSymbol(oldVersioned);
          expect(during.status).toBe(200);
          expect(await during.text()).toBe(svg("m11"));
        });

        expect(await pendingImport).toMatchObject({ status: "succeeded", counts: { changed: 1 } });
      } finally {
        await locker.end();
      }

      // Post-commit invalidation clears the cached old version so both the old versioned URL and
      // an unversioned conditional request return 200 with the committed SVG and no-cache.
      const afterOldVersioned = await openSymbol(oldVersioned);
      expect(afterOldVersioned.status).toBe(200);
      expect(afterOldVersioned.headers.get("Cache-Control")).toBe("no-cache");
      expect(afterOldVersioned.headers.get("ETag")).not.toBe(oldEtag);
      expect(await afterOldVersioned.text()).toBe(svg("committed-v2"));

      const afterUnversioned = await openSymbol("/api/set-symbols/m11.svg", {
        headers: { "If-None-Match": oldEtag },
      });
      expect(afterUnversioned.status).toBe(200);
      expect(afterUnversioned.headers.get("ETag")).not.toBe(oldEtag);
      expect(await afterUnversioned.text()).toBe(svg("committed-v2"));
    },
  );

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

  it("coalesces a cold burst of distinct versioned symbols into one query, keeps siblings alive on abort, and falls back for newly inserted symbols", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `s${String(i).padStart(2, "0")}`);
    await loadSets(database, setsWith(names));
    expect(await fakeSymbols().run()).toMatchObject({ status: "succeeded", counts: { added: 12 } });
    const stored = await database.db.select().from(setSymbol);
    const byName = new Map(stored.map((row) => [row.name, row.version]));

    // Cold burst of 6 distinct symbols + 1 caller that aborts immediately:
    // all coalesce into ONE single database transaction and warm the remaining 6 symbols too.
    const dbReads = vi.spyOn(database.db, "transaction");
    try {
      const leaving = new AbortController();
      const firstHalf = names.slice(0, 6);
      const coldBurst = firstHalf.map((name) =>
        openSymbol(`/api/set-symbols/${name}.svg?v=${byName.get(name)}`),
      );
      const aborted = openSymbol(`/api/set-symbols/${names[0]!}.svg?v=${byName.get(names[0]!)}`, {
        signal: leaving.signal,
      });
      leaving.abort();
      const [abortedRes, ...coldResponses] = await Promise.all([aborted, ...coldBurst]);
      expect(abortedRes.status).toBe(499);
      for (let i = 0; i < firstHalf.length; i++) {
        expect(coldResponses[i]!.status).toBe(200);
        expect(await coldResponses[i]!.text()).toBe(svg(firstHalf[i]!));
        expect(coldResponses[i]!.headers.get("Cache-Control")).toContain("immutable");
      }
      expect(dbReads).toHaveBeenCalledTimes(1);

      // The other 6 distinct symbols are ALREADY warm in cache: zero additional DB queries!
      const secondHalf = names.slice(6);
      const warmResponses = await Promise.all(
        secondHalf.map((name) => openSymbol(`/api/set-symbols/${name}.svg?v=${byName.get(name)}`)),
      );
      for (let i = 0; i < secondHalf.length; i++) {
        expect(warmResponses[i]!.status).toBe(200);
        expect(await warmResponses[i]!.text()).toBe(svg(secondHalf[i]!));
      }
      expect(dbReads).toHaveBeenCalledTimes(1);

      // A missing symbol falls back cleanly to a targeted read and returns 404.
      expect((await openSymbol("/api/set-symbols/nonexistent.svg?v=00000000")).status).toBe(404);
      expect(dbReads).toHaveBeenCalledTimes(2);

      // A symbol inserted directly via SQL after preload is still found via single-row fallback.
      await database.rows(
        sql`INSERT INTO set_symbol (name, svg) VALUES ('later', ${svg("later")})`,
      );
      const [later] = await database.rows<{ version: string }>(
        sql`SELECT version FROM set_symbol WHERE name = 'later'`,
      );
      const laterRes = await openSymbol(`/api/set-symbols/later.svg?v=${later!.version}`);
      expect(laterRes.status).toBe(200);
      expect(await laterRes.text()).toBe(svg("later"));
      expect(laterRes.headers.get("Cache-Control")).toContain("immutable");
      expect(dbReads).toHaveBeenCalledTimes(3);
    } finally {
      dbReads.mockRestore();
    }
  });

  it("keeps joined callers linearizable against an external update mid-preload and isolates per-caller deadlines", async () => {
    await loadSets(database, setsWith(["lea", "leb"]));
    expect(await fakeSymbols().run()).toMatchObject({ status: "succeeded", counts: { added: 2 } });
    const stored = await database.db.select().from(setSymbol);
    const byName = new Map(stored.map((row) => [row.name, row.version]));
    const oldLeaVersion = byName.get("lea")!;
    const oldEtag = `"${oldLeaVersion}"`;

    // 1. External update commits while a cold preload has already read the pre-update snapshot.
    // A joined caller arriving after the external commit with a mismatched ?v= and old ETag
    // must NOT get a stale 304 or stale SVG from the earlier preload snapshot.
    const releasePreload = Promise.withResolvers<void>();
    const origTx = database.db.transaction.bind(database.db);
    const dbReads = vi
      .spyOn(database.db, "transaction")
      .mockImplementationOnce(async (work, ...rest) => {
        const snapshot = await origTx(work, ...rest);
        await releasePreload.promise;
        return snapshot;
      });
    try {
      const starter = openSymbol(`/api/set-symbols/leb.svg?v=${byName.get("leb")!}`);
      await vi.waitFor(() => expect(dbReads).toHaveBeenCalledTimes(1));

      // External process updates `lea` while starter's preload is still in flight.
      await database.rows(sql`UPDATE set_symbol SET svg = ${svg("lea-v2")} WHERE name = 'lea'`);
      const joinedStale = openSymbol(`/api/set-symbols/lea.svg?v=00000000`, {
        headers: { "If-None-Match": oldEtag },
      });
      releasePreload.resolve();

      const [starterRes, joinedRes] = await Promise.all([starter, joinedStale]);
      expect(starterRes.status).toBe(200);
      expect(await starterRes.text()).toBe(svg("leb"));
      expect(joinedRes.status).toBe(200);
      expect(joinedRes.headers.get("Cache-Control")).toBe("no-cache");
      expect(joinedRes.headers.get("ETag")).not.toBe(oldEtag);
      expect(await joinedRes.text()).toBe(svg("lea-v2"));
    } finally {
      releasePreload.resolve();
      dbReads.mockRestore();
    }

    // 2. Late caller joining an almost-expired preload falls back within its own remaining budget.
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    invalidateSetSymbolCache();
    const slowPreload = vi.spyOn(database.db, "transaction").mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          setTimeout(() => reject(new DeadlineExceeded()), 1_000);
        }),
    );
    try {
      const early = openSymbol(`/api/set-symbols/leb.svg?v=${byName.get("leb")!}`);
      await vi.advanceTimersByTimeAsync(700);
      const late = openSymbol(`/api/set-symbols/leb.svg?v=${byName.get("leb")!}`);
      await vi.advanceTimersByTimeAsync(300);
      const [earlyRes, lateRes] = await Promise.all([early, late]);
      expect(earlyRes.status).toBe(503);
      expect(lateRes.status).toBe(200);
      expect(await lateRes.text()).toBe(svg("leb"));
    } finally {
      slowPreload.mockRestore();
      vi.useRealTimers();
    }
  });

  it("does not populate a newer cache generation when invalidated mid-preload and recovers after a preload error", async () => {
    await loadSets(database, setsWith(["m11"]));
    expect(await fakeSymbols().run()).toMatchObject({ status: "succeeded", counts: { added: 1 } });
    const [v1] = await database.db.select({ version: setSymbol.version }).from(setSymbol);
    const oldVersion = v1!.version;

    const releasePreload = Promise.withResolvers<void>();
    const origTx = database.db.transaction.bind(database.db);
    const dbReads = vi
      .spyOn(database.db, "transaction")
      .mockImplementationOnce(async (work, ...rest) => {
        const snapshot = await origTx(work, ...rest);
        await releasePreload.promise;
        return snapshot;
      });
    try {
      const preCommitReader = openSymbol(`/api/set-symbols/m11.svg?v=${oldVersion}`);
      await vi.waitFor(() => expect(dbReads).toHaveBeenCalledTimes(1));

      // Commit new SVG and invalidate generation while the old preload is still in flight.
      await database.rows(sql`UPDATE set_symbol SET svg = ${svg("m11-v2")} WHERE name = 'm11'`);
      invalidateSetSymbolCache();
      releasePreload.resolve();

      expect((await preCommitReader).status).toBe(200);

      // Next reader in the new generation must see m11-v2 with no-cache, never stale cached v1.
      const after = await openSymbol(`/api/set-symbols/m11.svg?v=${oldVersion}`);
      expect(after.status).toBe(200);
      expect(after.headers.get("Cache-Control")).toBe("no-cache");
      expect(await after.text()).toBe(svg("m11-v2"));

      // A failed preload clears in-flight state cleanly so the next request retries and succeeds.
      invalidateSetSymbolCache();
      dbReads.mockRejectedValueOnce(new Error("transient db error"));
      await expect(openSymbol(`/api/set-symbols/m11.svg?v=${oldVersion}`)).rejects.toThrow(
        "transient db error",
      );
      const recovered = await openSymbol(`/api/set-symbols/m11.svg?v=${oldVersion}`);
      expect(recovered.status).toBe(200);
      expect(await recovered.text()).toBe(svg("m11-v2"));
    } finally {
      releasePreload.resolve();
      dbReads.mockRestore();
    }
  });

  it("recovers cleanly when every caller in a cold preload aborts before Postgres answers", async () => {
    await loadSets(database, setsWith(["lea", "leb"]));
    expect(await fakeSymbols().run()).toMatchObject({ status: "succeeded", counts: { added: 2 } });
    const stored = await database.db.select().from(setSymbol);
    const byName = new Map(stored.map((row) => [row.name, row.version]));

    const gate = Promise.withResolvers<void>();
    const origTx = database.db.transaction.bind(database.db);
    const dbReads = vi
      .spyOn(database.db, "transaction")
      .mockImplementationOnce(async (work, ...rest) => {
        await gate.promise;
        return origTx(work, ...rest);
      });
    try {
      const a = new AbortController();
      const b = new AbortController();
      const reqA = openSymbol(`/api/set-symbols/lea.svg?v=${byName.get("lea")}`, {
        signal: a.signal,
      });
      const reqB = openSymbol(`/api/set-symbols/leb.svg?v=${byName.get("leb")}`, {
        signal: b.signal,
      });
      // First caller leaves; preload stays alive until the second caller also leaves.
      a.abort();
      expect((await reqA).status).toBe(499);
      b.abort();
      expect((await reqB).status).toBe(499);
      // Release the blocked mock transaction so the single-connection test pool slot frees up.
      gate.resolve();
      const recovered = await openSymbol(`/api/set-symbols/lea.svg?v=${byName.get("lea")}`);
      expect(recovered.status).toBe(200);
      expect(await recovered.text()).toBe(svg("lea"));
      expect(dbReads).toHaveBeenCalledTimes(2);
      // The second symbol was preloaded by the recovered query: 0 more DB reads.
      const warm = await openSymbol(`/api/set-symbols/leb.svg?v=${byName.get("leb")}`);
      expect(warm.status).toBe(200);
      expect(await warm.text()).toBe(svg("leb"));
      expect(dbReads).toHaveBeenCalledTimes(2);
    } finally {
      gate.resolve();
      dbReads.mockRestore();
    }
  });

  it("detaches a late waiter at preload.deadline without waiting for cancellation grace and rechecks cache before fallback", async () => {
    await loadSets(database, setsWith(["lea", "leb"]));
    expect(await fakeSymbols().run()).toMatchObject({ status: "succeeded", counts: { added: 2 } });
    const stored = await database.db.select().from(setSymbol);
    const byName = new Map(stored.map((row) => [row.name, row.version]));

    // Use a 2-slot Db view (production `shops` pool has 4 slots) so a hung preload sitting in
    // Postgres's 250 ms cancellation grace doesn't block a concurrent fallback or unversioned read.
    const pooledDb = Object.assign(Object.create(database.db) as Db, {
      $client: { options: { max: 2 } },
      transaction: database.db.transaction.bind(database.db),
    });
    const openPooled = async (path: string) => {
      const url = new URL(path, "http://localhost");
      const file = url.pathname.split("/").at(-1)!;
      return (await answerSetSymbol(pooledDb, new Request(url), file)).response;
    };

    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    const origTx = database.db.transaction.bind(database.db);
    try {
      // 1. Preload stays pending for 1,250 ms (simulating 250 ms direct-read cancellation grace
      // past its 1,000 ms deadline). A late waiter detaches right at t=1,000 ms and succeeds.
      invalidateSetSymbolCache();
      let graceSettled = false;
      const hungGrace = vi.spyOn(pooledDb, "transaction").mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            setTimeout(() => {
              graceSettled = true;
              reject(new DeadlineExceeded());
            }, 1_250);
          }),
      );
      try {
        const early = openPooled(`/api/set-symbols/lea.svg?v=${byName.get("lea")!}`);
        await vi.advanceTimersByTimeAsync(700);
        const late = openPooled(`/api/set-symbols/leb.svg?v=${byName.get("leb")!}`);
        // Advance only to preload.deadline (1,000 ms); grace does not settle until 1,250 ms.
        await vi.advanceTimersByTimeAsync(300);
        expect(graceSettled).toBe(false);
        const [earlyRes, lateRes] = await Promise.all([early, late]);
        expect(earlyRes.status).toBe(503);
        expect(lateRes.status).toBe(200);
        expect(await lateRes.text()).toBe(svg("leb"));
        await vi.advanceTimersByTimeAsync(250);
        expect(graceSettled).toBe(true);
      } finally {
        await vi.advanceTimersByTimeAsync(250);
        hungGrace.mockRestore();
      }

      // 2. While a late waiter waits on an expiring preload, an unversioned read populates
      // cache.entries for `leb`; on detach at preload.deadline, the late waiter gets a cache hit
      // with zero fallback DB query.
      invalidateSetSymbolCache();
      const dbReads = vi
        .spyOn(pooledDb, "transaction")
        .mockImplementationOnce(
          () =>
            new Promise((_, reject) => {
              setTimeout(() => reject(new DeadlineExceeded()), 1_250);
            }),
        )
        .mockImplementationOnce((work, ...rest) => origTx(work, ...rest));
      try {
        const early = openPooled(`/api/set-symbols/lea.svg?v=${byName.get("lea")!}`);
        await vi.advanceTimersByTimeAsync(700);
        const late = openPooled(`/api/set-symbols/leb.svg?v=${byName.get("leb")!}`);
        await vi.advanceTimersByTimeAsync(100);
        // Unversioned request bypasses preload and caches `leb\0<version>` in cache.entries.
        const unversioned = await openPooled("/api/set-symbols/leb.svg");
        expect(unversioned.status).toBe(200);
        expect(dbReads).toHaveBeenCalledTimes(2);

        // At t=1,000 ms, late detaches at preload.deadline and hits cache with NO 3rd DB call!
        await vi.advanceTimersByTimeAsync(200);
        const [earlyRes, lateRes] = await Promise.all([early, late]);
        expect(earlyRes.status).toBe(503);
        expect(lateRes.status).toBe(200);
        expect(lateRes.headers.get("Cache-Control")).toContain("immutable");
        expect(await lateRes.text()).toBe(svg("leb"));
        expect(dbReads).toHaveBeenCalledTimes(2);
      } finally {
        await vi.advanceTimersByTimeAsync(250);
        dbReads.mockRestore();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
