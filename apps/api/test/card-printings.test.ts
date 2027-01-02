import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { answerCard, answerCardPrintings } from "@/db/card-endpoint";
import { closeDbs, getDb } from "@/db/client";
import { loadShops } from "@/db/shops";
import type { CardPrintingsResponse, CardResponse, PrintingSummary } from "@/lib/contract";
import { getDatabaseUrl } from "@/lib/env";
import { inContract } from "./contract-check";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "./db";
import { setsWithSymbols, symbolAddress } from "./fake-import-sources";
import { lockWaits, waitingOnLock } from "./import-helpers";
import { syntheticId, syntheticPrinting } from "./scryfall-fixtures";
import {
  criteriaLines,
  fixturePrinting,
  idIn,
  loadPrintings,
  loadSets,
  loadStock,
  markMissing,
  testPoint,
  testShops,
  TWO_CARD_REVERSIBLE_ID,
  twoCardReversibleLine,
} from "./search-fixtures";

const BOLT = "4457ed35-7c10-48c8-9776-456485fdf070";
const DELVER = "Delver of Secrets // Insectile Aberration";
const DELVER_ID = idIn(criteriaLines, DELVER);
const HIDDEN_ID = syntheticId(201);
const MISSING_ID = syntheticId(202);
const OTHER_HIDDEN = syntheticId(203);
const AREA = `place=${testPoint.lat},${testPoint.lng}&miles=10`;
const COUNT = 65;

let database: TestDatabase;
let setWithSymbolId: string;
let setWithoutSymbolId: string;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  await resetShops(database);
  await loadShops(database.db, testShops);

  const [withSym, withoutSym] = setsWithSymbols([symbolAddress("neo"), symbolAddress("missing")]);
  setWithSymbolId = (JSON.parse(withSym!) as { id: string }).id;
  setWithoutSymbolId = (JSON.parse(withoutSym!) as { id: string }).id;
  await loadSets(database, [withSym!, withoutSym!]);
  await database.rows(sql`INSERT INTO set_symbol (name, svg) VALUES ('neo', '<svg />')`);

  const printings = Array.from({ length: COUNT }, (_, index) => {
    const n = index + 1;
    const year = 1995 + (index % 30);
    const month = String((index % 12) + 1).padStart(2, "0");
    const day = String((index % 28) + 1).padStart(2, "0");
    const overrides: Record<string, unknown> = {
      collector_number: String(n),
      released_at: n === 60 ? "2099-01-01" : `${year}-${month}-${day}`,
      lang: n % 7 === 0 ? "ja" : "en",
      full_art: n % 5 === 0,
      set: n % 3 === 0 ? "t0" : n % 3 === 1 ? "t1" : "m11",
      ...(n % 3 === 0 && { set_id: setWithSymbolId }),
      ...(n % 3 === 1 && { set_id: setWithoutSymbolId }),
      ...(n % 11 === 0 ? { set_name: undefined } : { set_name: `Set ${n % 3}` }),
    };
    if (n === 12) {
      overrides.image_uris = null;
    } else if (n === 13) {
      overrides.image_uris = {
        thumb: "https://example.org/off-host.webp",
        grid: "https://example.org/off-host-grid.webp",
        display: "https://example.org/off-host-display.webp",
      };
    } else if (n === 14) {
      overrides.image_uris = null;
      overrides.card_faces = [
        {
          name: "Front",
          type_line: "Instant",
          oracle_text: "Deal 3 damage.",
          image_uris: {
            thumb: "https://cards.scryfall.io/thumb/front/14.webp",
            grid: "https://cards.scryfall.io/grid/front/14.webp",
            display: "https://cards.scryfall.io/display/front/14.webp",
          },
        },
        { name: "Back", type_line: "Instant", oracle_text: "Draw a card." },
      ];
    }
    return syntheticPrinting(n, overrides);
  });

  await loadPrintings(database, [
    ...printings,
    syntheticPrinting(201, { content_warning: true }),
    syntheticPrinting(202),
    syntheticPrinting(203, { oracle_id: OTHER_HIDDEN, content_warning: true }),
    ...criteriaLines.filter((line) => fixturePrinting(line).id === DELVER_ID),
    twoCardReversibleLine(),
  ]);
  await markMissing(database, [MISSING_ID]);

  // Stock a mix of printings across in-area, out-of-area, and unlisted shops (plus out-of-stock).
  await loadStock(database, [
    ...[3, 14, 27, 49, 55, 62].map((n) => ({
      shop: "test-downtown",
      scryfallId: syntheticId(n),
      shopPrice: "1.50",
    })),
    ...[3, 27, 50, 62].map((n) => ({
      shop: "test-midtown",
      scryfallId: syntheticId(n),
      shopPrice: "1.25",
    })),
    { shop: "test-midtown", scryfallId: syntheticId(51), quantity: 0 },
    { shop: "test-unlisted", scryfallId: syntheticId(52), shopPrice: "0.99" },
  ]);
});

afterAll(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await database.close();
});

async function askPrintings(cardKey: string, query = "", status = 200) {
  const request = new Request(`http://127.0.0.1/api/cards/${cardKey}/printings?${query}`);
  const { response, late } = await answerCardPrintings(database.db, request, { cardKey });
  expect(late).toBe(false);
  expect(response.status).toBe(status);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const body = inContract(
    "GET /api/cards/{cardKey}/printings",
    status,
    (await response.json()) as CardPrintingsResponse,
  );
  expect(body.ok).toBe(status === 200);
  return body;
}

async function paginateCardEndpoint(
  cardKey: string,
  pageSize: number,
  extra = "",
): Promise<{ pages: number; printings: PrintingSummary[] }> {
  const all: PrintingSummary[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const query = [`pageSize=${pageSize}`, extra, cursor ? `cursor=${cursor}` : ""]
      .filter(Boolean)
      .join("&");
    const { response } = await answerCard(
      database.db,
      new Request(`http://127.0.0.1/api/cards/${cardKey}?${query}`),
      { cardKey },
    );
    expect(response.status).toBe(200);
    const body = inContract(
      "GET /api/cards/{cardKey}",
      200,
      (await response.json()) as CardResponse,
    );
    if (!body.ok) throw new Error(body.refusal);
    all.push(...body.printings);
    cursor = body.nextCursor;
    pages++;
  } while (cursor);
  return { pages, printings: all };
}

describe("single-shot card printings endpoint", () => {
  it.each(["", AREA])(
    "matches multi-page /api/cards/{cardKey} cursor pagination across every field and order (%s)",
    async (areaQuery) => {
      const paged = await paginateCardEndpoint(
        BOLT,
        10,
        [areaQuery, "printingListings=none"].filter(Boolean).join("&"),
      );
      expect(paged.pages).toBe(7);
      expect(paged.printings).toHaveLength(COUNT);

      // Single-shot from the beginning (default pageSize=1000, printingListings=none).
      const whole = await askPrintings(BOLT, areaQuery);
      if (!whole.ok) throw new Error(whole.refusal);
      expect(whole.nextCursor).toBeNull();
      expect(whole.printings).toEqual(paged.printings);

      // Page 1 from /api/cards/{cardKey} (pageSize=48) + 1-shot remainder from /printings.
      const firstQuery = [areaQuery, "pageSize=48", "printingListings=none"]
        .filter(Boolean)
        .join("&");
      const firstRes = await answerCard(
        database.db,
        new Request(`http://127.0.0.1/api/cards/${BOLT}?${firstQuery}`),
        { cardKey: BOLT },
      );
      const first = (await firstRes.response.json()) as CardResponse;
      if (!first.ok) throw new Error(first.refusal);
      expect(first.printings).toHaveLength(48);
      expect(first.nextCursor).toBe(first.printings.at(-1)!.scryfallId);

      const remQuery = [
        areaQuery,
        `cursor=${first.nextCursor}`,
        "pageSize=1000",
        "printingListings=none",
      ]
        .filter(Boolean)
        .join("&");
      const remainder = await askPrintings(BOLT, remQuery);
      if (!remainder.ok) throw new Error(remainder.refusal);
      expect(remainder.nextCursor).toBeNull();
      expect([...first.printings, ...remainder.printings]).toEqual(paged.printings);

      // Sanity check key fields were actually exercised in the fixture.
      expect(
        whole.printings.some((p) => p.setSymbol?.startsWith("/api/set-symbols/neo.svg?v=")),
      ).toBe(true);
      expect(whole.printings.some((p) => p.setSymbol === null)).toBe(true);
      expect(whole.printings.some((p) => p.setName === null)).toBe(true);
      expect(whole.printings.some((p) => p.language === "ja")).toBe(true);
      expect(whole.printings.some((p) => p.thumbnail === null)).toBe(true);
      expect(
        whole.printings.some(
          (p) => p.thumbnail === "https://cards.scryfall.io/thumb/front/14.webp",
        ),
      ).toBe(true);
      expect(whole.printings.some((p) => p.shopCount > 0)).toBe(true);
    },
  );

  it("matches /api/cards/{cardKey} when printingListings=all is requested", async () => {
    const paged = await paginateCardEndpoint(BOLT, 48, "printingListings=all");
    const first = await askPrintings(BOLT, "pageSize=48&printingListings=all");
    if (!first.ok) throw new Error(first.refusal);
    expect(first.nextCursor).not.toBeNull();
    const second = await askPrintings(
      BOLT,
      `pageSize=48&printingListings=all&cursor=${first.nextCursor}`,
    );
    if (!second.ok) throw new Error(second.refusal);
    expect(second.nextCursor).toBeNull();
    expect([...first.printings, ...second.printings]).toEqual(paged.printings);
  });

  it("handles transform cards and reversible cards without an oracle ID", async () => {
    const delverRes = await answerCard(database.db, new Request("http://127.0.0.1/api/printings"), {
      printingId: DELVER_ID,
    });
    const delverCard = (await delverRes.response.json()) as CardResponse;
    if (!delverCard.ok) throw new Error(delverCard.refusal);
    for (const cardKey of [delverCard.card.cardKey, TWO_CARD_REVERSIBLE_ID]) {
      const fromCard = await paginateCardEndpoint(cardKey, 48, "printingListings=none");
      const fromPrintings = await askPrintings(cardKey);
      if (!fromPrintings.ok) throw new Error(fromPrintings.refusal);
      expect(fromPrintings.nextCursor).toBeNull();
      expect(fromPrintings.printings).toEqual(fromCard.printings);
    }
  });

  it("matches readCardPage across unbackfilled card_printing_image rows, null image_spec, and renamed sets", async () => {
    await database.db
      .transaction(async (tx) => {
        // Simulate unbackfilled rows, a NULL image_spec row, and a set renamed in card_set
        // independently of card_printing.data->>'set_name'.
        await tx.execute(sql`
        DELETE FROM card_printing_image
        WHERE scryfall_id IN (${syntheticId(1)}::uuid, ${syntheticId(14)}::uuid)
      `);
        await tx.execute(sql`
        UPDATE card_printing_image SET image_spec = NULL
        WHERE scryfall_id = ${syntheticId(3)}::uuid
      `);
        await tx.execute(sql`
          UPDATE card_set SET data = jsonb_set(data, '{name}', '"Renamed In Set Table"')
          WHERE scryfall_id = ${setWithSymbolId}::uuid
        `);

        const paged: PrintingSummary[] = [];
        let cursor: string | null = null;
        do {
          const query = ["pageSize=24", "printingListings=none", cursor ? `cursor=${cursor}` : ""]
            .filter(Boolean)
            .join("&");
          const { response } = await answerCard(
            tx,
            new Request(`http://127.0.0.1/api/cards/${BOLT}?${query}`),
            { cardKey: BOLT },
          );
          const body = (await response.json()) as CardResponse;
          if (!body.ok) throw new Error(body.refusal);
          paged.push(...body.printings);
          cursor = body.nextCursor;
        } while (cursor);

        const { response: oneShotRes } = await answerCardPrintings(
          tx,
          new Request(`http://127.0.0.1/api/cards/${BOLT}/printings?pageSize=1000`),
          { cardKey: BOLT },
        );
        const oneShot = (await oneShotRes.json()) as CardPrintingsResponse;
        if (!oneShot.ok) throw new Error(oneShot.refusal);
        expect(oneShot.nextCursor).toBeNull();
        expect(oneShot.printings).toEqual(paged);

        // Verify setName stays from printing data / card_printing_image rather than renamed card_set.
        const renamedSetEntry = oneShot.printings.find((p) => p.scryfallId === syntheticId(3));
        expect(renamedSetEntry?.setName).toBe("Set 0");
        expect(renamedSetEntry?.setSymbol).toMatch(/^\/api\/set-symbols\/neo\.svg\?v=/);
        // Roll back the simulated mutations so subsequent tests see the clean fixture.
        throw new Error("rollback-after-check");
      })
      .catch((error: unknown) => {
        if (!(error instanceof Error) || error.message !== "rollback-after-check") throw error;
      });
  });

  it("keeps /api/cards/{cardKey} backwards-compatible with pageSize 1..48", async () => {
    const okRes = await answerCard(
      database.db,
      new Request(`http://127.0.0.1/api/cards/${BOLT}?pageSize=48`),
      { cardKey: BOLT },
    );
    expect(okRes.response.status).toBe(200);
    const overRes = await answerCard(
      database.db,
      new Request(`http://127.0.0.1/api/cards/${BOLT}?pageSize=49`),
      { cardKey: BOLT },
    );
    expect(overRes.response.status).toBe(400);
    expect(await overRes.response.json()).toHaveProperty("refusal", "bad-request");
  });

  it.each([HIDDEN_ID, MISSING_ID, OTHER_HIDDEN, syntheticId(999)])(
    "returns 404 not-found for hidden or unknown card %s",
    async (id) => {
      expect(await askPrintings(id, "", 404)).toHaveProperty("refusal", "not-found");
      expect(await askPrintings(id, `cursor=${syntheticId(1)}`, 404)).toHaveProperty(
        "refusal",
        "not-found",
      );
    },
  );

  it("rejects invalid IDs, page sizes, printingListings, and areas", async () => {
    for (const query of [
      "pageSize=0",
      "pageSize=1001",
      "pageSize=1.5",
      "pageSize=10&pageSize=20",
      "pageSize=49&printingListings=all",
      "printingListings=",
      "printingListings=compact",
      "printingListings=none&printingListings=all",
      "place=0,0",
      "miles=10",
    ]) {
      expect(await askPrintings(BOLT, query, 400), query).toHaveProperty("refusal", "bad-request");
    }
    expect(await askPrintings("not-a-uuid", "", 400)).toHaveProperty("refusal", "bad-request");
  });

  it("rejects malformed, unrelated, hidden, missing, and end-of-list cursors", async () => {
    const whole = await askPrintings(BOLT);
    if (!whole.ok) throw new Error(whole.refusal);
    const lastId = whole.printings.at(-1)!.scryfallId;
    for (const cursor of [
      "",
      "bad",
      HIDDEN_ID,
      MISSING_ID,
      DELVER_ID,
      syntheticId(999),
      lastId,
      `${syntheticId(1)}&cursor=${syntheticId(2)}`,
    ]) {
      expect(await askPrintings(BOLT, `cursor=${cursor}`, 400), cursor).toHaveProperty(
        "refusal",
        "invalid-cursor",
      );
    }
  });

  it("returns 503 timed-out with Retry-After when out of time", async () => {
    const { response, late } = await answerCardPrintings(
      database.db,
      new Request(`http://127.0.0.1/api/cards/${BOLT}/printings`),
      { cardKey: BOLT },
      0,
    );
    expect(late).toBe(true);
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("1");
    expect(
      inContract(
        "GET /api/cards/{cardKey}/printings",
        503,
        (await response.json()) as CardPrintingsResponse,
      ),
    ).toMatchObject({ ok: false, refusal: "timed-out", retryAfterSeconds: 1 });
  });
});

describe.runIf(hasRealPostgres)("card printings cancellation in Postgres", () => {
  afterAll(() => closeDbs());

  it("cancels in-flight statements when clients abort and serves subsequent requests", async () => {
    const cards = getDb("cards");
    const ask = (signal?: AbortSignal) =>
      answerCardPrintings(
        cards,
        new Request(`http://127.0.0.1/api/cards/${BOLT}/printings?pageSize=1000`, { signal }),
        { cardKey: BOLT },
      );
    const statuses = async (answers: ReturnType<typeof ask>[]) =>
      (await Promise.all(answers)).map(({ response }) => response.status);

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
        expect(await waitingOnLock(other)).toEqual([]);
      });
      expect(await statuses([ask(), ask(), ask(), ask()])).toEqual([200, 200, 200, 200]);
    } finally {
      await other.end();
    }
  });
});
