import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { NodeNextRequest, NodeNextResponse } from "next/dist/server/base-http/node";
import { sendResponse } from "next/dist/server/send-response";
import postgres from "postgres";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { loadShops } from "@/db/shops";
import type { Db } from "@/db/query";
import { checkDeck } from "@/lib/deck/check";
import { answerDeck, deckAnswer } from "@/lib/deck/deck-endpoint";
import {
  answerOnce,
  jsonReply,
  keptDeckSubmissions,
  resetDeckSubmissions,
  type RepeatLimits,
} from "@/lib/deck/same-submission";
import { readPastedDeck } from "@/lib/deck/read-paste";
import { moxfieldSaves, resetMoxfieldGate } from "@/lib/moxfield/gate";
import * as pace from "@/lib/moxfield/pace";
import { logged, type Answer } from "@/lib/request-log";
import { inContract } from "./contract-check";
import {
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
  watchDatabaseWrites,
  type WatchedDatabase,
} from "./db";
import {
  DECK_ID,
  DECK_LINK,
  moxfieldDeck,
  startMoxfieldStandIn,
  type MoxfieldStandIn,
} from "./moxfield-stand-in";
import {
  testPoint,
  editedLine,
  loadPrintings,
  loadStock,
  pictureLines,
  printingId,
  searchLine,
  searchLines,
  testShops,
  testArea,
} from "./search-fixtures";

let database: TestDatabase;
let writes: WatchedDatabase;
let stockArrived: Date;
let standIn: MoxfieldStandIn;

// Reads stay 1.1 s apart, which proofs/deck-moxfield.test.ts checks. Here the next may go at once.
const skipMoxfieldGap = async () => {
  await moxfieldSaves();
  resetMoxfieldGate();
  await database.rows(sql`TRUNCATE moxfield_pace`);
};

const load = async () => {
  await database.rows(sql`TRUNCATE moxfield_pace`);
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, searchLines);
  stockArrived = await loadStock(database, [
    { shop: "test-downtown", scryfallId: printingId("Shock"), quantity: 1 },
    { shop: "test-downtown", scryfallId: printingId("Lightning Bolt", "m11") },
    { shop: "test-oklahoma-city", scryfallId: printingId("Shock"), quantity: 4 },
    { shop: "test-oklahoma-city", scryfallId: printingId("Firebolt") },
  ]);
};

beforeAll(async () => {
  database = await openTestDatabase();
  writes = await watchDatabaseWrites(database, { leftEmpty: ["moxfield_pace"] });
  standIn = await startMoxfieldStandIn();
});

beforeEach(async () => {
  resetDeckSubmissions();
  resetMoxfieldGate();
  vi.stubEnv("MOXFIELD_USER_AGENT", "LocalCardboardTest/1.0");
  standIn.asked.length = 0;
  await writes.loadUnlessHeld(load);
});

afterEach(() => {
  resetDeckSubmissions();
  resetMoxfieldGate();
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await standIn.close();
  await database.rows(sql`TRUNCATE moxfield_pace`);
  await database.close();
});

const LIST = "2 Shock\n1 Lightning Bolt\n\nSideboard\n3 Not A Card\n\nMaybeboard\n1 Firebolt\n";

const LINKED_LIST = "2 Shock\n1 Lightning Bolt\n";
const linkedDeck = moxfieldDeck([
  { quantity: 2, name: "Shock", scryfallId: printingId("Shock") },
  { quantity: 1, name: "Lightning Bolt", scryfallId: printingId("Lightning Bolt", "m11") },
]);
const ASKED_DECK = `/v3/decks/all/${DECK_ID}`;

const ADDRESS = "http://127.0.0.1/api/deck";

function request(body: BodyInit, address = ADDRESS, headers?: Headers, signal?: AbortSignal) {
  return new Request(address, {
    method: "POST",
    headers,
    body,
    signal,
    duplex: "half",
  } as RequestInit);
}

const clientHeaders = (ip: string) => new Headers({ "CF-Connecting-IP": ip });

async function post(
  body: BodyInit,
  {
    db = database.db as Db,
    search = "",
    timeLimitMs = 5_000,
    headers = new Headers(),
    signal,
  }: {
    db?: Db;
    search?: string;
    timeLimitMs?: number;
    headers?: Headers;
    signal?: AbortSignal;
  } = {},
) {
  const asked = request(body, `${ADDRESS}${search}`, headers, signal);
  const { response, late } = await answerDeck(() => db, asked, {
    timeLimitMs,
    endpoint: standIn.endpoint,
  });
  return {
    late,
    status: response.status,
    caching: response.headers.get("Cache-Control"),
    // No one receives the 499 for a player who left, so the contract leaves it out.
    body:
      response.status === 499
        ? await response.json()
        : inContract("POST /api/deck", response.status, await response.json()),
  };
}

const json = (body: unknown) => JSON.stringify(body);

const BUSY = { ok: false, refusal: "busy", message: expect.any(String), retryAfterSeconds: 1 };

// A body whose connection breaks after its first 50,000 bytes, as Next's body
// stream does when the player closes the tab mid-upload.
function cutOffBody() {
  const start = new TextEncoder().encode(`{"list":"${"a".repeat(50_000 - 9)}`);
  let pulls = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulls++ === 0) controller.enqueue(start);
      else controller.error(Object.assign(new Error("aborted"), { code: "ECONNRESET" }));
    },
  });
}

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

describe("POST /api/deck", () => {
  it("answers each entry, how its card was found, and the counted shops with the stock lines taken", async () => {
    const answer = await post(json({ list: LIST, area: testArea }));
    expect(answer).toMatchObject({ late: false, status: 200, caching: "no-store" });
    const nearMint = {
      finish: "nonfoil",
      condition: "near_mint",
      language: "en",
      shopPrice: "1.00",
      lastUpdated: stockArrived.toISOString(),
    };
    const downtownLine = (scryfallId: string) => ({
      scryfallId,
      ...nearMint,
      copies: 1,
      goPath: `/api/go?shop=test-downtown&from=deck&printing=${scryfallId}`,
    });
    const shock = { found: "card", by: "name", cardKey: expect.any(String), name: "Shock" };
    const bolt = { ...shock, name: "Lightning Bolt" };
    expect(answer.body).toEqual({
      ok: true,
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
      basicLandsLeftOut: [],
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
          pricedSubtotal: "2.00",
          unpricedCopies: 0,
          goPath: "/api/go?shop=test-downtown&from=deck",
          needs: [
            {
              entry: 0,
              covered: 1,
              mayHaveMore: false,
              hasExactPrinting: false,
              lines: [
                { ...downtownLine(printingId("Shock")), setCode: "m21", collectorNumber: "159" },
              ],
            },
            {
              entry: 1,
              covered: 1,
              mayHaveMore: false,
              hasExactPrinting: false,
              lines: [
                {
                  ...downtownLine(printingId("Lightning Bolt", "m11")),
                  setCode: "m11",
                  collectorNumber: "149",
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
          pricedSubtotal: "0.00",
          unpricedCopies: 0,
          goPath: "/api/go?shop=test-midtown&from=deck",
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

  it("keeps an unchecked shop out of the reply's zero-copy results", async () => {
    await loadStock(database, [{ shop: "test-midtown", scryfallId: printingId("Firebolt") }]);
    const pasted = readPastedDeck(LINKED_LIST);
    if (!pasted.ok) throw new Error(pasted.message);
    const check = await checkDeck(database.db, pasted.deck, { mostStockLines: 2 });
    if (!check.ok) throw new Error(check.refusal);
    const body = inContract("POST /api/deck", 200, deckAnswer(pasted.deck, check));
    expect(body.shopsLeftOut).toBe(1);
    expect(body.shops).toMatchObject([
      { shop: { slug: "test-downtown" }, covered: 2 },
      { shop: { slug: "test-midtown", noStockYet: false }, covered: 0 },
    ]);
  });

  it("lists basic lands apart, and points each need at its own entry past them", async () => {
    const land = pictureLines.find((line) => JSON.parse(line).name === "Forest")!;
    const forest = JSON.parse(land) as { id: string; oracle_id: string };
    await loadPrintings(database, [land]);
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: printingId("Shock"), quantity: 2 },
      { shop: "test-downtown", scryfallId: forest.id, quantity: 30 },
    ]);
    const list =
      "12 Forest\n1 Lightning Bolt\n1 Forest (ZEN) 246\n2 Shock\n\nMaybeboard\n4 Forest\n";
    const { body } = await post(json({ list, area: { ...testArea, miles: 2 } }));
    const found = { found: "card", cardKey: forest.oracle_id, name: "Forest" };
    const printing = { scryfallId: forest.id, setCode: "zen", collectorNumber: "246" };
    expect(body.basicLandsLeftOut).toEqual([
      {
        entry: { section: "main", quantity: 12, name: "Forest" },
        card: { ...found, by: "name", printing: null },
      },
      {
        entry: {
          section: "main",
          quantity: 1,
          name: "Forest",
          setCode: "ZEN",
          collectorNumber: "246",
        },
        card: { ...found, by: "set-and-number", printing },
      },
    ]);
    expect(body.notCounted).toEqual([{ section: "maybe", quantity: 4, name: "Forest" }]);
    const names = body.entries.map(({ entry }: { entry: { name: string } }) => entry.name);
    expect(names).toEqual(["Lightning Bolt", "Shock"]);
    expect(body.shops).toMatchObject([
      {
        covered: 2,
        pricedSubtotal: "2.00",
        needs: [
          { entry: 0, covered: 0 },
          { entry: 1, covered: 2 },
        ],
      },
    ]);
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

  it("resolves a short non-Latin flavour name, keeps unresolved ones visible, and matches each entry alone", async () => {
    const japaneseShock = editedLine(searchLine("Shock"), 355, {
      flavor_name: "国士無双",
      set: "rfin",
      collector_number: "J1",
    });
    const japaneseShockId = (JSON.parse(japaneseShock) as { id: string }).id;
    await loadPrintings(database, [japaneseShock]);

    const hitByFlavor = await post(json({ list: "1 国士無双", area: testArea }));
    expect(hitByFlavor).toMatchObject({ status: 200, caching: "no-store" });
    expect(hitByFlavor.body.entries).toEqual([
      {
        entry: { section: "main", quantity: 1, name: "国士無双" },
        card: {
          found: "card",
          by: "flavor-name",
          cardKey: expect.any(String),
          name: "Shock",
          printing: null,
        },
      },
    ]);

    const hitByPrinting = await post(json({ list: "1 国士無双 (RFIN) J1", area: testArea }));
    expect(hitByPrinting.body.entries[0].card).toEqual({
      found: "card",
      by: "set-and-number",
      cardKey: hitByFlavor.body.entries[0].card.cardKey,
      name: "Shock",
      printing: { scryfallId: japaneseShockId, setCode: "rfin", collectorNumber: "J1" },
    });

    const miss = await post(json({ list: "1 ぶどう弾", area: testArea }));
    expect(miss).toMatchObject({ status: 200, caching: "no-store" });
    expect(miss.body.entries).toEqual([
      {
        entry: { section: "main", quantity: 1, name: "ぶどう弾" },
        card: { found: "none" },
      },
    ]);

    const ordinary = await post(json({ list: "1 Lightning Bolt", area: testArea }));
    const mixed = await post(
      json({ list: "1 Lightning Bolt\n1 国士無双\n1 ぶどう弾\n", area: testArea }),
    );
    expect(mixed).toMatchObject({ status: 200, caching: "no-store" });
    expect(mixed.body.entries).toEqual([
      ...ordinary.body.entries,
      ...hitByFlavor.body.entries,
      ...miss.body.entries,
    ]);
    expect(
      mixed.body.shops.map(({ shop, covered }: { shop: { slug: string }; covered: number }) => [
        shop.slug,
        covered,
      ]),
    ).toEqual([
      ["test-downtown", 2],
      ["test-midtown", 0],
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
    const [shop] = body.shops;
    expect(shop).toMatchObject({
      shop: { slug: "test-downtown" },
      covered: entries * copies,
      pricedSubtotal: `${subtotal / 100n}.${String(subtotal % 100n).padStart(2, "0")}`,
    });
    expect(shop.needs[0].lines[0].shopPrice).toBe(topShopPrice);
    // A number loses the last cent of this subtotal. The text keeps it.
    const cents = BigInt(shop.pricedSubtotal.replace(".", ""));
    expect(cents).toBe(subtotal);
    expect(BigInt(Number(cents))).not.toBe(subtotal);
  });

  it("with a time limit of 0, answers the timed-out refusal, late and not kept", async () => {
    expect(await post(json({ list: LIST }), { timeLimitMs: 0 })).toEqual({
      late: true,
      status: 503,
      caching: "no-store",
      body: {
        ok: false,
        refusal: "timed-out",
        message: "The deck check took longer than its time limit",
      },
    });
    expect((await post(json({ list: LIST }))).body.ok).toBe(true);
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
        body: {
          ok: false,
          refusal: "too-large",
          message: "The deck check's body holds at most 200000 bytes",
        },
      };
      expect(await post(json({ list: LIST }).padEnd(200_001), { db: nowhere })).toEqual(refused);
      expect(await post("not JSON".repeat(25_001), { db: nowhere })).toEqual(refused);
    });
  });

  it("stops reading a body 8 MiB past the cap, however long it runs", async () => {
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
    expect(sent).toBeGreaterThan(200_000 + 8 * 1024 * 1024);
    expect(sent).toBeLessThanOrEqual(200_000 + 8 * 1024 * 1024 + 2 * chunk.byteLength);
  });

  it("answers 499 no-store, asking the database nothing, when the body stops before its end", async () => {
    await withNoDatabase(async (nowhere) => {
      expect(await post(cutOffBody(), { db: nowhere })).toEqual({
        late: false,
        status: 499,
        caching: "no-store",
        body: { ok: false, refusal: "left", message: "The body stopped before its end" },
      });
    });
  });

  it("closes the connection after an oversized body only when it stopped reading", async () => {
    await withNoDatabase(async (nowhere) => {
      const closes = async (body: BodyInit) => {
        const { response } = await answerDeck(() => nowhere, request(body), {
          timeLimitMs: 5_000,
          endpoint: standIn.endpoint,
        });
        expect(response.status).toBe(413);
        return response.headers.get("Connection");
      };
      expect(await closes("x".repeat(200_001))).toBeNull();
      const endless = new ReadableStream<Uint8Array>({
        pull: (controller) => controller.enqueue(new Uint8Array(65_536)),
      });
      expect(await closes(endless)).toBe("close");
    });
  });

  it("answers 413 when the body stops just after it passes the cap", async () => {
    const pastTheCap = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(200_001).fill(0x61));
        controller.error(Object.assign(new Error("aborted"), { code: "ECONNRESET" }));
      },
    });
    expect(await post(pastTheCap)).toEqual({
      late: false,
      status: 413,
      caching: "no-store",
      body: {
        ok: false,
        refusal: "too-large",
        message: "The deck check's body holds at most 200000 bytes",
      },
    });
  });

  it.each([
    ["not JSON", "4 Lightning Bolt"],
    ["Latin-1 text, not UTF-8", Buffer.from(json({ list: "1 Café" }), "latin1")],
    ["a JSON array", json([LIST])],
    ["a JSON text", json(LIST)],
    ["null", "null"],
    ["a list that isn't text", json({ list: ["4 Lightning Bolt"] })],
    ["a field it doesn't take", json({ list: LIST, name: "Burn" })],
    ["a wrong mode", json({ list: LIST, mode: "close" })],
    ["a board include can't add", json({ list: LIST, include: ["sideboard"] })],
    ["include as text", json({ list: LIST, include: "maybe" })],
    [
      "a place off the earth",
      json({ list: LIST, area: { ...testArea, place: { lat: 91, lng: 0 } } }),
    ],
    ["a place with no longitude", json({ list: LIST, area: { ...testArea, place: { lat: 36 } } })],
    ["a place as text", json({ list: LIST, area: { ...testArea, place: "36.154,-95.9928" } })],
    ["0 miles", json({ list: LIST, area: { ...testArea, miles: 0 } })],
    ["miles as text", json({ list: LIST, area: { ...testArea, miles: "10" } })],
    ["miles past what metres hold", json({ list: LIST, area: { ...testArea, miles: 1e308 } })],
    ["no miles", json({ list: LIST, area: { place: testPoint } })],
  ])("refuses a body with %s with 400, asking the database nothing", async (_, body) => {
    await withNoDatabase(async (nowhere) => {
      expect(await post(body, { db: nowhere })).toEqual({
        late: false,
        status: 400,
        caching: "no-store",
        body: { ok: false, refusal: "bad-request", message: expect.any(String) },
      });
    });
  });

  it("names only the first wrong section of an include that fills the body", async () => {
    const include = ["maybe", ...Array.from({ length: 99_000 }, () => 1)];
    const { response } = await answerDeck(
      () => expect.unreachable("a refused body asks no database"),
      request(json({ list: LIST, include })),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      ok: false,
      refusal: "bad-request",
      message:
        'The deck check\'s body can\'t be read: include.1: Invalid option: expected one of "maybe"|"tokens"|"planes"|"schemes"',
    });
  });

  it.each([
    ["holding NUL", "1 Shock\0", "it holds a NUL character"],
    [
      "of 1,001 entries",
      Array.from({ length: 1_001 }, () => "1 Shock").join("\n"),
      "it holds more than 1000 entries",
    ],
  ])(
    "answers a list %s 200 with a refusal the player can read, asking the database nothing",
    async (_, list, problem) => {
      await withNoDatabase(async (nowhere) => {
        expect(await post(json({ list }), { db: nowhere })).toEqual({
          late: false,
          status: 200,
          caching: "no-store",
          body: {
            ok: false,
            refusal: "unreadable-list",
            message: `The pasted deck list can't be read: ${problem}`,
          },
        });
      });
    },
  );

  it("refuses an address with a query string with 400, so no place travels in it", async () => {
    await withNoDatabase(async (nowhere) => {
      const search = `?place=${testPoint.lat},${testPoint.lng}&miles=10`;
      expect(await post(json({ list: LIST }), { db: nowhere, search })).toEqual({
        late: false,
        status: 400,
        caching: "no-store",
        body: { ok: false, refusal: "bad-request", message: expect.any(String) },
      });
    });
  });
});

describe("repeated deck submissions", () => {
  const paste = json({ list: LIST });
  const link = json({ link: DECK_LINK });
  let checks: number;

  beforeEach(() => {
    checks = 0;
    standIn.answer(200, linkedDeck);
  });

  async function send(
    body: string,
    options: RepeatLimits & { timeLimitMs?: number } = {},
    signal?: AbortSignal,
  ) {
    const asked = new Request(ADDRESS, { method: "POST", body, signal });
    const { response } = await answerDeck(
      (pool) => {
        if (pool === "deck") checks++;
        return database.db;
      },
      asked,
      { endpoint: standIn.endpoint, ...options },
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    return { status: response.status, body: await response.json() };
  }

  it.each([["link", link, 1]] as const)(
    "checks overlapping and spaced copies of a %s once",
    async (_, body, reads) => {
      const replies = await Promise.all([send(body), send(body), send(body)]);
      await delay(150);
      replies.push(await send(body));
      expect(replies[0]).toMatchObject({ status: 200, body: { ok: true } });
      for (const copy of replies.slice(1)) expect(copy).toEqual(replies[0]);
      expect(standIn.asked).toHaveLength(reads);
      expect(checks).toBe(1);
    },
  );

  it("reads and checks a link again after the window", async () => {
    const options = { repeatWindowMs: 50 };
    expect((await send(link, options)).body.entries).toHaveLength(2);
    standIn.answer(
      200,
      moxfieldDeck([{ quantity: 1, name: "Shock", scryfallId: printingId("Shock") }]),
    );
    await delay(80);
    expect(keptDeckSubmissions()).toEqual({ answers: 0, bytes: 0 });
    await skipMoxfieldGap();
    expect((await send(link, options)).body.entries).toHaveLength(1);
    expect(standIn.asked).toHaveLength(2);
    expect(checks).toBe(2);
  });

  it("leaves no timer holding a submission beyond the repeat window", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const bytes = new TextEncoder().encode("1 Shock");
      const work = async () => ({ response: Response.json({ ok: true }), late: false });
      await answerOnce(bytes, new AbortController().signal, work, {});
      await vi.advanceTimersByTimeAsync(2_000);
      expect(keptDeckSubmissions()).toEqual({ answers: 0, bytes: 0 });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("serves jsonReply with exact Response.json parity on initial and repeat submissions", async () => {
    const payload = { ok: true, card: "Lim-Dûl's Vault", entries: [1, 2, 3] };
    const headers = { "Cache-Control": "no-store" };
    const expected = Response.json(payload, { headers });
    const expectedBytes = Buffer.from(await expected.arrayBuffer());
    const key = new TextEncoder().encode("json-reply-parity");
    let runs = 0;
    const work = async () => {
      runs++;
      return jsonReply(payload, { headers });
    };
    const first = await answerOnce(key, new AbortController().signal, work, {});
    const repeat = await answerOnce(key, new AbortController().signal, work, {});
    expect(runs).toBe(1);
    expect(first.repeat).toBeUndefined();
    expect(repeat.repeat).toBe(true);
    for (const reply of [first, repeat]) {
      expect(reply.response.status).toBe(expected.status);
      expect(Object.fromEntries(reply.response.headers)).toEqual(
        Object.fromEntries(expected.headers),
      );
      expect(Buffer.from(await reply.response.arrayBuffer()).equals(expectedBytes)).toBe(true);
    }
    expect(keptDeckSubmissions()).toEqual({ answers: 1, bytes: expectedBytes.byteLength });
  });

  it("starts the work again for a copy that joined just as the last copy left", async () => {
    const bytes = new TextEncoder().encode("the same body");
    let runs = 0;
    const work = (signal: AbortSignal) => {
      const run = ++runs;
      return new Promise<Answer | { aborted: true }>((resolve) => {
        if (run > 1) return resolve({ response: Response.json({ ok: true }), late: false });
        signal.addEventListener("abort", () => setTimeout(() => resolve({ aborted: true }), 10));
      });
    };
    const leaving = new AbortController();
    const left = answerOnce(bytes, leaving.signal, work, {});
    await delay(0);
    leaving.abort();
    const stayed = await answerOnce(bytes, new AbortController().signal, work, {});
    expect(stayed.response.status).toBe(200);
    expect((await left).response.status).toBe(502);
    expect(runs).toBe(2);
  });

  it("starts no work for a copy that left before it arrived, so later copies get their own answer", async () => {
    const gone = new AbortController();
    gone.abort();
    const replies = await Promise.all([
      send(link, {}, gone.signal),
      send(link),
      send(link, {}, gone.signal),
      send(link),
    ]);
    // The third copy joins live work. Nobody reads its reply.
    expect(replies.map(({ status }) => status)).toEqual([502, 200, 200, 200]);
    expect(standIn.asked).toEqual([ASKED_DECK]);
    expect(checks).toBe(1);
  });

  it("checks a list again after the window", async () => {
    const options = { repeatWindowMs: 50 };
    const first = await send(paste, options);
    expect(await send(paste, options)).toEqual(first);
    expect(checks).toBe(1);
    expect(keptDeckSubmissions()).toEqual({
      answers: 1,
      bytes: Buffer.byteLength(json(first.body)),
    });
    await delay(80);
    expect(keptDeckSubmissions()).toEqual({ answers: 0, bytes: 0 });
    expect(await send(paste, options)).toEqual(first);
    expect(checks).toBe(2);
  });

  it("keeps no timed-out answer, so the next identical post checks again", async () => {
    const late = await send(paste, { timeLimitMs: 0 });
    expect(late).toMatchObject({ status: 503, body: { refusal: "timed-out" } });
    expect(await send(paste)).toMatchObject({ status: 200, body: { ok: true } });
    expect(checks).toBe(2);
  });

  it.each([
    ["list", paste, 0],
    ["link", link, 1],
  ] as const)(
    "shares a %s reply across clients only until two seconds after completion",
    async (_, body, reads) => {
      vi.stubEnv("LCB_DECK_CLIENT_SOURCE", "cloudflare-tunnel");
      const submit = (ip: string) =>
        answerDeck(
          (pool) => {
            if (pool === "deck") checks++;
            return database.db;
          },
          request(body, ADDRESS, clientHeaders(ip)),
          { endpoint: standIn.endpoint },
        );
      const clock = vi.spyOn(performance, "now").mockReturnValue(0);
      try {
        const first = await submit("192.0.2.1");
        expect(first.response.status).toBe(200);
        clock.mockReturnValue(1_999);
        const second = await submit("192.0.2.2");
        expect(second.repeat).toBe(true);
        expect(await second.response.json()).toEqual(await first.response.json());
        expect(standIn.asked).toHaveLength(reads);
        expect(checks).toBe(1);

        await skipMoxfieldGap();
        clock.mockReturnValue(2_000);
        const fresh = await submit("192.0.2.2");
        expect(fresh.response.status).toBe(200);
        expect(fresh.repeat).toBeUndefined();
        expect(standIn.asked).toHaveLength(2 * reads);
        expect(checks).toBe(2);
      } finally {
        clock.mockRestore();
      }
    },
  );

  it("shares only the in-flight read when two submissions check the same link in different areas", async () => {
    const [all, nearby] = await Promise.all([
      send(link),
      send(json({ link: DECK_LINK, area: testArea })),
    ]);
    expect(all.body.shops).toHaveLength(3);
    expect(nearby.body.shops).toHaveLength(2);
    expect(standIn.asked).toEqual([ASKED_DECK]);
    expect(checks).toBe(2);

    await skipMoxfieldGap();
    await send(link + " ");
    expect(standIn.asked).toEqual([ASKED_DECK, ASKED_DECK]);
    expect(checks).toBe(3);
  });

  it("checks each change of area, mode, include or one space", async () => {
    const first = await send(paste);
    expect(first.body.shops).toHaveLength(3);
    expect((await send(json({ list: LIST, area: testArea }))).body.shops).toHaveLength(2);
    expect((await send(json({ list: LIST, mode: "exact" }))).body.exactShortfall).toBeGreaterThan(
      0,
    );
    expect((await send(json({ list: LIST, include: ["maybe"] }))).body.notCounted).toEqual([]);
    expect(await send(paste + " ")).toEqual(first);
    expect(checks).toBe(5);
  });

  it("finishes a shared link when the first connection resets", async () => {
    const leaving = new AbortController();
    const held = standIn.hold();
    const first = send(link, {}, leaving.signal);
    await held.reached;
    const second = send(link);
    await delay(0);
    leaving.abort();
    held.release();
    const [, stayed] = await Promise.all([first, second]);
    expect(stayed).toMatchObject({ status: 200, body: { ok: true } });
    expect(standIn.asked).toHaveLength(1);
    expect(checks).toBe(1);
  });

  it("keeps a link's work going while one of three copies is still connected", async () => {
    // A read of another deck makes the gate hold the next one back, unsent, for its gap.
    const otherDeck = "testDeck00000000000002";
    await send(json({ link: `https://moxfield.com/decks/${otherDeck}` }));
    const leaving = [new AbortController(), new AbortController()];
    const left = leaving.map(({ signal }) => send(link, {}, signal));
    const stayed = send(link);
    for (const copy of leaving) {
      await delay(20);
      copy.abort();
    }
    expect(await stayed).toMatchObject({ status: 200, body: { ok: true } });
    await Promise.all(left);
    expect(standIn.asked).toEqual([`/v3/decks/all/${otherDeck}`, ASKED_DECK]);
    expect(checks).toBe(1);
  });

  it("gives a connected copy a fresh attempt after the only copy left", async () => {
    const leaving = new AbortController();
    leaving.abort();
    const [left, stayed] = await Promise.all([send(link, {}, leaving.signal), send(link)]);
    expect(left.body.refusal).toBe("aborted");
    expect(stayed).toMatchObject({ status: 200, body: { ok: true } });
    expect(standIn.asked).toHaveLength(1);
    expect(checks).toBe(1);
  });

  it("drops an unsent read when everyone leaves and accepts the next post", async () => {
    const leaving = new AbortController();
    const asked = new Request(ADDRESS, { method: "POST", body: link, signal: leaving.signal });
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const first = answerDeck(
      () => {
        started();
        return database.db;
      },
      asked,
      { endpoint: standIn.endpoint },
    );
    await waiting;
    leaving.abort();
    const { response } = await first;
    expect((await response.json()).refusal).toBe("aborted");
    expect(standIn.asked).toHaveLength(0);
    expect((await send(link)).body.ok).toBe(true);
    expect(standIn.asked).toHaveLength(1);
  });

  it("passes a failed check to both copies and lets the next one try", async () => {
    const failing = () => {
      checks++;
      throw new Error("down");
    };
    const tryOnce = () => answerDeck(failing, request(paste));
    const replies = await Promise.allSettled([tryOnce(), tryOnce()]);
    for (const reply of replies)
      expect(reply).toMatchObject({ status: "rejected", reason: new Error("down") });
    expect(checks).toBe(1);
    expect((await send(paste)).body.ok).toBe(true);
    expect(checks).toBe(2);
  });

  it("tries a paused link again once the pause clears", async () => {
    standIn.answer(429, {});
    const [first, second] = await Promise.all([send(link), send(link)]);
    expect(first.body.refusal).toBe("paused");
    expect(second).toEqual(first);
    resetMoxfieldGate();
    await database.rows(sql`TRUNCATE moxfield_pace`);
    standIn.answer(200, linkedDeck);
    expect((await send(link)).body.ok).toBe(true);
    expect(standIn.asked).toHaveLength(2);
  });

  it("evicts the oldest answer when a 65th arrives", async () => {
    const held = standIn.hold();
    const reading = send(link);
    await held.reached;
    try {
      await send(paste);
      await send(paste + " ");
      for (let n = 0; n < 63; n++) await send("{}".padEnd(n + 2));
      await send(paste + " ");
      expect(checks).toBe(2);
      await send(paste);
      expect(checks).toBe(3);
      const joined = send(link);
      held.release();
      expect(await joined).toEqual(await reading);
    } finally {
      held.release();
      await reading;
    }
    expect(checks).toBe(4);
    expect(standIn.asked).toHaveLength(1);
  });

  it("evicts by total reply bytes and skips an oversized answer", async () => {
    const first = await send(paste);
    const maxReplyBytes = Buffer.byteLength(json(first.body));
    const next = paste + " ";
    await send(next, { maxReplyBytes });
    await send(next, { maxReplyBytes });
    expect(checks).toBe(2);
    await send(paste, { maxReplyBytes });
    expect(checks).toBe(3);
    for (let n = 0; n < 2; n++) await send(next, { maxReplyBytes: maxReplyBytes - 1 });
    expect(checks).toBe(5);
  });

  // Next.js drops a route's Content-Encoding header and compresses the reply itself, so a body
  // the endpoint had already compressed reached every browser compressed twice.
  it("sends a large reply that clients can read through Next.js, first and repeated", async () => {
    const compress = createRequire(import.meta.url)("next/dist/compiled/compression")();
    const body = json({ list: Array.from({ length: 80 }, () => "1 Shock").join("\n") });
    const server = createServer((req, res) => {
      compress(req, res, () => {});
      const request = new Request(ADDRESS, {
        method: "POST",
        headers: { "Accept-Encoding": req.headers["accept-encoding"] ?? "" },
        body,
      });
      void answerDeck(
        (pool) => {
          if (pool === "deck") checks++;
          return database.db;
        },
        request,
        { endpoint: standIn.endpoint },
      ).then(({ response }) =>
        sendResponse(new NodeNextRequest(req), new NodeNextResponse(res), response),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void server.close());
    const { port } = server.address() as AddressInfo;

    const replies = [];
    for (const encoding of ["gzip", "gzip", "identity"]) {
      const reply = await fetch(`http://127.0.0.1:${port}/`, {
        headers: { "Accept-Encoding": encoding },
      });
      expect(reply.headers.get("Content-Encoding")).toBe(encoding === "gzip" ? "gzip" : null);
      replies.push(await reply.json());
    }
    expect(replies[0].entries).toHaveLength(80);
    expect(replies[1]).toEqual(replies[0]);
    expect(replies[2]).toEqual(replies[0]);
    expect(checks).toBe(1);
  });
});

describe("POST /api/deck with a Moxfield link", () => {
  const coverOf = ({ body }: Awaited<ReturnType<typeof post>>) =>
    body.shops.map(
      ({ shop, covered, pricedSubtotal, unpricedCopies }: Record<string, unknown>) => ({
        shop: (shop as { slug: string }).slug,
        covered,
        pricedSubtotal,
        unpricedCopies,
      }),
    );

  it("waits for a dead caller's reservation to expire before reading the link", async () => {
    standIn.answer(200, linkedDeck);
    // The caller died without finishing its slot. Only Postgres remembers it.
    const claimed = pace.claimMoxfieldSlot(database.db, performance.now() + 1_000);
    expect(await claimed).toMatchObject({ ok: true });
    resetMoxfieldGate();

    const claims = vi.spyOn(pace, "claimMoxfieldSlot");
    const reply = post(json({ link: DECK_LINK }));
    try {
      // Wait for the gate to poll again, then expire the reservation on the database clock.
      await vi.waitFor(() =>
        expect(claims.mock.calls.length > 1 || standIn.asked.length > 0).toBe(true),
      );
      expect(standIn.asked).toEqual([]);
    } finally {
      claims.mockRestore();
      await database.rows(sql`UPDATE moxfield_pace SET in_flight_until = clock_timestamp()`);
      await reply;
    }
    expect(await reply).toMatchObject({ status: 200, body: { ok: true } });
    expect(standIn.asked).toEqual([ASKED_DECK]);
  });

  it("answers a link with the shops and totals of that deck's list, asking Moxfield once", async () => {
    standIn.answer(200, linkedDeck);
    const linked = await post(json({ link: DECK_LINK, area: testArea }));
    expect(linked).toMatchObject({ late: false, status: 200, caching: "no-store" });
    expect(standIn.asked).toEqual([ASKED_DECK]);
    const listed = await post(json({ list: LINKED_LIST, area: testArea }));
    expect(coverOf(linked)).toEqual(coverOf(listed));
    expect(coverOf(linked)[0]).toEqual({
      shop: "test-downtown",
      covered: 2,
      pricedSubtotal: "2.00",
      unpricedCopies: 0,
    });
  });

  const oneDeck = "The deck check's body holds either a list or a link";
  it.each([
    ["a list and a link", { list: LINKED_LIST, link: DECK_LINK }, oneDeck],
    ["neither a list nor a link", { area: testArea }, oneDeck],
  ])(
    "refuses a body with %s with 400, asking Moxfield and the database nothing",
    async (_, body, message) => {
      standIn.answer(200, linkedDeck);
      await withNoDatabase(async (nowhere) => {
        expect(await post(json(body), { db: nowhere })).toEqual({
          late: false,
          status: 400,
          caching: "no-store",
          body: { ok: false, refusal: "bad-request", message },
        });
      });
      expect(standIn.asked).toEqual([]);
    },
  );

  it("answers a link that is not a Moxfield deck's 200 with a refusal the player can read", async () => {
    standIn.answer(200, linkedDeck);
    await withNoDatabase(async (nowhere) => {
      const link = `https://example.com/decks/${DECK_ID}`;
      expect(await post(json({ link }), { db: nowhere })).toEqual({
        late: false,
        status: 200,
        caching: "no-store",
        body: {
          ok: false,
          refusal: "unreadable-link",
          message: "That is not a Moxfield deck's address, such as moxfield.com/decks/…",
        },
      });
    });
    expect(standIn.asked).toEqual([]);
  });

  it.each([
    {
      moxfield: "has no such deck",
      answers: 404,
      sent: { status: 404, title: "Not Found" },
      status: 404,
      refusal: "not-found-or-private",
      message:
        "Moxfield has no public or unlisted deck at that address. If the deck is private, paste its deck list instead",
    },
    {
      moxfield: "sends a private deck",
      answers: 200,
      sent: { ...linkedDeck, visibility: "private" },
      status: 404,
      refusal: "private",
      message: "The deck is private: paste its deck list instead",
    },
    {
      moxfield: "sends another deck",
      answers: 200,
      sent: { ...linkedDeck, publicId: "otherDeck0000000000001" },
      status: 502,
      refusal: "mismatch",
      message: "Moxfield sent another deck than the one asked for",
    },
    {
      moxfield: "answers 500",
      answers: 500,
      sent: {},
      status: 502,
      refusal: "trouble",
      message:
        "Moxfield didn't answer properly (HTTP 500): try again in a minute, or paste the deck list",
    },
  ])(
    "when Moxfield $moxfield, answers $status with its reason",
    async ({ answers, sent, status, refusal, message }) => {
      standIn.answer(answers, sent);
      expect(await post(json({ link: DECK_LINK }))).toEqual({
        late: false,
        status,
        caching: "no-store",
        body: { ok: false, refusal, message },
      });
      expect(standIn.asked).toEqual([ASKED_DECK]);
    },
  );

  it("sends Moxfield nothing for a link whose request was aborted", async () => {
    standIn.answer(200, linkedDeck);
    const leaving = new AbortController();
    leaving.abort();
    const aborted = new Request(ADDRESS, {
      method: "POST",
      body: json({ link: DECK_LINK }),
      signal: leaving.signal,
    });
    const { response } = await answerDeck(() => database.db, aborted, {
      endpoint: standIn.endpoint,
    });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      ok: false,
      refusal: "aborted",
      message: "The check was stopped",
    });
    expect(standIn.asked).toEqual([]);
  });

  it("with MOXFIELD_USER_AGENT unset, answers 503 and sends Moxfield nothing", async () => {
    vi.stubEnv("MOXFIELD_USER_AGENT", undefined);
    standIn.answer(200, linkedDeck);
    expect(await post(json({ link: DECK_LINK }))).toEqual({
      late: false,
      status: 503,
      caching: "no-store",
      body: {
        ok: false,
        refusal: "unconfigured",
        message: "MOXFIELD_USER_AGENT is not set, so nothing was sent to Moxfield",
      },
    });
    expect(standIn.asked).toEqual([]);
  });

  it("after Moxfield's trouble, answers a different submission 503 with Retry-After in seconds, asking Moxfield nothing", async () => {
    standIn.answer(500, {});
    const body = json({ link: DECK_LINK, area: testArea });
    const trouble = await post(body);
    expect(trouble.status).toBe(502);
    expect(await post(body)).toEqual(trouble);
    const { response } = await answerDeck(() => database.db, request(json({ link: DECK_LINK })), {
      endpoint: standIn.endpoint,
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(Number(response.headers.get("Retry-After"))).toBeOneOf([29, 30]);
    expect(await response.json()).toEqual({
      ok: false,
      refusal: "paused",
      message: "Moxfield links are paused for about a minute: paste the deck list instead",
      retryAfterSeconds: Number(response.headers.get("Retry-After")),
    });
    expect(standIn.asked).toEqual([ASKED_DECK]);
  });

  it.each([
    {
      moxfield: "429 with Retry-After: 1200",
      answers: 429,
      sent: { "Retry-After": "1200" },
      retryAfter: "1200",
    },
    {
      // Date.parse reads this as a day in the year 3600.
      moxfield: "429 with Retry-After: 3600.5",
      answers: 429,
      sent: { "Retry-After": "3600.5" },
      retryAfter: "900",
    },
    {
      moxfield: "403 with Retry-After: 60",
      answers: 403,
      sent: { "Retry-After": "60" },
      retryAfter: "900",
    },
  ])(
    "when Moxfield answers $moxfield, answers that first link 503 with Retry-After $retryAfter",
    async ({ answers, sent, retryAfter }) => {
      standIn.answer(answers, {}, sent);
      const { response } = await answerDeck(() => database.db, request(json({ link: DECK_LINK })), {
        endpoint: standIn.endpoint,
      });
      expect(response.status).toBe(503);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(response.headers.get("Retry-After")).toBe(retryAfter);
      expect(await response.json()).toEqual({
        ok: false,
        refusal: "paused",
        message: "Moxfield asked us to stop for a while: paste the deck list instead",
        retryAfterSeconds: Number(retryAfter),
      });
      expect(standIn.asked).toEqual([ASKED_DECK]);
    },
  );
});

describe("POST /api/deck through the request log", () => {
  const PLACE = String(testPoint.lat);

  async function postLogged(asked: (Request | Request[])[], db: Db = database.db) {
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
      const handle = logged("/api/deck", (each) =>
        answerDeck(() => db, each, { endpoint: standIn.endpoint }),
      );
      const replies = [];
      for (const each of asked) {
        if (Array.isArray(each))
          replies.push(...(await Promise.all(each.map((req) => handle(req)))));
        else replies.push(await handle(each));
      }
      return { statuses: replies.map(({ status }) => status), replies, written: written.join("") };
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }

  const asked = () => [
    request(json({ list: LIST, area: testArea })),
    request(json({ link: DECK_LINK, area: testArea })),
    request(json({ list: LIST, mode: "close" })),
    request(json({ list: LIST }), `${ADDRESS}?place=${PLACE},-95.9928&miles=10`),
    request(json({ list: LIST }).padEnd(200_001)),
  ];

  beforeEach(() => standIn.answer(200, linkedDeck));

  const unavailable = {
    ok: false,
    refusal: "unavailable",
    message: "Deck checks are temporarily unavailable",
  };

  it.each([
    ["an unknown", "wrong-source"],
    ["a whitespace-only", " "],
  ])("refuses %s client source without exposing its value", async (_, source) => {
    vi.stubEnv("LCB_DECK_CLIENT_SOURCE", source);
    const linked = request(json({ link: DECK_LINK }), ADDRESS, clientHeaders("192.0.2.1"));
    const { replies, written } = await postLogged([linked]);
    expect(replies[0]!.status).toBe(503);
    expect(replies[0]!.headers.get("Cache-Control")).toBe("no-store");
    expect(await replies[0]!.json()).toEqual(unavailable);
    expect(standIn.asked).toEqual([]);
    expect(written).toContain("LCB_DECK_CLIENT_SOURCE");
    expect(written).not.toContain("wrong-source");
    expect(written).not.toContain("192.0.2.1");
  });

  it("requires a single plain CF-Connecting-IP in tunnel mode and keeps values out of logs", async () => {
    vi.stubEnv("LCB_DECK_CLIENT_SOURCE", "cloudflare-tunnel");
    const values = [
      undefined,
      "",
      "private-name",
      "192.0.2.999",
      "192.0.2.01",
      "192.0.2",
      "dead",
      "192.0.2.1:80",
      "192.0.2.1, 192.0.2.2",
      "[2001:db8::1]:80",
      "fe80::1%eth0",
      "2001:db8::1/64",
    ];
    const invalid = values.map((ip) => {
      const headers = ip === undefined ? new Headers() : clientHeaders(ip);
      headers.set("X-Forwarded-For", "192.0.2.3");
      headers.set("X-Real-IP", "192.0.2.4");
      headers.set("Forwarded", "for=192.0.2.5");
      return request(json({ list: LIST }), ADDRESS, headers);
    });
    const duplicate = clientHeaders("192.0.2.1");
    duplicate.append("CF-Connecting-IP", "192.0.2.1");
    invalid.push(request(json({ list: LIST }), ADDRESS, duplicate));
    const valid = request(json({ list: LIST }), ADDRESS, clientHeaders("2001:db8::1"));
    const { replies, written } = await postLogged([valid, ...invalid]);
    expect(replies[0]!.status).toBe(200);
    for (const refused of replies.slice(1)) {
      expect(refused.status).toBe(503);
      expect(refused.headers.get("Cache-Control")).toBe("no-store");
      expect(await refused.json()).toEqual(unavailable);
    }
    expect(written).toContain("CF-Connecting-IP");
    for (const value of ["192.0.2.", "2001:db8", "fe80", "private-name"]) {
      expect(written).not.toContain(value);
    }
  });

  it("writes one line per request, holding no deck text, no link, no place and no query string", async () => {
    const { statuses, written } = await postLogged(asked());
    expect(statuses).toEqual([200, 200, 400, 400, 413]);
    expect(standIn.asked).toEqual([ASKED_DECK]);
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
    for (const part of [DECK_ID, "moxfield", "decks", "Fixture Test Deck", "link"])
      expect(written.toLowerCase()).not.toContain(part.toLowerCase());
  });

  it("marks only the repeated post and logs no submission data", async () => {
    const body = json({ link: DECK_LINK, area: testArea });
    const { written } = await postLogged([[request(body), request(body)], request(body)]);
    const line = {
      time: expect.any(String),
      route: "/api/deck",
      status: 200,
      ms: expect.any(Number),
      late: false,
    };
    expect(
      written
        .trim()
        .split("\n")
        .map((row) => JSON.parse(row)),
    ).toEqual([line, { ...line, repeat: true }, { ...line, repeat: true }]);
    expect(written).not.toMatch(/[a-f0-9]{64}/);
  });

  it("logs a player who leaves while sending the body as 499, not 500, and prints no error", async () => {
    await withNoDatabase(async (nowhere) => {
      const { statuses, written } = await postLogged([request(cutOffBody())], nowhere);
      expect(statuses).toEqual([499]);
      expect(JSON.parse(written)).toEqual({
        time: expect.any(String),
        route: "/api/deck",
        status: 499,
        ms: expect.any(Number),
        late: false,
      });
    });
  });

  it("writes nothing of the paste to the console", async () => {
    const { written } = await postLogged(asked());
    for (const line of LIST.split("\n").filter(Boolean)) expect(written).not.toContain(line);
    for (const name of ["Shock", "Lightning", "Not A Card", "Firebolt"]) {
      expect(written).not.toContain(name);
    }
  });
});

describe("POST /api/deck with checks in progress", () => {
  const SLOTS = 4;

  function heldPool() {
    let failHeld!: () => void;
    const held = new Promise<never>((_, reject) => (failHeld = () => reject(new Error("held"))));
    let started = 0;
    let onStart = () => {};
    const db = {
      transaction() {
        started++;
        onStart();
        return held;
      },
    };
    const startedAll = (count: number) =>
      new Promise<void>((resolve) => {
        onStart = () => {
          if (started >= count) resolve();
        };
        onStart();
      });
    return { db: db as unknown as Db, startedAll, failHeld };
  }

  let heldId = 0;
  const distinctList = () => `${LIST}${" ".repeat(++heldId)}`;
  async function holdSlots(count: number, headers?: Headers) {
    const pool = heldPool();
    const held = Array.from({ length: count }, () =>
      post(json({ list: `${++heldId} Shock` }), { db: pool.db, headers }),
    );
    const free = async () => {
      pool.failHeld();
      await Promise.allSettled(held);
    };
    const settledEarly = held.map((asked) =>
      asked.then((answer) => {
        throw new Error(`held request answered ${answer.status} early`);
      }),
    );
    try {
      await Promise.race([pool.startedAll(count), ...settledEarly]);
    } catch (error) {
      await free();
      throw error;
    }
    return { pool, free };
  }

  it("checks a paste when a place opens just after the player sends it", async () => {
    const { free } = await holdSlots(SLOTS);
    const asked = request(json({ list: distinctList() }));
    const next = answerDeck(() => database.db, asked);
    const readEarly = asked.bodyUsed;
    await free();
    expect(readEarly).toBe(false);
    const { response } = await next;
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ shops: [{ covered: 2 }, {}, {}] });
  });

  it("keeps a burst of different pastes while earlier checks finish, without sharing answers", async () => {
    const { free } = await holdSlots(SLOTS);
    let checks = 0;
    const dbFor = (pool: "deck" | "moxfield" | "claims") => {
      if (pool === "deck") checks++;
      return database.db;
    };
    const pastes = Array.from({ length: 12 }, () =>
      answerDeck(dbFor, request(json({ list: distinctList() }))),
    );
    await free();
    for (const { response, repeat } of await Promise.all(pastes)) {
      expect(response.status).toBe(200);
      expect(repeat).toBeUndefined();
      expect(await response.json()).toMatchObject({ shops: [{ covered: 2 }, {}, {}] });
    }
    expect(checks).toBe(12);
  });

  it("keeps a long moving line within each player's time limit", async () => {
    const { free } = await holdSlots(SLOTS - 1);
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    const earlier = {
      transaction: () =>
        new Promise<never>((_, fail) => setTimeout(() => fail(new Error("held")), 150)),
    } as unknown as Db;
    const done = Promise.allSettled(
      Array.from({ length: 22 }, () => post(json({ list: distinctList() }), { db: earlier })),
    );
    const short = post(json({ list: distinctList() }), { timeLimitMs: 500 });
    const next = Promise.allSettled([post(json({ list: distinctList() }), { db: earlier })]);
    try {
      await vi.advanceTimersByTimeAsync(23 * 150);
      expect((await short).body.refusal).toBe("busy");
      expect(await next).toEqual([{ status: "rejected", reason: new Error("held") }]);
    } finally {
      vi.useRealTimers();
      await free();
      await done;
    }
  });

  it("charges the wait before reading a paste to the same clock as the database check", async () => {
    const { free } = await holdSlots(SLOTS);
    const pool = heldPool();
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    const next = post(json({ list: distinctList() }), { db: pool.db, timeLimitMs: 250 });
    try {
      await vi.advanceTimersByTimeAsync(140);
      await free();
      await vi.advanceTimersByTimeAsync(109);
      expect(await Promise.race([next, Promise.resolve("pending")])).toBe("pending");
      await vi.advanceTimersByTimeAsync(1);
      expect(await Promise.race([next, Promise.resolve("pending")])).toMatchObject({
        status: 503,
        late: true,
        body: { refusal: "timed-out" },
      });
    } finally {
      vi.useRealTimers();
      pool.failHeld();
      await Promise.allSettled([next, free()]);
    }
  });

  it("rechecks the wait against time already spent reading the list", async () => {
    let upload!: ReadableStreamDefaultController<Uint8Array>;
    const slow = new ReadableStream<Uint8Array>({
      start: (controller) => {
        upload = controller;
      },
    });
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    const next = post(slow, { timeLimitMs: 250 });
    let held: Awaited<ReturnType<typeof holdSlots>> | undefined;
    try {
      await vi.advanceTimersByTimeAsync(140);
      held = await holdSlots(SLOTS);
      upload.enqueue(new TextEncoder().encode(json({ list: distinctList() })));
      upload.close();
      await vi.advanceTimersByTimeAsync(109);
      expect(await Promise.race([next, Promise.resolve("pending")])).toBe("pending");
      await vi.advanceTimersByTimeAsync(1);
      expect(await Promise.race([next, Promise.resolve("pending")])).toMatchObject({
        status: 503,
        late: false,
        body: BUSY,
      });
    } finally {
      vi.useRealTimers();
      await held?.free();
      await Promise.allSettled([next]);
    }
  });

  it("does not charge Moxfield wait time to the deck check's local budget", async () => {
    standIn.answer(200, linkedDeck);
    const moxfield = standIn.hold();
    let clockMs = 1_000;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clockMs);
    try {
      const linked = post(json({ link: DECK_LINK }));
      await moxfield.reached;
      clockMs += 5_500;
      moxfield.release();
      expect(await linked).toMatchObject({
        status: 200,
        body: { shops: [{ covered: 2 }, {}, {}] },
      });
    } finally {
      moxfield.release();
      now.mockRestore();
    }
  });

  it("gives a slow upload a full check when a place is free", async () => {
    let upload!: ReadableStreamDefaultController<Uint8Array>;
    let slow!: ReadableStream<Uint8Array>;
    const reading = new Promise<void>((resolve) => {
      slow = new ReadableStream<Uint8Array>(
        {
          start: (controller) => {
            upload = controller;
          },
          pull: () => resolve(),
        },
        { highWaterMark: 0 },
      );
    });
    let clockMs = 1_000;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clockMs);
    try {
      const uploaded = post(slow);
      await reading;
      clockMs += 5_500;
      upload.enqueue(new TextEncoder().encode(json({ list: distinctList() })));
      upload.close();
      expect(await uploaded).toMatchObject({
        status: 200,
        body: { shops: [{ covered: 2 }, {}, {}] },
      });
    } finally {
      now.mockRestore();
    }
  });

  it("gives up an abandoned wait without reading the body and frees places immediately", async () => {
    const { free } = await holdSlots(SLOTS);
    const cancel = new AbortController();
    const queue = Array.from({ length: 44 }, () => {
      const asked = request(json({ list: distinctList() }), ADDRESS, undefined, cancel.signal);
      return { asked, result: answerDeck(() => database.db, asked) };
    });
    const full = post(json({ list: distinctList() }));
    cancel.abort();
    const next = post(json({ list: distinctList() }));
    await free();
    expect((await full).status).toBe(503);
    for (const { asked, result } of queue) {
      expect((await result).response.status).toBe(503);
      expect(asked.bodyUsed).toBe(false);
    }
    expect((await next).status).toBe(200);
  });

  it("releases a pre-read place if a slow upload stalls after waking, letting later pastes run", async () => {
    const kept = await holdSlots(SLOTS - 1);
    const one = await holdSlots(1);
    let upload!: ReadableStreamDefaultController<Uint8Array>;
    const slow = new ReadableStream<Uint8Array>({
      start: (controller) => {
        upload = controller;
      },
    });
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    const stalledUpload = post(slow);
    const fast = post(json({ list: distinctList() }));
    try {
      await one.free();
      await vi.advanceTimersByTimeAsync(99);
      expect(await Promise.race([fast, Promise.resolve("pending")])).toBe("pending");
      await vi.advanceTimersByTimeAsync(1);
      expect(await fast).toMatchObject({ status: 200, body: { shops: [{ covered: 2 }, {}, {}] } });
      upload.enqueue(new TextEncoder().encode(json({ list: distinctList() })));
      upload.close();
      expect(await stalledUpload).toMatchObject({
        status: 200,
        body: { shops: [{ covered: 2 }, {}, {}] },
      });
    } finally {
      vi.useRealTimers();
      await Promise.allSettled([stalledUpload, fast, one.free(), kept.free()]);
    }
  });

  it("keeps a shared paste waiting when one follower leaves", async () => {
    const shared = json({ list: distinctList() });
    let firstUpload!: ReadableStreamDefaultController<Uint8Array>;
    let secondUpload!: ReadableStreamDefaultController<Uint8Array>;
    const stream = (save: (c: ReadableStreamDefaultController<Uint8Array>) => void) =>
      new ReadableStream<Uint8Array>({ start: save });
    const leaving = new AbortController();
    const first = post(
      stream((c) => (firstUpload = c)),
      { signal: leaving.signal },
    );
    const second = post(stream((c) => (secondUpload = c)));
    const { free } = await holdSlots(SLOTS);
    try {
      const bytes = new TextEncoder().encode(shared);
      firstUpload.enqueue(bytes);
      firstUpload.close();
      secondUpload.enqueue(bytes);
      secondUpload.close();
      await delay(10);
      leaving.abort();
      await delay(10);
    } finally {
      await free();
    }
    expect(await second).toMatchObject({ status: 200, body: { shops: [{ covered: 2 }, {}, {}] } });
    expect((await first).status).toBe(200);
  });

  it.each([undefined, ""])("ignores client and proxy headers with source %j", async (source) => {
    vi.stubEnv("LCB_DECK_CLIENT_SOURCE", source);
    const headers = clientHeaders("192.0.2.1");
    headers.set("X-Forwarded-For", "192.0.2.2");
    headers.set("Forwarded", "for=192.0.2.3");
    const { free } = await holdSlots(2, headers);
    try {
      for (const value of ["192.0.2.1", "invalid"]) {
        headers.set("CF-Connecting-IP", value);
        const answer = await post(json({ list: LIST }), { headers });
        expect(answer).toMatchObject({ status: 200, body: { shops: [{ covered: 2 }, {}, {}] } });
      }
    } finally {
      await free();
    }
  });

  it.each([
    ["IPv4", "192.0.2.1", "192.0.2.1"],
    ["IPv6", "2001:0DB8:0:0:0:0:0:1", "2001:db8::1"],
    ["IPv6 /64", "2001:db8:0:7::1", "2001:db8:0:7:a:b:c:d"],
    ["IPv4-mapped IPv6", "192.0.2.1", "::ffff:c000:201"],
    ["IPv4-mapped dotted IPv6", "::ffff:192.0.2.1", "192.0.2.1"],
  ])(
    "refuses a third check from one %s client before reading its body, while another can check",
    async (_, first, same) => {
      vi.stubEnv("LCB_DECK_CLIENT_SOURCE", "cloudflare-tunnel");
      const { free } = await holdSlots(2, clientHeaders(first));
      const headers = clientHeaders(same);
      headers.set("X-Forwarded-For", "192.0.2.2");
      headers.set("Forwarded", "for=192.0.2.2");
      try {
        const asked = request(json({ list: LIST }), ADDRESS, headers);
        const { response } = await answerDeck(() => database.db, asked);
        expect(response.status).toBe(503);
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        expect(response.headers.get("Retry-After")).toBe("1");
        expect(await response.json()).toEqual(BUSY);
        expect(asked.bodyUsed).toBe(false);
        const other = await post(json({ list: LIST }), { headers: clientHeaders("192.0.2.2") });
        expect(other).toMatchObject({ status: 200, body: { shops: [{ covered: 2 }, {}, {}] } });
      } finally {
        await free();
      }
      expect((await post(json({ list: LIST }), { headers })).status).toBe(200);
    },
  );

  it("counts neither a slow upload nor a Moxfield wait, then checks the client's limit again", async () => {
    vi.stubEnv("LCB_DECK_CLIENT_SOURCE", "cloudflare-tunnel");
    const headers = clientHeaders("192.0.2.1");
    let upload!: ReadableStreamDefaultController<Uint8Array>;
    const slow = new ReadableStream<Uint8Array>({
      start: (controller) => {
        upload = controller;
      },
    });
    const listed = post(slow, { headers });
    standIn.answer(200, linkedDeck);
    const moxfield = standIn.hold();
    const linked = post(json({ link: DECK_LINK }), { headers });
    let held: Awaited<ReturnType<typeof holdSlots>> | undefined;
    try {
      await moxfield.reached;
      held = await holdSlots(2, headers);
      upload.enqueue(new TextEncoder().encode(json({ list: LIST })));
      upload.close();
      moxfield.release();
      for (const reply of await Promise.all([listed, linked])) {
        expect(reply).toMatchObject({ status: 503, body: { ok: false, refusal: "busy" } });
      }
    } finally {
      moxfield.release();
      await held?.free();
    }
    expect((await post(json({ list: LIST }), { headers })).body.ok).toBe(true);
  });

  it("answers busy if no place opens, no-store with Retry-After, and starts no transaction for it", async () => {
    const { pool, free } = await holdSlots(SLOTS);
    try {
      const asked = answerDeck(() => pool.db, request(json({ list: LIST })));
      const startedOne = pool.startedAll(SLOTS + 1).then(() => "started a transaction");
      const busy = await Promise.race([asked, startedOne]);
      if (typeof busy === "string") throw new Error(busy);
      expect(busy.late).toBe(false);
      expect(busy.response.status).toBe(503);
      expect(busy.response.headers.get("Cache-Control")).toBe("no-store");
      expect(busy.response.headers.get("Retry-After")).toBe("1");
      expect(await busy.response.json()).toEqual(BUSY);
    } finally {
      await free();
    }
  });

  it("tells a check busy before reading its body, so a body that never ends still gets an answer", async () => {
    const { pool, free } = await holdSlots(SLOTS);
    let pulled = false;
    const endless = new ReadableStream<Uint8Array>(
      {
        pull() {
          pulled = true;
        },
      },
      { highWaterMark: 0 },
    );
    try {
      const { response } = await answerDeck(() => pool.db, request(endless));
      expect(response.status).toBe(503);
      expect(response.headers.get("Retry-After")).toBe("1");
      expect(await response.json()).toEqual(BUSY);
      expect(pulled).toBe(false);
    } finally {
      await free();
    }
  });

  it("tells a link busy before asking Moxfield", async () => {
    standIn.answer(200, linkedDeck);
    const { free } = await holdSlots(SLOTS);
    try {
      const { response } = await answerDeck(() => database.db, request(json({ link: DECK_LINK })), {
        endpoint: standIn.endpoint,
      });
      expect(standIn.asked).toEqual([]);
      expect(response.status).toBe(503);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(response.headers.get("Retry-After")).toBe("1");
      expect(await response.json()).toEqual(BUSY);
    } finally {
      await free();
    }
  });

  it("lets a link wait for Moxfield holding no slot, and tells it busy if the line filled meanwhile", async () => {
    standIn.answer(200, linkedDeck);
    const moxfield = standIn.hold();
    const first = await holdSlots(SLOTS - 1);
    let last: Awaited<ReturnType<typeof holdSlots>> | undefined;
    try {
      const linked = answerDeck(() => database.db, request(json({ link: DECK_LINK })), {
        endpoint: standIn.endpoint,
      });
      await moxfield.reached;
      last = await holdSlots(1);
      moxfield.release();
      const { response } = await linked;
      expect(standIn.asked).toEqual([ASKED_DECK]);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual(BUSY);
    } finally {
      moxfield.release();
      await last?.free();
      await first.free();
    }
  });

  it("gives a pasted list sent again after busy a real check, as the web client's one resend needs", async () => {
    const { free } = await holdSlots(SLOTS);
    let refused: Awaited<ReturnType<typeof post>>;
    try {
      refused = await post(json({ list: LIST }));
    } finally {
      await free();
    }
    expect(refused).toMatchObject({ status: 503, body: BUSY });
    const again = await post(json({ list: LIST }));
    expect(again).toMatchObject({ status: 200, body: { shops: [{ covered: 2 }, {}, {}] } });
  });

  it("tells both copies of a link busy when the line filled, keeps no busy answer, and reads again for the next post", async () => {
    standIn.answer(200, linkedDeck);
    const moxfield = standIn.hold();
    const first = await holdSlots(SLOTS - 1);
    let last: Awaited<ReturnType<typeof holdSlots>> | undefined;
    const submit = () =>
      answerDeck(() => database.db, request(json({ link: DECK_LINK })), {
        endpoint: standIn.endpoint,
      });
    try {
      const copies = [submit(), submit()];
      await moxfield.reached;
      last = await holdSlots(1);
      moxfield.release();
      for (const { response } of await Promise.all(copies)) {
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual(BUSY);
      }
      expect(standIn.asked).toEqual([ASKED_DECK]);
    } finally {
      moxfield.release();
      await last?.free();
      await first.free();
    }
    await skipMoxfieldGap();
    const { response } = await submit();
    expect(response.status).toBe(200);
    expect(standIn.asked).toEqual([ASKED_DECK, ASKED_DECK]);
  });

  it("lets a list take the last free slot while a link waits for Moxfield", async () => {
    standIn.answer(200, linkedDeck);
    const moxfield = standIn.hold();
    const { free } = await holdSlots(SLOTS - 1);
    try {
      const linked = answerDeck(() => database.db, request(json({ link: DECK_LINK })), {
        endpoint: standIn.endpoint,
      });
      await moxfield.reached;
      const listed = await post(json({ list: LIST }));
      expect(listed).toMatchObject({ status: 200, body: { shops: [{ covered: 2 }, {}, {}] } });
      moxfield.release();
      const { response } = await linked;
      expect(response.status).toBe(200);
      expect((await response.json()).shops[0]).toMatchObject({
        shop: { slug: "test-downtown" },
        covered: 2,
      });
    } finally {
      moxfield.release();
      await free();
    }
  });

  it.each(["global", "client"])(
    "gives the last %s slot back after success, timeout, or error",
    async (limit) => {
      const headers = clientHeaders("192.0.2.1");
      if (limit === "client") vi.stubEnv("LCB_DECK_CLIENT_SOURCE", "cloudflare-tunnel");
      const failing = { transaction: () => Promise.reject(new Error("down")) } as unknown as Db;
      const { free } = await holdSlots(limit === "client" ? 1 : SLOTS - 1, headers);
      try {
        expect((await post(json({ list: LIST }), { headers })).status).toBe(200);
        expect(
          (await post(json({ list: LINKED_LIST }), { headers, timeLimitMs: 0 })).body.refusal,
        ).toBe("timed-out");
        await expect(post(json({ list: LINKED_LIST }), { headers, db: failing })).rejects.toThrow(
          "down",
        );
        expect((await post(json({ list: LINKED_LIST }), { headers })).status).toBe(200);
      } finally {
        await free();
      }
    },
  );
});
