import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { answerSearch } from "@/db/search/search-endpoint";
import { loadShops } from "@/db/shops";
import { writeShopStock } from "@/db/stock";
import type { CardResponse, SearchResponse } from "@/lib/contract";
import { inContract } from "./contract-check";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { syntheticId, syntheticPrinting } from "./scryfall-fixtures";
import { importSnapshot, loadStock, setListLines, testShops } from "./search-fixtures";

const cardKey = "4457ed35-7c10-48c8-9776-456485fdf070";
// Newest first: with no stock to prefer, the card opens on the first of these.
const [newest, newer, older, oldest] = [1, 2, 3, 4].map(syntheticId) as [
  string,
  string,
  string,
  string,
];
// Downtown and Midtown are inside this area. Oklahoma City is outside it.
const AREA_QUERY = "place=36.154,-95.9928&miles=10";
let database: TestDatabase;

async function importPrintings(extra: string[] = []) {
  await resetScryfall(database);
  await importSnapshot(database, {
    sets: setListLines,
    printings: [
      ...[2024, 2022, 2020, 2018].map((year, i) =>
        syntheticPrinting(i + 1, { released_at: `${year}-01-01`, finishes: ["nonfoil", "foil"] }),
      ),
      ...extra,
    ],
  });
}

beforeAll(async () => {
  database = await openTestDatabase();
  await importPrintings();
});
beforeEach(async () => {
  await resetShops(database);
  await loadShops(database.db, testShops);
});
afterAll(() => database.close());

async function open(
  query = AREA_QUERY,
  path: { cardKey: string } | { printingId: string } = { cardKey },
) {
  const request = new Request(`http://localhost/?${query}`);
  const { response } = await answerCard(database.db, request, path);
  const route = "cardKey" in path ? "GET /api/cards/{cardKey}" : "GET /api/printings/{printingId}";
  const body = inContract(route, response.status, (await response.json()) as CardResponse);
  if (!body.ok) throw new Error(body.refusal);
  return {
    printing: body.printing.scryfallId,
    listed: body.printings.map((p) => p.scryfallId),
    shops: body.shops.map((shop) => shop.slug),
    coverage: body.coverage.status,
    nextCursor: body.nextCursor,
  };
}

async function pictured(q: string, area = AREA_QUERY) {
  const request = new Request(`http://localhost/api/search?${area}&q=${encodeURIComponent(q)}`);
  const { response } = await answerSearch(database.db, request);
  const body = inContract(
    "GET /api/search",
    response.status,
    (await response.json()) as SearchResponse,
  );
  if (!body.ok) throw new Error(body.refusal);
  return body.cards.find((card) => card.cardKey === cardKey)?.printing.scryfallId;
}

const EXACT = '!"Lightning Bolt"';
const all = [newest, newer, older, oldest];

it("opens the usual printing while stock is unknown or every shop reported none", async () => {
  expect(await open()).toEqual({
    printing: newest,
    listed: all,
    shops: [],
    coverage: "unknown",
    nextCursor: null,
  });
  for (const shop of ["test-downtown", "test-midtown"]) {
    await writeShopStock(database.db, { shop, source: "test", arrivedAt: new Date(), lines: [] });
  }
  expect(await open()).toMatchObject({ printing: newest, listed: all, coverage: "all-reported" });
});

it("opens the one printing a counted shop has, as the search pictures it", async () => {
  await loadStock(database, [{ shop: "test-midtown", scryfallId: older }]);
  expect(await open()).toMatchObject({
    printing: older,
    listed: [older, newest, newer, oldest],
    shops: ["test-midtown"],
  });
  expect(await pictured(EXACT)).toBe(older);
  expect(await pictured("lightning bolt")).toBe(older);
});

it("opens the first stocked printing in the usual order when several are in stock", async () => {
  await loadStock(database, [
    { shop: "test-midtown", scryfallId: oldest },
    { shop: "test-downtown", scryfallId: newer },
    { shop: "test-midtown", scryfallId: older, quantity: null },
  ]);
  expect(await open()).toMatchObject({
    printing: newer,
    listed: [newer, older, oldest, newest],
    shops: ["test-downtown"],
  });
  expect(await pictured(EXACT)).toBe(newer);
});

it("follows the stock as it changes, back to the usual printing when the last copy goes", async () => {
  await loadStock(database, [
    { shop: "test-downtown", scryfallId: newer },
    { shop: "test-midtown", scryfallId: oldest },
  ]);
  expect((await open()).printing).toBe(newer);
  await loadStock(database, [{ shop: "test-downtown", scryfallId: newer, quantity: 0 }]);
  expect(await open()).toMatchObject({ printing: oldest, shops: ["test-midtown"] });
  expect(await pictured(EXACT)).toBe(oldest);
  await loadStock(database, [
    { shop: "test-midtown", scryfallId: oldest, quantity: null, inStock: false },
  ]);
  expect(await open()).toMatchObject({ printing: newest, listed: all, shops: [] });
  expect(await pictured(`${EXACT} include:unstocked`)).toBe(newest);
});

it("counts only listed shops inside the area the request gives", async () => {
  await loadStock(database, [
    { shop: "test-oklahoma-city", scryfallId: older },
    { shop: "test-unlisted", scryfallId: oldest },
  ]);
  expect(await open()).toMatchObject({ printing: newest, listed: all, shops: [] });
  expect(await open("")).toMatchObject({ printing: older, shops: ["test-oklahoma-city"] });
  expect(await pictured(EXACT, "")).toBe(older);
});

it("keeps a filtered search's picture apart from the card's own choice", async () => {
  await loadStock(database, [
    { shop: "test-downtown", scryfallId: newer },
    { shop: "test-midtown", scryfallId: oldest, finish: "foil" },
  ]);
  expect(await pictured(`${EXACT} is:foil`)).toBe(oldest);
  expect((await open()).printing).toBe(newer);
  expect(await open(`${AREA_QUERY}&printing=${oldest}`)).toMatchObject({
    printing: oldest,
    shops: ["test-midtown"],
  });
});

it("keeps an explicit printing, in stock or not, even off the page of printings", async () => {
  await loadStock(database, [{ shop: "test-downtown", scryfallId: newer }]);
  for (const chosen of [oldest, newest]) {
    const page = { listed: [newer], nextCursor: newer };
    const picked = { printing: chosen, shops: [], ...page };
    expect(await open(`${AREA_QUERY}&pageSize=1&printing=${chosen}`)).toMatchObject(picked);
    expect(await open(`${AREA_QUERY}&pageSize=1`, { printingId: chosen })).toMatchObject(picked);
  }
  expect(await open(`${AREA_QUERY}&pageSize=1`)).toMatchObject({
    printing: newer,
    listed: [newer],
  });
});

it("continues a list of printings after stock changes, and restarts when its cursor is gone", async () => {
  const shown = { printingId: newest };
  const page = (cursor?: string) =>
    open(`${AREA_QUERY}&pageSize=2${cursor ? `&cursor=${cursor}` : ""}`, shown);
  expect(await page()).toMatchObject({
    printing: newest,
    listed: [newest, newer],
    nextCursor: newer,
  });

  // Stock moves a printing ahead of the cursor: the rest of the list leaves it out.
  await loadStock(database, [{ shop: "test-downtown", scryfallId: oldest }]);
  expect(await page(newer)).toMatchObject({ printing: newest, listed: [older], nextCursor: null });
  expect(await page()).toMatchObject({ listed: [oldest, newest], nextCursor: newest });

  // Withdrawn stock moves it behind the cursor: the rest of the list repeats it.
  await loadStock(database, [{ shop: "test-downtown", scryfallId: oldest, quantity: 0 }]);
  expect(await page(newest)).toMatchObject({ listed: [newer, older], nextCursor: older });
  expect(await page(older)).toMatchObject({ listed: [oldest], nextCursor: null });

  // The card route chooses afresh on each request, so a list continued there can change picture.
  await loadStock(database, [{ shop: "test-downtown", scryfallId: older }]);
  expect(await open(`${AREA_QUERY}&pageSize=2&cursor=${newest}`)).toMatchObject({
    printing: older,
  });

  const gone = new Request(`http://localhost/?${AREA_QUERY}&cursor=${syntheticId(99)}`);
  const { response } = await answerCard(database.db, gone, shown);
  expect(
    inContract("GET /api/printings/{printingId}", response.status, await response.json()),
  ).toEqual({
    ok: false,
    refusal: "invalid-cursor",
    message: "This cursor no longer points into the card's printings. Start again without it.",
  });
  expect(await page()).toMatchObject({ printing: newest, listed: [older, newest] });
});

it("opens a stocked printing that a plain search leaves out as an extra", async () => {
  const extra = syntheticId(5);
  const artSeries = { set: "aecl", set_id: "dc87145e-8510-47bf-989f-330b6156ea8c" };
  await importPrintings([syntheticPrinting(5, { ...artSeries, released_at: "2016-01-01" })]);
  try {
    await loadShops(database.db, testShops);
    await loadStock(database, [{ shop: "test-midtown", scryfallId: extra }]);
    expect(await open()).toMatchObject({
      printing: extra,
      listed: [extra, ...all],
      shops: ["test-midtown"],
    });
    expect(await pictured("lightning bolt")).toBeUndefined();
    expect(await pictured("lightning bolt include:extras")).toBe(extra);
  } finally {
    await importPrintings();
  }
});

it("matches full-page order and cursors on pageSize=1 across stocked, unstocked, area and 409 paths", async () => {
  const singleKey = "00000000-0000-4000-8000-000000000501";
  const singleId = syntheticId(51);
  const hiddenId = syntheticId(52);
  await importPrintings([
    syntheticPrinting(51, { oracle_id: singleKey, name: "Solo Card" }),
    syntheticPrinting(52, { content_warning: true }),
  ]);
  try {
    await loadShops(database.db, testShops);
    // Partial stock: 1 of 4 printings stocked in area, another only outside area.
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: older, shopPrice: "2.50" },
      { shop: "test-oklahoma-city", scryfallId: oldest, shopPrice: "1.25" },
    ]);

    const readJson = async (
      path: { cardKey: string } | { printingId: string },
      query: string,
      status = 200,
    ) => {
      const { response } = await answerCard(
        database.db,
        new Request(`http://localhost/?${query}`),
        path,
      );
      expect(response.status).toBe(status);
      const route =
        "cardKey" in path ? "GET /api/cards/{cardKey}" : "GET /api/printings/{printingId}";
      return inContract(route, status, (await response.json()) as CardResponse);
    };

    for (const areaQuery of ["", AREA_QUERY, "place=0,0&miles=1"]) {
      const prefix = areaQuery ? `${areaQuery}&` : "";
      for (const chosen of [newest, older, oldest]) {
        const full = await readJson({ cardKey }, `${prefix}printing=${chosen}&pageSize=48`);
        const one = await readJson({ cardKey }, `${prefix}printing=${chosen}&pageSize=1`);
        const byPrinting = await readJson({ printingId: chosen }, `${prefix}pageSize=1`);
        if (!full.ok || !one.ok || !byPrinting.ok) throw new Error("expected 200");
        expect(one).toEqual({
          ...full,
          printings: full.printings.slice(0, 1),
          nextCursor: full.printings[0]!.scryfallId,
        });
        expect(byPrinting).toEqual(one);

        // Following pageSize=1's nextCursor yields the exact remaining printings in full's order.
        const rest = await readJson(
          { cardKey },
          `${prefix}printing=${chosen}&pageSize=48&cursor=${one.nextCursor}`,
        );
        if (!rest.ok) throw new Error(rest.refusal);
        expect(rest.printings).toEqual(full.printings.slice(1));
        expect(rest.nextCursor).toBeNull();
      }

      // Unavailable printings (wrong card, hidden, unknown) still return page 1 and nextCursor.
      for (const badId of [singleId, hiddenId, syntheticId(99)]) {
        const fullRefusal = await readJson(
          { cardKey },
          `${prefix}printing=${badId}&pageSize=48`,
          409,
        );
        const oneRefusal = await readJson(
          { cardKey },
          `${prefix}printing=${badId}&pageSize=1`,
          409,
        );
        if (fullRefusal.ok || oneRefusal.ok) throw new Error("expected 409");
        expect(oneRefusal).toEqual({
          ...fullRefusal,
          printings:
            fullRefusal.refusal === "printing-unavailable" ? fullRefusal.printings.slice(0, 1) : [],
          nextCursor:
            fullRefusal.refusal === "printing-unavailable"
              ? fullRefusal.printings[0]!.scryfallId
              : null,
        });
      }

      // Single-printing card has nextCursor: null on pageSize=1.
      const soloFull = await readJson(
        { cardKey: singleKey },
        `${prefix}printing=${singleId}&pageSize=48`,
      );
      const soloOne = await readJson(
        { cardKey: singleKey },
        `${prefix}printing=${singleId}&pageSize=1`,
      );
      expect(soloOne).toEqual(soloFull);
      if (!soloOne.ok) throw new Error(soloOne.refusal);
      expect(soloOne.nextCursor).toBeNull();
    }
  } finally {
    await importPrintings();
  }
});
