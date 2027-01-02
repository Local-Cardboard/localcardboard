import { createHash } from "node:crypto";
import { once } from "node:events";
import fsPromises, { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect, type AddressInfo } from "node:net";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type SQL, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Db } from "@/db/query";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { createHttpClient } from "@/lib/http-client";
import { createScryfallPace, isScryfall, type ScryfallPace } from "@/lib/http-client/scryfall-pace";
import { createDevAssetsHandler, type DevPrinting, type DevRuling } from "@/tools/dev-assets";
import { createDevAssetsServer } from "@/tools/dev-assets-server";
import { openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import { deferred } from "./proofs/virtual-loop";
import { TABLES_REPLY, verified, withSilentDaemon } from "./search-daemon-fixture";
import {
  criteriaLines,
  editedLine,
  fixturePrinting,
  layoutLines,
  loadPrices,
  loadPrintings,
  loadSets,
  markMissing,
  printingId,
  searchLine,
  setKindLines,
} from "./search-fixtures";
import { webp } from "./webp";
import { selfSigned } from "./self-signed";

const MECHTITAN_NAME = "Mechtitan // Mechtitan";
const MECHTITAN_LINE = layoutLines.find(
  (line) => (JSON.parse(line) as { name: string }).name === MECHTITAN_NAME,
)!;
const MECHTITAN_ID = (JSON.parse(MECHTITAN_LINE) as { id: string }).id;
const CONTENT_WARNING_LINE = editedLine(searchLine("Shock"), 901, {
  name: "Hidden Card",
  content_warning: true,
});
const CONTENT_WARNING_ID = (JSON.parse(CONTENT_WARNING_LINE) as { id: string }).id;
const MISSING_LINE = editedLine(searchLine("Shock"), 902, {
  name: "Gone Card",
});
const MISSING_ID = (JSON.parse(MISSING_LINE) as { id: string }).id;
const FACE_COLLISION_LINE = editedLine(searchLine("Shock"), 903, {
  name: "Aardvark // Shock",
  layout: "split",
  oracle_id: "33333333-3333-4333-8333-333333333333",
  oracle_text: null,
  flavor_text: null,
  card_faces: [
    { name: "Aardvark", oracle_text: "First face text.", mana_cost: "{R}", type_line: "Instant" },
    { name: "Shock", oracle_text: "Second face text.", mana_cost: "{R}", type_line: "Instant" },
  ],
});
const FACE_COLLISION_ID = (JSON.parse(FACE_COLLISION_LINE) as { id: string }).id;

const DELVER_LINE = criteriaLines.find(
  (line) =>
    (JSON.parse(line) as { name: string }).name === "Delver of Secrets // Insectile Aberration",
)!;
const DELVER_ID = (JSON.parse(DELVER_LINE) as { id: string }).id;
const COSTED_REVERSIBLE_LINE = (() => {
  const [front, back] = (JSON.parse(MECHTITAN_LINE) as { card_faces: object[] }).card_faces;
  return editedLine(MECHTITAN_LINE, 904, {
    card_faces: [
      { ...front, mana_cost: "{3}{U}" },
      { ...back, mana_cost: "{2}{R}" },
    ],
  });
})();
const COSTED_REVERSIBLE_ID = (JSON.parse(COSTED_REVERSIBLE_LINE) as { id: string }).id;
const TREASURE_LINE = setKindLines.find(
  (line) => (JSON.parse(line) as { name: string }).name === "Treasure",
)!;
const TREASURE_ID = (JSON.parse(TREASURE_LINE) as { id: string }).id;
const TREASURE_REPRINT_LINE = editedLine(TREASURE_LINE, 909, { released_at: "2020-01-01" });
const TREASURE_HELPER_LINE = editedLine(searchLine("Shock"), 910, {
  name: "Treasure",
  type_line: "Card",
  mana_cost: "",
  oracle_id: "11111111-1111-4111-8111-111111111111",
});
const TREASURE_HELPER_ID = (JSON.parse(TREASURE_HELPER_LINE) as { id: string }).id;
const namedLine = (n: number, name: string, oracleDigit: number) =>
  editedLine(searchLine("Shock"), n, {
    name,
    oracle_id: `${String(oracleDigit).repeat(8)}-${String(oracleDigit).repeat(4)}-4${String(oracleDigit).repeat(3)}-8${String(oracleDigit).repeat(3)}-${String(oracleDigit).repeat(12)}`,
  });
const BURIED_TREASURE_LINE = namedLine(905, "Buried Treasure", 4);
const BURIED_TREASURE_ID = (JSON.parse(BURIED_TREASURE_LINE) as { id: string }).id;
const ACH_HANS_LINE = namedLine(906, '"Ach! Hans, Run!"', 5);
const ERASE_LINE = namedLine(907, "Erase (Not the Urza's Legacy One)", 6);
const [front, back] = (JSON.parse(DELVER_LINE) as { card_faces: object[] }).card_faces;
const FRONT_ONLY = editedLine(DELVER_LINE, 914, {
  released_at: "2000-01-01",
  card_faces: [front, { ...back, image_uris: null }],
});
const VERSIONED_LINE = namedLine(908, "Versioned Card", 7);
const VERSIONED_ID = (JSON.parse(VERSIONED_LINE) as { id: string }).id;
const OLD_TRK_SET_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const CURRENT_TRK_SET_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const OLD_TRK_LINE = editedLine(searchLine("Shock"), 911, {
  name: "Old Reused Set Printing",
  set: "trk",
  set_id: OLD_TRK_SET_ID,
  collector_number: "3",
  released_at: "2026-12-01",
});
const CURRENT_TRK_LINE = editedLine(searchLine("Shock"), 912, {
  name: "Current Reused Set Printing",
  set: "trk",
  set_id: CURRENT_TRK_SET_ID,
  collector_number: "3",
  released_at: "2025-01-01",
});
const CURRENT_TRK_ID = (JSON.parse(CURRENT_TRK_LINE) as { id: string }).id;
const TRK_SETS = [
  JSON.stringify({
    id: OLD_TRK_SET_ID,
    code: "trk",
    name: "Old TRK",
    set_type: "expansion",
    icon_svg_uri: "https://svgs.scryfall.io/sets/trk.svg",
    digital: false,
  }),
  JSON.stringify({
    id: CURRENT_TRK_SET_ID,
    code: "trk",
    name: "Current TRK",
    set_type: "expansion",
    icon_svg_uri: "https://svgs.scryfall.io/sets/trk.svg",
    digital: false,
  }),
];

const BOLT_M11_ID = printingId("Lightning Bolt", "m11");
const BOLT_LEA_ID = printingId("Lightning Bolt", "lea");
const SHOCK_ID = printingId("Shock");

let database: TestDatabase;
let cacheDir: string;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  await loadPrintings(database, [
    searchLine("Lightning Bolt", "m11"),
    searchLine("Lightning Bolt", "lea"),
    searchLine("Shock"),
    MECHTITAN_LINE,
    CONTENT_WARNING_LINE,
    MISSING_LINE,
    FACE_COLLISION_LINE,
    DELVER_LINE,
    COSTED_REVERSIBLE_LINE,
    TREASURE_LINE,
    TREASURE_REPRINT_LINE,
    TREASURE_HELPER_LINE,
    BURIED_TREASURE_LINE,
    ACH_HANS_LINE,
    ERASE_LINE,
    FRONT_ONLY,
    VERSIONED_LINE,
    OLD_TRK_LINE,
    CURRENT_TRK_LINE,
  ]);
  await loadSets(database, [TRK_SETS[0]!]);
  await database.rows(
    sql`UPDATE card_set SET missing_since = now() WHERE scryfall_id = ${OLD_TRK_SET_ID}::uuid`,
  );
  await loadSets(database, [TRK_SETS[1]!]);
  await markMissing(database, [MISSING_ID]);
  await loadPrices(database, [
    { scryfallId: BOLT_M11_ID, finish: "nonfoil", price: "1.25" },
    { scryfallId: BOLT_M11_ID, finish: "foil", price: "3.50" },
    { scryfallId: SHOCK_ID, finish: "nonfoil", price: "0.25" },
  ]);
});

beforeEach(async () => {
  if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
  cacheDir = await mkdtemp(join(tmpdir(), "lcb-dev-assets-test-"));
});

afterAll(async () => {
  if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
  await database.close();
});

const noNetwork: typeof fetch = async () => {
  throw new Error("unexpected network call");
};

function makeHandler(
  fakeFetch: typeof fetch = noNetwork,
  scryfallPace?: ScryfallPace,
  extra?: Partial<Parameters<typeof createDevAssetsHandler>[0]>,
) {
  return createDevAssetsHandler({
    db: database.db,
    createClient: (options) =>
      createHttpClient({
        ...options,
        fetch: fakeFetch,
        sleep: async () => {},
        scryfallPace,
        allowUrl: isScryfall,
      }),
    cacheDir,
    rulingsCacheDir: join(cacheDir, "rulings"),
    ...extra,
  });
}

function linkHash(url: string): string {
  return createHash("sha256").update(url).digest("hex").slice(0, 16);
}

function expectedImageUrl(line: string, face: number, size: "thumb" | "grid" | "display"): string {
  const parsed = JSON.parse(line) as {
    id: string;
    image_uris?: Record<string, string>;
    card_faces?: { image_uris?: Record<string, string> }[];
  };
  const sourceUrl = parsed.image_uris?.[size] ?? parsed.card_faces?.[face]?.image_uris?.[size];
  if (!sourceUrl) throw new Error(`missing ${size} image for face ${face} of ${parsed.id}`);
  return `/images/${parsed.id}/${face}/${size}.webp?v=${linkHash(sourceUrl)}`;
}

// Calls `run` once the second request has read its printing from Postgres and joined the first.
function onSecondRead(run: () => void) {
  const execute = database.db.execute.bind(database.db);
  let reads = 0;
  const spy = vi.spyOn(database.db, "execute").mockImplementation((async (query: SQL) => {
    const found = await execute(query);
    if (++reads === 2) setImmediate(run);
    return found;
  }) as never);
  onTestFinished(() => spy.mockRestore());
}

// Calls `run` once the second image lookup transaction/query has completed.
function onSecondImageRead(run: () => void) {
  const transaction = database.db.transaction.bind(database.db);
  let reads = 0;
  const spy = vi.spyOn(database.db, "transaction").mockImplementation((async (
    ...args: Parameters<Db["transaction"]>
  ) => {
    const found = await transaction(...args);
    if (++reads === 2) setImmediate(run);
    return found;
  }) as never);
  onTestFinished(() => spy.mockRestore());
}

async function readJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function requestedUrl(input: Parameters<typeof fetch>[0]): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function webpResponse(bytes: Buffer): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { "Content-Type": "image/webp" },
  });
}

describe("dev card asset server", () => {
  it("answers / and /health", async () => {
    const handle = makeHandler();

    const health = await handle(new Request("http://127.0.0.1:3011/health"));
    expect(health.status).toBe(200);
    expect(await readJson(health)).toEqual({ ok: true });

    const root = await handle(new Request("http://127.0.0.1:3011/"));
    expect(root.status).toBe(200);
    const rootBody = await readJson<{ imageSizes: string[] }>(root);
    expect(rootBody.imageSizes).toEqual(["thumb", "grid", "display"]);

    const head = await handle(new Request("http://127.0.0.1:3011/health", { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("looks up a printing by id, set+number, name, and search query with MTGJSON market prices", async () => {
    const handle = makeHandler();

    const byId = await handle(new Request(`http://127.0.0.1:3011/printings?id=${BOLT_M11_ID}`));
    expect(byId.status).toBe(200);
    const byIdBody = await readJson<{ count: number; printings: DevPrinting[] }>(byId);
    expect(byIdBody.count).toBe(1);
    const bolt = byIdBody.printings[0]!;
    expect(bolt).toEqual({
      scryfallId: BOLT_M11_ID,
      oracleId: "4457ed35-7c10-48c8-9776-456485fdf070",
      name: "Lightning Bolt",
      setCode: "m11",
      setName: "Magic 2011",
      setType: "core",
      collectorNumber: "149",
      releasedAt: "2010-07-16",
      rarity: "common",
      layout: "normal",
      manaCost: "{R}",
      typeLine: "Instant",
      oracleText: "Lightning Bolt deals 3 damage to any target.",
      flavorText: null,
      artist: "Christopher Moeller",
      finishes: ["nonfoil", "foil"],
      legalities: expect.objectContaining({ modern: "legal" }),
      marketPrices: {
        nonfoil: { price: "1.25", priceDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
        foil: { price: "3.50", priceDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
      },
      images: [
        {
          face: 0,
          name: "Lightning Bolt",
          urls: {
            thumb: expectedImageUrl(searchLine("Lightning Bolt", "m11"), 0, "thumb"),
            grid: expectedImageUrl(searchLine("Lightning Bolt", "m11"), 0, "grid"),
            display: expectedImageUrl(searchLine("Lightning Bolt", "m11"), 0, "display"),
          },
        },
      ],
      faces: [],
      rulings: `/rulings/${BOLT_M11_ID}`,
      scryfall: expect.objectContaining({ id: BOLT_M11_ID }),
    });

    const bySet = await handle(new Request("http://127.0.0.1:3011/printings?set=LEA&number=161"));
    expect(bySet.status).toBe(200);
    const bySetBody = await readJson<{ count: number; printings: DevPrinting[] }>(bySet);
    expect(bySetBody.printings.map((p) => p.scryfallId)).toEqual([BOLT_LEA_ID]);

    const reusedSet = await handle(new Request("http://127.0.0.1:3011/printings?set=TRK&number=3"));
    expect(reusedSet.status).toBe(200);
    const reusedSetBody = await readJson<{ count: number; printings: DevPrinting[] }>(reusedSet);
    expect(reusedSetBody.printings.map((p) => p.scryfallId)).toEqual([CURRENT_TRK_ID]);

    const byName = await handle(new Request("http://127.0.0.1:3011/printings?name=Shock"));
    expect(byName.status).toBe(200);
    const byNameBody = await readJson<{ count: number; printings: DevPrinting[] }>(byName);
    expect(byNameBody.printings[0]?.scryfallId).toBe(SHOCK_ID);
    expect(byNameBody.printings[0]?.marketPrices.nonfoil?.price).toBe("0.25");

    const faceSplit = await handle(
      new Request(`http://127.0.0.1:3011/printings?id=${FACE_COLLISION_ID}`),
    );
    expect(faceSplit.status).toBe(200);
    const faceSplitBody = await readJson<{ printings: DevPrinting[] }>(faceSplit);
    expect(faceSplitBody.printings[0]?.oracleText).toBe("First face text.\n//\nSecond face text.");

    const bySearch = await handle(
      new Request("http://127.0.0.1:3011/printings?q=t:instant&limit=2"),
    );
    expect(bySearch.status).toBe(200);
    const bySearchBody = await readJson<{ total: number; count: number; printings: DevPrinting[] }>(
      bySearch,
    );
    expect(bySearchBody.count).toBe(2);
    expect(bySearchBody.total).toBeGreaterThanOrEqual(2);
  });

  it("routes /printings?q= through the search daemon when LCB_SEARCH_SOCKET is set and falls back to Postgres when unreachable", async () => {
    const handle = makeHandler();
    const boltRow = [
      "4457ed35-7c10-48c8-9776-456485fdf070",
      1,
      "Lightning Bolt",
      BOLT_M11_ID,
      "m11",
      "149",
      "2010-07-16",
      0,
    ];
    try {
      vi.stubEnv("LCB_SEARCH_FALLBACK", "");
      await verified(database, TABLES_REPLY.generation);
      await withSilentDaemon(
        TABLES_REPLY,
        async (received) => {
          const response = await handle(
            new Request("http://127.0.0.1:3011/printings?q=t:instant&limit=2"),
          );
          expect(response.status).toBe(200);
          expect(received).toContain("search");
          const body = await readJson<{ total: number; count: number; printings: DevPrinting[] }>(
            response,
          );
          expect(body.total).toBe(1);
          expect(body.count).toBe(1);
          expect(body.printings.map((printing) => printing.scryfallId)).toEqual([BOLT_M11_ID]);
        },
        { search: { areaShops: [], rows: [boltRow], images: [null], total: 1, leftOut: 0 } },
      );

      vi.stubEnv("LCB_SEARCH_SOCKET", join(cacheDir, "missing.sock"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const fallback = await handle(
          new Request("http://127.0.0.1:3011/printings?q=t:instant&limit=2"),
        );
        expect(fallback.status).toBe(200);
        const fallbackBody = await readJson<{ total: number; count: number }>(fallback);
        expect(fallbackBody.count).toBe(2);
        expect(fallbackBody.total).toBeGreaterThanOrEqual(2);
        expect(warn).toHaveBeenCalledOnce();

        const health = await handle(new Request("http://127.0.0.1:3011/health"));
        expect(health.status).toBe(200);
        expect(await readJson(health)).toEqual({ ok: true });
      } finally {
        warn.mockRestore();
      }
    } finally {
      await database.rows(sql`DELETE FROM search_publication`);
      closeSearchDaemons();
      vi.unstubAllEnvs();
    }
  });

  it("returns both faces for a two-image printing and hides missing or content-warning printings", async () => {
    const handle = makeHandler();

    const twoFace = await handle(new Request(`http://127.0.0.1:3011/printings?id=${MECHTITAN_ID}`));
    expect(twoFace.status).toBe(200);
    const body = await readJson<{ printings: DevPrinting[] }>(twoFace);
    expect(body.printings[0]?.images).toHaveLength(2);
    expect(body.printings[0]?.images[1]?.face).toBe(1);
    expect(body.printings[0]?.images[1]?.urls.display).toBe(
      expectedImageUrl(MECHTITAN_LINE, 1, "display"),
    );

    for (const hiddenId of [CONTENT_WARNING_ID, MISSING_ID]) {
      const lookup = await handle(new Request(`http://127.0.0.1:3011/printings?id=${hiddenId}`));
      expect((await readJson<{ count: number }>(lookup)).count).toBe(0);

      const image = await handle(
        new Request(`http://127.0.0.1:3011/images/${hiddenId}/display.webp`),
      );
      expect(image.status).toBe(404);
    }
  });

  it("fetches a WebP image once through HttpClient, caches it on disk, and coalesces concurrent requests", async () => {
    const webpBytes = webp("bolt-display");
    const calls: { url: string; accept: string | null }[] = [];
    const { promise: fetchStarted, resolve: notifyFetchStarted } = deferred<void>();
    const { promise: fetchReady, resolve: releaseFetch } = deferred<void>();

    const handle = makeHandler(async (input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: requestedUrl(input), accept: headers.get("accept") });
      notifyFetchStarted();
      await fetchReady;
      return webpResponse(webpBytes);
    });
    onSecondImageRead(releaseFetch);

    const url = `http://127.0.0.1:3011/images/${BOLT_M11_ID}/display.webp`;
    const first = handle(new Request(url));
    await fetchStarted;
    const concurrent = handle(
      new Request(`http://127.0.0.1:3011/images/${BOLT_M11_ID}/0/display.webp`),
    );
    const [res1, res2] = await Promise.all([first, concurrent]);
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(res1.headers.get("Content-Type")).toBe("image/webp");
    expect(res1.headers.get("Cache-Control")).toBe("private, no-cache");
    expect(res1.headers.get("X-Image-Cache")).toBe("miss");
    expect(res2.headers.get("X-Image-Cache")).toBe("miss");
    expect(Buffer.from(await res1.arrayBuffer())).toEqual(webpBytes);
    expect(Buffer.from(await res2.arrayBuffer())).toEqual(webpBytes);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("/display/");
    expect(calls[0]?.accept).toBe("image/webp");

    const cached = await handle(new Request(url));
    expect(cached.status).toBe(200);
    expect(cached.headers.get("Cache-Control")).toBe("private, no-cache");
    expect(cached.headers.get("X-Image-Cache")).toBe("hit");
    expect(Buffer.from(await cached.arrayBuffer())).toEqual(webpBytes);
    expect(calls).toHaveLength(1);
  });

  it("queues connections only until send, even if earlier replies stall", async () => {
    const { promise: turn, resolve: start } = deferred<void>();
    const { promise: stalled, resolve: release } = deferred<void>();
    let waiting = 0;
    let peak = 0;
    let sent = 0;
    const pace: ScryfallPace = {
      async send(request) {
        peak = Math.max(peak, ++waiting);
        await turn;
        waiting--;
        return request();
      },
      pause: async () => {},
    };
    const handle = makeHandler(async (input) => {
      const url = requestedUrl(input);
      if (++sent <= 2) await stalled;
      if (url.endsWith("/rulings"))
        return Response.json({ object: "list", data: [], has_more: false });
      return webpResponse(webp(url));
    }, pace);
    const get = (path: string) => handle(new Request("http://127.0.0.1" + path));
    const gallery = Promise.all([
      ...[0, 1].flatMap((face) =>
        ["grid", "thumb", "display"].map((size) =>
          get(`/images/${DELVER_ID}/${face}/${size}.webp`),
        ),
      ),
      get(`/rulings/${DELVER_ID}`),
    ]);
    try {
      await vi.waitFor(() => expect(waiting).toBe(2));
      start();
      await vi.waitFor(() => expect(sent).toBe(7));
    } finally {
      start();
      release();
      await gallery;
    }
    expect((await gallery).map((r) => r.status)).toEqual(Array(7).fill(200));
    expect(peak).toBe(2);
  });

  it("fetches the back face WebP for a two-image printing", async () => {
    const backBytes = webp("mechtitan-back");
    const urls: string[] = [];
    const handle = makeHandler(async (input) => {
      urls.push(requestedUrl(input));
      return webpResponse(backBytes);
    });

    const back = await handle(
      new Request(`http://127.0.0.1:3011/images/${MECHTITAN_ID}/1/grid.webp`),
    );
    expect(back.status).toBe(200);
    expect(Buffer.from(await back.arrayBuffer())).toEqual(backBytes);
    expect(urls[0]).toContain("/grid/back/");

    const missingFace = await handle(
      new Request(`http://127.0.0.1:3011/images/${BOLT_M11_ID}/1/grid.webp`),
    );
    expect(missingFace.status).toBe(404);
  });

  it("rejects bad parameters with 400 and an error message", async () => {
    const handle = makeHandler();

    for (const [path, expected] of [
      ["/printings", /Give one of/],
      ["/printings?id=not-a-uuid", /Scryfall UUID/],
      ["/printings?set=m11", /together/],
      ["/printings?q=t:instant&limit=999", /whole number/],
      ["/printings?q=t:instant&page=0", /page/],
      ["/printings?q=t:instant&page=1.5", /page/],
      ["/printings?name=Shock&page=2", /page/],
      ["/images/not-a-uuid/display.webp", /Image path must be/],
      [`/images/${BOLT_M11_ID}/large.jpg`, /Image path must be/],
    ] as const) {
      const res = await handle(new Request(`http://127.0.0.1:3011${path}`));
      expect(res.status, path).toBe(400);
      const body = await readJson<{ error: string }>(res);
      expect(body.error, path).toMatch(expected);
    }
  });

  it("keeps fetching images after a 429, while every 429 still pauses the shared Scryfall pace", async () => {
    const answers = [429, 200, 429, 200, 200, 429, 429, 200];
    const pauses: number[] = [];
    const sharedPace: ScryfallPace = {
      send: (send) => send(),
      pause: async (ms) => {
        pauses.push(ms);
      },
    };
    const handle = makeHandler(async () => {
      const status = answers.shift();
      if (status === undefined) throw new Error("more fetches than answers");
      return status === 200 ? webpResponse(webp("ok")) : new Response(null, { status });
    }, sharedPace);

    const statuses: number[] = [];
    for (const path of [
      `${BOLT_M11_ID}/thumb`, // 429, then 200 after the lockout
      `${BOLT_M11_ID}/grid`, // 429, then 200 after the lockout
      `${SHOCK_ID}/thumb`, // 200
      `${SHOCK_ID}/grid`, // 429 twice: given up
      `${SHOCK_ID}/display`, // 200
    ]) {
      const response = await handle(new Request(`http://127.0.0.1:3011/images/${path}.webp`));
      statuses.push(response.status);
    }

    expect({ statuses, pauses, unused: answers }).toEqual({
      statuses: [200, 200, 200, 502, 200],
      pauses: [30_000, 30_000, 30_000, 30_000],
      unused: [],
    });
  });

  it.each([
    ["name=Shock", "limit=1&name=%20Shock%20"],
    ["q=is:transform", "page=1&limit=10&q=is:transform"],
    [`id=${SHOCK_ID}`, `id=${SHOCK_ID.toUpperCase()}`],
    ["set=lea&number=161", "number=161&set=LEA"],
  ])("shares only simultaneous lookups for %s, including HEAD", async (query, variant) => {
    const handle = makeHandler();
    const ask = (params: string, method = "GET") =>
      handle(new Request(`http://127.0.0.1/printings?${params}`, { method }));
    const execute = vi.spyOn(database.db, "execute");
    const transaction = vi.spyOn(database.db, "transaction");
    const calls = () => execute.mock.calls.length + transaction.mock.calls.length;
    try {
      const first = await ask(query);
      expect(first.status).toBe(200);
      const body = await first.text();
      const single = calls();
      expect(single).toBeGreaterThan(0);
      const [head, ...gets] = await Promise.all([
        ask(variant, "HEAD"),
        ...Array.from({ length: 20 }, () => ask(query)),
      ]);
      expect(calls()).toBe(single * 2);
      expect(await head.text()).toBe("");
      for (const response of gets) expect(await response.text()).toBe(body);
    } finally {
      execute.mockRestore();
      transaction.mockRestore();
    }
  });

  it("allows a fresh lookup after a shared database failure", async () => {
    const handle = makeHandler();
    const ask = () => handle(new Request("http://127.0.0.1/printings?name=Shock"));
    const execute = vi.spyOn(database.db, "execute").mockRejectedValueOnce(new Error("offline"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const failed = await Promise.all([ask(), ask()]);
      expect(failed.map((r) => r.status)).toEqual([500, 500]);
      expect(execute).toHaveBeenCalledOnce();
      expect(await (await ask()).json()).toMatchObject({ count: 1 });
    } finally {
      execute.mockRestore();
      logged.mockRestore();
    }
  });

  it("returns every printing across search pages and explains ignored search words", async () => {
    const handle = makeHandler();
    const page = async (n: number) => {
      const params = new URLSearchParams({
        q: '!"Lightning Bolt" unique:prints cube:vintage',
        limit: "1",
        page: String(n),
      });
      const res = await handle(new Request(`http://127.0.0.1/printings?${params}`));
      return readJson<{ printings: DevPrinting[] }>(res);
    };
    const [first, second] = await Promise.all([page(1), page(2)]);
    expect([...first.printings, ...second.printings].map((p) => p.scryfallId).sort()).toEqual(
      [BOLT_LEA_ID, BOLT_M11_ID].sort(),
    );
    expect(second).toMatchObject({
      total: 2,
      page: 2,
      count: 1,
      warnings: [{ text: "cube:vintage" }],
    });
    expect(await page(3)).toMatchObject({ total: 2, count: 0, printings: [] });
  });

  it("includes unstocked printings in q without altering search length or bracket validation", async () => {
    const handle = makeHandler();
    const ask = async (q: string) => {
      const response = await handle(
        new Request(`http://127.0.0.1:3011/printings?q=${encodeURIComponent(q)}&limit=10`),
      );
      const body = await readJson<{ error?: string; printings?: DevPrinting[] }>(response);
      return {
        status: response.status,
        names: body.printings?.map((printing) => printing.name).sort(),
        error: body.error,
      };
    };

    const maxLengthQuery = `"Lightning Bolt"${" ".repeat(1000 - '"Lightning Bolt"'.length - "t:instant".length)}t:instant`;
    expect(maxLengthQuery).toHaveLength(1000);

    expect({
      extras: await ask("treasure include:extras"),
      unclosedQuote: await ask('"Lightning Bolt'),
      unclosedBracket: await ask("(t:instant"),
      bracketedInclude: await ask('name:"Lightning Bolt" (include:unstocked)'),
      maxLength: await ask(maxLengthQuery),
    }).toEqual({
      extras: {
        status: 200,
        names: ["Buried Treasure", "Treasure", "Treasure"],
        error: undefined,
      },
      unclosedQuote: { status: 200, names: ["Lightning Bolt"], error: undefined },
      unclosedBracket: {
        status: 400,
        names: undefined,
        error: expect.stringMatching(/a \( that no \) closes/) as string,
      },
      bracketedInclude: {
        status: 400,
        names: undefined,
        error: expect.stringMatching(/include:.*inside brackets/) as string,
      },
      maxLength: { status: 200, names: ["Lightning Bolt"], error: undefined },
    });
  });

  it("caches no invalid, partial, truncated, or off-Scryfall image response", async () => {
    const good = webp("good");
    const truncated = good.subarray(0, 22);
    const badChunk = Buffer.from(good);
    badChunk.write("JUNK", 12, "latin1");
    const bad = [
      new Response("<html>rate limited</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
      new Response(new Uint8Array(), { status: 200, headers: { "Content-Type": "image/webp" } }),
      new Response("GIF89a not a webp", { status: 200, headers: { "Content-Type": "image/webp" } }),
      new Response(new Uint8Array(good.subarray(0, 12)), {
        status: 206,
        headers: { "Content-Type": "image/webp" },
      }),
      new Response(new Uint8Array(truncated), {
        status: 200,
        headers: { "Content-Type": "image/webp" },
      }),
      new Response(new Uint8Array(badChunk), {
        status: 200,
        headers: { "Content-Type": "image/webp" },
      }),
      new Response(null, {
        status: 302,
        headers: { Location: "https://evil.example/card.webp" },
      }),
    ];
    const requested: string[] = [];
    const handle = makeHandler(async (input) => {
      requested.push(requestedUrl(input));
      return bad.shift() ?? webpResponse(good);
    });
    const url = `http://127.0.0.1:3011/images/${SHOCK_ID}/thumb.webp`;

    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await handle(new Request(url))).status);
    const filesAfterBad = await readdir(cacheDir);

    const fetched = await handle(new Request(url));
    expect({
      statuses,
      filesAfterBad,
      contactedEvil: requested.some((target) => target.includes("evil.example")),
    }).toEqual({
      statuses: [502, 502, 502, 502, 502, 502, 502],
      filesAfterBad: [],
      contactedEvil: false,
    });
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("X-Image-Cache")).toBe("miss");
    expect(Buffer.from(await fetched.arrayBuffer())).toEqual(good);
  });

  it("gives each face's mana cost and type line for transform and reversible printings", async () => {
    const handle = makeHandler();
    const facts = [];
    for (const id of [DELVER_ID, MECHTITAN_ID, COSTED_REVERSIBLE_ID, BOLT_M11_ID]) {
      const response = await handle(new Request(`http://127.0.0.1:3011/printings?id=${id}`));
      const [printing] = (await readJson<{ printings: DevPrinting[] }>(response)).printings;
      facts.push({ manaCost: printing?.manaCost, typeLine: printing?.typeLine });
    }

    const mechtitanType = "Token Legendary Artifact Creature — Construct";
    expect(facts).toEqual([
      { manaCost: "{U}", typeLine: "Creature — Human Wizard // Creature — Human Insect" },
      { manaCost: null, typeLine: `${mechtitanType} // ${mechtitanType}` },
      { manaCost: "{3}{U} // {2}{R}", typeLine: `${mechtitanType} // ${mechtitanType}` },
      { manaCost: "{R}", typeLine: "Instant" },
    ]);
  });

  it("pairs each face with the right local picture, even for a shared or missing picture", async () => {
    const handle = makeHandler();
    async function printing(query: string) {
      const res = await handle(new Request(`http://127.0.0.1/printings?${query}`));
      return (await readJson<{ printings: DevPrinting[] }>(res)).printings[0]!;
    }
    const delver = await printing("name=Insectile+Aberration");
    expect(delver.faces).toMatchObject([
      {
        name: "Delver of Secrets",
        manaCost: "{U}",
        image: { urls: { grid: expectedImageUrl(DELVER_LINE, 0, "grid") } },
      },
      {
        name: "Insectile Aberration",
        oracleText: "Flying",
        manaCost: null,
        image: { urls: { grid: expectedImageUrl(DELVER_LINE, 1, "grid") } },
      },
    ]);
    const split = await printing(`id=${FACE_COLLISION_ID}`);
    expect(split.faces).toMatchObject([
      { name: "Aardvark", image: split.images[0] },
      { name: "Shock", image: split.images[0] },
    ]);
    const partial = await printing(`id=${fixturePrinting(FRONT_ONLY).id}`);
    expect(partial.faces).toMatchObject([{ image: { face: 0 } }, { image: null }]);
  });

  it("matches name= literally: exact names first, then faces, then names that contain it", async () => {
    const handle = makeHandler();
    const lookUp = async (name: string, limit = 10) => {
      const response = await handle(
        new Request(
          `http://127.0.0.1:3011/printings?name=${encodeURIComponent(name)}&limit=${limit}`,
        ),
      );
      const body = await readJson<{ total?: number; printings?: DevPrinting[] }>(response);
      return {
        status: response.status,
        total: body.total,
        ids: body.printings?.map((printing) => printing.scryfallId),
        names: body.printings?.map((printing) => printing.name),
      };
    };

    expect({
      treasure: await lookUp("Treasure", 1),
      treasures: await lookUp("Treasure"),
      bolt: await lookUp("Lightning Bolt", 1),
      face: await lookUp("insectile aberration"),
      achHans: await lookUp('"Ach! Hans'),
      quotes: await lookUp('""'),
      erase: await lookUp("Erase (Not"),
      closingBracket: await lookUp("Fblthp)"),
      searchWord: await lookUp("t:creature"),
      or: (await lookUp("Or")).status,
    }).toEqual({
      treasure: { status: 200, total: 3, ids: [TREASURE_ID], names: ["Treasure"] },
      treasures: {
        status: 200,
        total: 3,
        ids: [TREASURE_ID, TREASURE_HELPER_ID, BURIED_TREASURE_ID],
        names: ["Treasure", "Treasure", "Buried Treasure"],
      },
      bolt: { status: 200, total: 1, ids: [BOLT_M11_ID], names: ["Lightning Bolt"] },
      face: {
        status: 200,
        total: 1,
        ids: [DELVER_ID],
        names: ["Delver of Secrets // Insectile Aberration"],
      },
      achHans: { status: 200, total: 1, ids: expect.any(Array), names: ['"Ach! Hans, Run!"'] },
      quotes: { status: 200, total: 0, ids: [], names: [] },
      erase: {
        status: 200,
        total: 1,
        ids: expect.any(Array),
        names: ["Erase (Not the Urza's Legacy One)"],
      },
      closingBracket: { status: 200, total: 0, ids: [], names: [] },
      searchWord: { status: 200, total: 0, ids: [], names: [] },
      or: 200,
    });
  });

  it("revalidates images over HTTP and checks visibility before answering 304", async () => {
    const handle = makeHandler(async () => webpResponse(webp("back")));
    const server = createDevAssetsServer(handle).listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/images/${MECHTITAN_ID}/1/thumb.webp`;
    try {
      const first = await fetch(url);
      expect(first.status).toBe(200);
      await first.arrayBuffer();
      const tag = first.headers.get("ETag");
      expect(tag).toBeTruthy();
      const headers = { "If-None-Match": `"older", ${tag}`, origin: "http://localhost:3000" };
      const unchanged = await fetch(url, { headers });
      expect(unchanged.status).toBe(304);
      expect(unchanged.headers.get("ETag")).toBe(tag);
      expect(unchanged.headers.get("Access-Control-Allow-Origin")).toBe(headers.origin);
      expect(await unchanged.text()).toBe("");
      await markMissing(database, [MECHTITAN_ID]);
      expect((await fetch(url, { headers })).status).toBe(404);
    } finally {
      server.close();
      await database.rows(
        sql`UPDATE card_printing SET missing_since = null WHERE scryfall_id = ${MECHTITAN_ID}::uuid`,
      );
    }
  });

  it("refetches an image when Scryfall's stored image link changes version", async () => {
    const calls: string[] = [];
    const handle = makeHandler(async (input) => {
      const url = requestedUrl(input);
      calls.push(url);
      return webpResponse(webp(url.includes("?9999999999") ? "v2" : "v1"));
    });
    const url = `http://127.0.0.1:3011/images/${VERSIONED_ID}/display.webp`;
    const headers = new Headers();
    const fetchImage = async () => {
      const response = await handle(new Request(url, { headers }));
      expect(response.status).toBe(200);
      headers.set("If-None-Match", response.headers.get("ETag")!);
      return {
        cache: response.headers.get("X-Image-Cache"),
        bytes: Buffer.from(await response.arrayBuffer()).toString("latin1"),
      };
    };

    const first = await fetchImage();
    await database.rows(sql`
      UPDATE card_printing
      SET data = jsonb_set(data, '{image_uris,display}',
        to_jsonb(regexp_replace(data->'image_uris'->>'display', '\\?\\d+$', '?9999999999')))
      WHERE scryfall_id = ${VERSIONED_ID}::uuid
    `);
    const second = await fetchImage();
    headers.delete("If-None-Match");
    const third = await fetchImage();

    expect({ first, second, third, fetches: calls.length }).toEqual({
      first: { cache: "miss", bytes: webp("v1").toString("latin1") },
      second: { cache: "miss", bytes: webp("v2").toString("latin1") },
      third: { cache: "hit", bytes: webp("v2").toString("latin1") },
      fetches: 2,
    });
  });

  it("refuses a NUL character with 400 and shows no SQL", async () => {
    const handle = makeHandler();
    const ask = async (query: string) => {
      const response = await handle(new Request(`http://127.0.0.1:3011/printings?${query}`));
      const { error } = await readJson<{ error: string }>(response);
      return { status: response.status, showsSql: /select|card_printing/i.test(error) };
    };
    const refused = { status: 400, showsSql: false };
    expect(await ask("set=a%00b&number=1")).toEqual(refused);
    expect(await ask("set=m11&number=1%00")).toEqual(refused);
    expect(await ask("name=Sh%00ck")).toEqual(refused);
  });

  it("lets local frontend origins read assets and errors without opening access to other sites", async () => {
    const server = createDevAssetsServer(makeHandler()).listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/printings`;
    try {
      const origin = "http://localhost:3000";
      const preflight = await fetch(url, {
        method: "OPTIONS",
        headers: { origin, "Access-Control-Request-Method": "GET" },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(origin);
      expect(preflight.headers.get("Access-Control-Allow-Methods")).toContain("GET");
      for (const local of [origin, "https://127.0.0.1:5173", "http://[::1]:8080"]) {
        const res = await fetch(url + "?name=Shock", { headers: { origin: local } });
        expect(res.headers.get("Access-Control-Allow-Origin")).toBe(local);
        expect(await readJson(res)).toMatchObject({ count: 1 });
      }
      const invalid = await fetch(url, { headers: { origin } });
      expect(invalid.status).toBe(400);
      expect(invalid.headers.get("Access-Control-Allow-Origin")).toBe(origin);
      for (const other of ["https://localhost.example.org", "null", "https://example.org"]) {
        const res = await fetch(url, { headers: { origin: other } });
        expect(res.headers.has("Access-Control-Allow-Origin")).toBe(false);
      }
    } finally {
      server.close();
    }
  });

  it("answers TRACE and POST with 405 and a path that starts with // with 404 over real HTTP", async () => {
    const server = createDevAssetsServer(makeHandler()).listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    try {
      const answers = [
        await sendRaw(port, "TRACE", "/health"),
        await sendRaw(port, "POST", "/printings"),
        await sendRaw(port, "GET", "//printings?name=Shock"),
        await sendRaw(port, "GET", "//:::"),
        await sendRaw(port, "GET", "/health"),
      ];
      expect(answers).toEqual([
        { status: 405, body: { error: "only GET and HEAD are allowed" } },
        { status: 405, body: { error: "only GET and HEAD are allowed" } },
        { status: 404, body: { error: "not found" } },
        { status: 404, body: { error: "not found" } },
        { status: 200, body: { ok: true } },
      ]);
    } finally {
      server.close();
    }
  });

  it("exposes format legalities, flavor text, rulings path, and sanitized Scryfall data", async () => {
    const handle = makeHandler();
    const response = await handle(new Request(`http://127.0.0.1:3011/printings?id=${SHOCK_ID}`));
    expect(response.status).toBe(200);
    const { printings } = await readJson<{ printings: DevPrinting[] }>(response);
    const shock = printings[0]!;
    expect(shock.legalities.commander).toBe("legal");
    expect(shock.flavorText).toContain("Razzix, sparkmage");
    expect(shock.scryfall.legalities).toEqual(shock.legalities);
    expect(shock.scryfall.cmc).toBe(1);
    expect(shock.scryfall.colors).toEqual(["R"]);
    expect("image_uris" in shock.scryfall).toBe(false);
    expect("rulings_uri" in shock.scryfall).toBe(false);

    const [saved] = await database.rows<{ data: string }>(
      sql`SELECT data::text AS data FROM card_printing WHERE scryfall_id = ${VERSIONED_ID}::uuid`,
    );
    try {
      const injected = JSON.stringify({
        artist: "",
        oracle_text: null,
        flavor_text: null,
        prices: { usd: "9.99" },
        purchase_uris: { tcgplayer: "https://tcgplayer.example/item" },
        uri: "https://api.scryfall.com/cards/example",
        prints_search_uri: "https://api.scryfall.com/cards/search?q=prints",
        set_uri: "https://api.scryfall.com/sets/example",
        set_search_uri: "https://api.scryfall.com/cards/search?q=set",
        related_uris: { tcgplayer_infinite_decks: "https://partner.tcgplayer.com/x" },
        all_parts: [
          {
            id: SHOCK_ID,
            name: "Shock",
            component: "combo_piece",
            uri: "https://api.scryfall.com/cards/shock",
          },
        ],
        preview: {
          source: "Example",
          source_uri: "https://cdn.example/card.jpg",
          previewed_at: "2026-10-01",
        },
        card_faces: [
          {
            name: "Front",
            oracle_text: "",
            flavor_text: "Front flavor.",
            image_uris: {
              thumb: "https://cards.scryfall.io/thumb/a.webp",
              grid: "https://cards.scryfall.io/grid/a.webp",
              display: "https://cards.scryfall.io/display/a.webp",
            },
          },
          {
            name: "Back",
            oracle_text: "",
            flavor_text: "Back flavor.",
            image_uris: {
              thumb: "https://cards.scryfall.io/thumb/b.webp",
              grid: "https://cards.scryfall.io/grid/b.webp",
              display: "https://cards.scryfall.io/display/b.webp",
            },
          },
        ],
      });
      await database.rows(
        sql`UPDATE card_printing SET data = data || ${injected}::text::jsonb WHERE scryfall_id = ${VERSIONED_ID}::uuid`,
      );
      const patchedRes = await handle(
        new Request(`http://127.0.0.1:3011/printings?id=${VERSIONED_ID}`),
      );
      const patched = (await readJson<{ printings: DevPrinting[] }>(patchedRes)).printings[0]!;
      expect(patched.artist).toBeNull();
      expect(patched.oracleText).toBeNull();
      expect(patched.flavorText).toBe("Front flavor.\n//\nBack flavor.");
      for (const forbidden of [
        "image_uris",
        "prices",
        "purchase_uris",
        "rulings_uri",
        "uri",
        "prints_search_uri",
        "set_uri",
        "set_search_uri",
        "related_uris",
      ]) {
        expect(forbidden in patched.scryfall, forbidden).toBe(false);
      }
      const faces = patched.scryfall.card_faces as Record<string, unknown>[];
      expect(faces).toHaveLength(2);
      expect(faces.every((face) => !("image_uris" in face))).toBe(true);
      const parts = patched.scryfall.all_parts as Record<string, unknown>[];
      expect(parts).toEqual([{ id: SHOCK_ID, name: "Shock", component: "combo_piece" }]);
      expect(patched.scryfall.preview).toEqual({ source: "Example", previewed_at: "2026-10-01" });
    } finally {
      await database.rows(
        sql`UPDATE card_printing SET data = ${saved!.data}::text::jsonb WHERE scryfall_id = ${VERSIONED_ID}::uuid`,
      );
    }
  });

  it("fetches, paginates, coalesces, caches by oracle ID, expires TTL, recovers corrupt cache, and refreshes rulings", async () => {
    const calls: { url: string; accept: string | null }[] = [];
    let fetchCount = 0;
    const { promise: firstStarted, resolve: notifyFirstStarted } = deferred<void>();
    const { promise: firstReady, resolve: releaseFirst } = deferred<void>();

    const handle = makeHandler(async (input, init) => {
      const url = requestedUrl(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, accept: headers.get("accept") });
      fetchCount += 1;
      if (url.includes("page=2")) {
        return Response.json({
          object: "list",
          has_more: false,
          data: [{ source: "wotc", published_at: "2022-01-01", comment: "Page 2 ruling." }],
        });
      }
      if (fetchCount === 1) {
        notifyFirstStarted();
        await firstReady;
        return Response.json({
          object: "list",
          has_more: true,
          next_page: "https://api.scryfall.com/cards/bolt/rulings?page=2",
          data: [{ source: "wotc", published_at: "2020-08-07", comment: "Page 1 ruling." }],
        });
      }
      return Response.json({
        object: "list",
        has_more: false,
        data: [{ source: "wotc", published_at: "2026-12-10", comment: `Fetch ${fetchCount}.` }],
      });
    });

    onSecondRead(releaseFirst);
    const first = handle(new Request(`http://127.0.0.1:3011/rulings/${BOLT_M11_ID}`));
    await firstStarted;
    const concurrent = handle(
      new Request(`http://127.0.0.1:3011/rulings/${BOLT_LEA_ID}?refresh=1`),
    );
    const [res1, res2] = await Promise.all([first, concurrent]);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(res1.headers.get("Cache-Control")).toBe("no-store");
    expect(res1.headers.get("X-Rulings-Cache")).toBe("miss");
    expect(res2.headers.get("X-Rulings-Cache")).toBe("miss");
    expect(calls).toHaveLength(2);
    expect(calls[0]?.accept).toBe("application/json");
    const body1 = await readJson<{ count: number; oracleId: string; rulings: DevRuling[] }>(res1);
    expect(body1.count).toBe(2);
    expect(body1.rulings).toEqual([
      { source: "wotc", publishedAt: "2020-08-07", comment: "Page 1 ruling." },
      { source: "wotc", publishedAt: "2022-01-01", comment: "Page 2 ruling." },
    ]);

    const cachedOtherPrinting = await handle(
      new Request(`http://127.0.0.1:3011/rulings/${BOLT_LEA_ID}`),
    );
    expect(cachedOtherPrinting.status).toBe(200);
    expect(cachedOtherPrinting.headers.get("X-Rulings-Cache")).toBe("hit");
    expect(calls).toHaveLength(2);

    const refreshed = await handle(
      new Request(`http://127.0.0.1:3011/rulings/${BOLT_M11_ID}?refresh=1`),
    );
    expect(refreshed.status).toBe(200);
    expect(refreshed.headers.get("X-Rulings-Cache")).toBe("miss");
    expect((await readJson<{ rulings: DevRuling[] }>(refreshed)).rulings[0]?.comment).toBe(
      "Fetch 3.",
    );

    const cacheFile = join(cacheDir, "rulings", `${body1.oracleId}.json`);
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    await utimes(cacheFile, eightDaysAgo, eightDaysAgo);
    const expired = await handle(new Request(`http://127.0.0.1:3011/rulings/${BOLT_M11_ID}`));
    expect(expired.status).toBe(200);
    expect(expired.headers.get("X-Rulings-Cache")).toBe("miss");
    expect((await readJson<{ rulings: DevRuling[] }>(expired)).rulings[0]?.comment).toBe(
      "Fetch 4.",
    );

    await writeFile(cacheFile, "{");
    const recovered = await handle(new Request(`http://127.0.0.1:3011/rulings/${BOLT_M11_ID}`));
    expect(recovered.status).toBe(200);
    expect(recovered.headers.get("X-Rulings-Cache")).toBe("miss");
    expect((await readJson<{ rulings: DevRuling[] }>(recovered)).rulings[0]?.comment).toBe(
      "Fetch 5.",
    );
  });

  it("downloads rulings on refresh while another request reads them from the cache", async () => {
    let fetches = 0;
    const { promise: fetchHeld, resolve: releaseFetch } = deferred<void>();
    const handle = makeHandler(async () => {
      fetches += 1;
      const comment = `Fetch ${fetches}.`;
      if (fetches > 1) await fetchHeld;
      return Response.json({
        object: "list",
        has_more: false,
        data: [{ source: "wotc", published_at: "2026-12-10", comment }],
      });
    });
    const ask = async (path: string) => {
      const response = await handle(new Request(`http://127.0.0.1:3011${path}`));
      return {
        cache: response.headers.get("X-Rulings-Cache"),
        comments: (await readJson<{ rulings: DevRuling[] }>(response)).rulings.map(
          (ruling) => ruling.comment,
        ),
      };
    };
    await ask(`/rulings/${BOLT_M11_ID}`);

    // Both printings come back in one turn, so the refresh arrives while the plain request
    // is still reading the cache file.
    const originalExecute = database.db.execute.bind(database.db);
    const queries: Promise<unknown>[] = [];
    const { promise: queriesHeld, resolve: releaseQueries } = deferred<void>();
    const spy = vi.spyOn(database.db, "execute").mockImplementation(((
      ...args: Parameters<Db["execute"]>
    ) => {
      const query = Promise.resolve(originalExecute(...args));
      queries.push(query);
      return Promise.all([query, queriesHeld]).then(([result]) => result);
    }) as Db["execute"]);
    try {
      const plain = ask(`/rulings/${BOLT_M11_ID}`);
      const refreshed = ask(`/rulings/${BOLT_LEA_ID}?refresh=1`);
      expect(queries).toHaveLength(2);
      await Promise.all(queries);
      releaseQueries();
      const plainAnswer = await plain;
      releaseFetch();
      expect({ plain: plainAnswer, refreshed: await refreshed }).toEqual({
        plain: { cache: "hit", comments: ["Fetch 1."] },
        refreshed: { cache: "miss", comments: ["Fetch 2."] },
      });
    } finally {
      spy.mockRestore();
      releaseFetch();
    }
  });

  it("rejects bad rulings paths, hidden printings, invalid pagination and redirects off Scryfall", async () => {
    const bad = [
      new Response("<html>down</html>", { status: 200, headers: { "Content-Type": "text/html" } }),
      new Response(JSON.stringify({ object: "error" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
      Response.json({ object: "list", has_more: true, data: [] }),
      Response.json({ object: "list", has_more: true, next_page: null, data: [] }),
      Response.json({ object: "list", data: [] }),
      new Response(null, { status: 302, headers: { Location: "https://evil.example/rulings" } }),
      (() => {
        const offHost = Response.json({ object: "list", has_more: false, data: [] });
        Object.defineProperty(offHost, "url", { value: "https://evil.example/rulings" });
        return offHost;
      })(),
    ];
    const requested: string[] = [];
    const handle = makeHandler(async (input) => {
      requested.push(requestedUrl(input));
      return bad.shift()!;
    });

    const invalid = await handle(new Request("http://127.0.0.1:3011/rulings/not-a-uuid"));
    expect(invalid.status).toBe(400);
    expect((await readJson<{ error: string }>(invalid)).error).toMatch(/Rulings path/);

    for (const hiddenId of [CONTENT_WARNING_ID, MISSING_ID]) {
      const hidden = await handle(new Request(`http://127.0.0.1:3011/rulings/${hiddenId}`));
      expect(hidden.status).toBe(404);
      expect((await readJson<{ error: string }>(hidden)).error).toMatch(/not found/);
    }

    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      statuses.push(
        (await handle(new Request(`http://127.0.0.1:3011/rulings/${SHOCK_ID}`))).status,
      );
    }
    expect(statuses).toEqual([502, 502, 502, 502, 502, 502, 502]);
    expect(requested.some((url) => url.includes("evil.example"))).toBe(false);

    await expect(readdir(join(cacheDir, "rulings"))).rejects.toMatchObject({ code: "ENOENT" });

    const [saved] = await database.rows<{ data: string }>(
      sql`SELECT data::text AS data FROM card_printing WHERE scryfall_id = ${VERSIONED_ID}::uuid`,
    );
    const fallbackCalls: string[] = [];
    const fallbackHandle = makeHandler(async (input) => {
      fallbackCalls.push(requestedUrl(input));
      return Response.json({ object: "list", has_more: false, data: [] });
    });
    try {
      await database.rows(
        sql`UPDATE card_printing SET data = data - 'rulings_uri' WHERE scryfall_id = ${VERSIONED_ID}::uuid`,
      );
      const fallbackRes = await fallbackHandle(
        new Request(`http://127.0.0.1:3011/rulings/${VERSIONED_ID}`),
      );
      expect(fallbackRes.status).toBe(200);
      expect(fallbackCalls).toEqual([`https://api.scryfall.com/cards/${VERSIONED_ID}/rulings`]);
    } finally {
      await database.rows(
        sql`UPDATE card_printing SET data = ${saved!.data}::text::jsonb WHERE scryfall_id = ${VERSIONED_ID}::uuid`,
      );
    }
  });

  it("serves versioned ?v= and unversioned image URLs with private, no-cache revalidation, ETag, and Content-Length", async () => {
    const imgBytes = webp("bolt-revalidated");
    const handle = makeHandler(async () => webpResponse(imgBytes));
    const server = createDevAssetsServer(handle).listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    try {
      const printingRes = await fetch(`http://127.0.0.1:${port}/printings?id=${BOLT_M11_ID}`);
      const { printings } = (await printingRes.json()) as { printings: DevPrinting[] };
      const versionedPath = printings[0]!.images[0]!.urls.grid;
      expect(versionedPath).toMatch(
        new RegExp(`^/images/${BOLT_M11_ID}/0/grid\\.webp\\?v=[0-9a-f]{16}$`),
      );

      // Matching ?v=<linkHash> requires revalidation (so hidden printings take effect on next load)
      // while setting ETag + explicit Content-Length (not chunked).
      const versioned = await fetch(`http://127.0.0.1:${port}${versionedPath}`);
      expect(versioned.status).toBe(200);
      expect(versioned.headers.get("Cache-Control")).toBe("private, no-cache");
      expect(versioned.headers.get("Content-Length")).toBe(String(imgBytes.byteLength));
      expect(versioned.headers.get("Transfer-Encoding")).toBeNull();
      const etag = versioned.headers.get("ETag")!;
      expect(etag).toMatch(/^W\/"[0-9a-f]{16}"$/);
      expect(Buffer.from(await versioned.arrayBuffer())).toEqual(imgBytes);

      // Conditional repeat revalidation returns fast 304 with private, no-cache
      const revalidated = await fetch(`http://127.0.0.1:${port}${versionedPath}`, {
        headers: { "If-None-Match": etag },
      });
      expect(revalidated.status).toBe(304);
      expect(revalidated.headers.get("Cache-Control")).toBe("private, no-cache");
      expect(await revalidated.text()).toBe("");

      // Unversioned path stays private, no-cache + ETag + Content-Length
      const unversioned = await fetch(`http://127.0.0.1:${port}/images/${BOLT_M11_ID}/0/grid.webp`);
      expect(unversioned.status).toBe(200);
      expect(unversioned.headers.get("Cache-Control")).toBe("private, no-cache");
      expect(unversioned.headers.get("Content-Length")).toBe(String(imgBytes.byteLength));
      expect(unversioned.headers.get("X-Image-Cache")).toBe("hit");
      expect(Buffer.from(await unversioned.arrayBuffer())).toEqual(imgBytes);

      // Stale/mismatched ?v= also serves private, no-cache
      const stale = await fetch(
        `http://127.0.0.1:${port}/images/${BOLT_M11_ID}/0/grid.webp?v=0000000000000000`,
      );
      expect(stale.status).toBe(200);
      expect(stale.headers.get("Cache-Control")).toBe("private, no-cache");
      expect(Buffer.from(await stale.arrayBuffer())).toEqual(imgBytes);
    } finally {
      server.close();
    }
  });

  it("answers HEAD /images/... from stat() on disk hit without reading the file body", async () => {
    const imgBytes = webp("head-fast");
    let fetches = 0;
    const handle = makeHandler(async () => {
      fetches++;
      return webpResponse(imgBytes);
    });
    const path = `http://127.0.0.1:3011/images/${BOLT_M11_ID}/0/thumb.webp`;

    // Cold HEAD downloads and caches, returning Content-Length and empty body
    const coldHead = await handle(new Request(path, { method: "HEAD" }));
    expect(coldHead.status).toBe(200);
    expect(coldHead.headers.get("Content-Length")).toBe(String(imgBytes.byteLength));
    expect(coldHead.headers.get("X-Image-Cache")).toBe("miss");
    expect(await coldHead.text()).toBe("");
    expect(fetches).toBe(1);

    // Warm HEAD uses stat() only: zero readFile or open calls
    const realReadFile = fsPromises.readFile;
    const realOpen = fsPromises.open;
    let reads = 0;
    let opens = 0;
    Object.assign(fsPromises, {
      readFile: (...args: Parameters<typeof realReadFile>) => {
        reads++;
        return realReadFile(...args);
      },
      open: (...args: Parameters<typeof realOpen>) => {
        opens++;
        return realOpen(...args);
      },
    });
    syncBuiltinESMExports();
    try {
      const warmHead = await handle(new Request(path, { method: "HEAD" }));
      expect(warmHead.status).toBe(200);
      expect(warmHead.headers.get("Content-Type")).toBe("image/webp");
      expect(warmHead.headers.get("Content-Length")).toBe(String(imgBytes.byteLength));
      expect(warmHead.headers.get("X-Image-Cache")).toBe("hit");
      expect(await warmHead.text()).toBe("");
      expect(reads).toBe(0);
      expect(opens).toBe(0);
      expect(fetches).toBe(1);

      // Conditional HEAD returns 304 without reading file
      const condHead = await handle(
        new Request(path, {
          method: "HEAD",
          headers: { "If-None-Match": warmHead.headers.get("ETag")! },
        }),
      );
      expect(condHead.status).toBe(304);
      expect(await condHead.text()).toBe("");
      expect(reads).toBe(0);
      expect(opens).toBe(0);
    } finally {
      Object.assign(fsPromises, { readFile: realReadFile, open: realOpen });
      syncBuiltinESMExports();
    }
  });

  it("never serves an unverified or truncated disk WebP on HEAD and recovers the full file", async () => {
    const fullImage = webp("valid-webp");
    expect(fullImage.byteLength).toBe(48);
    const truncated = fullImage.subarray(0, 24);
    expect(truncated.byteLength).toBe(24);

    // Determine exact cache filename via /printings ?v=<linkHash>
    const probe = makeHandler();
    const printingRes = await probe(new Request(`http://127.0.0.1:3011/printings?id=${SHOCK_ID}`));
    const { printings } = (await printingRes.json()) as { printings: DevPrinting[] };
    const hash = new URL(printings[0]!.images[0]!.urls.thumb, "http://127.0.0.1").searchParams.get(
      "v",
    )!;
    const cacheFile = join(cacheDir, `${SHOCK_ID}-0-thumb-${hash}.webp`);

    // Case 1: unverified 24-byte truncated WebP already sitting on disk before the handler sees it
    await writeFile(cacheFile, truncated);
    let fetches = 0;
    const handle = makeHandler(async () => {
      fetches++;
      return webpResponse(fullImage);
    });
    const url = `http://127.0.0.1:3011/images/${SHOCK_ID}/0/thumb.webp`;
    const head1 = await handle(new Request(url, { method: "HEAD" }));
    expect(head1.status).toBe(200);
    expect(head1.headers.get("Content-Length")).toBe("48");
    expect(head1.headers.get("X-Image-Cache")).toBe("miss");
    expect(await head1.text()).toBe("");
    expect(fetches).toBe(1);
    expect(await fsPromises.readFile(cacheFile)).toEqual(fullImage);

    // Case 2: previously validated file is later truncated on disk -> stat mismatch forces re-validation & recovery
    await writeFile(cacheFile, truncated);
    const head2 = await handle(new Request(url, { method: "HEAD" }));
    expect(head2.status).toBe(200);
    expect(head2.headers.get("Content-Length")).toBe("48");
    expect(head2.headers.get("X-Image-Cache")).toBe("miss");
    expect(await head2.text()).toBe("");
    expect(fetches).toBe(2);
    expect(await fsPromises.readFile(cacheFile)).toEqual(fullImage);
  });

  it("does not trust a same-size corrupt replacement swapped during disk read or atomic write on HEAD", async () => {
    const fullImage = webp("valid-webp");
    const boltImage = webp("other-webp");
    expect(fullImage.byteLength).toBe(48);
    expect(boltImage.byteLength).toBe(48);
    const corruptSameSize = Buffer.alloc(48, 0x58);

    const probe = makeHandler();
    const printingRes = await probe(new Request(`http://127.0.0.1:3011/printings?id=${SHOCK_ID}`));
    const { printings } = (await printingRes.json()) as { printings: DevPrinting[] };
    const hash = new URL(printings[0]!.images[0]!.urls.thumb, "http://127.0.0.1").searchParams.get(
      "v",
    )!;
    const cacheFile = join(cacheDir, `${SHOCK_ID}-0-thumb-${hash}.webp`);
    const shockUrl = `http://127.0.0.1:3011/images/${SHOCK_ID}/0/thumb.webp`;
    const boltUrl = `http://127.0.0.1:3011/images/${BOLT_M11_ID}/0/thumb.webp`;

    const swapWithCorruptSameSize = async () => {
      const tmp = `${cacheFile}.corrupt`;
      await writeFile(tmp, corruptSameSize);
      await fsPromises.rename(tmp, cacheFile);
    };

    // Attack A: swap cacheFile with same-size corrupt file (new inode) right after fd.readFile() finishes
    await writeFile(cacheFile, fullImage);
    let fetches = 0;
    const handle = makeHandler(
      async (input) => {
        fetches++;
        return webpResponse(requestedUrl(input).includes(BOLT_M11_ID) ? boltImage : fullImage);
      },
      undefined,
      { imageMemoryCacheBytes: fullImage.byteLength },
    );

    const realOpen = fsPromises.open;
    const realRename = fsPromises.rename;
    let swappedOnRead = false;
    Object.assign(fsPromises, {
      open: async (...args: Parameters<typeof realOpen>) => {
        const fh = await realOpen(...args);
        if (args[0] === cacheFile && args[1] === "r" && !swappedOnRead) {
          const origRead = fh.readFile.bind(fh);
          return new Proxy(fh, {
            get(target, prop, receiver) {
              if (prop === "readFile") {
                return async (...readArgs: Parameters<typeof origRead>) => {
                  const data = await origRead(...readArgs);
                  swappedOnRead = true;
                  await swapWithCorruptSameSize();
                  return data;
                };
              }
              const value = Reflect.get(target, prop, receiver) as unknown;
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
        }
        return fh;
      },
    });
    syncBuiltinESMExports();
    try {
      // GET reads the original valid inode and populates RAM LRU, while disk is swapped to corruptSameSize
      const firstGet = await handle(new Request(shockUrl));
      expect(firstGet.status).toBe(200);
      expect(firstGet.headers.get("X-Image-Cache")).toBe("hit");
      expect(Buffer.from(await firstGet.arrayBuffer())).toEqual(fullImage);
      expect(swappedOnRead).toBe(true);
      expect(fetches).toBe(0);
    } finally {
      Object.assign(fsPromises, { open: realOpen });
      syncBuiltinESMExports();
    }

    // Evict SHOCK from RAM LRU by fetching BOLT
    const boltRes = await handle(new Request(boltUrl));
    expect(boltRes.status).toBe(200);
    expect(fetches).toBe(1);

    // HEAD must detect the swapped inode, refuse stat-only 200 hit, re-download, and repair disk!
    const headAfterReadSwap = await handle(new Request(shockUrl, { method: "HEAD" }));
    expect(headAfterReadSwap.status).toBe(200);
    expect(headAfterReadSwap.headers.get("X-Image-Cache")).toBe("miss");
    expect(headAfterReadSwap.headers.get("Content-Length")).toBe("48");
    expect(fetches).toBe(2);
    expect(await fsPromises.readFile(cacheFile)).toEqual(fullImage);

    // Attack B: swap cacheFile with same-size corrupt file right after writeAtomically's rename()
    await rm(cacheFile);
    // Evict SHOCK from RAM again so next GET triggers a cold download + writeAtomically
    const boltRes2 = await handle(new Request(boltUrl));
    expect(boltRes2.status).toBe(200);

    let swappedOnWrite = false;
    Object.assign(fsPromises, {
      rename: async (...args: Parameters<typeof realRename>) => {
        await realRename(...args);
        if (args[1] === cacheFile && !swappedOnWrite) {
          swappedOnWrite = true;
          const tmp = `${cacheFile}.corrupt2`;
          await writeFile(tmp, corruptSameSize);
          await realRename(tmp, cacheFile);
        }
      },
    });
    syncBuiltinESMExports();
    try {
      const coldGet = await handle(new Request(shockUrl));
      expect(coldGet.status).toBe(200);
      expect(coldGet.headers.get("X-Image-Cache")).toBe("miss");
      expect(swappedOnWrite).toBe(true);
      expect(fetches).toBe(3);
    } finally {
      Object.assign(fsPromises, { rename: realRename });
      syncBuiltinESMExports();
    }

    // Evict SHOCK from RAM LRU again -> HEAD must NOT trust the post-rename corrupt replacement
    expect((await handle(new Request(boltUrl))).status).toBe(200);
    const headAfterWriteSwap = await handle(new Request(shockUrl, { method: "HEAD" }));
    expect(headAfterWriteSwap.status).toBe(200);
    expect(headAfterWriteSwap.headers.get("X-Image-Cache")).toBe("miss");
    expect(headAfterWriteSwap.headers.get("Content-Length")).toBe("48");
    expect(fetches).toBe(4);
    expect(await fsPromises.readFile(cacheFile)).toEqual(fullImage);
  });

  it("propagates write-side handle.close() errors without renaming or trusting the temp file", async () => {
    const fullImage = webp("valid-webp");
    const boltImage = webp("other-webp");
    const probe = makeHandler();
    const printingRes = await probe(new Request(`http://127.0.0.1:3011/printings?id=${SHOCK_ID}`));
    const { printings } = (await printingRes.json()) as { printings: DevPrinting[] };
    const hash = new URL(printings[0]!.images[0]!.urls.thumb, "http://127.0.0.1").searchParams.get(
      "v",
    )!;
    const cacheFile = join(cacheDir, `${SHOCK_ID}-0-thumb-${hash}.webp`);
    const shockUrl = `http://127.0.0.1:3011/images/${SHOCK_ID}/0/thumb.webp`;
    const boltUrl = `http://127.0.0.1:3011/images/${BOLT_M11_ID}/0/thumb.webp`;

    await rm(cacheFile, { force: true });
    let fetches = 0;
    const handle = makeHandler(
      async (input) => {
        fetches++;
        return webpResponse(requestedUrl(input).includes(BOLT_M11_ID) ? boltImage : fullImage);
      },
      undefined,
      { imageMemoryCacheBytes: fullImage.byteLength },
    );

    const realOpen = fsPromises.open;
    const realRename = fsPromises.rename;
    let closeFailed = false;
    let renamedShock = false;
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    Object.assign(fsPromises, {
      open: async (...args: Parameters<typeof realOpen>) => {
        const fh = await realOpen(...args);
        if (typeof args[0] === "string" && args[0].includes(SHOCK_ID) && args[1] === "wx") {
          const origClose = fh.close.bind(fh);
          return new Proxy(fh, {
            get(target, prop, receiver) {
              if (prop === "close") {
                return async () => {
                  await origClose();
                  closeFailed = true;
                  throw Object.assign(new Error("EIO: close failed"), { code: "EIO" });
                };
              }
              const value = Reflect.get(target, prop, receiver) as unknown;
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
        }
        return fh;
      },
      rename: async (...args: Parameters<typeof realRename>) => {
        if (args[1] === cacheFile) renamedShock = true;
        return realRename(...args);
      },
    });
    syncBuiltinESMExports();
    try {
      const response = await handle(new Request(shockUrl));
      expect(response.status).toBe(200);
      expect(response.headers.get("X-Image-Cache")).toBe("miss");
      expect(Buffer.from(await response.arrayBuffer())).toEqual(fullImage);
      expect(closeFailed).toBe(true);
      expect(renamedShock).toBe(false);
      expect(fetches).toBe(1);
      expect(warned).toHaveBeenCalledOnce();
    } finally {
      Object.assign(fsPromises, { open: realOpen, rename: realRename });
      syncBuiltinESMExports();
      warned.mockRestore();
    }

    // Temp file cleaned up and cacheFile was never published to cacheDir
    await expect(fsPromises.stat(cacheFile)).rejects.toThrow();
    const leftovers = (await fsPromises.readdir(cacheDir)).filter((entry) =>
      entry.includes(SHOCK_ID),
    );
    expect(leftovers).toEqual([]);

    // Evict SHOCK from RAM LRU -> HEAD must NOT trust any disk state and must refetch cleanly
    expect((await handle(new Request(boltUrl))).status).toBe(200);
    expect(fetches).toBe(2);
    const head = await handle(new Request(shockUrl, { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(head.headers.get("X-Image-Cache")).toBe("miss");
    expect(head.headers.get("Content-Length")).toBe(String(fullImage.byteLength));
    expect(fetches).toBe(3);
    expect(await fsPromises.readFile(cacheFile)).toEqual(fullImage);
  });

  it("coalesces concurrent DB lookups for the same printing across faces, sizes, 304, and HEAD", async () => {
    const imgBytes = webp("coalesce-db");
    const handle = makeHandler(async () => webpResponse(imgBytes));
    const txSpy = vi.spyOn(database.db, "transaction");
    try {
      const requests = [
        ...Array.from({ length: 20 }, () =>
          handle(new Request(`http://127.0.0.1:3011/images/${MECHTITAN_ID}/0/grid.webp`)),
        ),
        ...Array.from({ length: 10 }, () =>
          handle(new Request(`http://127.0.0.1:3011/images/${MECHTITAN_ID}/1/grid.webp`)),
        ),
        ...Array.from({ length: 10 }, () =>
          handle(
            new Request(`http://127.0.0.1:3011/images/${MECHTITAN_ID}/0/grid.webp`, {
              headers: { "If-None-Match": "*" },
            }),
          ),
        ),
        ...Array.from({ length: 10 }, () =>
          handle(
            new Request(`http://127.0.0.1:3011/images/${MECHTITAN_ID}/0/grid.webp`, {
              method: "HEAD",
            }),
          ),
        ),
      ];
      const replies = await Promise.all(requests);
      expect(txSpy).toHaveBeenCalledTimes(1);
      expect(replies.slice(0, 30).every((r) => r.status === 200)).toBe(true);
      expect(replies.slice(30, 40).every((r) => r.status === 304)).toBe(true);
      expect(replies.slice(40, 50).every((r) => r.status === 200)).toBe(true);
    } finally {
      txSpy.mockRestore();
    }
  });

  it("does not let a post-commit revalidation join an already-dispatched pre-commit image DB read", async () => {
    const imgBytes = webp("linearizable-visibility");
    const handle = makeHandler(async () => webpResponse(imgBytes));
    const url = `http://127.0.0.1:3011/images/${MECHTITAN_ID}/0/grid.webp`;

    const warm = await handle(new Request(url));
    expect(warm.status).toBe(200);
    const etag = warm.headers.get("ETag")!;
    expect((await handle(new Request(url, { headers: { "If-None-Match": etag } }))).status).toBe(
      304,
    );

    const { promise: firstSnapshotRead, resolve: notifyFirstSnapshot } = deferred<void>();
    const { promise: releaseFirst, resolve: finishFirst } = deferred<void>();
    const realTransaction = database.db.transaction.bind(database.db);
    let txCalls = 0;
    const txSpy = vi.spyOn(database.db, "transaction").mockImplementation((async (
      ...args: Parameters<Db["transaction"]>
    ) => {
      const callNum = ++txCalls;
      const result = await realTransaction(...args);
      if (callNum === 1) {
        // First SELECT already captured its pre-commit visible snapshot; pause before delivery
        notifyFirstSnapshot();
        await releaseFirst;
      }
      return result;
    }) as never);

    try {
      const req1 = handle(new Request(url, { headers: { "If-None-Match": etag } }));
      await firstSnapshotRead;

      // Hide the printing after req1's SELECT snapshot was taken, before req2 arrives
      await markMissing(database, [MECHTITAN_ID]);

      // req2 & req3 arrive after markMissing committed while req1 is still in flight:
      // neither joins req1's stale snapshot, both coalesce into one fresh SELECT returning 404,
      // and a queued waiter (req4) that aborts before dispatch immediately receives 499.
      const c4 = new AbortController();
      const req2 = handle(new Request(url, { headers: { "If-None-Match": etag } }));
      const req3 = handle(new Request(url, { headers: { "If-None-Match": etag } }));
      const req4 = handle(
        new Request(url, { headers: { "If-None-Match": etag }, signal: c4.signal }),
      );
      c4.abort();
      expect((await req4).status).toBe(499);
      finishFirst();

      const [res1, res2, res3] = await Promise.all([req1, req2, req3]);
      expect(res1.status).toBe(304);
      expect(res2.status).toBe(404);
      expect(res3.status).toBe(404);
      expect(txCalls).toBe(2);
    } finally {
      txSpy.mockRestore();
      await database.rows(
        sql`UPDATE card_printing SET missing_since = null WHERE scryfall_id = ${MECHTITAN_ID}::uuid`,
      );
    }
  });

  it("enforces per-caller DB lookup deadlines from queue entry without doubling wait time or canceling fresher callers", async () => {
    const imgBytes = webp("deadline-budget");
    const url = `http://127.0.0.1:3011/images/${MECHTITAN_ID}/0/grid.webp`;
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const realTransaction = database.db.transaction.bind(database.db);

    try {
      // Scenario 1: queued caller expires independently while active batch is stalled;
      // a later queued caller with remaining budget succeeds once active completes.
      {
        const handle = makeHandler(async () => webpResponse(imgBytes), undefined, {
          imageDbTimeoutMs: 150,
        });
        const warm = await handle(new Request(url));
        expect(warm.status).toBe(200);
        const etag = warm.headers.get("ETag")!;

        const { promise: activeStarted, resolve: notifyActiveStarted } = deferred<void>();
        const { promise: releaseActive, resolve: finishActive } = deferred<void>();
        let txCalls = 0;
        const txSpy = vi.spyOn(database.db, "transaction").mockImplementation((async (
          ...args: Parameters<Db["transaction"]>
        ) => {
          const callNum = ++txCalls;
          if (callNum === 1) {
            notifyActiveStarted();
            await releaseActive;
          }
          return realTransaction(...args);
        }) as never);

        try {
          // Active caller (budget 150ms) stalls in DB
          const req1 = handle(new Request(url, { headers: { "If-None-Match": etag } }));
          await activeStarted;

          // Queued caller 2 arrives at t≈10ms (expires at ~160ms while req1 is still held)
          await new Promise((r) => setTimeout(r, 10));
          const req2Started = performance.now();
          const req2 = handle(new Request(url, { headers: { "If-None-Match": etag } }));

          // Queued caller 3 arrives later at t≈120ms (deadline ~270ms -> ~110ms left after req2 expires)
          await new Promise((r) => setTimeout(r, 110));
          const req3 = handle(new Request(url, { headers: { "If-None-Match": etag } }));

          // Both req1 and req2 expire at their own ~150ms budgets while req1's DB call is still stuck
          const [res1, res2] = await Promise.all([req1, req2]);
          expect(res1.status).toBe(500);
          expect(res2.status).toBe(500);
          expect(performance.now() - req2Started).toBeLessThan(240);

          // Now release stalled DB call #1 -> req3 (still within budget) dispatches batch #2 and succeeds!
          finishActive();
          const res3 = await req3;
          expect(res3.status).toBe(304);
          expect(txCalls).toBe(2);
        } finally {
          finishActive();
          txSpy.mockRestore();
        }
      }

      // Scenario 2: two queued callers dispatch in the same batch with different remaining budgets;
      // earlier caller expires with 500 without aborting the active query for the later caller.
      {
        const handle = makeHandler(async () => webpResponse(imgBytes), undefined, {
          imageDbTimeoutMs: 260,
        });
        const warm = await handle(new Request(url));
        expect(warm.status).toBe(200);
        const etag = warm.headers.get("ETag")!;

        const { promise: batch1Started, resolve: notifyBatch1 } = deferred<void>();
        const { promise: releaseBatch1, resolve: finishBatch1 } = deferred<void>();
        const { promise: batch2Started, resolve: notifyBatch2 } = deferred<void>();
        const { promise: releaseBatch2, resolve: finishBatch2 } = deferred<void>();
        let txCalls = 0;
        const txSpy = vi.spyOn(database.db, "transaction").mockImplementation((async (
          ...args: Parameters<Db["transaction"]>
        ) => {
          const callNum = ++txCalls;
          if (callNum === 1) {
            notifyBatch1();
            await releaseBatch1;
          } else if (callNum === 2) {
            notifyBatch2();
            await releaseBatch2;
          }
          return realTransaction(...args);
        }) as never);

        try {
          const req1 = handle(new Request(url, { headers: { "If-None-Match": etag } }));
          await batch1Started;

          // reqA enters queue early (t≈10ms -> deadline ≈270ms)
          await new Promise((r) => setTimeout(r, 10));
          const reqA = handle(new Request(url, { headers: { "If-None-Match": etag } }));

          // reqB enters queue 120ms later (t≈130ms -> deadline ≈390ms)
          await new Promise((r) => setTimeout(r, 120));
          const reqB = handle(new Request(url, { headers: { "If-None-Match": etag } }));

          // Release batch 1 at t≈135ms -> reqA (~135ms left) and reqB (~255ms left) dispatch together in batch 2
          finishBatch1();
          expect((await req1).status).toBe(304);
          await batch2Started;

          // Let reqA expire while batch 2 is still in flight; reqB still has ~120ms left
          const resA = await reqA;
          expect(resA.status).toBe(500);

          // Now release batch 2 -> reqB must still succeed (batch 2 was NOT aborted by reqA's timeout!)
          finishBatch2();
          const resB = await reqB;
          expect(resB.status).toBe(304);
          expect(txCalls).toBe(2);
        } finally {
          finishBatch1();
          finishBatch2();
          txSpy.mockRestore();
        }
      }

      // Scenario 3: all queued waiters expire before active settles -> zero wasted 2nd DB query!
      {
        const handle = makeHandler(async () => webpResponse(imgBytes), undefined, {
          imageDbTimeoutMs: 80,
        });
        const warm = await handle(new Request(url));
        expect(warm.status).toBe(200);
        const etag = warm.headers.get("ETag")!;

        const { promise: batch1Started, resolve: notifyBatch1 } = deferred<void>();
        const { promise: releaseBatch1, resolve: finishBatch1 } = deferred<void>();
        let txCalls = 0;
        const txSpy = vi.spyOn(database.db, "transaction").mockImplementation((async (
          ...args: Parameters<Db["transaction"]>
        ) => {
          if (++txCalls === 1) {
            notifyBatch1();
            await releaseBatch1;
          }
          return realTransaction(...args);
        }) as never);

        try {
          const req1 = handle(new Request(url, { headers: { "If-None-Match": etag } }));
          await batch1Started;
          const req2 = handle(new Request(url, { headers: { "If-None-Match": etag } }));

          const [res1, res2] = await Promise.all([req1, req2]);
          expect(res1.status).toBe(500);
          expect(res2.status).toBe(500);

          // Release stalled batch 1 -> no 2nd DB query is dispatched for expired req2
          finishBatch1();
          await new Promise((r) => setTimeout(r, 20));
          expect(txCalls).toBe(1);
        } finally {
          finishBatch1();
          txSpy.mockRestore();
        }
      }

      // Scenario 4: queued caller that dispatches after waiting gets only its remaining budget,
      // not a fresh full imageDbTimeoutMs clock.
      {
        const handle = makeHandler(async () => webpResponse(imgBytes), undefined, {
          imageDbTimeoutMs: 180,
        });
        const warm = await handle(new Request(url));
        expect(warm.status).toBe(200);
        const etag = warm.headers.get("ETag")!;

        const { promise: batch1Started, resolve: notifyBatch1 } = deferred<void>();
        const { promise: releaseBatch1, resolve: finishBatch1 } = deferred<void>();
        const { promise: batch2Started, resolve: notifyBatch2 } = deferred<void>();
        const { promise: releaseBatch2, resolve: finishBatch2 } = deferred<void>();
        let txCalls = 0;
        const txSpy = vi.spyOn(database.db, "transaction").mockImplementation((async (
          ...args: Parameters<Db["transaction"]>
        ) => {
          const callNum = ++txCalls;
          if (callNum === 1) {
            notifyBatch1();
            await releaseBatch1;
          } else if (callNum === 2) {
            notifyBatch2();
            await releaseBatch2;
          }
          return realTransaction(...args);
        }) as never);

        try {
          const req1 = handle(new Request(url, { headers: { "If-None-Match": etag } }));
          await batch1Started;

          const req2EnteredAt = performance.now();
          const req2 = handle(new Request(url, { headers: { "If-None-Match": etag } }));

          // Hold batch 1 for 100ms, then release so batch 2 dispatches with ~80ms remaining
          await new Promise((r) => setTimeout(r, 100));
          finishBatch1();
          expect((await req1).status).toBe(304);
          await batch2Started;

          // Batch 2 stays stalled -> req2 must time out at ~180ms total (NOT 100 + 180 = 280ms!)
          const res2 = await req2;
          expect(res2.status).toBe(500);
          expect(performance.now() - req2EnteredAt).toBeLessThan(250);
          expect(txCalls).toBe(2);
        } finally {
          finishBatch1();
          finishBatch2();
          txSpy.mockRestore();
        }
      }
    } finally {
      errSpy.mockRestore();
    }
  });

  it("serves RAM hits from byte-capped WebP LRU and evicts entries when the byte cap is exceeded", async () => {
    const boltBytes = webp("bolt-ram");
    const shockBytes = webp("shock-ram");
    let fetches = 0;
    const handle = makeHandler(
      async (input) => {
        fetches++;
        return webpResponse(requestedUrl(input).includes(BOLT_M11_ID) ? boltBytes : shockBytes);
      },
      undefined,
      {
        // Large enough for one image, small enough to evict when a second image is cached
        imageMemoryCacheBytes: Math.max(boltBytes.byteLength, shockBytes.byteLength),
      },
    );
    const server = createDevAssetsServer(handle).listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    try {
      const boltUrl = `http://127.0.0.1:${port}/images/${BOLT_M11_ID}/0/grid.webp`;
      const shockUrl = `http://127.0.0.1:${port}/images/${SHOCK_ID}/0/grid.webp`;

      const first = await fetch(boltUrl);
      expect(first.status).toBe(200);
      expect(first.headers.get("X-Image-Cache")).toBe("miss");
      expect(Buffer.from(await first.arrayBuffer())).toEqual(boltBytes);
      expect(fetches).toBe(1);

      // Remove bolt's disk file so subsequent hits can ONLY come from the RAM LRU
      const diskFiles = (await readdir(cacheDir)).filter((f) => f.startsWith(`${BOLT_M11_ID}-`));
      expect(diskFiles).toHaveLength(1);
      await rm(join(cacheDir, diskFiles[0]!));

      const ramGet = await fetch(boltUrl);
      expect(ramGet.status).toBe(200);
      expect(ramGet.headers.get("X-Image-Cache")).toBe("hit");
      expect(ramGet.headers.get("Content-Length")).toBe(String(boltBytes.byteLength));
      expect(Buffer.from(await ramGet.arrayBuffer())).toEqual(boltBytes);

      const ramHead = await fetch(boltUrl, { method: "HEAD" });
      expect(ramHead.status).toBe(200);
      expect(ramHead.headers.get("X-Image-Cache")).toBe("hit");
      expect(ramHead.headers.get("Content-Length")).toBe(String(boltBytes.byteLength));
      expect(fetches).toBe(1);

      // Loading shock exceeds imageMemoryCacheBytes and evicts bolt from RAM LRU
      const shockRes = await fetch(shockUrl);
      expect(shockRes.status).toBe(200);
      expect(Buffer.from(await shockRes.arrayBuffer())).toEqual(shockBytes);
      expect(fetches).toBe(2);

      // Bolt is gone from both RAM (evicted) and disk (deleted) -> must refetch upstream
      const boltAfterEvict = await fetch(boltUrl);
      expect(boltAfterEvict.status).toBe(200);
      expect(boltAfterEvict.headers.get("X-Image-Cache")).toBe("miss");
      expect(Buffer.from(await boltAfterEvict.arrayBuffer())).toEqual(boltBytes);
      expect(fetches).toBe(3);
    } finally {
      server.close();
    }
  });

  it("reflects hidden printings and updated image URL versions immediately with server cache defaults enabled", async () => {
    const serverCacheBytes = 64 * 1024 * 1024;
    const handle = makeHandler(
      async (input) => {
        const url = requestedUrl(input);
        return webpResponse(webp(url.includes("?8888888888") ? "v2-fresh" : "v1-initial"));
      },
      undefined,
      { imageMemoryCacheBytes: serverCacheBytes },
    );
    const server = createDevAssetsServer(handle).listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const [savedVersioned] = await database.rows<{ data: string }>(
      sql`SELECT data::text AS data FROM card_printing WHERE scryfall_id = ${VERSIONED_ID}::uuid`,
    );
    try {
      // 1) Newly hidden printing immediately answers 404 (never stale 304 or 200 from RAM cache)
      const mechtitanPath = `/images/${MECHTITAN_ID}/1/thumb.webp`;
      const warm = await fetch(`http://127.0.0.1:${port}${mechtitanPath}`);
      expect(warm.status).toBe(200);
      await warm.arrayBuffer();
      const tag = warm.headers.get("ETag")!;
      const hash = tag.replace(/^W\/"|"$/g, "");
      expect(
        (
          await fetch(`http://127.0.0.1:${port}${mechtitanPath}`, {
            headers: { "If-None-Match": tag },
          })
        ).status,
      ).toBe(304);

      await markMissing(database, [MECHTITAN_ID]);
      expect(
        (
          await fetch(`http://127.0.0.1:${port}${mechtitanPath}`, {
            headers: { "If-None-Match": tag },
          })
        ).status,
      ).toBe(404);
      expect((await fetch(`http://127.0.0.1:${port}${mechtitanPath}`)).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${port}${mechtitanPath}?v=${hash}`)).status).toBe(404);
      expect(
        (
          await fetch(`http://127.0.0.1:${port}${mechtitanPath}?v=${hash}`, {
            headers: { "If-None-Match": tag },
          })
        ).status,
      ).toBe(404);
      expect(
        (await fetch(`http://127.0.0.1:${port}${mechtitanPath}`, { method: "HEAD" })).status,
      ).toBe(404);

      // 2) Updated image URL immediately serves new bytes and private, no-cache for ?v=<newHash>
      const p1 = (await (
        await fetch(`http://127.0.0.1:${port}/printings?id=${VERSIONED_ID}`)
      ).json()) as { printings: DevPrinting[] };
      const v1Path = p1.printings[0]!.images[0]!.urls.display;
      const v1Res = await fetch(`http://127.0.0.1:${port}${v1Path}`);
      expect(v1Res.status).toBe(200);
      expect(v1Res.headers.get("Cache-Control")).toBe("private, no-cache");
      expect(Buffer.from(await v1Res.arrayBuffer())).toEqual(webp("v1-initial"));
      // Warm RAM hit on v1
      const v1Hit = await fetch(`http://127.0.0.1:${port}${v1Path}`);
      expect(v1Hit.headers.get("X-Image-Cache")).toBe("hit");
      expect(Buffer.from(await v1Hit.arrayBuffer())).toEqual(webp("v1-initial"));

      // Mutate stored URL version in Postgres
      await database.rows(sql`
        UPDATE card_printing
        SET data = jsonb_set(data, '{image_uris,display}',
          to_jsonb(regexp_replace(data->'image_uris'->>'display', '\\?\\d+$', '?8888888888')))
        WHERE scryfall_id = ${VERSIONED_ID}::uuid
      `);

      const p2 = (await (
        await fetch(`http://127.0.0.1:${port}/printings?id=${VERSIONED_ID}`)
      ).json()) as { printings: DevPrinting[] };
      const v2Path = p2.printings[0]!.images[0]!.urls.display;
      expect(v2Path).not.toBe(v1Path);

      const v2Res = await fetch(`http://127.0.0.1:${port}${v2Path}`);
      expect(v2Res.status).toBe(200);
      expect(v2Res.headers.get("X-Image-Cache")).toBe("miss");
      expect(v2Res.headers.get("Cache-Control")).toBe("private, no-cache");
      expect(Buffer.from(await v2Res.arrayBuffer())).toEqual(webp("v2-fresh"));

      // Old ?v= serves fresh bytes with private, no-cache instead of stale v1
      const staleV1 = await fetch(`http://127.0.0.1:${port}${v1Path}`);
      expect(staleV1.status).toBe(200);
      expect(staleV1.headers.get("Cache-Control")).toBe("private, no-cache");
      expect(Buffer.from(await staleV1.arrayBuffer())).toEqual(webp("v2-fresh"));
    } finally {
      server.close();
      await database.rows(
        sql`UPDATE card_printing SET missing_since = null WHERE scryfall_id = ${MECHTITAN_ID}::uuid`,
      );
      await database.rows(
        sql`UPDATE card_printing SET data = ${savedVersioned!.data}::text::jsonb WHERE scryfall_id = ${VERSIONED_ID}::uuid`,
      );
    }
  });

  it("cancels dropped cold clients out of the upstream queue so a healthy 9th client is not head-of-line blocked", async () => {
    const { promise: firstInPace, resolve: notifyFirstInPace } = deferred<void>();
    const { promise: releaseTurn, resolve: openPace } = deferred<void>();
    const fetchedUrls: string[] = [];
    let queuedCount = 0;

    // Hold the first turn in Scryfall pace (as real 1 req/s scryfallPace does between turns),
    // so requests 2..8 wait in clientQueue behind request 1.
    let paceCalls = 0;
    const pace: ScryfallPace = {
      async send(fn) {
        if (++paceCalls === 1) {
          notifyFirstInPace();
          await releaseTurn;
        }
        return fn();
      },
      pause: async () => {},
    };
    const handle = createDevAssetsHandler({
      db: database.db,
      createClient: (options) =>
        createHttpClient({
          beforeScryfallConnect: () => {
            queuedCount++;
            return options.beforeScryfallConnect!();
          },
          fetch: async (input) => {
            const url = requestedUrl(input);
            fetchedUrls.push(url);
            return webpResponse(webp(url));
          },
          sleep: async () => {},
          scryfallPace: pace,
          allowUrl: isScryfall,
        }),
      cacheDir,
      rulingsCacheDir: join(cacheDir, "rulings"),
    });

    // 8 distinct cold image requests (face/size combinations across our fixture printings)
    const coldPaths = [
      `/images/${BOLT_M11_ID}/0/thumb.webp`,
      `/images/${BOLT_M11_ID}/0/grid.webp`,
      `/images/${BOLT_M11_ID}/0/display.webp`,
      `/images/${BOLT_LEA_ID}/0/thumb.webp`,
      `/images/${BOLT_LEA_ID}/0/grid.webp`,
      `/images/${BOLT_LEA_ID}/0/display.webp`,
      `/images/${SHOCK_ID}/0/thumb.webp`,
      `/images/${SHOCK_ID}/0/grid.webp`,
    ];
    const healthyPath = `/images/${SHOCK_ID}/0/display.webp`;

    const controllers = coldPaths.map(() => new AbortController());
    // Start request 1 first so it occupies the single queue slot and waits in scryfallPace
    const droppedPromises: Promise<Response>[] = [
      handle(
        new Request(`http://127.0.0.1:3011${coldPaths[0]}`, { signal: controllers[0]!.signal }),
      ),
    ];
    await firstInPace;

    // Queue requests 2..8 behind request 1 and wait until all 8 are in clientQueue
    for (let i = 1; i < coldPaths.length; i++) {
      droppedPromises.push(
        handle(
          new Request(`http://127.0.0.1:3011${coldPaths[i]}`, { signal: controllers[i]!.signal }),
        ),
      );
    }
    await vi.waitFor(() => expect(queuedCount).toBe(8));

    // All 8 cold clients disconnect -> request 1 aborts out of pace, queued 2..8 are evicted immediately
    for (const c of controllers) c.abort();

    // 9th healthy client arrives and succeeds immediately without waiting for aborted request 1's turn!
    const healthyPromise = handle(new Request(`http://127.0.0.1:3011${healthyPath}`));
    const [healthyRes, ...droppedRes] = await Promise.all([healthyPromise, ...droppedPromises]);
    // Release the detached pace wait afterwards to confirm aborted request 1 never calls upstream fetch
    openPace();
    await new Promise((resolve) => setImmediate(resolve));

    expect(healthyRes.status).toBe(200);
    expect(droppedRes.every((r) => r.status === 499)).toBe(true);
    // Requests 2..8 never entered pace, and request 1 never fired upstream after aborting!
    expect(paceCalls).toBe(2);
    expect(fetchedUrls).toHaveLength(1);
    expect(fetchedUrls[0]).toContain("/display/");
  });

  it("keeps a shared download alive when only one coalesced subscriber aborts, and cancels on HTTP socket close", async () => {
    const { promise: fetchStarted, resolve: notifyStarted } = deferred<void>();
    const { promise: releaseFetch, resolve: finishFetch } = deferred<void>();
    const { promise: secondJoined, resolve: notifySecondJoined } = deferred<void>();
    let fetchCount = 0;
    const expected = webp("shared-alive");

    const handle = makeHandler(async () => {
      fetchCount++;
      notifyStarted();
      await releaseFetch;
      return webpResponse(expected);
    });
    onSecondImageRead(notifySecondJoined);

    const url = `http://127.0.0.1:3011/images/${BOLT_M11_ID}/0/display.webp`;
    const c1 = new AbortController();
    const first = handle(new Request(url, { signal: c1.signal }));
    await fetchStarted;
    const second = handle(new Request(url));
    await secondJoined;

    // First subscriber aborts -> immediately receives 499, while second subscriber keeps download alive
    c1.abort();
    expect((await first).status).toBe(499);
    finishFetch();
    const res2 = await second;
    expect(res2.status).toBe(200);
    expect(Buffer.from(await res2.arrayBuffer())).toEqual(expected);
    expect(fetchCount).toBe(1);

    // Over real HTTP: destroying TCP socket aborts the server-side AbortSignal
    const { promise: seenAbort, resolve: notifyAbort } = deferred<void>();
    const abortServer = createDevAssetsServer(async (request) => {
      await new Promise<void>((resolve) => {
        if (request.signal.aborted) {
          notifyAbort();
          resolve();
          return;
        }
        request.signal.addEventListener("abort", () => {
          notifyAbort();
          resolve();
        });
      });
      return new Response(null, { status: 499 });
    }).listen(0, "127.0.0.1");
    await once(abortServer, "listening");
    const { port } = abortServer.address() as AddressInfo;
    try {
      const sock = connect(port, "127.0.0.1");
      sock.on("error", () => {});
      await once(sock, "connect");
      sock.write(`GET /images/${SHOCK_ID}/0/grid.webp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
      await new Promise((resolve) => setTimeout(resolve, 15));
      sock.resetAndDestroy();
      await seenAbort;
    } finally {
      abortServer.close();
    }
  });

  it("cancels an in-flight streaming response body once the last subscriber disconnects after headers arrive", async () => {
    const fullImage = webp("streamed-cancel-test");
    const firstChunk = fullImage.subarray(0, 12);
    const { promise: chunkSent, resolve: notifyChunkSent } = deferred<void>();
    const { promise: streamCancelled, resolve: notifyStreamCancelled } = deferred<void>();
    const { promise: secondJoined, resolve: notifySecondJoined } = deferred<void>();
    let cancelled = false;
    let calls = 0;

    const handle = makeHandler(async () => {
      calls++;
      if (calls > 1) return webpResponse(fullImage);
      let pulls = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls++;
          if (pulls === 1) {
            controller.enqueue(new Uint8Array(firstChunk));
            return;
          }
          // Second pull proves chunk 1 was consumed and reader.read() is now actively blocked mid-body
          notifyChunkSent();
          return new Promise<void>(() => {});
        },
        cancel() {
          cancelled = true;
          notifyStreamCancelled();
        },
      });
      return new Response(body, { status: 200, headers: { "Content-Type": "image/webp" } });
    });
    onSecondImageRead(notifySecondJoined);

    const url = `http://127.0.0.1:3011/images/${SHOCK_ID}/0/display.webp`;
    const c1 = new AbortController();
    const c2 = new AbortController();
    const req1 = handle(new Request(url, { signal: c1.signal }));
    await chunkSent;

    const req2 = handle(new Request(url, { signal: c2.signal }));
    await secondJoined;

    // Aborting only one subscriber keeps the streaming body alive
    c1.abort();
    expect((await req1).status).toBe(499);
    await new Promise((resolve) => setImmediate(resolve));
    expect(cancelled).toBe(false);

    // Aborting the last subscriber cancels the locked stream via its reader immediately
    c2.abort();
    await streamCancelled;
    expect(cancelled).toBe(true);
    expect((await req2).status).toBe(499);
    expect(await readdir(cacheDir)).toEqual([]);

    // A subsequent healthy request downloads and caches cleanly
    const fresh = await handle(new Request(url));
    expect(fresh.status).toBe(200);
    expect(Buffer.from(await fresh.arrayBuffer())).toEqual(fullImage);
    expect(calls).toBe(2);
  });

  it("aborts an in-flight upstream request awaiting headers when the last subscriber disconnects, without retrying or blocking the next request", async () => {
    const healthyBytes = webp("healthy-after-header-abort");
    const { promise: firstArrived, resolve: notifyFirstArrived } = deferred<void>();
    const { promise: firstClosed, resolve: notifyFirstClosed } = deferred<void>();
    const arrivals: string[] = [];
    const { key, cert } = selfSigned("dev-assets stand-in", ["*.scryfall.com", "*.scryfall.io"]);
    const standInServer = createHttpsServer({ key, cert }, (req, res) => {
      arrivals.push(req.url ?? "");
      if (arrivals.length === 1) {
        // Hold without writing response headers to simulate a stalled upstream
        req.on("close", () => notifyFirstClosed());
        notifyFirstArrived();
        return;
      }
      res.writeHead(200, {
        "Content-Type": "image/webp",
        "Content-Length": String(healthyBytes.byteLength),
      });
      res.end(healthyBytes);
    }).listen(0, "127.0.0.1");
    await once(standInServer, "listening");
    const standInPort = (standInServer.address() as AddressInfo).port;
    onTestFinished(async () => {
      standInServer.closeAllConnections();
      await new Promise((done) => standInServer.close(done));
    });

    const pace: ScryfallPace = {
      send: (fn) => fn(),
      pause: async () => {},
    };
    const handle = createDevAssetsHandler({
      db: database.db,
      createClient: (options) =>
        createHttpClient({
          beforeScryfallConnect: options.beforeScryfallConnect,
          scryfallStandIn: { port: standInPort, ca: cert },
          scryfallPace: pace,
          allowUrl: isScryfall,
          sleep: async () => {},
        }),
      cacheDir,
      rulingsCacheDir: join(cacheDir, "rulings"),
    });

    const controller = new AbortController();
    const stalled = handle(
      new Request(`http://127.0.0.1:3011/images/${BOLT_M11_ID}/0/display.webp`, {
        signal: controller.signal,
      }),
    );
    await firstArrived;

    // Disconnect last subscriber while client.getResponse() is waiting for upstream headers
    controller.abort();
    const aborted = await stalled;
    expect(aborted.status).toBe(499);
    await firstClosed;

    // No retries were attempted for the aborted request, and a subsequent healthy request succeeds immediately
    const healthy = await handle(
      new Request(`http://127.0.0.1:3011/images/${SHOCK_ID}/0/display.webp`),
    );
    expect(healthy.status).toBe(200);
    expect(Buffer.from(await healthy.arrayBuffer())).toEqual(healthyBytes);
    expect(arrivals).toHaveLength(2);
    expect(arrivals[0]).not.toBe(arrivals[1]);
  });

  it("releases unused turn files in real createScryfallPace when consecutive cold requests disconnect while waiting for their turns", async () => {
    const paceDir = await mkdtemp(join(tmpdir(), "lcb-dev-assets-pace-"));
    onTestFinished(() => rm(paceDir, { recursive: true, force: true }));
    let clock = 0;
    const sleepers: (() => void)[] = [];
    const pace = createScryfallPace({
      dir: paceDir,
      now: () => clock,
      sleep: (_ms) =>
        new Promise<void>((resolve) => {
          sleepers.push(resolve);
        }),
    });

    const fetchedAt: { url: string; at: number }[] = [];
    const handle = createDevAssetsHandler({
      db: database.db,
      createClient: (options) =>
        createHttpClient({
          beforeScryfallConnect: options.beforeScryfallConnect,
          fetch: async (input) => {
            const url = requestedUrl(input);
            fetchedAt.push({ url, at: clock });
            return webpResponse(webp(url));
          },
          sleep: async () => {},
          scryfallPace: pace,
          allowUrl: isScryfall,
        }),
      cacheDir,
      rulingsCacheDir: join(cacheDir, "rulings"),
    });

    // Warm turn-0 at t=0 with one real cold download so subsequent cold requests wait for turn-1 (t=1250)
    const first = await handle(
      new Request(`http://127.0.0.1:3011/images/${BOLT_M11_ID}/0/thumb.webp`),
    );
    expect(first.status).toBe(200);
    expect(await readdir(paceDir)).toEqual(["turn-0"]);

    // 4 consecutive cold requests each claim turn-1, wait in createScryfallPace, and disconnect before dispatch
    const droppedPaths = [
      `/images/${BOLT_M11_ID}/0/grid.webp`,
      `/images/${BOLT_M11_ID}/0/display.webp`,
      `/images/${BOLT_LEA_ID}/0/thumb.webp`,
      `/images/${BOLT_LEA_ID}/0/grid.webp`,
    ];
    for (const [idx, path] of droppedPaths.entries()) {
      const sleepersBefore = sleepers.length;
      const controller = new AbortController();
      const pending = handle(
        new Request(`http://127.0.0.1:3011${path}`, { signal: controller.signal }),
      );
      await vi.waitFor(async () => {
        expect(sleepers.length).toBe(sleepersBefore + 1);
        expect(await readdir(paceDir)).toContain("turn-1");
      });
      controller.abort();
      const reply = await pending;
      expect(reply.status).toBe(499);
      // On the first 3 drops, assert turn-1 is unlinked immediately; on the 4th drop, skip waiting
      // and send the healthy request immediately to prove clientQueue waits for unlink before admitting it.
      if (idx < droppedPaths.length - 1) {
        await vi.waitFor(async () => {
          expect(await readdir(paceDir)).toEqual(["turn-0"]);
        });
      }
    }

    // Healthy 5th cold request arrives immediately after drop #4 and still claims turn-1 (t=1250, NOT t=6250!)
    const sleepersBeforeHealthy = sleepers.length;
    const healthyPending = handle(
      new Request(`http://127.0.0.1:3011/images/${SHOCK_ID}/0/display.webp`),
    );
    await vi.waitFor(() => expect(sleepers.length).toBe(sleepersBeforeHealthy + 1));
    expect((await readdir(paceDir)).sort()).toEqual(["turn-0", "turn-1"]);
    clock = 1250;
    for (const wake of sleepers.splice(0)) wake();
    const healthy = await healthyPending;
    expect(healthy.status).toBe(200);

    // Zero wasted upstream fetches from the 4 dropped cold requests, and healthy sent on turn-1 (1250ms)
    expect(fetchedAt).toHaveLength(2);
    expect(fetchedAt[1]!.at).toBe(1250);
  });
});

function sendRaw(
  port: number,
  method: string,
  path: string,
): Promise<{ status: number | undefined; body: unknown }> {
  return new Promise((resolve, reject) => {
    const sent = httpRequest({ host: "127.0.0.1", port, method, path }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        text += chunk;
      });
      response.on("end", () => {
        resolve({ status: response.statusCode, body: text === "" ? null : JSON.parse(text) });
      });
    });
    sent.on("error", reject);
    sent.end();
  });
}
