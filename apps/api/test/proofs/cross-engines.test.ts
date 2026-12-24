import { readdirSync, readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import fc from "fast-check";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadCard } from "../../../web/app/card-details/load";
import { answerOrRefuse } from "@/app/api/daemon-failure";
import { answerCard } from "@/db/card-endpoint";
import { answerGo, goPath } from "@/db/go-endpoint";
import { rows } from "@/db/query";
import { cardPrinting, clickPages, setSymbol, shopClick, stockLine } from "@/db/schema";
import { SearchDaemon, type Tables } from "@/db/search/daemon-client";
import { extrasShow, type Meta } from "@/db/search/daemon-ops";
import { search, type SearchRequest, type SearchResult } from "@/db/search/engine";
import { extraPrinting, extrasCondition } from "@/db/search/extras";
import { answerSearch } from "@/db/search/search-endpoint";
import { suggest } from "@/db/search/suggest";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { answerShops } from "@/db/shops-endpoint";
import { answerSetSymbol } from "@/db/set-symbol-endpoint";
import { MADE_UP_SOURCE } from "@/db/stock";
import { cardKey, isOfCard, isOfCards, isShown } from "@/db/shown-printings";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import type { CardResponse, ShopsResponse } from "@/lib/contract";
import { checkDeck } from "@/lib/deck/check";
import type { DeckList } from "@/lib/deck/deck-list";
import { getDatabaseUrl } from "@/lib/env";
import { scryfallLanguages } from "@/lib/scryfall/languages";
import { SET_NICKNAMES } from "@/db/search/set-nicknames";
import { readSearch } from "@/lib/search/reader";
import { everyBuiltListedValue } from "@/lib/search/words";
import { countReplies } from "@/tools/suggest-bench";
import { openTestDatabase, type TestDatabase } from "../db";
import { runs } from "../properties/runs";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  TABLES,
  verified,
  withSilentDaemon,
  type RunningDaemon,
} from "../search-daemon-fixture";
import { fixtureTypeCatalogs, syntheticId } from "../scryfall-fixtures";
import { markMissing } from "../search-fixtures";
import {
  AREA,
  everyLine,
  finishPrintings,
  FINISHES,
  historyShops,
  inArea,
  LINES_CARD,
  listedShops,
  loadCrossCards,
  MADE_UP_CARD,
  realLines,
  setLines,
  stateCards,
} from "./cross-cards";

// Claim: Postgres, the search daemon, the card page, a price check and a deck check agree
// about the same cards, shops and stock.
// Stands for src/db/search/, searchd/src/query and builder/, src/db/card-page.ts,
// src/db/card-offer.ts, src/db/stock.ts and src/lib/deck/check.ts, all run for real.
// Bounds: the cards in cross-cards.ts. A normal run takes part of the larger lists, and
// LCB_PROOFS=full all of them. test/counterexamples/cross.test.ts holds where they differ.

type CardFound = Extract<CardResponse, { ok: true }>;

const full = process.env.LCB_PROOFS === "full";
const TIMEOUT = { timeout: 600_000 };
const gate = daemonTestGate("test/proofs/cross-engines.test.ts");
// Every `step`th item in a normal run.
const some = <T>(items: readonly T[], step: number) =>
  full ? [...items] : items.filter((_, n) => n % step === 0);

describe.skipIf(gate.skip)("the two search engines and the card page", () => {
  let database: TestDatabase;
  let running: RunningDaemon;
  let generation: string;
  let tables: Tables;

  beforeAll(async () => {
    const binary = gate.requireBinary();
    database = await openTestDatabase();
    await loadCrossCards(database);
    running = await startSearchDaemon(binary, "lcb-cross-");
    generation = running.checkedGeneration();
    await verified(database, generation);
    const daemon = new SearchDaemon(running.socket);
    try {
      const until = performance.now() + 5_000;
      tables = await daemon.withTables(until, async (read) => read, false, generation);
    } finally {
      daemon.close();
    }
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    try {
      await running?.stop();
    } finally {
      await closeDaemonDatabase(database);
    }
  });

  // With no fallback, a search the daemon can't answer fails instead of asking Postgres.
  beforeEach(() => {
    vi.stubEnv("LCB_SEARCH_SOCKET", running.socket);
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    return () => vi.unstubAllEnvs();
  });

  async function onPostgres<T>(work: () => Promise<T>): Promise<T> {
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    try {
      return await work();
    } finally {
      vi.stubEnv("LCB_SEARCH_SOCKET", running.socket);
    }
  }

  async function onBoth<T>(work: () => Promise<T>, about: string): Promise<T> {
    const daemon = await work();
    expect(daemon, about).toEqual(await onPostgres(work));
    return daemon;
  }

  type Found = Extract<SearchResult, { ok: true }>;
  async function find(text: string, request: Partial<SearchRequest> = {}): Promise<Found> {
    const asked = { text, pageSize: 2_000, ...request };
    const result = await onBoth(() => search(database.db, asked), text);
    if (!result.ok) throw new Error(`${text}: ${result.message}`);
    expect(result.cards, text).toHaveLength(result.total);
    return result;
  }

  const EVERY_PRINTING = "include:extras include:unstocked cmc>=0 unique:prints";
  let everyPrinting: Promise<Found> | undefined;
  const findEveryPrinting = () => (everyPrinting ??= find(EVERY_PRINTING));

  const place = `place=${AREA.place.lat},${AREA.place.lng}&miles=${AREA.miles}`;
  async function page(key: string, query = ""): Promise<CardResponse> {
    const request = new Request(`http://localhost/api/cards/${key}?${query}`);
    const { response } = await answerCard(database.db, request, { cardKey: key });
    return (await response.json()) as CardResponse;
  }
  async function foundPage(key: string, query = ""): Promise<CardFound> {
    const reply = await page(key, query);
    if (!reply.ok) throw new Error(`${key}: ${reply.message}`);
    return reply;
  }

  const deckOf = (names: string[]): DeckList => ({
    source: { kind: "paste" },
    entries: names.map((name) => ({ section: "main", quantity: 1, name })),
    leftOut: [],
  });

  type Real = {
    id: string;
    name: string;
    oracle_id?: string;
    card_faces?: { oracle_id?: string }[];
  };
  const real = realLines.map((line) => JSON.parse(line) as Real);

  describe("the daemon's tables", () => {
    it("hold every field the site reads, each of the kind it reads", async () => {
      const isList = (test: (value: unknown) => boolean) => (value: unknown) =>
        Array.isArray(value) && value.every(test);
      const text = (value: unknown) => typeof value === "string";
      const whole = (value: unknown) => Number.isInteger(value);
      const orNull = (test: (value: unknown) => boolean) => (value: unknown) =>
        value === null || test(value);
      const flag = (value: unknown) => value === 0 || value === 1;
      const decimal = (value: unknown) => typeof value === "number";
      type Kinds<T> = Record<keyof T, (value: unknown) => boolean>;
      // The type checker keeps these lists as long as Meta.
      const sets: Kinds<Meta["sets"]> = {
        code: isList(text),
        squashed: isList(text),
        type: isList(orNull(text)),
        released: isList(whole),
        blockCode: isList(orNull(text)),
        parent: isList(orNull(text)),
        current: isList(flag),
      };
      const shops: Kinds<Meta["shops"]> = {
        slug: isList(text),
        name: isList(text),
        lat: isList(decimal),
        lng: isList(decimal),
        listed: isList(flag),
        arrived: isList((value) => typeof value === "boolean"),
      };
      const held =
        <T>(kinds: Kinds<T>) =>
        (value: unknown) =>
          Object.entries<(value: unknown) => boolean>(kinds).every(([key, test]) =>
            test((value as Record<string, unknown>)[key]),
          );
      const kinds: Kinds<Meta> = {
        generation: (value) => value === generation,
        timeZone: text,
        sets: held(sets),
        keywords: isList(text),
        cardTypes: isList(text),
        shops: held(shops),
        closedKeys: isList(text),
        printingSetCodes: isList(text),
        extraSetCodes: isList(text),
      };
      const { meta } = await running.ask({ op: "meta" });
      for (const [key, test] of Object.entries(kinds)) {
        expect(test((meta as Record<string, unknown>)[key]), key).toBe(true);
      }
      // Lists read side by side are as long as each other.
      const { sets: setTable, shops: shopTable } = meta as Meta;
      for (const table of [setTable, shopTable]) {
        const lengths = Object.values(table).map((list: unknown[]) => list.length);
        expect(new Set(lengths).size).toBe(1);
      }
      expect(shopTable.slug).toHaveLength(4 + historyShops.length);
      expect(setTable.code.length).toBeGreaterThan(300);
    });
  });

  // extras.ts asks Postgres whether a set has an extra. The daemon has the site ask its
  // tables (#167, #635).
  describe("whether a set word shows extras", () => {
    it("is the same for every set by code, name and nickname", TIMEOUT, async () => {
      const sets = setLines.map((line) => JSON.parse(line) as { code: string; name: string });
      const rootOf = (text: string) => {
        const reading = readSearch(text);
        return reading.ok ? reading.root : null;
      };
      const shows = (text: string) => extrasShow(tables, rootOf(text)!);
      // A hidden extra counts too, and olep has no other kind.
      expect(shows("s:olep")).toBe(true);
      // The sets that a block word and a group word tell apart.
      const apart = sets.filter(({ code }) => shows(`b:${code}`) !== shows(`g:${code}`));
      expect(apart.length).toBeGreaterThan(3);
      const spelled = ["wc97", "tdom", "ced", "afra"].flatMap((code) => [
        code,
        code.toUpperCase(),
        ` ${code}`,
        `æ${code}`,
        `-${code}`,
      ]);
      const odd = ["zzz", "", "’", "wc97,m11", "zzz,wc97", "“wc97”", "wc_97", "wc 97"];
      const values = [
        ...["olep", "CEİ"],
        ...some(apart, Math.ceil(apart.length / 3)).map(({ code }) => code),
        ...some(sets, 250).flatMap(({ code, name }) => [code, name]),
        ...some(Object.values(SET_NICKNAMES).flat(), 250),
        ...some(spelled, 6),
        ...some(odd, 2),
      ];
      const asked = [...new Set(values)].flatMap((value) =>
        ["s", "b", "g", ...(full ? ["-s", "-b", "-g"] : [])].flatMap((word) => {
          const text = `${word}:"${value}"`;
          const root = rootOf(text);
          if (!root) return [];
          const condition = extrasCondition(root, false);
          return [{ text, daemon: extrasShow(tables, root), condition }];
        }),
      );
      expect(asked.length).toBeGreaterThan(full ? 3_000 : 40);
      expect(new Set(asked.map(({ daemon }) => daemon)).size).toBe(2);
      // One extra printing is enough to ask: it is left out unless the search shows extras.
      const anExtra = sql`(SELECT ${cardPrinting.scryfallId} FROM ${cardPrinting}
        WHERE ${extraPrinting} ORDER BY 1 LIMIT 1)`;
      for (let from = 0; from < asked.length; from += 60) {
        const part = asked.slice(from, from + 60);
        const columns = sql.join(
          part.map(({ condition }) => condition),
          sql`, `,
        );
        const [row] = await rows<{ shows: boolean[] }>(
          database.db,
          sql`SELECT ARRAY[${columns}] AS shows FROM ${cardPrinting}
            WHERE ${cardPrinting.scryfallId} = ${anExtra}`,
        );
        const postgresShows = part.map(({ text }, at) => [text, row!.shows[at]]);
        expect(postgresShows).toEqual(part.map(({ text, daemon }) => [text, daemon]));
      }
    });
  });

  const ORDERS =
    "name cmc released power toughness edhrec rarity set artist penny spoiled color usd shopprice".split(
      " ",
    );
  const PREFERS =
    "best oldest newest promo default atypical universesbeyond notuniversesbeyond usd-low usd-high".split(
      " ",
    );
  // Every printing but the one whose collector number has no digit, which the engines place
  // apart with order:set and order:released.
  const EVERY = "-cn:sctlr include:extras include:unstocked";

  describe("the order of the results", () => {
    const orders = ORDERS.flatMap((order) =>
      ["asc", "desc"].flatMap((direction) =>
        ["cards", "prints", "art"].map((unique) => ({ order, direction, unique })),
      ),
    );

    it("is tested here for every order and prefer the site knows", () => {
      const known = (word: string) =>
        everyBuiltListedValue().flatMap((text) => text.split(` ${word}:`).slice(1));
      expect(known("order").toSorted()).toEqual(ORDERS.toSorted());
      expect(known("prefer").toSorted()).toEqual(PREFERS.toSorted());
    });

    it("is the same for every order and direction, with values missing", TIMEOUT, async () => {
      const [missing] = await database.rows<Record<string, number>>(sql`
        SELECT count(*) FILTER (WHERE COALESCE(face_power[1], face_power[2]) IS NULL)::int AS power,
          count(*) FILTER (WHERE COALESCE(face_toughness[1], face_toughness[2]) IS NULL)::int AS toughness,
          count(*) FILTER (WHERE edhrec_rank IS NULL)::int AS edhrec,
          count(*) FILTER (WHERE penny_rank IS NULL)::int AS penny,
          count(*) FILTER (WHERE NOT EXISTS (SELECT FROM card_price
            WHERE card_price.scryfall_id = card_printing.scryfall_id))::int AS usd,
          count(*) FILTER (WHERE NOT EXISTS (SELECT FROM stock_line
            WHERE stock_line.scryfall_id = card_printing.scryfall_id))::int AS shopprice,
          count(*)::int AS every
        FROM card_printing WHERE ${isShown}`);
      const { every, ...each } = missing!;
      for (const [order, count] of Object.entries(each)) {
        expect(count, order).toBeGreaterThan(10);
        expect(count, order).toBeLessThan(every! - 10);
      }
      // A normal run searches once by each order that can lack a value.
      const once = Object.keys(each).map(
        (order, n) => orders.filter((one) => one.order === order)[n]!,
      );
      for (const { order, direction, unique } of full ? orders : once) {
        const text = `${EVERY} order:${order} direction:${direction} unique:${unique}`;
        expect((await find(text)).total).toBeGreaterThan(200);
      }
    });

    it(
      "pictures the cheapest printing with order:usd alone, as with prefer:usd-low",
      TIMEOUT,
      async () => {
        for (const unique of some(["cards", "art"], 2)) {
          for (const direction of some(["asc", "desc"], 2)) {
            const text = `${EVERY} order:usd direction:${direction} unique:${unique}`;
            const alone = await find(text);
            const low = await find(`${text} prefer:usd-low`);
            expect(alone.cards).toEqual(low.cards);
            const best = await find(`${text} prefer:best`);
            expect(alone.cards).not.toEqual(best.cards);
          }
        }
      },
    );

    it("pictures the same printing for every prefer and order", TIMEOUT, async () => {
      const choices = ORDERS.flatMap((order) =>
        PREFERS.flatMap((prefer) => ["cards", "art"].map((unique) => ({ order, prefer, unique }))),
      );
      for (const { order, prefer, unique } of some(choices, 97)) {
        await find(`${EVERY} order:${order} prefer:${prefer} unique:${unique}`);
      }
    });
  });

  // Each state of two printings at three shops is a card of its own, so one search reads
  // them all. Both printings of each have the card's name.
  describe("which cards are in stock", () => {
    const wanted = (card: (typeof stateCards)[number], near: boolean, printings: number[]) => {
      const shops = new Map<string, string | null>();
      for (const at of printings) {
        if (at === 1 && card.second === "missing") continue;
        for (const { shop, held, price } of card.printings[at]!.lines) {
          if (held !== "in stock" || !listedShops.has(shop) || (near && !inArea.has(shop)))
            continue;
          const lowest = shops.get(shop) ?? null;
          const cheaper = lowest === null || (price !== null && Number(price) < Number(lowest));
          shops.set(shop, cheaper ? price : lowest);
        }
      }
      return Object.fromEntries([...shops].toSorted());
    };
    const shopsOf = (shops: { slug: string; lowestShopPrice: string | null }[]) =>
      Object.fromEntries(shops.map((shop) => [shop.slug, shop.lowestShopPrice]).toSorted());
    const areas = { near: AREA, everywhere: undefined };

    it.each(["near", "everywhere"] as const)(
      "is the same in a search with extras and a deck check, %s",
      async (where) => {
        const near = where === "near";
        const text = "t:statecard include:unstocked";
        const [plain, withExtras, prints] = [
          await find(text, { area: areas[where] }),
          await find(`${text} include:extras`, { area: areas[where] }),
          await find(`${text} include:extras unique:prints`, { area: areas[where] }),
        ];
        const checked = await checkDeck(database.db, deckOf(stateCards.map(({ name }) => name)), {
          area: areas[where],
        });
        if (!checked.ok) throw new Error(checked.refusal);
        for (const [n, card] of stateCards.entries()) {
          const named = ({ cards }: Found) => cards.filter(({ name }) => name === card.name);
          const every = wanted(card, near, [0, 1]);
          const [shown] = named(withExtras);
          expect(shopsOf(shown!.shops), card.name).toEqual(every);
          expect(shown!.inStock).toBe(Object.keys(every).length > 0);
          // A plain search leaves an extra out. A deck check takes "any printing".
          const usual = wanted(card, near, card.second === "extra" ? [0] : [0, 1]);
          expect(shopsOf(named(plain)[0]!.shops), card.name).toEqual(usual);
          for (const print of named(prints)) {
            const at = card.printings.findIndex(({ id }) => id === print.printing.scryfallId);
            expect(shopsOf(print.shops)).toEqual(wanted(card, near, [at]));
            expect(print.inStock).toBe(print.shops.length > 0);
          }
          expect(named(prints)).toHaveLength(card.second === "missing" ? 1 : 2);
          const priced = checked.cover.shops.flatMap(({ shop, needs }) =>
            needs[n]!.lines.map(({ shopPriceCents }) => [
              shop.slug,
              shopPriceCents === null ? null : (shopPriceCents / 100).toFixed(2),
            ]),
          );
          expect(Object.fromEntries(priced.toSorted()), card.name).toEqual(every);
        }
      },
    );

    it("is the shops the card page counts for each printing", TIMEOUT, async () => {
      for (const [where, area] of Object.entries(areas)) {
        const text = "t:statecard include:unstocked include:extras unique:prints";
        const { cards } = await find(text, { area });
        for (const card of some(stateCards, 17)) {
          const prints = cards.filter(({ name }) => name === card.name);
          const found = await foundPage(prints[0]!.cardKey, area && place);
          expect(found.printings.map(({ scryfallId }) => scryfallId).toSorted()).toEqual(
            prints.map(({ printing }) => printing.scryfallId).toSorted(),
          );
          for (const { printing, inStock, shops } of prints) {
            const entry = found.printings.find(
              ({ scryfallId }) => scryfallId === printing.scryfallId,
            )!;
            expect(entry.shopCount, `${card.name} ${where}`).toBe(shops.length);
            expect(entry.shopCount > 0).toBe(inStock);
          }
        }
      }
    });

    it("reads a finish's bit as that finish", async () => {
      for (const finish of FINISHES) {
        const { cards } = await find(`!finishcard is:${finish} unique:prints`);
        const sold = finishPrintings.find((one) => one.finish === finish)!;
        // The card is only sold in that finish by the printing of the same place in the list.
        expect(cards.map(({ printing }) => printing.scryfallId)).toEqual([sold.id]);
      }
    });
  });

  describe("a card's own page", () => {
    it("pictures the printing a search for its oracle ID does", TIMEOUT, async () => {
      const [soon] = (await find("!sooncard include:unstocked")).cards;
      const { cards } = await find("include:extras include:unstocked cmc>=0 -t:statecard");
      for (const area of [undefined, AREA]) {
        for (const { cardKey: key, oracleId, name } of [soon!, ...some(cards, 90)]) {
          // A reversible card with two cards on it has none, and shares its name.
          const words = oracleId === null ? `!"${name}"` : `oracleid:${oracleId}`;
          const found = await find(`${words} include:extras include:unstocked`, { area });
          const card = found.cards.filter(({ cardKey: one }) => one === key);
          const { printings } = await foundPage(key, area && place);
          expect(
            card.map(({ printing }) => printing.scryfallId),
            name,
          ).toEqual([printings[0]!.scryfallId]);
        }
      }
    });

    it(
      "opens for every card key a search, a suggestion and a deck check gives",
      TIMEOUT,
      async () => {
        const { cards } = await findEveryPrinting();
        const all = new Map(cards.map((card) => [card.cardKey, card.name]));
        const keys = new Set<string>();
        for (const name of some([...new Set(all.values())], 80)) {
          const { mode, ...answer } = await onBoth(() => suggest(database.db, name), name);
          if (mode === "name" && "names" in answer) {
            for (const { cardKey: key } of answer.names) keys.add(key);
          }
        }
        expect(keys.size).toBeGreaterThan(full ? 200 : 3);
        const checked = await checkDeck(database.db, deckOf([...new Set(all.values())]));
        if (!checked.ok) throw new Error(checked.refusal);
        for (const { card } of [...checked.entries, ...checked.basicLands]) {
          if (card.found === "card") keys.add(card.cardKey);
        }
        expect(keys.size).toBeGreaterThan(200);
        // Every key is one a search shows, so opening those opens them all.
        expect([...keys].filter((key) => !all.has(key))).toEqual([]);
        const withoutOracleId = cards.filter(({ oracleId }) => oracleId === null);
        expect(withoutOracleId.length).toBeGreaterThan(0);
        const opened = [
          ...withoutOracleId.map((card) => card.cardKey),
          ...some([...all.keys()], 60),
        ];
        for (const key of opened) expect((await foundPage(key)).card.cardKey).toBe(key);
      },
    );

    it("says the same of the chosen printing in both places", TIMEOUT, async () => {
      const { cards } = await findEveryPrinting();
      for (const { cardKey: key, printing } of some(cards, 60)) {
        const reply = await foundPage(key, `printing=${printing.scryfallId}&pageSize=48`);
        const entry = reply.printings.find(({ scryfallId }) => scryfallId === printing.scryfallId);
        const { scryfallId, setCode, setName, setSymbol, collectorNumber, releasedAt, language } =
          reply.printing;
        expect(entry).toMatchObject({
          scryfallId,
          setCode,
          setName,
          setSymbol,
          collectorNumber,
          releasedAt,
          language,
          shopCount: reply.shops.length,
        });
        expect({ setCode, collectorNumber, releasedAt }).toEqual({
          setCode: printing.setCode,
          collectorNumber: printing.collectorNumber,
          releasedAt: printing.releasedAt,
        });
      }
    });

    // docs/api/cards.md#check-a-shops-price-again
    it("finds the price a search showed while the stock stays the same", TIMEOUT, async () => {
      const texts = [
        "t:statecard include:extras",
        "cmc>=0",
        "is:nonfoil shopprice>=2",
        "cmc>=0 include:extras",
        "is:foil or usd>=1",
        "cheapest:usd order:usd",
      ];
      let checks = 0;
      for (const [n, text] of some(texts, 2).entries()) {
        for (const unique of ["cards", "prints", "art"].filter((_, k) => full || k === n % 3)) {
          const query = `${text} unique:${unique}`;
          const { cards, warnings } = await find(query, { area: AREA });
          const offers = cards.flatMap((card) => card.shops.map((shop) => ({ ...card, shop })));
          const priced = offers.filter(({ shop }) => shop.lowestShopPrice !== null);
          expect(priced.length, query).toBeGreaterThan(0);
          // These can have two listings of one card at a shop, for different prices.
          const step = text.startsWith("t:statecard") ? 3 : 20;
          for (const { cardKey: key, printing, shop } of priced.filter(
            (_, at) => full || at % step === 1,
          )) {
            const price = shop.lowestShopPrice!;
            const asked = new URLSearchParams({
              printing: printing.scryfallId,
              q: query,
              shop: shop.slug,
              price,
            });
            const { offer } = await foundPage(key, `${asked}&${place}`);
            checks++;
            expect(offer!.warnings).toEqual(warnings);
            if (unique === "art") {
              // Another card can share the art, and the page is this card's alone.
              const current = offer!.currentPrice;
              expect(current === null || Number(current) >= Number(price), query).toBe(true);
            } else {
              expect(offer, query).toMatchObject({ status: "unchanged", currentPrice: price });
            }
          }
        }
      }
      expect(checks).toBeGreaterThan(full ? 800 : 10);
    });
  });

  describe("which printings are one card", () => {
    // Every oracle ID a printing can have beside its own ID, over three IDs.
    it("is the same by key, by one card and by a list of cards", async () => {
      const [x, y, z] = [1, 2, 3].map(syntheticId) as [string, string, string];
      const uuid = (id: string | null) => sql`${id}::uuid`;
      const printings = [x, y, z].flatMap((id) =>
        [null, x, y, z].map((oracle) => ({ id, oracle })),
      );
      const values = sql.join(
        printings.map(({ id, oracle }) => sql`(${uuid(id)}, ${uuid(oracle)})`),
        sql`, `,
      );
      // Named as the table is, so the real conditions read these rows.
      const table = sql`(VALUES ${values}) AS ${cardPrinting} (scryfall_id, oracle_id)`;
      const lists = Array.from({ length: 8 }, (_, n) =>
        [x, y, z].filter((_, bit) => (n >> bit) & 1),
      );
      for (const list of lists) {
        const keys = sql`string_to_array(${list.join(",")}, ',')::uuid[]`;
        const ofOne =
          list.length > 0
            ? sql.join(
                list.map((key) => isOfCard(key)),
                sql` OR `,
              )
            : sql`false`;
        const found = await database.rows<{ by_key: boolean; one: boolean; many: boolean }>(
          sql`SELECT ${cardKey} = ANY(${keys}) AS by_key, COALESCE(${ofOne}, false) AS one,
              COALESCE(${isOfCards(keys)}, false) AS many
            FROM ${table}`,
        );
        // A WHERE leaves out a row whose condition is null, as it does one that is false.
        expect(found).toHaveLength(12);
        for (const { by_key, one, many } of found) expect([one, many]).toEqual([by_key, by_key]);
      }
    });

    it("is the same in the daemon, with the oracle ID of each", async () => {
      const { cards } = await findEveryPrinting();
      // Both sides of a reversible card can be the same card (printings.ts).
      const oracle = new Map(
        real.map(({ id, oracle_id: own, card_faces: faces = [] }) => {
          const sides = new Set(faces.map((face) => face.oracle_id));
          return [id, own ?? (sides.size === 1 ? [...sides][0] : null) ?? null];
        }),
      );
      let without = 0;
      for (const { cardKey: key, oracleId, printing } of cards) {
        const own = oracle.get(printing.scryfallId);
        if (own === undefined) continue;
        expect([key, oracleId]).toEqual([own ?? printing.scryfallId, own]);
        if (own === null) without++;
      }
      // A reversible card with two cards on it has no oracle ID.
      expect(without).toBeGreaterThan(0);
    });
  });

  // A row has no names for its parts, so equal answers from both engines show each is read
  // from the place it was written.
  describe("a result row", () => {
    it("is read as it was written, whatever shops and prices it has", async () => {
      for (const { cards } of [
        await findEveryPrinting(),
        await find(EVERY_PRINTING, { area: AREA }),
      ]) {
        const shapes = new Set(
          cards.map(({ oracleId, inStock, shops }) =>
            [
              oracleId === null,
              inStock,
              shops.length,
              shops.some(({ lowestShopPrice }) => lowestShopPrice === null),
            ].join(),
          ),
        );
        for (const shape of ["false,false,0,false", "false,true,1,true", "false,true,1,false"]) {
          expect(shapes).toContain(shape);
        }
        expect(cards.some(({ shops }) => shops.length > 1)).toBe(true);
      }
    });
  });

  describe("a number the site sends the daemon", () => {
    it("gives the distance Postgres finds, to 20 nanometres", async () => {
      const shops = await database.rows<{ id: number }>(sql`SELECT id FROM shop ORDER BY id`);
      const degrees = (most: number) => fc.double({ min: -most, max: most, noNaN: true });
      await fc.assert(
        fc.asyncProperty(degrees(90), degrees(180), async (lat, lng) => {
          const { metres } = await running.ask({ op: "distances", lat, lng });
          const found = await database.rows<{ metres: number }>(sql`SELECT ST_Distance(location,
              ST_SetSRID(ST_MakePoint(${lng}::float8, ${lat}::float8), 4326)::geography) AS metres
            FROM shop ORDER BY id`);
          expect(metres).toHaveLength(shops.length);
          // PostGIS rounds a distance to 10 nanometres, and the two can round apart.
          const apart = (metres as number[]).map((metre, n) => Math.abs(metre - found[n]!.metres));
          expect(Math.max(...apart)).toBeLessThan(2e-8);
        }),
        runs(100),
      );
    });
  });

  describe("the fewest letters a suggestion needs", () => {
    it("is two in both engines, for every one and two letters or digits", TIMEOUT, async () => {
      const characters = [..."abcdefghijklmnopqrstuvwxyz0123456789"];
      for (const typed of [...characters, "", " ", "é", "Æ", "-", "a-", "'b", "(", "·x"]) {
        const { mode, ...answer } = await onBoth(() => suggest(database.db, typed), typed);
        // Æ is two letters once read as ae.
        if (mode === "name" && typed !== "Æ") expect(answer, typed).toMatchObject({ names: [] });
      }
      const pairs = characters.flatMap((one) => characters.map((two) => one + two));
      let named = 0;
      for (const typed of some(pairs, 97)) {
        const answer = await onBoth(() => suggest(database.db, typed), typed);
        if (answer.mode === "name" && answer.names.length > 0) named++;
      }
      expect(named).toBeGreaterThan(1);
    });
  });

  describe("did you mean", () => {
    it("offers the same name for a letter dropped, doubled or swapped", TIMEOUT, async () => {
      const names = some([...new Set(real.map(({ name }) => name.split(" // ")[0]!))], 180);
      let offered = 0;
      for (const name of names) {
        const middle = Math.floor(name.length / 2);
        const typos = [
          name.slice(0, middle) + name.slice(middle + 1),
          name.slice(0, middle) + name[middle] + name.slice(middle),
          name.slice(0, middle - 1) + name[middle] + name[middle - 1] + name.slice(middle + 1),
          // Close to the bar for being offered at all.
          name.slice(0, middle),
          `${name.slice(0, middle)}zzz`,
        ];
        for (const typed of typos) {
          const text = typed.replaceAll(/[^\p{L} ]/gu, "");
          const asked = { text: `${text} include:unstocked` };
          const result = await onBoth(() => search(database.db, asked), text);
          if (result.ok && result.didYouMean) offered++;
        }
      }
      expect(offered).toBeGreaterThan(1);
    });
  });

  describe("a search for a type Scryfall knows", () => {
    it("finds the same cards for every type, one of two words too", TIMEOUT, async () => {
      const catalogs = Object.values(fixtureTypeCatalogs).flatMap(({ data }) => data as string[]);
      const types = [...new Set(catalogs.map((type) => type.toLowerCase()))];
      expect(types.length).toBeGreaterThan(300);
      const twoWords = types.filter((type) => type.includes(" "));
      const known = tables.cardTypes;
      expect(types.filter((type) => !known.has(type))).toEqual([]);
      for (const type of [...some(types, 90), ...twoWords, "urza", "power-plant"]) {
        await find(`t:"${type}" include:extras include:unstocked`);
      }
    });
  });

  describe("the languages of a listing", () => {
    it("are the ones a search can name", async () => {
      const [check] = await database.rows<{ definition: string }>(sql`
        SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE conname = 'stock_line_lang'`);
      const stored = [...check!.definition.matchAll(/'(\w+)'/g)].map(([, code]) => code!);
      expect(new Set(stored)).toEqual(new Set(scryfallLanguages));
      for (const code of some(stored, 7)) {
        const { warnings } = await find(`lang:${code} finishcard include:unstocked`);
        expect(warnings, code).toEqual([]);
      }
      const [listed] = await database.rows<{ langs: number }>(
        sql`SELECT count(DISTINCT lang)::int AS langs FROM ${stockLine}`,
      );
      expect(listed!.langs).toBe(scryfallLanguages.length);
    });
  });

  // The website keys a shop's listings by these three.
  describe("a shop's listings of one printing", () => {
    it("differ in finish, condition or language, and the page shows them all", async () => {
      const { shops, printings } = await foundPage(LINES_CARD.key);
      expect(shops).toHaveLength(1);
      expect(printings[0]).toMatchObject({ shopCount: 1, listings: { length: 300 } });
      const keys = shops[0]!.lines.map(({ finish, condition, language }) =>
        [finish, condition, language].join(" "),
      );
      expect(keys.toSorted()).toEqual(
        everyLine.map(({ finish, condition, lang }) => `${finish} ${condition} ${lang}`).toSorted(),
      );
      expect(new Set(keys).size).toBe(300);
    });
  });

  // Shop pages mark the shop, and a card page marks the listing (LCB-360).
  describe("the marks for made-up stock", () => {
    it("are on every shop with a made-up listing, sold out or not, and each listing shown", async () => {
      const request = new Request("http://localhost/api/shops");
      const { response } = await answerShops(database.db, request, new Date());
      const reply = (await response.json()) as ShopsResponse;
      if (!reply.ok) throw new Error(reply.message);
      const marked = new Set(reply.shops.flatMap((shop) => (shop.madeUpStock ? [shop.slug] : [])));
      const held = await database.rows<{ slug: string }>(sql`
        SELECT DISTINCT slug FROM ${stockLine} JOIN shop ON shop.id = shop_id
        WHERE listed AND source = ${MADE_UP_SOURCE}`);
      expect(marked).toEqual(new Set(held.map(({ slug }) => slug)));
      expect(marked).toContain("made-up-out-listed");
      expect(marked).not.toContain("replaced-in-listed");

      const { shops } = await foundPage(MADE_UP_CARD.key);
      const shown = shops.map(({ slug, lines }) => [slug, lines.map((line) => line.madeUp)]);
      expect(shops.every(({ lines }) => lines.length === 1)).toBe(true);
      expect(Object.fromEntries(shown)).toMatchObject({
        "made-up-in-listed": [true],
        "replaced-in-listed": [undefined],
        "real-in-listed": [undefined],
      });
      for (const { slug, lines } of shops) {
        expect(listedShops, slug).toContain(slug);
        if (lines[0]!.madeUp) expect(marked, slug).toContain(slug);
      }
    });
  });

  describe("a shop link", () => {
    const BROWSER = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
    const slug = "test-downtown";
    const clicks = () =>
      database.rows<{ slug: string; page: string | null; printing: string | null }>(sql`
        SELECT slug, page, scryfall_id::text AS printing
        FROM ${shopClick} JOIN shop ON shop.id = shop_id`);
    const visit = async (path: string, method: string, headers: Record<string, string>) => {
      await database.rows(sql`DELETE FROM ${shopClick}`);
      const { response } = await answerGo(
        database.db,
        new Request(`http://localhost${path}`, { method, headers }),
      );
      expect(response.status, path).toBe(302);
      return clicks();
    };

    it("stores the shop, page and printing it was built with", async () => {
      for (const from of clickPages) {
        for (const printing of [undefined, MADE_UP_CARD.printing]) {
          for (const shop of [slug, "replaced-in-listed"]) {
            const stored = await visit(goPath(shop, from, printing), "GET", {
              "User-Agent": BROWSER,
            });
            expect(stored).toEqual([{ slug: shop, page: from, printing: printing ?? null }]);
          }
        }
      }
    });

    it("counts a player's visit and no prefetch, router fetch or crawler", TIMEOUT, async () => {
      const agents: [string | undefined, boolean][] = [
        [BROWSER, true],
        ["Mozilla/5.0 (Linux; Android 9; CUBOT X30) Chrome/120.0", true],
        ["Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", false],
        ["curl/8.9.1", false],
        ["", false],
        [undefined, false],
      ];
      const marks: [string, string, boolean][] = [
        ["Sec-Purpose", "prefetch", false],
        ["Sec-Purpose", "Prefetch;prerender", false],
        ["Sec-Purpose", "", true],
        ["Purpose", "prefetch", false],
        ["Purpose", "other", true],
        ["Next-Router-Prefetch", "1", false],
        ["RSC", "1", false],
        ["Sec-Fetch-Mode", "navigate", true],
      ];
      // Every set of up to two of the headers, for each method and browser.
      const sets = marks.flatMap((one, at) => [
        [one],
        ...marks.slice(at + 1).flatMap((two) => (one[0] === two[0] ? [] : [[one, two]])),
      ]);
      const asked = ["GET", "HEAD"].flatMap((method) =>
        agents.flatMap((agent) => [[], ...sets].map((set) => ({ method, agent, set }))),
      );
      let counted = 0;
      for (const { method, agent, set } of some(asked, 5)) {
        const [name, isPlayer] = agent;
        const headers = Object.fromEntries(set.map(([header, value]) => [header, value]));
        if (name !== undefined) headers["User-Agent"] = name;
        const isClick = method === "GET" && isPlayer && set.every(([, , counts]) => counts);
        const stored = await visit(goPath(slug, "card"), method, headers);
        expect(stored.length, JSON.stringify([method, headers])).toBe(isClick ? 1 : 0);
        if (isClick) counted++;
      }
      expect(counted).toBeGreaterThan(1);
    });
  });

  describe("how long a browser keeps a reply", () => {
    const get = (path: string) => new Request(`http://localhost${path}`);
    const kept = ({ response }: { response: Response }) => {
      expect(response.status).toBe(200);
      return response.headers.get("Cache-Control");
    };

    // go, health and places have this check in their own test files.
    it("is tested for every route", () => {
      const files = readdirSync("src/app/api", { recursive: true, encoding: "utf8" });
      const routes = files.filter((file) => file.endsWith("/route.ts"));
      expect(routes.map((file) => file.slice(0, -"/route.ts".length)).toSorted()).toEqual([
        "cards/[cardKey]",
        "deck",
        "go",
        "health",
        "places",
        "printings/[printingId]",
        "search",
        "set-symbols/[file]",
        "shops",
        "suggest",
      ]);
    });

    it("is not at all when the reply depends on stock, a place or the clock", async () => {
      const { db } = database;
      for (const area of ["", `&${place}`]) {
        const printing = MADE_UP_CARD.printing;
        const offer = `&q=madeupcard&shop=made-up-in-listed&price=1.00&printing=${printing}`;
        expect(kept(await answerSearch(db, get(`/api/search?q=bolt${area}`)))).toBe("no-store");
        for (const more of ["", offer]) {
          const card = get(`/api/cards/${MADE_UP_CARD.key}?${more}${area}`);
          expect(kept(await answerCard(db, card, { cardKey: MADE_UP_CARD.key }))).toBe("no-store");
        }
        const one = get(`/api/printings/${printing}?${area}`);
        expect(kept(await answerCard(db, one, { printingId: printing }))).toBe("no-store");
        const shops = await answerShops(db, get(`/api/shops?${area}`), new Date());
        expect(kept(shops)).toBe("no-store");
      }
      const body = JSON.stringify({ list: "1 Shock" });
      const deck = new Request("http://localhost/api/deck", {
        method: "POST",
        body,
        headers: { "Content-Type": "application/json" },
      });
      expect(kept(await answerDeck(() => db, deck))).toBe("no-store");
    });

    // docs/api/README.md allows the hour, and tells a client to refresh after the 404.
    it("is an hour for suggestions, though a card in them can leave sooner", async () => {
      const { db } = database;
      const reply = await answerSuggest(db, get("/api/suggest?q=madeupc"));
      expect(kept(reply)).toBe("public, max-age=3600");
      const { names } = (await reply.response.json()) as { names: { cardKey: string }[] };
      expect(names).toMatchObject([{ cardKey: MADE_UP_CARD.key }]);
      await foundPage(MADE_UP_CARD.key);
      await markMissing(database, [MADE_UP_CARD.printing]);
      try {
        expect(await page(MADE_UP_CARD.key)).toMatchObject({ ok: false, refusal: "not-found" });
      } finally {
        await database.rows(sql`UPDATE ${cardPrinting} SET missing_since = NULL
          WHERE ${cardPrinting.scryfallId} = ${MADE_UP_CARD.printing}`);
      }
    });

    it("is a year for a set symbol by version", async () => {
      const { db } = database;
      const [symbol] = await database.rows<{ version: string }>(sql`
        INSERT INTO ${setSymbol} (name, svg) VALUES ('crossset', '<svg/>')
        ON CONFLICT (name) DO UPDATE SET svg = excluded.svg RETURNING version`);
      const file = "crossset.svg";
      const symbolAt = (version: string) =>
        answerSetSymbol(db, get(`/api/set-symbols/${file}?v=${version}`), file);
      expect(kept(await symbolAt(symbol!.version))).toBe("public, max-age=31536000, immutable");
      expect(kept(await symbolAt("old"))).toBe("no-cache");
    });
  });

  describe("the website's card details", () => {
    it("ask for page sizes the API takes", async () => {
      const asked: string[] = [];
      vi.stubGlobal("fetch", async (url: URL) => {
        asked.push(url.searchParams.get("pageSize")!);
        const key = url.pathname.split("/").at(-1)!;
        return (await answerCard(database.db, new Request(url), { cardKey: key })).response;
      });
      try {
        // open-card.tsx asks for one printing once it has the list.
        const opened = readFileSync("../web/app/open-card.tsx", "utf8");
        const sizes = [...opened.matchAll(/\bsize: "(\d+)"/g)].map(([, size]) => size);
        expect(sizes).toEqual(["1"]);
        for (const size of [undefined, ...sizes]) {
          const reply = await loadCard({ card: MADE_UP_CARD.key, size }, "http://localhost");
          expect(reply.status).toBe("found");
        }
        expect(asked).toEqual(["48", "1"]);
        const sizesAsked = Array.from({ length: 121 }, (_, size) => size);
        for (const size of full ? sizesAsked : [0, 1, 2, 47, 48, 49, 100]) {
          const { response } = await answerCard(
            database.db,
            new Request(`http://localhost/api/cards/${MADE_UP_CARD.key}?pageSize=${size}`),
            { cardKey: MADE_UP_CARD.key },
          );
          expect(response.status, `${size}`).toBe(size >= 1 && size <= 48 ? 200 : 400);
        }
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  // The website gives each request eight seconds.
  describe.runIf(full)("the longest the site takes to answer", () => {
    // Every table a player's request reads is locked, and no daemon answers.
    async function whileAllIsStuck(work: () => Promise<void>) {
      const other = postgres(getDatabaseUrl(), { max: 1, onnotice: () => {} });
      try {
        await other.begin(async (held) => {
          await held`LOCK TABLE card_printing, shop, stock_line, card_name_index
            IN ACCESS EXCLUSIVE MODE`;
          await withSilentDaemon({ generation, meta: { ...TABLES, generation } }, work);
        });
      } finally {
        await other.end();
      }
    }

    it("is six seconds, and it then says why", TIMEOUT, async () => {
      const get = (path: string) => new Request(`http://localhost${path}`);
      const { db } = database;
      const key = MADE_UP_CARD.key;
      const answers: [string, number, () => ReturnType<typeof answerShops>][] = [
        ["off", 6_000, () => answerSearch(db, get("/api/search?q=bolt"))],
        ["postgres", 5_000, () => answerSearch(db, get("/api/search?q=bolt"))],
        ["postgres", 1_000, () => answerCard(db, get(`/api/cards/${key}`), { cardKey: key })],
        ["postgres", 1_000, () => answerShops(db, get("/api/shops"), new Date())],
      ];
      await whileAllIsStuck(async () => {
        for (const [fallback, most, answer] of answers) {
          vi.stubEnv("LCB_SEARCH_FALLBACK", fallback);
          const from = performance.now();
          const { response } = await answerOrRefuse(answer);
          const reply = (await response.json()) as { ok: boolean; message: string };
          const took = performance.now() - from;
          expect(reply.ok).toBe(false);
          expect(reply.message).not.toBe("");
          expect(took).toBeGreaterThan(most - 100);
          expect(took).toBeLessThan(most + 500);
        }
      });
    });
  });

  // lcb-verify.sh and suggest-bench.ts count replies from two looks at `served`.
  describe("the count of the daemon's replies", () => {
    const served = async () => {
      const { pid, served: count } = await running.ask({ op: "stats" });
      return { pid: pid as number, served: count as number };
    };
    const REQUESTS: Record<string, Record<string, unknown>> = {
      ping: { op: "ping" },
      stats: { op: "stats" },
      meta: { op: "meta" },
      distances: { op: "distances", lat: 1, lng: 2 },
    };

    it("leaves out just the first look, whatever is asked between the two", async () => {
      const kinds = [undefined, ...Object.values(REQUESTS)];
      for (const one of kinds) {
        for (const two of kinds) {
          for (const three of full ? kinds : [undefined]) {
            const requests = [one, two, three].filter((request) => request !== undefined);
            const before = await served();
            for (const request of requests) await running.ask(request);
            expect(countReplies([before], [await served()])).toBe(requests.length);
          }
        }
      }
    });

    it("counts replies sent at the same time, a refused one too", async () => {
      const before = await served();
      const asked = Array.from({ length: 24 }, (_, n) =>
        running.ask(Object.values(REQUESTS)[n % 4]!),
      );
      await Promise.all(asked);
      await expect(running.ask({ op: "no such request" })).rejects.toThrow();
      expect(countReplies([before], [await served()])).toBe(25);
    });
  });
});
