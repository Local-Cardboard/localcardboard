import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Finish } from "@/db/schema";
import { search, type SearchRequest } from "@/db/search/engine";
import { resetScryfall } from "../db";
import { daemonTestGate, startSearchDaemon, verified } from "../search-daemon-fixture";
import {
  emptyCatalogue,
  fill,
  madePrinting,
  oracleIdOf,
  pictureIdOf,
  printingIdOf,
  setIdFor,
  type Catalogue,
  type MadeSet,
} from "./sql-results-catalogue";
import { databaseRuns, PREFERENCES } from "./sql-results-model";

const here = emptyCatalogue();
const gate = daemonTestGate("test/properties/sql-results-daemon.test.ts");

afterEach(() => {
  vi.unstubAllEnvs();
});

const FINISHES: Finish[] = ["nonfoil", "foil", "etched"];
const each = <T>(...values: T[]) => fc.constantFrom(...values);
const often = <T>(usual: T, ...others: T[]) =>
  fc.oneof({ weight: 3, arbitrary: fc.constant(usual) }, each(...others));

const SETS: MadeSet[] = [
  { code: "aaa", type: "expansion", name: "Plain Set", block: "blk" },
  { code: "taa", type: "token", name: "Plain Set Tokens", block: "blk", parent: "aaa" },
  { code: "prm", type: "promo" },
  { code: "pma", type: "masterpiece" },
  { code: "ust", type: "funny" },
  { code: "hho", type: "funny" },
  { code: "ddd", type: "expansion", missing: true },
  // It took the code of the set above, which the set list dropped.
  { code: "ddd", type: "expansion", id: setIdFor("ddd2") },
];
const IMAGES = Object.fromEntries(
  ["thumb", "grid", "display"].map((size) => [size, `https://cards.scryfall.io/${size}/a.webp`]),
);

const printingSpec = fc.record({
  card: fc.nat(40),
  idOrder: fc.nat(0xffff),
  place: each(...SETS.map(({ code, id }) => [code, id ?? setIdFor(code)] as const)),
  // Some have no digits, and some share a set and a number with another.
  number: each(
    (n: number) => `${n}`,
    (n: number) => `${n}s`,
    (n: number) => `J22-${n}`,
    (n: number) => `${n}`.replaceAll(/\d/g, (digit) => "ABCDEFGHIJ"[Number(digit)]!),
    () => "7",
  ),
  missing: often(false, false, true),
  // Two cards on one printing, which has no oracle ID.
  twoCards: often(false, false, false, true),
  look: fc.record({
    released_at: each("1995-06-01", "2015-03-27", "2099-01-01"),
    lang: often("en", "ja"),
    finishes: fc.subarray(FINISHES),
    promo: fc.boolean(),
    promo_types: often<string[]>([], ["ripplefoil"], ["upsidedown"], ["playtest"], ["glossy"]),
    border_color: often("black", "silver", "borderless"),
    layout: often("normal", "token", "emblem"),
    legalities: often({ vintage: "legal" }, { vintage: "not_legal" }),
    type_line: often("Creature — Elf", "Stickers", "Card", "Land — Forest", "Dungeon"),
    colors: each([], ["G"], ["W", "U"]),
    color_identity: each([], ["G"], ["W", "U"], ["B"]),
    rarity: each("common", "rare", "mythic"),
    image_uris: each(undefined, null, IMAGES, { ...IMAGES, grid: "https://example.com/a.webp" }),
    all_parts: often(undefined, [
      { id: printingIdOf(9_999), name: "Elf", component: "token" as const },
    ]),
  }),
  art: fc.nat(30),
  prices: fc.record({
    nonfoil: each(null, "0.50", "3.00"),
    foil: each(null, "2.00", "9.00"),
    etched: each(null, "1.00"),
  }),
  copies: fc.uniqueArray(
    fc.record({
      shop: each("test-downtown", "test-midtown", "test-oklahoma-city", "test-unlisted"),
      finish: each(...FINISHES),
      lang: often("en", "ja"),
      shopPrice: each(null, "1.00", "4.00", "10.00"),
      inStock: often(true, false),
    }),
    { maxLength: 3, selector: ({ shop, finish, lang }) => `${shop} ${finish} ${lang}` },
  ),
});
const digitalSpec = fc.record({
  card: fc.nat(40),
  set: each("aaa", "ddd", "arn"),
  setId: each(setIdFor("aaa"), setIdFor("ddd"), setIdFor("digit")),
  variation: often(false, true),
});

const catalogues = fc
  .tuple(
    fc.array(printingSpec, { minLength: 120, maxLength: 160, size: "max" }),
    fc.array(digitalSpec, { minLength: 10, maxLength: 20, size: "max" }),
  )
  .map(([specs, digital]): Catalogue => {
    const ids = specs.map(({ idOrder }, n) => printingIdOf(n, idOrder));
    return {
      sets: SETS,
      printings: specs.map(({ card, place, number, twoCards, look, art }, n) =>
        madePrinting(ids[n]!, card, {
          ...look,
          ...{ set: place[0], set_id: place[1], collector_number: number(n + 1) },
          // A set of promos alone counts as a promo set, whatever its type.
          promo: look.promo || place[0] === "pma",
          ...{ reprint: n % 2 === 0, illustration_id: pictureIdOf(art) },
          ...(twoCards && {
            ...{ name: "Left // Right", layout: "reversible_card", oracle_id: null },
            ...{ cmc: undefined, colors: undefined, type_line: undefined },
            card_faces: ["Left", "Right"].map((name, side) => ({
              ...{ name, oracle_id: oracleIdOf(9_000 + side), cmc: 1, colors: [] },
              ...{ type_line: look.type_line, oracle_text: "" },
            })),
          }),
        }),
      ),
      missing: ids.filter((_, n) => specs[n]!.missing),
      digital: digital.map(({ card, set, setId, variation }, n) => ({
        ...{ id: printingIdOf(5_000 + n), oracleId: oracleIdOf(card), set, setId, variation },
      })),
      prices: specs.flatMap(({ prices }, n) =>
        FINISHES.flatMap((finish) => {
          const price = prices[finish];
          return price === null ? [] : [{ scryfallId: ids[n]!, finish, price }];
        }),
      ),
      stock: specs.flatMap(({ copies }, n) =>
        copies.map((copy) => ({ ...copy, scryfallId: ids[n]! })),
      ),
    };
  });

const WORDS = [
  ...["game:paper", "is:default", "is:atypical", "is:funny", "is:related", "is:extra", "is:unique"],
  ...["prints=1", "prints>1", "paperprints=1", "sets=1", "papersets>1", "illustrations>1"],
  ...["in:aaa", "in:rare", "in:ddd", "s:ddd", "s:aaa", "s:taa", 's:"plain set tokens"', "st:promo"],
  ...["b:aaa", 'b:"plain set"', "g:taa", "g:plainset", "t:elf", "t:token", "t>token", "is:reprint"],
  ...["is:foil", "is:etched", "usd<2", "usdfoil>1", "usdetched=1", "cheapest:usd", "shopprice<5"],
  ...["lang:ja", 'shop:"Test Midtown Cards"', "cn:7", "-cn:7", "-cn:7s", "cn>50", "new:art"],
  ...["new:rarity", "is:glossy", "c:g", "id:wu", "border:silver", '"card 1"', "!left", "name:/1/"],
  ...["f:vintage", "wm:izzet", "a:nobody", "layout:token", "is:promo", "year<2000"],
];
const TULSA = { lat: 36.16, lng: -95.98 };
const asked = fc
  .record({
    words: fc.array(fc.tuple(each("", "", "-"), each(...WORDS)), { minLength: 1, maxLength: 3 }),
    join: each(" ", " or "),
    unique: each("cards", "cards", "prints", "art"),
    prefer: each(...PREFERENCES, undefined),
    order: each("name", "released", "set", "usd", "shopprice", "color", "rarity"),
    direction: each("asc", "desc"),
    extras: each("", "", "include:extras"),
    area: each(undefined, undefined, { place: TULSA, miles: 2 }, { place: TULSA, miles: 200 }),
    includeUnstocked: fc.boolean(),
    page: each(1, 1, 2),
    pageSize: each(5, 60, 500),
  })
  .map(({ words, join, unique, prefer, order, direction, extras, ...request }): SearchRequest => {
    const typed = words.map(([minus, word]) => (word.startsWith("-") ? word : minus + word));
    const options = [`unique:${unique}`, `order:${order}`, `direction:${direction}`, extras];
    if (prefer) options.push(`prefer:${prefer}`);
    return { text: `(${typed.join(join)}) ${options.join(" ")}`, ...request };
  });

// Every card, shown by each pick.
const everyPick = PREFERENCES.map((prefer): SearchRequest => {
  const text = `game:paper prefer:${prefer} include:extras include:unstocked`;
  return { text, pageSize: 500 };
});

describe.skipIf(gate.skip)("the search daemon", () => {
  it("answers every search about picks, extras, counts, prices, pictures and copies as Postgres does (#82, #164, #166, #895, #1021, LCB-240, LCB-360)", async () => {
    const { database } = here;
    const binary = gate.requireBinary();
    await fc.assert(
      fc.asyncProperty(
        catalogues,
        fc.array(asked, { minLength: 50, maxLength: 50, size: "max" }),
        async (catalogue, requests) => {
          await resetScryfall(database);
          await fill(database.db, catalogue);
          await database.db.execute(sql`REFRESH MATERIALIZED VIEW card_name`);
          const daemon = await startSearchDaemon(binary, "lcb-sql-results-");
          try {
            await verified(database, daemon.checkedGeneration());
            for (const request of [...everyPick, ...requests]) {
              vi.stubEnv("LCB_SEARCH_SOCKET", "");
              const fromPostgres = await search(database.db, request);
              vi.stubEnv("LCB_SEARCH_SOCKET", daemon.socket);
              // Off, a search the daemon can't answer fails instead of asking Postgres.
              vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
              const fromDaemon = await search(database.db, request);
              expect(fromDaemon, JSON.stringify(request)).toEqual(fromPostgres);
            }
          } finally {
            vi.unstubAllEnvs();
            await daemon.stop();
            await database.db.execute(sql`DELETE FROM search_publication`);
            await resetScryfall(database);
          }
        },
      ),
      databaseRuns(1),
    );
  });
});
