import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { closeDbs, getDb } from "@/db/client";
import type { Db } from "@/db/query";
import type { CardResponse } from "@/lib/contract";
import { getDatabaseUrl } from "@/lib/env";
import { logged } from "@/lib/request-log";
import { inContract } from "./contract-check";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import { lockWaits, waitingOnLock } from "./import-helpers";
import { FIXTURE_DATE } from "./mtgjson-fixtures";
import { syntheticId, syntheticPrinting } from "./scryfall-fixtures";
import {
  criteriaLines,
  fixturePrinting,
  idIn,
  loadPrices,
  loadPrintings,
  markMissing,
  specialFoilLines,
  TWO_CARD_REVERSIBLE_ID,
  twoCardReversibleLine,
} from "./search-fixtures";

const key = "4457ed35-7c10-48c8-9776-456485fdf070";
const delver = "Delver of Secrets // Insectile Aberration";
const delverId = idIn(criteriaLines, delver);
const galaxy = idIn(specialFoilLines, "Aerialephant");
const hidden = syntheticId(5);
const missing = syntheticId(6);
const other = syntheticId(7);
const card = { cardKey: key };
const TIMED_OUT = {
  ok: false,
  refusal: "timed-out",
  message: expect.any(String),
  retryAfterSeconds: 1,
};
let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  await loadPrintings(database, [
    syntheticPrinting(2, { collector_number: "8" }),
    syntheticPrinting(1, { collector_number: "8" }),
    syntheticPrinting(3, { collector_number: "10", image_uris: null }),
    syntheticPrinting(4, {
      full_art: true,
      released_at: "2024-01-01",
      image_uris: {
        thumb: "http://localhost:3011/images/1",
        grid: "https://cards.scryfall.io.example.org/grid",
        display: "https://example.org/display",
      },
    }),
    syntheticPrinting(5, { content_warning: true }),
    syntheticPrinting(6),
    syntheticPrinting(7, { oracle_id: other, content_warning: true }),
    ...criteriaLines.filter((line) => fixturePrinting(line).id === delverId),
    ...specialFoilLines.filter((line) => fixturePrinting(line).id === galaxy),
    twoCardReversibleLine(),
  ]);
  await markMissing(database, [missing]);
  await loadPrices(database, [
    { scryfallId: syntheticId(2), finish: "nonfoil", price: "1.25" },
    { scryfallId: syntheticId(2), finish: "foil", price: "3.50" },
  ]);
});

afterAll(() => database.close());

async function open(path: { cardKey: string } | { printingId: string }, query = "", status = 200) {
  const request = new Request(`http://127.0.0.1/api/cards/test?${query}`);
  const { response, late } = await answerCard(database.db, request, path);
  expect(late).toBe(false);
  expect(response.status).toBe(status);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const route = "cardKey" in path ? "GET /api/cards/{cardKey}" : "GET /api/printings/{printingId}";
  const body = inContract(route, status, (await response.json()) as CardResponse);
  expect(body.ok).toBe(status === 200);
  expect(JSON.stringify(body)).not.toMatch(
    /"scryfall"|"data"|purchase_uris|rulings_uri|image_uris|\/images\/|localhost|example\.org/,
  );
  return body;
}

describe.runIf(hasRealPostgres)("a card page whose players leave", () => {
  afterAll(() => closeDbs());

  // The first page, the page without listings and a later page each send a different statement.
  it.each([
    "pageSize=2",
    "pageSize=2&printingListings=none",
    `pageSize=2&cursor=${syntheticId(2)}`,
  ])(
    "stops every statement of a full cards pool in Postgres (%s), and answers the next player",
    async (query) => {
      const cards = getDb("cards");
      const ask = (signal?: AbortSignal) =>
        answerCard(
          cards,
          new Request(`http://127.0.0.1/api/cards/test?${query}`, { signal }),
          card,
        );
      const statuses = async (answers: ReturnType<typeof ask>[]) =>
        (await Promise.all(answers)).map(({ response }) => response.status);
      // Open all four connections first, so the locked reads below only wait for the lock.
      expect(await statuses([ask(), ask(), ask(), ask()])).toEqual([200, 200, 200, 200]);
      const other = postgres(getDatabaseUrl(), { max: 2, onnotice: () => {} });
      const leaving = new AbortController();
      try {
        await other.begin(async (tx) => {
          await tx`LOCK TABLE card_printing IN ACCESS EXCLUSIVE MODE`;
          const answers = [1, 2, 3, 4].map(() => ask(leaving.signal));
          await lockWaits(other, 4, 900);
          leaving.abort();
          expect(await statuses(answers)).toEqual([499, 499, 499, 499]);
          // The lock is still held, so a statement left running would still wait on it.
          expect(await waitingOnLock(other)).toEqual([]);
        });
        const next = performance.now();
        expect(await statuses([ask(), ask(), ask(), ask()])).toEqual([200, 200, 200, 200]);
        expect(performance.now() - next).toBeLessThan(900);
      } finally {
        await other.end();
      }
    },
  );
});

describe("opening a card without shop stock", () => {
  it("chooses a traditional printing, orders ties by ID and stops on the last page", async () => {
    const first = await open(card, "pageSize=2");
    expect(first).toMatchObject({
      card: { cardKey: key, name: "Lightning Bolt" },
      printing: { scryfallId: syntheticId(1), marketPrices: {} },
      printings: [{ scryfallId: syntheticId(1) }, { scryfallId: syntheticId(2) }],
      nextCursor: syntheticId(2),
    });
    expect(await open(card, "pageSize=2")).toEqual(first);
    expect(await open(card, `pageSize=2&cursor=${syntheticId(2)}`)).toMatchObject({
      printing: { scryfallId: syntheticId(1) },
      printings: [
        { scryfallId: syntheticId(3), setName: "Magic 2011", setSymbol: null, thumbnail: null },
        { scryfallId: syntheticId(4), setName: "Magic 2011", setSymbol: null, thumbnail: null },
      ],
      nextCursor: null,
    });
    expect(await open(card, `pageSize=2&cursor=${syntheticId(4)}`, 400)).toHaveProperty(
      "refusal",
      "invalid-cursor",
    );
  });

  it("keeps printings[] setName matching selected even if card_set.name is renamed independently", async () => {
    const printingId = syntheticId(1);
    const setId = "485d2468-18c8-42a4-9482-ca1c51e0470e";
    await database.db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO card_set (data)
        VALUES (${JSON.stringify({
          id: setId,
          code: "m11",
          name: "Renamed Set",
          set_type: "core",
          icon_svg_uri: "https://svgs.scryfall.io/sets/m11.svg?1",
        })}::text::jsonb)
      `);
      await tx.execute(sql`
        INSERT INTO set_symbol (name, svg) VALUES ('m11', '<svg></svg>')
      `);
      const { response } = await answerCard(tx, new Request("http://localhost"), { printingId });
      const body = (await response.json()) as CardResponse;
      if (!body.ok) throw new Error(body.refusal);
      expect(body.printing.setName).toBe("Magic 2011");
      expect(body.printing.setSymbol).toMatch(/^\/api\/set-symbols\/m11\.svg\?v=[0-9a-f]{8}$/);
      expect(body.printings.find((p) => p.scryfallId === printingId)).toMatchObject({
        setName: "Magic 2011",
        setSymbol: body.printing.setSymbol,
      });
      await tx.execute(sql`DELETE FROM set_symbol WHERE name = 'm11'`);
      await tx.execute(sql`DELETE FROM card_set WHERE scryfall_id = ${setId}::uuid`);
    });
  });

  it("falls back to printing JSON set_name when set_id is null or absent from card_set", async () => {
    const printingId = syntheticId(1);
    await database.db.transaction(async (tx) => {
      await tx.execute(sql`
        UPDATE card_printing
        SET data = (data - 'set_id') || '{"set_name": "Fallback Set"}'::jsonb
        WHERE scryfall_id = ${printingId}
      `);
      const { response } = await answerCard(tx, new Request("http://localhost"), { printingId });
      const body = (await response.json()) as CardResponse;
      if (!body.ok) throw new Error(body.refusal);
      expect(body.printing.setId).toBeNull();
      expect(body.printing.setSymbol).toBeNull();
      expect(body.printings.find((p) => p.scryfallId === printingId)).toMatchObject({
        setName: "Fallback Set",
        setSymbol: null,
      });
      await tx.execute(sql`
        UPDATE card_printing
        SET data = data || '{"set_id": "485d2468-18c8-42a4-9482-ca1c51e0470e", "set_name": "Magic 2011"}'::jsonb
        WHERE scryfall_id = ${printingId}
      `);
    });
  });

  it("keeps a selection outside the page and prices each finish of just that printing", async () => {
    const id = syntheticId(2);
    const selected = await open({ cardKey: key.toUpperCase() }, `printing=${id}&pageSize=1`);
    expect(selected).toMatchObject({
      printing: {
        scryfallId: id,
        marketPrices: {
          nonfoil: { price: "1.25", priceDate: FIXTURE_DATE },
          foil: { price: "3.50", priceDate: FIXTURE_DATE },
        },
      },
      printings: [{ scryfallId: syntheticId(1) }],
    });
    expect(await open({ printingId: id }, "pageSize=1")).toEqual(selected);
    expect(await open({ printingId: syntheticId(4) })).toMatchObject({ printing: { images: [] } });
  });

  it("shows ISO prices only for finishes that still exist", async () => {
    const printingId = syntheticId(2);
    await database.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL DateStyle TO 'SQL, DMY'`);
      await tx.execute(sql`
        UPDATE card_printing SET data = jsonb_set(data, '{finishes}', '["nonfoil"]')
        WHERE scryfall_id = ${printingId}
      `);
      const { response } = await answerCard(tx, new Request("http://localhost"), { printingId });
      const body = (await response.json()) as CardResponse;
      if (!body.ok) throw new Error(body.refusal);
      expect(body.printing.finishes).toEqual(["nonfoil"]);
      expect(body.printing.marketPrices).toEqual({
        nonfoil: { price: "1.25", priceDate: FIXTURE_DATE },
      });
      await tx.execute(sql`
        UPDATE card_printing SET data = jsonb_set(data, '{finishes}', '["nonfoil", "foil"]')
        WHERE scryfall_id = ${printingId}
      `);
    });
    expect(await open({ printingId })).toMatchObject({
      printing: { marketPrices: { foil: { price: "3.50", priceDate: FIXTURE_DATE } } },
    });
  });

  it("resolves both faces and a missing oracle ID by either route", async () => {
    for (const printingId of [delverId, TWO_CARD_REVERSIBLE_ID]) {
      const result = await open({ printingId });
      if (!result.ok) throw new Error(result.refusal);
      expect(result.faces).toHaveLength(2);
      if (printingId === TWO_CARD_REVERSIBLE_ID) {
        expect(result.card).toMatchObject({ cardKey: printingId, oracleId: null });
      } else {
        expect(result.faces.map((face) => face.name)).toEqual(delver.split(" // "));
        expect(result.printing.images.map((image) => image.face)).toEqual([0, 1]);
      }
      expect(await open({ cardKey: result.card.cardKey }, `printing=${printingId}`)).toEqual(
        result,
      );
    }
    expect(await open({ printingId: galaxy })).toMatchObject({
      printing: { finishes: ["foil"], promoTypes: ["boosterfun", "galaxyfoil"] },
    });
  });

  it.each([hidden, missing, delverId, syntheticId(99)])(
    "offers only this card's shown printings when %s cannot be selected",
    async (id) => {
      const result = await open(card, `printing=${id}`, 409);
      expect(result).toMatchObject({
        refusal: "printing-unavailable",
        requestedPrintingId: id,
        cardKey: key,
        printings: [1, 2, 3, 4].map((n) => ({ scryfallId: syntheticId(n) })),
      });
      expect(result).not.toHaveProperty("printing");
    },
  );

  it("names the printing it can't select in lower case, as every ID, however it was typed", async () => {
    expect(await open(card, `printing=${delverId.toUpperCase()}`, 409)).toMatchObject({
      requestedPrintingId: delverId,
    });
  });

  it.each([hidden, missing, other, syntheticId(99)])(
    "does not open hidden or unknown %s",
    async (id) => {
      for (const path of [{ cardKey: id }, { printingId: id }]) {
        expect(await open(path, "", 404)).toEqual({
          ok: false,
          refusal: "not-found",
          message: expect.any(String),
        });
      }
    },
  );

  it("rejects invalid IDs, conflicting selections and out of bounds sizes", async () => {
    for (const query of [
      "printing",
      "printing=no",
      `printing=${delverId}&printing=${hidden}`,
      "pageSize=0",
      "pageSize=49",
      "pageSize=1.5",
      "pageSize=1&pageSize=2",
      "printingListings=",
      "printingListings=compact",
      "printingListings=all&printingListings=none",
    ]) {
      expect(await open(card, query, 400)).toHaveProperty("refusal", "bad-request");
    }
    await open({ printingId: delverId }, `printing=${delverId}`, 400);
    await open({ printingId: delverId }, "printingListings=bad", 400);
    await open({ cardKey: "no" }, "", 400);
    await open({ printingId: "no" }, "", 400);
  });

  it.each([
    "",
    "bad",
    hidden,
    missing,
    delverId,
    syntheticId(99),
    `${syntheticId(1)}&cursor=${syntheticId(2)}`,
  ])("rejects an invalid or unrelated cursor %s", async (cursor) => {
    expect(await open(card, `cursor=${cursor}`, 400)).toHaveProperty("refusal", "invalid-cursor");
  });

  it("asks the player to retry a late read", async () => {
    const { response, late } = await answerCard(
      database.db,
      new Request("http://localhost"),
      card,
      0,
    );
    expect(late).toBe(true);
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("1");
    expect(await response.json()).toEqual(TIMED_OUT);
  });
});

it("logs 499 for a player who leaves the card line, and 503 for one it turns away", async () => {
  let endReads!: () => void;
  const ended = new Promise<CardResponse>((resolve) => {
    endReads = () => resolve({ ok: false, refusal: "not-found", message: "" });
  });
  const held = { transaction: () => ended } as unknown as Db;
  const lines: string[] = [];
  const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    lines.push(String(chunk));
    return true;
  });
  const ask = logged("/api/cards", (request) => answerCard(held, request, card));
  const request = (signal?: AbortSignal) =>
    ask(new Request("http://127.0.0.1/api/cards/test", { signal }));
  const running = Array.from({ length: 4 }, () => request());
  const leaving = new AbortController();
  try {
    const left = request(leaving.signal);
    const stayed = request();
    leaving.abort();
    expect((await left).status).toBe(499);
    expect((await request(leaving.signal)).status).toBe(499);
    // No place opens, so the line turns away the player who stayed.
    const busy = await stayed;
    expect(busy.status).toBe(503);
    expect(busy.headers.get("Retry-After")).toBe("1");
    expect(await busy.json()).toEqual({ ...TIMED_OUT, refusal: "busy" });
    expect(lines.map((line) => JSON.parse(line).status)).toEqual([499, 499, 503]);
  } finally {
    endReads();
    await Promise.all(running);
    write.mockRestore();
  }
});

it("charges the wait to each card request, even when a place opens in time", async () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  const readers: Array<() => void> = [];
  const held = {
    transaction: () =>
      new Promise<CardResponse>((resolve) => {
        readers.push(() => resolve({ ok: false, refusal: "not-found", message: "" }));
      }),
  } as unknown as Db;
  const request = (ms?: number) =>
    answerCard(held, new Request("http://127.0.0.1/api/cards/test"), card, ms);
  const pending = Array.from({ length: 11 }, () => request());
  const admitted = request(700);
  try {
    const short = request(275);
    for (let i = 0; i < 8; i++) {
      await vi.advanceTimersByTimeAsync(80);
      expect(readers).toHaveLength(4);
      readers.shift()!();
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(await (await short).response.json()).toEqual({ ...TIMED_OUT, refusal: "busy" });
    expect(readers).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(61);
    for (const release of readers.splice(0)) release();
    expect(await (await admitted).response.json()).toEqual(TIMED_OUT);
    for (const answer of await Promise.all(pending)) expect(answer.response.status).toBe(404);
  } finally {
    await vi.runAllTimersAsync();
    for (const release of readers) release();
    await Promise.allSettled([...pending, admitted]);
    vi.useRealTimers();
  }
});
