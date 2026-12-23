import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { answerCard } from "@/db/card-endpoint";
import { answerGo } from "@/db/go-endpoint";
import { answerSearch } from "@/db/search/search-endpoint";
import { answerShops } from "@/db/shops-endpoint";
import { loadShops } from "@/db/shops";
import { writeShopStock } from "@/db/stock";
import { RESPONSES } from "@/lib/contract";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import { BUSY_SECONDS, REFUSAL_STATUS, refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";
import { apiBin } from "@/tools/api-paths";
import { contractTypes, PUBLISHED } from "@/tools/contract-types";
import type { CardFound, SearchFound } from "@localcardboard/contracts";
import { inContract } from "./contract-check";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { ids, line as printingLine, syntheticId, syntheticPrinting } from "./scryfall-fixtures";
import { importSnapshot, printingId, searchLine, setListLines, testShops } from "./search-fixtures";

type Route = keyof typeof RESPONSES;

describe("the published contract", () => {
  it("leaves a busy deck link to the player in both client guides", () => {
    for (const file of ["../../docs/api/README.md", PUBLISHED]) {
      expect(readFileSync(file, "utf8"), file).toContain(
        "Only the player can retry a deck link, even after a busy reply.",
      );
    }
  });

  it("is the file the schemas generate", () => {
    expect(readFileSync(PUBLISHED, "utf8"), "run npm run contract:types").toBe(contractTypes());
  });

  // Starts the TypeScript compiler: about 3 s in CI, and longer while other test files
  // share its CPUs.
  it("typechecks with the example client in a folder that holds nothing else", () => {
    const folder = mkdtempSync(join(tmpdir(), "lcb-contract-"));
    try {
      for (const file of ["contract.ts", "card-trip.ts"]) {
        copyFileSync(`../../docs/api/${file}`, join(folder, file));
      }
      const compilerOptions = {
        target: "ES2023",
        module: "preserve",
        moduleResolution: "bundler",
        strict: true,
        noUncheckedIndexedAccess: true,
        noEmit: true,
        types: ["node"],
        typeRoots: [resolve("node_modules/@types"), resolve("../../node_modules/@types")],
      };
      writeFileSync(join(folder, "tsconfig.json"), JSON.stringify({ compilerOptions }));
      const tsc = spawnSync(apiBin("tsc"), ["-p", folder], {
        encoding: "utf8",
      });
      expect({ output: tsc.stdout + tsc.stderr, status: tsc.status, error: tsc.error }).toEqual({
        output: "",
        status: 0,
        error: undefined,
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 30_000);

  function refusalsIn(schema: unknown): string[] {
    if (typeof schema !== "object" || schema === null) return [];
    const { properties } = schema as {
      properties?: { refusal?: { const?: string; enum?: string[] } };
    };
    const { const: one, enum: several = [] } = properties?.refusal ?? {};
    return [...(one ? [one] : []), ...several, ...Object.values(schema).flatMap(refusalsIn)];
  }

  function* sentRefusals() {
    for (const [route, replies] of Object.entries(RESPONSES)) {
      for (const [status, schema] of Object.entries<z.ZodType>(replies)) {
        for (const refusal of refusalsIn(z.toJSONSchema(schema))) {
          yield { route: route as Route, refusal, status: Number(status) };
        }
      }
    }
  }
  const statuses: Record<string, number> = REFUSAL_STATUS;

  it("gives each refusal the one status the status table gives it, on every route", () => {
    const sent = [...sentRefusals()];
    for (const each of sent) expect(each).toEqual({ ...each, status: statuses[each.refusal] });
    expect([...new Set(sent.map((each) => each.refusal))].sort()).toEqual(
      Object.keys(REFUSAL_STATUS).sort(),
    );
  });

  const GUIDE_NAME: Record<Route, string> = {
    "GET /api/suggest": "suggestions",
    "GET /api/search": "search",
    "GET /api/cards/{cardKey}": "cards",
    "GET /api/printings/{printingId}": "printings",
    "GET /api/shops": "shops",
    "POST /api/places": "places",
    "POST /api/deck": "deck",
    "GET /api/go": "shop link",
  };

  it("lists each refusal in the guide under the status and the routes that send it", () => {
    const guide = readFileSync("../../docs/api/README.md", "utf8");
    const rows = guide.matchAll(/^\| (\d{3}) \| (`[^|]+`) \| ([^|]+) \|/gm);
    const listed = [...rows].flatMap(([, status, codes, routes]) =>
      codes!
        .split(", ")
        .map((code) => [code.replaceAll("`", ""), `${status}: ${routes!.toLowerCase()}`]),
    );
    const routes: Record<string, string[]> = {};
    for (const { route, refusal } of sentRefusals())
      (routes[refusal] ??= []).push(GUIDE_NAME[route]);
    expect(Object.fromEntries(listed)).toEqual(
      Object.fromEntries(
        Object.entries(routes).map(([refusal, names]) => [
          refusal,
          `${statuses[refusal]}: ${names.join(", ")}`,
        ]),
      ),
    );
  });
});

describe("real replies on development stock", () => {
  const cardKey = "4457ed35-7c10-48c8-9776-456485fdf070";
  const [first, second] = [syntheticId(1), syntheticId(2)];
  const area = { place: { lat: 36.154, lng: -95.9928 }, miles: 10 };
  const AREA_QUERY = `place=${area.place.lat},${area.place.lng}&miles=${area.miles}`;
  const MADE_UP = "test-downtown";
  const REAL = "test-midtown";
  let database: TestDatabase;

  beforeAll(async () => {
    database = await openTestDatabase();
    await resetScryfall(database);
    await importSnapshot(database, {
      sets: setListLines,
      printings: [
        syntheticPrinting(1, { released_at: "2024-01-01" }),
        syntheticPrinting(2, { released_at: "2022-01-01", image_uris: null }),
        syntheticPrinting(3, {
          name: "Wrong Bolt",
          oracle_id: syntheticId(33),
          image_uris: {
            thumb: "https://cards.scryfall.io/thumb.webp",
            grid: "https://cards.scryfall.io.example.org/grid.webp",
            display: "https://cards.scryfall.io/display.webp",
          },
        }),
        printingLine(ids.transform),
        searchLine("Fire // Ice", "dmr"),
      ],
    });
    await resetShops(database);
    await loadShops(database.db, testShops);
    const line = { finish: "nonfoil", condition: "near_mint", lang: "en", quantity: 4 } as const;
    // The made-up shop holds two printings at one price: a tied offer.
    for (const [shop, source, shopPrice] of [
      [MADE_UP, "made-up", "0.98"],
      [REAL, "a-file", "1.25"],
    ] as const) {
      await writeShopStock(database.db, {
        shop,
        source,
        arrivedAt: new Date(),
        lines: [first, second].map((scryfallId) => ({ ...line, scryfallId, shopPrice })),
      });
    }
  });
  afterAll(resetDeckSubmissions);
  afterAll(() => database.close());

  async function reply<Body>(route: Route, { response }: Answer): Promise<Body> {
    return inContract(route, response.status, (await response.json()) as Body);
  }
  const get = (path: string) => new Request(`http://localhost/api/${path}`);
  const q = '!"Lightning Bolt"';
  const quote = new URLSearchParams({ printing: first, q, shop: MADE_UP, price: "0.98" });

  type Linked = { goPath: string; madeUp?: true };
  type Shop<Line> = { slug: string; goPath: string; madeUpStock?: true; lines: Line[] };
  const replies = async () => ({
    shops: await reply<{ shops: Shop<never>[] }>(
      "GET /api/shops",
      await answerShops(database.db, get(`shops?${AREA_QUERY}`), new Date()),
    ),
    search: await reply<{ cards: { printing: { scryfallId: string }; shops: Shop<never>[] }[] }>(
      "GET /api/search",
      await answerSearch(database.db, get(`search?${AREA_QUERY}&q=${encodeURIComponent(q)}`)),
    ),
    card: await reply<{
      printing: { scryfallId: string };
      printings: ({ listings: { shop: string; madeUp?: true }[] } & Record<string, unknown>)[];
      shops: Shop<Linked & { shopPrice: unknown }>[];
      offer: { matches: (Linked & { scryfallId: string })[] };
    }>(
      "GET /api/cards/{cardKey}",
      await answerCard(database.db, get(`cards/${cardKey}?${AREA_QUERY}&${quote}`), { cardKey }),
    ),
    deck: await reply<{
      shops: {
        shop: { slug: string };
        goPath: string;
        pricedSubtotal: string;
        needs: { lines: (Linked & { scryfallId: string })[] }[];
      }[];
    }>(
      "POST /api/deck",
      await answerDeck(
        () => database.db,
        new Request("http://localhost/api/deck", {
          method: "POST",
          body: JSON.stringify({ list: "5 Lightning Bolt", area }),
        }),
      ),
    ),
  });

  async function findPrintings(text: string) {
    const search = await reply<SearchFound>(
      "GET /api/search",
      await answerSearch(database.db, get(`search?q=${encodeURIComponent(text)}`)),
    );
    return search.cards.map(({ printing }) => printing);
  }

  it("gives the pictured printing's images in face order, even on a back name match", async () => {
    const shared = printingId("Fire // Ice", "dmr");
    for (const [text, id, faces] of [
      ['!"Lightning Bolt" set:m11', first, ["Lightning Bolt"]],
      [
        "insectile aberration set:isd",
        ids.transform,
        ["Delver of Secrets", "Insectile Aberration"],
      ],
      ['!"Fire // Ice" set:dmr', shared, ["Fire // Ice"]],
    ] as const) {
      const results = await findPrintings(`${text} include:unstocked`);
      const card = await reply<CardFound>(
        "GET /api/printings/{printingId}",
        await answerCard(database.db, get(`printings/${id}`), { printingId: id }),
      );
      expect(results).toMatchObject([
        { scryfallId: id, images: faces.map((name, face) => ({ face, name })) },
      ]);
      expect(results[0]!.images).toEqual(card.printing.images);
    }
  });

  it("returns an empty list for missing or off-host pictures", async () => {
    const results = await findPrintings("bolt unique:prints include:unstocked");
    const pictures = new Map(results.map(({ scryfallId, images }) => [scryfallId, images]));
    expect(pictures.get(first)).toHaveLength(1);
    expect(pictures.get(second)).toEqual([]);
    expect(pictures.get(syntheticId(3))).toEqual([]);
  });

  it("marks every made-up line and shop, and leaves the key off a shop's real stock", async () => {
    const { shops, search, card, deck } = await replies();
    const bySlug = <S extends { slug: string }>(list: S[], slug: string) =>
      list.find((shop) => shop.slug === slug)!;
    expect(bySlug(shops.shops, MADE_UP).madeUpStock).toBe(true);
    expect(bySlug(shops.shops, REAL)).not.toHaveProperty("madeUpStock");
    expect(bySlug(card.shops, MADE_UP).lines.map((line) => line.madeUp)).toEqual([true]);
    expect(bySlug(card.shops, REAL).lines[0]).not.toHaveProperty("madeUp");
    for (const { listings } of card.printings) {
      expect(listings.map(({ shop, madeUp }) => [shop, madeUp])).toEqual([
        [MADE_UP, true],
        [REAL, undefined],
      ]);
    }
    expect(card.offer.matches.map((match) => match.madeUp)).toEqual([true, true]);
    const taken = (slug: string) =>
      deck.shops.find(({ shop }) => shop.slug === slug)!.needs.flatMap((need) => need.lines);
    expect(taken(MADE_UP).map((line) => line.madeUp)).toEqual([true, true]);
    for (const line of taken(REAL)) expect(line).not.toHaveProperty("madeUp");
    // A search result adds up a shop's lines, so it carries no marker. The shop list does.
    expect(JSON.stringify(search)).not.toContain("madeUp");
  });

  it("gives a complete shop link wherever the page and the printing are known", async () => {
    const { shops, search, card, deck } = await replies();
    const link = (shop: string, from: string, printing?: string) =>
      `/api/go?${new URLSearchParams({ shop, from, ...(printing && { printing }) })}`;
    expect(shops.shops.map((shop) => shop.goPath)).toEqual([
      link(MADE_UP, "shop"),
      link(REAL, "shop"),
    ]);
    const [found] = search.cards;
    expect(found!.shops.map((shop) => shop.goPath)).toEqual([
      link(MADE_UP, "search", found!.printing.scryfallId),
      link(REAL, "search", found!.printing.scryfallId),
    ]);
    expect(card.printing.scryfallId).toBe(first);
    expect(card.shops.map((shop) => shop.goPath)).toEqual([
      link(MADE_UP, "card", first),
      link(REAL, "card", first),
    ]);
    expect(card.offer.matches.map((match) => match.goPath)).toEqual([
      link(MADE_UP, "card", first),
      link(MADE_UP, "card", second),
    ]);
    const [cover] = deck.shops;
    expect(cover!.goPath).toBe(link(cover!.shop.slug, "deck"));
    for (const line of cover!.needs.flatMap((need) => need.lines)) {
      expect(line.goPath).toBe(link(cover!.shop.slug, "deck", line.scryfallId));
    }
  });

  it("counts a followed link for the page and the printing it names", async () => {
    const { card, deck } = await replies();
    const follow = async (goPath: string) => {
      const request = new Request(`http://localhost${goPath}`, {
        headers: { "User-Agent": "ContractTest/1" },
      });
      expect((await answerGo(database.db, request)).response.status).toBe(302);
    };
    await follow(card.offer.matches[1]!.goPath);
    await follow(deck.shops[0]!.goPath);
    expect(
      await database.rows(sql`
        SELECT slug, page, scryfall_id FROM shop_click JOIN shop ON shop.id = shop_click.shop_id
        ORDER BY page`),
    ).toEqual([
      { slug: MADE_UP, page: "card", scryfall_id: second },
      { slug: deck.shops[0]!.shop.slug, page: "deck", scryfall_id: null },
    ]);
  });

  it("lets the status say who acts next: the player at 200, the client at 400, a wait at 503", async () => {
    const search = async (query: string, timeLimitMs?: number) => {
      const answer = await answerSearch(database.db, get(`search?${query}`), timeLimitMs);
      const { refusal } = await reply<{ refusal: string }>("GET /api/search", answer);
      return { status: answer.response.status, refusal };
    };
    expect(await search("q=")).toEqual({ status: 200, refusal: "empty" });
    expect(await search("q=%28")).toEqual({ status: 200, refusal: "unpaired-bracket" });
    expect(await search("q=bolt", 0)).toEqual({ status: 200, refusal: "too-slow" });
    expect(await search("q=bolt&page=0")).toEqual({ status: 400, refusal: "bad-request" });

    const busy = refuse({
      refusal: "busy",
      message: "Try again.",
      retryAfterSeconds: BUSY_SECONDS,
    });
    expect(busy.response.status).toBe(503);
    expect(busy.response.headers.get("Retry-After")).toBe("1");
    for (const route of [
      "GET /api/search",
      "GET /api/cards/{cardKey}",
      "POST /api/deck",
    ] as const) {
      expect(inContract(route, 503, await busy.response.clone().json())).toMatchObject({
        retryAfterSeconds: 1,
      });
    }
  });

  it("refuses a missing shop link with a body the contract lists", async () => {
    const answer = await answerGo(database.db, get("go?shop=no-such-shop&from=shop"));
    expect(await reply("GET /api/go", answer)).toMatchObject({ ok: false, refusal: "not-found" });
    expect(answer.response.status).toBe(404);
  });

  it.each(["0.00", "0.98", "18.55", "99999999.99", "90209699990979.03"])(
    "takes %s as money",
    async (amount) => {
      const { card, deck } = await replies();
      card.shops[0]!.lines[0]!.shopPrice = amount;
      deck.shops[0]!.pricedSubtotal = amount;
      expect(inContract("GET /api/cards/{cardKey}", 200, card)).toBe(card);
      expect(inContract("POST /api/deck", 200, deck)).toBe(deck);
    },
  );

  it.each([77, 0.98, "77", "0.9", "1.234", "01.00", "-1.00", "1,00", " 1.00", ""])(
    "refuses %j as money",
    async (amount) => {
      const { card } = await replies();
      card.shops[0]!.lines[0]!.shopPrice = amount;
      expect(() => inContract("GET /api/cards/{cardKey}", 200, card)).toThrow(/shopPrice/);
    },
  );

  it("fails a reply that drifts from the contract", async () => {
    const { card } = await replies();
    const route = "GET /api/cards/{cardKey}";
    expect(inContract(route, 200, card)).toBe(card);
    const { shopCount, ...summary } = card.printings[0]!;
    const drifted = [
      { ...card, printings: [{ ...summary, shops: shopCount }] },
      { ...card, addedLater: true },
      { ...card, offer: { ...card.offer, matches: [] } },
    ];
    for (const body of drifted) expect(() => inContract(route, 200, body)).toThrow(/outside/);
    expect(() => inContract(route, 404, card)).toThrow(/outside/);
    expect(() => inContract(route, 418, card)).toThrow(/no 418 reply/);
  });
});
