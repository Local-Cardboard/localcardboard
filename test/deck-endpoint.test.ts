import type { SQL } from "drizzle-orm";
import type { PgTransactionConfig } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadShops } from "@/db/shops";
import type { Db } from "@/db/query";
import { checkDeck } from "@/lib/deck/check";
import { answerDeck } from "@/lib/deck/deck-endpoint";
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

function request(body: BodyInit, address = "http://127.0.0.1/api/deck") {
  return new Request(address, { method: "POST", body, duplex: "half" } as RequestInit);
}

async function post(
  body: BodyInit,
  { db = database.db as Db, address = "", timeLimitMs = 5_000 } = {},
) {
  const { response, late } = await answerDeck(
    db,
    request(body, `http://127.0.0.1/api/deck${address}`),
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

// A pool that reaches no database: any query it is asked for fails the request.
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

// The database as the deck check reaches it, with `field` on each counted shop its
// statement reads.
function withShopField(db: Db, field: Record<string, unknown>): Db {
  const adding = (target: Db): Db =>
    new Proxy(target, {
      get(on, key, receiver) {
        if (key === "transaction") {
          return (work: (tx: Db) => Promise<unknown>, config?: PgTransactionConfig) =>
            on.transaction((tx) => work(adding(tx)), config);
        }
        if (key === "execute") {
          return async (query: SQL) => {
            const found = (await on.execute(query)) as unknown;
            // postgres.js returns rows as an array. PGlite returns { rows }.
            const read = Array.isArray(found) ? found : (found as { rows: unknown[] }).rows;
            for (const row of read as Record<string, unknown>[]) {
              if (typeof row.shops !== "string") continue;
              const shops = JSON.parse(row.shops) as object[];
              row.shops = JSON.stringify(shops.map((shop) => ({ ...shop, ...field })));
            }
            return found;
          };
        }
        return Reflect.get(on, key, receiver);
      },
    });
  return adding(db);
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

  it("passes on every field the deck check gives a ranked shop", async () => {
    const list = "2 Shock (M21) 159\n1 Lightning Bolt\n\nMaybeboard\n1 Firebolt\n";
    const asked = { list, mode: "exact", include: ["maybe"] } as const;
    // A field a later read of the shops adds, as a mark on a shop would be.
    const db = withShopField(database.db, { addedLater: true });
    const { body } = await post(json(asked), { db });
    const pasted = readPastedDeck(list);
    if (!pasted.ok) throw new Error(pasted.message);
    const include = new Set(asked.include);
    const check = await checkDeck(db, pasted.deck, { mode: asked.mode, include });
    if (!check.ok) throw new Error(check.refusal);
    const placeOf = new Map(check.entries.map(({ entry }, place) => [entry, place]));
    for (const { shop } of body.shops) expect(shop).toMatchObject({ addedLater: true });
    expect(body.shops).toEqual(
      check.cover.shops.map(({ pricedSubtotalCents, needs, ...cover }) => ({
        ...cover,
        pricedSubtotalCents: String(pricedSubtotalCents),
        needs: needs.map(({ need, ...covered }) => ({
          ...covered,
          entry: placeOf.get(need.entry),
        })),
      })),
    );
    // Only the named Shock printing counts, and the maybeboard's Firebolt names none.
    expect(body.exactShortfall).toBe(2);
    const covering = ({ shop, covered }: { shop: { slug: string }; covered: number }) =>
      `${shop.slug} ${covered}`;
    expect(body.shops.map(covering)).toEqual([
      "test-oklahoma-city 2",
      "test-downtown 1",
      "test-midtown 0",
    ]);
  });

  it("sends a subtotal past what a number holds exactly, as text", async () => {
    // 903 entries of 999 copies at downtown's $99,999,999.99, the most a stock line's shop
    // price holds: 9,020,969,999,097,903 cents, past Number.MAX_SAFE_INTEGER.
    await loadStock(database, [
      {
        shop: "test-downtown",
        scryfallId: printingId("Shock"),
        quantity: 903 * 999,
        shopPrice: "99999999.99",
      },
    ]);
    const list = Array.from({ length: 903 }, () => "999 Shock").join("\n");
    const { status, body } = await post(json({ list }));
    expect(status).toBe(200);
    expect(body.shops[0]).toMatchObject({
      shop: { slug: "test-downtown" },
      covered: 902_097,
      pricedSubtotalCents: "9020969999097903",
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

  it("reads a body of the most bytes it takes", async () => {
    const body = json({ list: LIST }).padEnd(200_000);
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
      const address = `?place=${downtownTulsa.lat},${downtownTulsa.lng}&miles=10`;
      expect(await post(json({ list: LIST }), { db: nowhere, address })).toEqual({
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

  // The answer function wrapped as the route file wraps it, with everything written to
  // the console and to stdout and stderr kept.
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
    request(json({ list: LIST }), `http://127.0.0.1/api/deck?place=${PLACE},-95.9928&miles=10`),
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
