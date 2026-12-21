import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import { createHttpClient } from "@/lib/http-client";
import { isScryfall, type ScryfallPace } from "@/lib/http-client/scryfall-pace";
import { createDevAssetsHandler, type DevPrinting, type DevRuling } from "@/tools/dev-assets";
import { createDevAssetsServer } from "@/tools/dev-assets-server";
import { openTestDatabase, resetScryfall, type TestDatabase } from "./db";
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
const SPIDER_LINE = namedLine(913, "SP//dr, Piloted by Peni", 8);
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
    SPIDER_LINE,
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

function makeHandler(fakeFetch: typeof fetch = noNetwork, scryfallPace?: ScryfallPace) {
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
  });
}

async function readJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function requestedUrl(input: Parameters<typeof fetch>[0]): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function webp(label: string): Buffer {
  const vp8l = Buffer.from([0x2f, 0x00, 0x00, 0x00, 0x10, 0x88, 0x88, 0x08, 0x00, 0x00]);
  const tag = Buffer.from(label, "utf8");
  const pad = tag.length % 2;
  const payloadSize = 4 + 8 + vp8l.length + 8 + tag.length + pad;
  const out = Buffer.alloc(8 + payloadSize);
  out.write("RIFF", 0, "latin1");
  out.writeUInt32LE(payloadSize, 4);
  out.write("WEBP", 8, "latin1");
  out.write("VP8L", 12, "latin1");
  out.writeUInt32LE(vp8l.length, 16);
  vp8l.copy(out, 20);
  const tagOffset = 20 + vp8l.length;
  out.write("META", tagOffset, "latin1");
  out.writeUInt32LE(tag.length, tagOffset + 4);
  tag.copy(out, tagOffset + 8);
  return out;
}

function webpResponse(bytes: Buffer): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { "Content-Type": "image/webp" },
  });
}

describe("dev card asset server", () => {
  it("answers / and /health and rejects non-GET/HEAD methods", async () => {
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

    const post = await handle(new Request("http://127.0.0.1:3011/printings", { method: "POST" }));
    expect(post.status).toBe(405);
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
            thumb: `/images/${BOLT_M11_ID}/0/thumb.webp`,
            grid: `/images/${BOLT_M11_ID}/0/grid.webp`,
            display: `/images/${BOLT_M11_ID}/0/display.webp`,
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

  it("returns both faces for a two-image printing and hides missing or content-warning printings", async () => {
    const handle = makeHandler();

    const twoFace = await handle(new Request(`http://127.0.0.1:3011/printings?id=${MECHTITAN_ID}`));
    expect(twoFace.status).toBe(200);
    const body = await readJson<{ printings: DevPrinting[] }>(twoFace);
    expect(body.printings[0]?.images).toHaveLength(2);
    expect(body.printings[0]?.images[1]?.face).toBe(1);
    expect(body.printings[0]?.images[1]?.urls.display).toBe(
      `/images/${MECHTITAN_ID}/1/display.webp`,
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
    let notifyFetchStarted!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      notifyFetchStarted = resolve;
    });
    let releaseFetch!: () => void;
    const fetchReady = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });

    const handle = makeHandler(async (input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: requestedUrl(input), accept: headers.get("accept") });
      notifyFetchStarted();
      await fetchReady;
      return webpResponse(webpBytes);
    });

    const url = `http://127.0.0.1:3011/images/${BOLT_M11_ID}/display.webp`;
    const first = handle(new Request(url));
    await fetchStarted;
    const concurrent = handle(
      new Request(`http://127.0.0.1:3011/images/${BOLT_M11_ID}/0/display.webp`),
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    releaseFetch();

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
    let start!: () => void;
    const turn = new Promise<void>((resolve) => {
      start = resolve;
    });
    let release!: () => void;
    const stalled = new Promise<void>((resolve) => {
      release = resolve;
    });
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

  it("refetches a corrupt cached image and replaces the file", async () => {
    const good = webp("good");
    let fetches = 0;
    const handle = makeHandler(async () => {
      fetches += 1;
      return webpResponse(good);
    });
    const fetchImage = async () => {
      const response = await handle(
        new Request(`http://127.0.0.1:3011/images/${SHOCK_ID}/grid.webp`),
      );
      return {
        status: response.status,
        cache: response.headers.get("X-Image-Cache"),
        good: Buffer.from(await response.arrayBuffer()).equals(good),
      };
    };

    await fetchImage();
    const [cached] = await readdir(cacheDir);
    await writeFile(join(cacheDir, cached!), "RIFF\0\0");
    const refetched = await fetchImage();
    const afterRefetch = await fetchImage();

    expect({
      refetched,
      afterRefetch,
      fetches,
      files: await readdir(cacheDir),
      fileIsGood: (await readFile(join(cacheDir, cached!))).equals(good),
    }).toEqual({
      refetched: { status: 200, cache: "miss", good: true },
      afterRefetch: { status: 200, cache: "hit", good: true },
      fetches: 2,
      files: [cached],
      fileIsGood: true,
    });
  });

  it("serves a good image and rulings when the cache can't be read or written, with a one-line warning", async () => {
    const blocked = join(cacheDir, "blocked");
    await writeFile(blocked, "a file where the cache folder should be");
    const good = webp("good");
    const handle = createDevAssetsHandler({
      db: database.db,
      createClient: () =>
        createHttpClient({
          fetch: async (input) =>
            requestedUrl(input).includes("/rulings")
              ? Response.json({
                  object: "list",
                  has_more: false,
                  data: [{ source: "wotc", published_at: "2024-01-01", comment: "Still served." }],
                })
              : webpResponse(good),
          sleep: async () => {},
          allowUrl: isScryfall,
        }),
      cacheDir: blocked,
      rulingsCacheDir: join(blocked, "rulings"),
    });

    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const image = await handle(
        new Request(`http://127.0.0.1:3011/images/${SHOCK_ID}/thumb.webp`),
      );
      const rulings = await handle(new Request(`http://127.0.0.1:3011/rulings/${SHOCK_ID}`));
      const warnings = warned.mock.calls.map((args) => args.join(" "));

      expect({
        image: {
          status: image.status,
          cache: image.headers.get("X-Image-Cache"),
          good: Buffer.from(await image.arrayBuffer()).equals(good),
        },
        rulings: {
          status: rulings.status,
          cache: rulings.headers.get("X-Rulings-Cache"),
          comments: (await readJson<{ rulings?: DevRuling[] }>(rulings)).rulings?.map(
            (ruling) => ruling.comment,
          ),
        },
        warned: warnings.length > 0,
      }).toEqual({
        image: { status: 200, cache: "miss", good: true },
        rulings: { status: 200, cache: "miss", comments: ["Still served."] },
        warned: true,
      });
      for (const line of warnings) {
        expect(line).toMatch(/^dev-assets: [^\n]+$/);
        expect(line).toContain(blocked);
      }
    } finally {
      warned.mockRestore();
    }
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
        image: { urls: { grid: `/images/${DELVER_ID}/0/grid.webp` } },
      },
      {
        name: "Insectile Aberration",
        oracleText: "Flying",
        manaCost: null,
        image: { urls: { grid: `/images/${DELVER_ID}/1/grid.webp` } },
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

  it("accepts pasted face separators and curly quotes while preserving slashes in names", async () => {
    const handle = makeHandler();
    const lookup = async (name: string) => {
      const response = await handle(
        new Request(`http://127.0.0.1/printings?name=${encodeURIComponent(name)}`),
      );
      return (await readJson<{ printings: DevPrinting[] }>(response)).printings[0]?.name;
    };
    const delver = "Delver of Secrets // Insectile Aberration";
    expect(await lookup("Delver of Secrets//Insectile Aberration")).toBe(delver);
    expect(await lookup("Delver of Secrets / Insectile Aberration")).toBe(delver);
    expect(await lookup("Delver of Secrets\t  /  \tInsectile Aberration")).toBe(delver);
    expect(await lookup("Erase (Not the Urza’s Legacy One)")).toBe(
      "Erase (Not the Urza's Legacy One)",
    );
    expect(await lookup("SP//dr")).toBe("SP//dr, Piloted by Peni");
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

  it("reports a failed database check before agents try to download assets", async () => {
    const down = vi.spyOn(database.db, "transaction").mockRejectedValueOnce(new Error("offline"));
    try {
      const response = await makeHandler()(new Request("http://127.0.0.1/health"));
      expect(response.status).toBe(503);
      expect(await readJson(response)).toEqual({ ok: false });
    } finally {
      down.mockRestore();
    }
  });

  it("refuses a NUL character with 400 and never shows SQL for a failed query", async () => {
    const brokenDb = {
      execute: async () => {
        throw new Error("Failed query: SELECT scryfall_id FROM card_printing WHERE secret");
      },
    } as unknown as Db;
    const failing = createDevAssetsHandler({
      db: brokenDb,
      createClient: () => createHttpClient({ fetch: noNetwork }),
      cacheDir,
    });
    const ask = async (handle: (request: Request) => Promise<Response>, query: string) => {
      const response = await handle(new Request(`http://127.0.0.1:3011/printings?${query}`));
      const { error } = await readJson<{ error: string }>(response);
      return { status: response.status, showsSql: /select|card_printing/i.test(error) };
    };

    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const handle = makeHandler();
      expect({
        set: await ask(handle, "set=a%00b&number=1"),
        number: await ask(handle, "set=m11&number=1%00"),
        name: await ask(handle, "name=Sh%00ck"),
        failedQuery: await ask(failing, `id=${BOLT_M11_ID}`),
        logged: logged.mock.calls.length > 0,
      }).toEqual({
        set: { status: 400, showsSql: false },
        number: { status: 400, showsSql: false },
        name: { status: 400, showsSql: false },
        failedQuery: { status: 500, showsSql: false },
        logged: true,
      });
    } finally {
      logged.mockRestore();
    }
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

  it("answers TRACE with 405 and a path that starts with // with 404 over real HTTP", async () => {
    const server = createDevAssetsServer(makeHandler()).listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    try {
      const answers = [
        await sendRaw(port, "TRACE", "/health"),
        await sendRaw(port, "GET", "//printings?name=Shock"),
        await sendRaw(port, "GET", "//:::"),
        await sendRaw(port, "GET", "/health"),
      ];
      expect(answers).toEqual([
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
    expect(shock.legalities.modern).toBe("legal");
    expect(shock.legalities.commander).toBe("legal");
    expect(shock.flavorText).toContain("Razzix, sparkmage");
    expect(shock.setName).toBe("Core Set 2021");
    expect(shock.setType).toBe("core");
    expect(shock.rulings).toBe(`/rulings/${SHOCK_ID}`);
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
    let notifyFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      notifyFirstStarted = resolve;
    });
    let releaseFirst!: () => void;
    const firstReady = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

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

    const originalExecute = database.db.execute.bind(database.db);
    let executeCount = 0;
    let notifySecondDbDone!: () => void;
    const secondDbDone = new Promise<void>((resolve) => {
      notifySecondDbDone = resolve;
    });
    const spy = vi.spyOn(database.db, "execute").mockImplementation(((
      ...args: Parameters<Db["execute"]>
    ) => {
      executeCount += 1;
      const current = executeCount;
      // Drizzle runs the query again on each then, so both waits share one run.
      const promise = Promise.resolve(originalExecute(...args));
      if (current === 2) {
        void promise.finally(() => notifySecondDbDone());
      }
      return promise;
    }) as Db["execute"]);

    let res1: Response;
    let res2: Response;
    try {
      const first = handle(new Request(`http://127.0.0.1:3011/rulings/${BOLT_M11_ID}`));
      await firstStarted;
      const concurrent = handle(
        new Request(`http://127.0.0.1:3011/rulings/${BOLT_LEA_ID}?refresh=1`),
      );
      await secondDbDone;
      await new Promise((resolve) => setImmediate(resolve));
      releaseFirst();
      [res1, res2] = await Promise.all([first, concurrent]);
    } finally {
      spy.mockRestore();
    }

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
    let releaseFetch!: () => void;
    const fetchHeld = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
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
    let releaseQueries!: () => void;
    const queriesHeld = new Promise<void>((resolve) => {
      releaseQueries = resolve;
    });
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

  it("rejects bad rulings paths, hidden printings, invalid pagination, page loops, and bad URIs", async () => {
    const bad = [
      new Response("<html>down</html>", { status: 200, headers: { "Content-Type": "text/html" } }),
      new Response(JSON.stringify({ object: "error" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
      Response.json({ object: "list", has_more: true, data: [] }),
      Response.json({ object: "list", has_more: true, next_page: null, data: [] }),
      Response.json({ object: "list", data: [] }),
      Response.json({
        object: "list",
        has_more: true,
        next_page: "https://evil.example/rulings?page=2",
        data: [],
      }),
      new Response(null, { status: 302, headers: { Location: "https://evil.example/rulings" } }),
      (() => {
        const offHost = Response.json({ object: "list", has_more: false, data: [] });
        Object.defineProperty(offHost, "url", { value: "https://evil.example/rulings" });
        return offHost;
      })(),
    ];
    const loopUrl = "https://api.scryfall.com/cards/loop/rulings";
    const requested: string[] = [];
    const handle = makeHandler(async (input) => {
      requested.push(requestedUrl(input));
      return (
        bad.shift() ??
        Response.json({
          object: "list",
          has_more: true,
          next_page: loopUrl,
          data: [],
        })
      );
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
    for (let i = 0; i < 8; i++) {
      statuses.push(
        (await handle(new Request(`http://127.0.0.1:3011/rulings/${SHOCK_ID}`))).status,
      );
    }
    expect(statuses).toEqual([502, 502, 502, 502, 502, 502, 502, 502]);
    expect(requested.some((url) => url.includes("evil.example"))).toBe(false);

    const beforeLoop = requested.length;
    const loopRes = await handle(new Request(`http://127.0.0.1:3011/rulings/${SHOCK_ID}`));
    const loopError = (await readJson<{ error: string }>(loopRes)).error;
    expect({
      status: loopRes.status,
      requests: requested.slice(beforeLoop),
      error: loopError,
    }).toEqual({
      status: 502,
      requests: [expect.stringContaining(SHOCK_ID), loopUrl],
      error: `${loopUrl}: rulings pages loop back to this page`,
    });

    const chained: string[] = [];
    const chainHandle = makeHandler(async (input) => {
      chained.push(requestedUrl(input));
      return Response.json({
        object: "list",
        has_more: true,
        next_page: `https://api.scryfall.com/cards/chain/rulings?page=${chained.length + 1}`,
        data: [],
      });
    });
    const chainRes = await chainHandle(new Request(`http://127.0.0.1:3011/rulings/${SHOCK_ID}`));
    expect({ status: chainRes.status, requests: chained.length }).toEqual({
      status: 502,
      requests: 10,
    });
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
      for (const badUri of ["not a url", "", "https://evil.example/rulings"]) {
        await database.rows(
          sql`UPDATE card_printing SET data = jsonb_set(data, '{rulings_uri}', to_jsonb(${badUri}::text)) WHERE scryfall_id = ${VERSIONED_ID}::uuid`,
        );
        const badStored = await fallbackHandle(
          new Request(`http://127.0.0.1:3011/rulings/${VERSIONED_ID}`),
        );
        expect(badStored.status, badUri).toBe(502);
      }
      expect(fallbackCalls).toHaveLength(0);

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
