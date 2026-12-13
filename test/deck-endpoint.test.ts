import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadShops } from "@/db/shops";
import type { Db } from "@/db/query";
import { checkDeck } from "@/lib/deck/check";
import { answerDeck, deckAnswer } from "@/lib/deck/deck-endpoint";
import { readPastedDeck } from "@/lib/deck/read-paste";
import { resetMoxfieldGate } from "@/lib/moxfield/gate";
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
  DECK_ID,
  DECK_LINK,
  moxfieldDeck,
  startMoxfieldStandIn,
  type MoxfieldStandIn,
} from "./moxfield-stand-in";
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
let stockArrived: Date;
let standIn: MoxfieldStandIn;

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
  resetMoxfieldGate();
  vi.stubEnv("MOXFIELD_USER_AGENT", "LocalCardboardTest/1.0");
  standIn.asked.length = 0;
  await writes.loadUnlessHeld(load);
});

afterEach(() => {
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

function request(body: BodyInit, address = ADDRESS, headers?: Headers) {
  return new Request(address, { method: "POST", headers, body, duplex: "half" } as RequestInit);
}

const clientHeaders = (ip: string) => new Headers({ "CF-Connecting-IP": ip });

async function post(
  body: BodyInit,
  { db = database.db as Db, search = "", timeLimitMs = 5_000, headers = new Headers() } = {},
) {
  const asked = request(body, `${ADDRESS}${search}`, headers);
  const { response, late } = await answerDeck(() => db, asked, {
    timeLimitMs,
    endpoint: standIn.endpoint,
  });
  return {
    late,
    status: response.status,
    caching: response.headers.get("Cache-Control"),
    body: await response.json(),
  };
}

const json = (body: unknown) => JSON.stringify(body);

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
    const answer = await post(json({ list: LIST, area: tulsaArea }));
    expect(answer).toMatchObject({ late: false, status: 200, caching: "no-store" });
    const nearMint = {
      finish: "nonfoil",
      condition: "near_mint",
      lang: "en",
      shopPriceCents: 100,
      lastUpdated: stockArrived.toISOString(),
    };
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

  it("answers 499 no-store, asking the database nothing, when the body stops before its end", async () => {
    await withNoDatabase(async (nowhere) => {
      expect(await post(cutOffBody(), { db: nowhere })).toEqual({
        late: false,
        status: 499,
        caching: "no-store",
        body: { refusal: "left", message: "The body stopped before its end" },
      });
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
      body: { refusal: "too-large", message: "The deck check's body holds at most 200000 bytes" },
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

describe("POST /api/deck with a Moxfield link", () => {
  const coverOf = ({ body }: Awaited<ReturnType<typeof post>>) =>
    body.shops.map(
      ({ shop, covered, pricedSubtotalCents, unpricedCopies }: Record<string, unknown>) => ({
        shop: (shop as { slug: string }).slug,
        covered,
        pricedSubtotalCents,
        unpricedCopies,
      }),
    );

  it("answers a link with the shops and totals of that deck's list, asking Moxfield once", async () => {
    standIn.answer(200, linkedDeck);
    const linked = await post(json({ link: DECK_LINK, area: tulsaArea }));
    expect(linked).toMatchObject({ late: false, status: 200, caching: "no-store" });
    expect(standIn.asked).toEqual([ASKED_DECK]);
    const listed = await post(json({ list: LINKED_LIST, area: tulsaArea }));
    expect(coverOf(linked)).toEqual(coverOf(listed));
    expect(coverOf(linked)[0]).toEqual({
      shop: "test-downtown",
      covered: 2,
      pricedSubtotalCents: "200",
      unpricedCopies: 0,
    });
  });

  const oneDeck = "The deck check's body holds either a list or a link";
  it.each([
    ["a list and a link", { list: LINKED_LIST, link: DECK_LINK }, oneDeck],
    ["neither a list nor a link", { area: tulsaArea }, oneDeck],
    [
      "a link that is not a Moxfield deck's",
      { link: `https://example.com/decks/${DECK_ID}` },
      "That is not a Moxfield deck's address, such as moxfield.com/decks/…",
    ],
  ])(
    "refuses a body with %s with 400, asking Moxfield and the database nothing",
    async (_, body, message) => {
      standIn.answer(200, linkedDeck);
      await withNoDatabase(async (nowhere) => {
        expect(await post(json(body), { db: nowhere })).toEqual({
          late: false,
          status: 400,
          caching: "no-store",
          body: { refusal: "bad-request", message },
        });
      });
      expect(standIn.asked).toEqual([]);
    },
  );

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
        body: { refusal, message },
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
        refusal: "unconfigured",
        message: "MOXFIELD_USER_AGENT is not set, so nothing was sent to Moxfield",
      },
    });
    expect(standIn.asked).toEqual([]);
  });

  it("after Moxfield's trouble, answers a link 503 with Retry-After in seconds, asking Moxfield nothing", async () => {
    standIn.answer(500, {});
    expect((await post(json({ link: DECK_LINK }))).status).toBe(502);
    const { response } = await answerDeck(() => database.db, request(json({ link: DECK_LINK })), {
      endpoint: standIn.endpoint,
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(Number(response.headers.get("Retry-After"))).toBeOneOf([29, 30]);
    expect(await response.json()).toEqual({
      refusal: "paused",
      message: "Moxfield links are paused for about a minute: paste the deck list instead",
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
        refusal: "paused",
        message: "Moxfield asked us to stop for a while: paste the deck list instead",
      });
      expect(standIn.asked).toEqual([ASKED_DECK]);
    },
  );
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
      const handle = logged("/api/deck", (each) =>
        answerDeck(() => db, each, { endpoint: standIn.endpoint }),
      );
      const replies = [];
      for (const each of asked) replies.push(await handle(each));
      return { statuses: replies.map(({ status }) => status), replies, written: written.join("") };
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }

  const asked = () => [
    request(json({ list: LIST, area: tulsaArea })),
    request(json({ link: DECK_LINK, area: tulsaArea })),
    request(json({ list: LIST, mode: "close" })),
    request(json({ list: LIST }), `${ADDRESS}?place=${PLACE},-95.9928&miles=10`),
    request(json({ list: LIST }).padEnd(200_001)),
  ];

  beforeEach(() => standIn.answer(200, linkedDeck));

  const unavailable = {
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

  async function holdSlots(count: number, headers?: Headers) {
    const pool = heldPool();
    const held = Array.from({ length: count }, () =>
      post(json({ list: LIST }), { db: pool.db, headers }),
    );
    await pool.startedAll(count);
    const free = async () => {
      pool.failHeld();
      await Promise.allSettled(held);
    };
    return { pool, free };
  }

  it("checks a paste when a place opens just after the player sends it", async () => {
    const { free } = await holdSlots(SLOTS);
    const asked = request(json({ list: LIST }));
    const next = answerDeck(() => database.db, asked);
    const readEarly = asked.bodyUsed;
    await free();
    expect(readEarly).toBe(false);
    const { response } = await next;
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ shops: [{ covered: 2 }, {}, {}] });
  });

  it("keeps a burst of pastes while the earlier checks finish", async () => {
    const { free } = await holdSlots(SLOTS);
    const pastes = Array.from({ length: 12 }, () => post(json({ list: LIST })));
    await free();
    for (const answer of await Promise.all(pastes)) {
      expect(answer).toMatchObject({ status: 200, body: { shops: [{ covered: 2 }, {}, {}] } });
    }
  });

  it("uses one fresh check for identical pastes already waiting for a place", async () => {
    const input = json({ list: LIST });
    const expected = await post(input);
    const { free } = await holdSlots(SLOTS - 1);
    const checks = vi.spyOn(database.db, "transaction");
    try {
      const crowd = await Promise.all(Array.from({ length: 12 }, () => post(input)));
      for (const reply of crowd) expect(reply).toEqual(expected);
      expect(checks).toHaveBeenCalledTimes(2);
      expect(await post(input)).toEqual(expected);
      expect(checks).toHaveBeenCalledTimes(3);
    } finally {
      checks.mockRestore();
      await free();
    }
  });

  it("checks a paste that finishes uploading after a price change against the new price", async () => {
    const input = json({ list: "1 Lightning Bolt" });
    let finishUpload!: () => void;
    const slow = new ReadableStream<Uint8Array>({
      start(controller) {
        finishUpload = () => {
          controller.enqueue(new TextEncoder().encode(input));
          controller.close();
        };
      },
    });
    let checks = 0;
    const db = {
      async transaction(read: (tx: Db) => Promise<unknown>) {
        const result = await database.db.transaction(read);
        if (++checks === 2) {
          await loadStock(database, [
            {
              shop: "test-downtown",
              scryfallId: printingId("Lightning Bolt", "m11"),
              shopPrice: "3.14",
            },
          ]);
          finishUpload();
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        return result;
      },
    } as unknown as Db;
    const { free } = await holdSlots(SLOTS - 1);
    try {
      const later = post(slow, { db });
      const earlier = await Promise.all([post(input, { db }), post(input, { db })]);
      for (const reply of earlier) expect(reply.body.shops[0].pricedSubtotalCents).toBe("100");
      expect((await later).body.shops[0].pricedSubtotalCents).toBe("314");
    } finally {
      await free();
    }
  });

  it("keeps each waiting paste's area, mode, quantities and optional sections", async () => {
    const list = "2 Shock\n1 Lightning Bolt (lea) 161\n\nMaybeboard\n1 Firebolt";
    const different = [
      { list },
      { list, area: tulsaArea },
      { list, mode: "exact" },
      { list: list.replace("2 Shock", "3 Shock") },
      { list, include: ["maybe"] },
    ].map(json);
    const quiet = [];
    for (const input of different) quiet.push(await post(input));
    expect(new Set(quiet.map(json)).size).toBe(different.length);
    const { free } = await holdSlots(SLOTS - 1);
    try {
      const twice = different.concat(different);
      const crowd = await Promise.all(twice.map((input) => post(input)));
      expect(crowd).toEqual(quiet.concat(quiet));
    } finally {
      await free();
    }
  });

  it("keeps a long moving line within each player's time limit", async () => {
    const { free } = await holdSlots(SLOTS - 1);
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    const earlier = {
      transaction: () =>
        new Promise<never>((_, fail) => setTimeout(() => fail(new Error("held")), 150)),
    } as unknown as Db;
    const done = Promise.allSettled(
      Array.from({ length: 22 }, () => post(json({ list: LIST }), { db: earlier })),
    );
    const short = post(json({ list: LIST }), { timeLimitMs: 500 });
    const next = Promise.allSettled([post(json({ list: LIST }), { db: earlier })]);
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
    const next = post(json({ list: LIST }), { db: pool.db, timeLimitMs: 250 });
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

  it("counts waiting players toward the two checks per client", async () => {
    vi.stubEnv("LCB_DECK_CLIENT_SOURCE", "cloudflare-tunnel");
    const a = await holdSlots(2, clientHeaders("192.0.2.1"));
    const b = await holdSlots(2, clientHeaders("192.0.2.2"));
    const send = (ip: string) => post(json({ list: LIST }), { headers: clientHeaders(ip) });
    const pending = [send("192.0.2.3"), send("192.0.2.3"), send("192.0.2.4")];
    try {
      const extra = request(json({ list: LIST }), ADDRESS, clientHeaders("::ffff:192.0.2.3"));
      const { response } = await answerDeck(() => database.db, extra);
      expect(response.status).toBe(503);
      expect(extra.bodyUsed).toBe(false);
    } finally {
      await Promise.all([a.free(), b.free()]);
    }
    expect((await Promise.all(pending)).map((answer) => answer.status)).toEqual([200, 200, 200]);
  });

  it("gives up an abandoned wait without reading the body", async () => {
    const { free } = await holdSlots(SLOTS);
    const cancel = new AbortController();
    const paste = request(json({ list: LIST }));
    const queue = Array.from({ length: 44 }, () => {
      const asked = new Request(paste.clone(), { signal: cancel.signal });
      return { asked, result: answerDeck(() => database.db, asked) };
    });
    const full = post(json({ list: LIST }));
    cancel.abort();
    const next = post(json({ list: LIST }));
    await free();
    expect((await full).status).toBe(503);
    for (const { asked, result } of queue) {
      expect((await result).response.status).toBe(503);
      expect(asked.bodyUsed).toBe(false);
    }
    expect((await next).status).toBe(200);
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
        expect(await response.json()).toEqual({ refusal: "busy", message: expect.any(String) });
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
        expect(reply).toMatchObject({ status: 503, body: { refusal: "busy" } });
      }
    } finally {
      moxfield.release();
      await held?.free();
    }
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
      expect(await busy.response.json()).toEqual({ refusal: "busy", message: expect.any(String) });
    } finally {
      await free();
    }
    expect((await post(json({ list: LIST }))).status).toBe(200);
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
      expect(await response.json()).toEqual({ refusal: "busy", message: expect.any(String) });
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
      expect(await response.json()).toEqual({ refusal: "busy", message: expect.any(String) });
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
      expect(await response.json()).toEqual({ refusal: "busy", message: expect.any(String) });
    } finally {
      moxfield.release();
      await last?.free();
      await first.free();
    }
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
        expect((await post(json({ list: LIST }), { headers, timeLimitMs: 0 })).body.refusal).toBe(
          "timed-out",
        );
        await expect(post(json({ list: LIST }), { headers, db: failing })).rejects.toThrow("down");
        expect((await post(json({ list: LIST }), { headers })).status).toBe(200);
      } finally {
        await free();
      }
    },
  );
});
