import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadShops } from "@/db/shops";
import type { Db } from "@/db/query";
import { checkDeck } from "@/lib/deck/check";
import { answerDeck, deckAnswer } from "@/lib/deck/deck-endpoint";
import { readPastedDeck } from "@/lib/deck/read-paste";
import { logged } from "@/lib/request-log";
import {
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
  watchDatabaseWrites,
  type WatchedDatabase,
} from "./db";
import {
  downtownTulsa,
  loadPrintings,
  loadStock,
  printingId,
  searchLines,
  testShops,
  tulsaArea,
} from "./search-fixtures";

let database: TestDatabase;
let writes: WatchedDatabase;

const load = async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, searchLines);
  await loadStock(database, [
    { shop: "test-downtown", scryfallId: printingId("Shock"), quantity: 1 },
    { shop: "test-downtown", scryfallId: printingId("Lightning Bolt", "m11") },
    { shop: "test-oklahoma-city", scryfallId: printingId("Shock"), quantity: 4 },
    { shop: "test-oklahoma-city", scryfallId: printingId("Firebolt") },
  ]);
};

beforeAll(async () => {
  database = await openTestDatabase();
  writes = await watchDatabaseWrites(database);
});

beforeEach(() => writes.loadUnlessHeld(load));

afterAll(async () => {
  await database.close();
});

const LIST = "2 Shock\n1 Lightning Bolt\n\nSideboard\n3 Not A Card\n\nMaybeboard\n1 Firebolt\n";

const ADDRESS = "http://127.0.0.1/api/deck";

function request(body: BodyInit, address = ADDRESS) {
  return new Request(address, { method: "POST", body, duplex: "half" } as RequestInit);
}

async function post(
  body: BodyInit,
  { db = database.db as Db, search = "", timeLimitMs = 5_000 } = {},
) {
  const { response, late } = await answerDeck(
    db,
    request(body, `${ADDRESS}${search}`),
    timeLimitMs,
  );
  return {
    late,
    status: response.status,
    caching: response.headers.get("Cache-Control"),
    body: await response.json(),
  };
}

const json = (body: unknown) => JSON.stringify(body);

async function withNoDatabase(work: (db: Db) => Promise<void>) {
  const client = postgres("postgresql:///nowhere?host=/nonexistent", { max: 1 });
  try {
    const nowhere = drizzle({ client });
    await expect(post(json({ list: LIST }), { db: nowhere })).rejects.toThrow();
    await work(nowhere);
  } finally {
    await client.end();
  }
}

const nearMint = { finish: "nonfoil", condition: "near_mint", lang: "en", shopPriceCents: 100 };

describe("POST /api/deck", () => {
  it("answers each entry, how its card was found, and the counted shops with the stock lines taken", async () => {
    const answer = await post(json({ list: LIST, area: tulsaArea }));
    expect(answer).toMatchObject({ late: false, status: 200, caching: "no-store" });
    const shock = { found: "card", by: "name", cardKey: expect.any(String), name: "Shock" };
    const bolt = { ...shock, name: "Lightning Bolt" };
    expect(answer.body).toEqual({
      entries: [
        {
          entry: { section: "main", quantity: 2, name: "Shock" },
          card: { ...shock, printing: null },
        },
        {
          entry: { section: "main", quantity: 1, name: "Lightning Bolt" },
          card: { ...bolt, printing: null },
        },
        {
          entry: { section: "sideboard", quantity: 3, name: "Not A Card" },
          card: { found: "none" },
        },
      ],
      notCounted: [{ section: "maybe", quantity: 1, name: "Firebolt" }],
      leftOut: [],
      exactShortfall: 0,
      shops: [
        {
          shop: {
            slug: "test-downtown",
            name: "Test Downtown Games",
            distanceMiles: expect.closeTo(0.7, 1),
            noStockYet: false,
          },
          covered: 2,
          mayHaveMore: false,
          pricedSubtotalCents: "200",
          unpricedCopies: 0,
          needs: [
            {
              entry: 0,
              covered: 1,
              mayHaveMore: false,
              hasExactPrinting: false,
              lines: [
                {
                  scryfallId: printingId("Shock"),
                  setCode: "m21",
                  collectorNumber: "159",
                  ...nearMint,
                  copies: 1,
                },
              ],
            },
            {
              entry: 1,
              covered: 1,
              mayHaveMore: false,
              hasExactPrinting: false,
              lines: [
                {
                  scryfallId: printingId("Lightning Bolt", "m11"),
                  setCode: "m11",
                  collectorNumber: "149",
                  ...nearMint,
                  copies: 1,
                },
              ],
            },
          ],
        },
        {
          shop: {
            slug: "test-midtown",
            name: "Test Midtown Cards",
            distanceMiles: expect.closeTo(5.6, 0),
            noStockYet: true,
          },
          covered: 0,
          mayHaveMore: false,
          pricedSubtotalCents: "0",
          unpricedCopies: 0,
          needs: [0, 1].map((entry) => ({
            entry,
            covered: 0,
            mayHaveMore: false,
            hasExactPrinting: false,
            lines: [],
          })),
        },
      ],
      shopsLeftOut: 0,
    });
  });

  it("checks with the mode and the optional boards the body names", async () => {
    const list = "2 Shock (M21) 159\n1 Lightning Bolt\n\nMaybeboard\n1 Firebolt\n";
    const { body } = await post(json({ list, mode: "exact", include: ["maybe"] }));
    expect(body.notCounted).toEqual([]);
    expect(body.exactShortfall).toBe(2);
    const covering = ({ shop, covered }: { shop: { slug: string }; covered: number }) =>
      `${shop.slug} ${covered}`;
    expect(body.shops.map(covering)).toEqual([
      "test-oklahoma-city 2",
      "test-downtown 1",
      "test-midtown 0",
    ]);
  });

  it("passes on every field the deck check gives a ranked shop, its shop, needs and lines", async () => {
    const pasted = readPastedDeck(LIST);
    if (!pasted.ok) throw new Error(pasted.message);
    const check = await checkDeck(database.db, pasted.deck);
    if (!check.ok) throw new Error(check.refusal);
    const added = { addedLater: true };
    const shops = check.cover.shops.map((cover) => ({
      ...cover,
      ...added,
      shop: { ...cover.shop, ...added },
      needs: cover.needs.map((need) => ({
        ...need,
        ...added,
        lines: need.lines.map((line) => ({ ...line, ...added })),
      })),
    }));
    const answer = deckAnswer(pasted.deck, { ...check, cover: { ...check.cover, shops } });
    const lines = answer.shops.flatMap(({ needs }) => needs.flatMap((need) => need.lines));
    expect(lines).toHaveLength(3);
    for (const shop of answer.shops) {
      expect(shop).toMatchObject({ ...added, shop: added });
      for (const need of shop.needs) expect(need).toMatchObject(added);
    }
    for (const line of lines) expect(line).toMatchObject(added);
  });

  it("sends a subtotal past what a number holds exactly, as text", async () => {
    const entries = 903;
    const copies = 999;
    const topShopPriceCents = 9_999_999_999n;
    const topShopPrice = `${topShopPriceCents / 100n}.${topShopPriceCents % 100n}`;
    const subtotal = BigInt(entries * copies) * topShopPriceCents;
    expect(subtotal > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
    await loadStock(database, [
      {
        shop: "test-downtown",
        scryfallId: printingId("Shock"),
        quantity: entries * copies,
        shopPrice: topShopPrice,
      },
    ]);
    const list = Array.from({ length: entries }, () => `${copies} Shock`).join("\n");
    const { status, body } = await post(json({ list }));
    expect(status).toBe(200);
    expect(body.shops[0]).toMatchObject({
      shop: { slug: "test-downtown" },
      covered: entries * copies,
      pricedSubtotalCents: String(subtotal),
    });
  });

  it("with a time limit of 0, answers the timed-out refusal, late and not kept", async () => {
    expect(await post(json({ list: LIST }), { timeLimitMs: 0 })).toEqual({
      late: true,
      status: 503,
      caching: "no-store",
      body: { refusal: "timed-out", message: "The deck check took longer than its time limit" },
    });
  });

  it("reads a body of 200,000 bytes holding a list of 1,000 entries", async () => {
    const list = Array.from({ length: 1_000 }, () => "4 Lightning Bolt (M11) 149 *F*").join("\n");
    const body = json({ list }).padEnd(200_000);
    expect(await post(body)).toMatchObject({ status: 200, caching: "no-store" });
  });

  it("refuses a body over 200,000 bytes with 413, before parsing it or asking the database", async () => {
    await withNoDatabase(async (nowhere) => {
      const refused = {
        late: false,
        status: 413,
        caching: "no-store",
        body: { refusal: "too-large", message: "The deck check's body holds at most 200000 bytes" },
      };
      expect(await post(json({ list: LIST }).padEnd(200_001), { db: nowhere })).toEqual(refused);
      expect(await post("not JSON".repeat(25_001), { db: nowhere })).toEqual(refused);
    });
  });

  it("stops reading a body at the cap, however long it runs", async () => {
    const chunk = new Uint8Array(65_536).fill(0x61);
    let sent = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    expect(await post(endless)).toMatchObject({ status: 413, caching: "no-store" });
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThanOrEqual(200_000 + 2 * chunk.byteLength);
  });

  it.each([
    ["not JSON", "4 Lightning Bolt"],
    ["Latin-1 text, not UTF-8", Buffer.from(json({ list: "1 Café" }), "latin1")],
    ["a JSON array", json([LIST])],
    ["a JSON text", json(LIST)],
    ["null", "null"],
    ["no list", json({ area: tulsaArea })],
    ["a list that isn't text", json({ list: ["4 Lightning Bolt"] })],
    ["a field it doesn't take", json({ list: LIST, link: "https://moxfield.com/decks/x" })],
    ["a wrong mode", json({ list: LIST, mode: "close" })],
    ["a board include can't add", json({ list: LIST, include: ["sideboard"] })],
    ["include as text", json({ list: LIST, include: "maybe" })],
    [
      "a place off the earth",
      json({ list: LIST, area: { ...tulsaArea, place: { lat: 91, lng: 0 } } }),
    ],
    ["a place with no longitude", json({ list: LIST, area: { ...tulsaArea, place: { lat: 36 } } })],
    ["a place as text", json({ list: LIST, area: { ...tulsaArea, place: "36.154,-95.9928" } })],
    ["0 miles", json({ list: LIST, area: { ...tulsaArea, miles: 0 } })],
    ["miles as text", json({ list: LIST, area: { ...tulsaArea, miles: "10" } })],
    ["miles past what metres hold", json({ list: LIST, area: { ...tulsaArea, miles: 1e308 } })],
    ["no miles", json({ list: LIST, area: { place: downtownTulsa } })],
    ["a list holding NUL", json({ list: "1 Shock\0" })],
    [
      "a list of 1,001 entries",
      json({ list: Array.from({ length: 1_001 }, () => "1 Shock").join("\n") }),
    ],
  ])("refuses a body with %s with 400, asking the database nothing", async (_, body) => {
    await withNoDatabase(async (nowhere) => {
      expect(await post(body, { db: nowhere })).toEqual({
        late: false,
        status: 400,
        caching: "no-store",
        body: { refusal: "bad-request", message: expect.any(String) },
      });
    });
  });

  it("refuses an address with a query string with 400, so no place travels in it", async () => {
    await withNoDatabase(async (nowhere) => {
      const search = `?place=${downtownTulsa.lat},${downtownTulsa.lng}&miles=10`;
      expect(await post(json({ list: LIST }), { db: nowhere, search })).toEqual({
        late: false,
        status: 400,
        caching: "no-store",
        body: { refusal: "bad-request", message: expect.any(String) },
      });
    });
  });
});

describe("POST /api/deck through the request log", () => {
  const PLACE = String(downtownTulsa.lat);

  async function postLogged(asked: Request[], db: Db = database.db) {
    const written: string[] = [];
    const keep = (chunk: unknown) => {
      written.push(String(chunk));
      return true;
    };
    const spies = [
      vi.spyOn(process.stdout, "write").mockImplementation(keep),
      vi.spyOn(process.stderr, "write").mockImplementation(keep),
      ...(["log", "info", "warn", "error", "debug"] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation((...parts) => void keep(parts.join(" "))),
      ),
    ];
    try {
      const handle = logged("/api/deck", (each) => answerDeck(db, each));
      const statuses = [];
      for (const each of asked) statuses.push((await handle(each)).status);
      return { statuses, written: written.join("") };
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }

  const asked = () => [
    request(json({ list: LIST, area: tulsaArea })),
    request(json({ list: LIST, mode: "close" })),
    request(json({ list: LIST }), `${ADDRESS}?place=${PLACE},-95.9928&miles=10`),
    request(json({ list: LIST }).padEnd(200_001)),
  ];

  it("writes one line per request, holding no deck text, no place and no query string", async () => {
    const { statuses, written } = await postLogged(asked());
    expect(statuses).toEqual([200, 400, 400, 413]);
    const lines = written
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines).toEqual(
      statuses.map((status) => ({
        time: expect.any(String),
        route: "/api/deck",
        status,
        ms: expect.any(Number),
        late: false,
      })),
    );
    for (const part of [PLACE, "place", "miles", "?", "Shock", "Bolt", "Firebolt", "Sideboard"])
      expect(written).not.toContain(part);
  });

  it("writes nothing of the paste to the console", async () => {
    const { written } = await postLogged(asked());
    for (const line of LIST.split("\n").filter(Boolean)) expect(written).not.toContain(line);
    for (const name of ["Shock", "Lightning", "Not A Card", "Firebolt"]) {
      expect(written).not.toContain(name);
    }
  });
});

describe("POST /api/deck with every slot taken", () => {
  const SLOTS = 32;

  // A stand-in pool that counts the transactions it is asked to start and holds each one
  // until the test releases it. A released check then reads no rows and throws.
  function heldPool() {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let started = 0;
    let onStart = () => {};
    const db = {
      async transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> {
        started++;
        onStart();
        await held;
        return work({ execute: async () => [] });
      },
    };
    const startedAll = (count: number) =>
      new Promise<void>((resolve) => {
        onStart = () => {
          if (started >= count) resolve();
        };
        onStart();
      });
    return { db: db as unknown as Db, startedAll, release };
  }

  async function holdSlots(count: number) {
    const pool = heldPool();
    const held = Array.from({ length: count }, () =>
      post(json({ list: LIST }), { db: pool.db }).catch(() => undefined),
    );
    await pool.startedAll(count);
    const free = async () => {
      pool.release();
      await Promise.all(held);
    };
    return { pool, free };
  }

  it("tells the next check busy at once, no-store with Retry-After, and starts no transaction for it", async () => {
    const { pool, free } = await holdSlots(SLOTS);
    try {
      const asked = answerDeck(pool.db, request(json({ list: LIST })));
      const startedOne = pool.startedAll(SLOTS + 1).then(() => "started a transaction");
      const busy = await Promise.race([asked, startedOne]);
      if (typeof busy === "string") throw new Error(busy);
      expect(busy.late).toBe(false);
      expect(busy.response.status).toBe(503);
      expect(busy.response.headers.get("Cache-Control")).toBe("no-store");
      expect(busy.response.headers.get("Retry-After")).toBe("1");
      expect(await busy.response.json()).toEqual({ refusal: "busy", message: expect.any(String) });
    } finally {
      await free();
    }
    expect((await post(json({ list: LIST }))).status).toBe(200);
  });

  it("gives the slot back when a check ends, is refused at a time limit of 0, or throws", async () => {
    const failing = { transaction: () => Promise.reject(new Error("down")) } as unknown as Db;
    const { free } = await holdSlots(SLOTS - 1);
    try {
      expect((await post(json({ list: LIST }))).status).toBe(200);
      expect((await post(json({ list: LIST }), { timeLimitMs: 0 })).body.refusal).toBe("timed-out");
      await expect(post(json({ list: LIST }), { db: failing })).rejects.toThrow("down");
      expect((await post(json({ list: LIST }))).status).toBe(200);
    } finally {
      await free();
    }
  });
});
