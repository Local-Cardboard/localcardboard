import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { refreshCardNames } from "@/db/card-names";
import { conditions } from "@/db/schema";
import { loadShops } from "@/db/shops";
import { scryfallLanguages } from "@/lib/scryfall/languages";
import { MADE_UP_SOURCE, type ShopStockLine, writeShopStock } from "@/db/stock";
import { resetScryfall, resetShops, type TestDatabase } from "../db";
import { testShop } from "../fixtures";
import {
  cardShapeLines,
  commanderRoleLines,
  copyLines,
  criteriaLines,
  defaultLines,
  defaultSetLines,
  editedLine,
  extrasLines,
  extrasSetLines,
  flagLines,
  frameLines,
  historyLines,
  layoutLines,
  loadPrices,
  loadPrintings,
  loadSets,
  lookLines,
  manaLines,
  markMissing,
  pictureLines,
  printingNicknameLines,
  promoKindLines,
  relatedLines,
  representativeLines,
  rulesTypeLines,
  searchLine,
  searchLines,
  setKindLines,
  setKindSetLines,
  setListLines,
  setsLines,
  specialFoilLines,
  statManaRuleLines,
  statsLines,
  suggestSetLines,
  testPoint,
  testShops,
  textLines,
  twoCardReversibleLine,
  typeCatalogLines,
  typeRuleLines,
  typeWordLines,
} from "../search-fixtures";
import { syntheticId } from "../scryfall-fixtures";

// What cross-engines.test.ts reads: the search tests' real printings, and made-up cards that
// hold every state of two printings at three shops.

const [near, far, unlisted] = ["test-downtown", "test-oklahoma-city", "test-unlisted"] as const;

// Shops outside the area, one for each way to have one card: made-up stock, a real import,
// both in turn, or made-up stock beside a real listing of another card.
const HISTORIES = ["made-up", "real", "replaced", "beside"] as const;
export const historyShops = HISTORIES.flatMap((history) =>
  [true, false].flatMap((inStock) =>
    [true, false].map((listed) => ({
      slug: `${history}-${inStock ? "in" : "out"}-${listed ? "listed" : "unlisted"}`,
      history,
      inStock,
      listed,
    })),
  ),
);

const shops = [
  ...testShops,
  ...historyShops.map(({ slug, listed }, n) =>
    testShop(slug, { listed, location: { lat: 40 + n, lng: -100, source: "manual" } }),
  ),
];

// A card with one printing in a normal set and a second that is normal, an extra or
// missing from Scryfall. Each shop has no line of a printing, one sold out or one in stock.
export type Second = "normal" | "extra" | "missing";
type Held = "none" | "sold out" | "in stock";
interface Line {
  shop: string;
  held: Held;
  price: string | null;
}
export interface StateCard {
  name: string;
  second: Second;
  printings: { id: string; lines: Line[] }[];
}

const NEAR: Held[] = ["none", "sold out", "in stock"];
const FAR: Held[] = ["none", "in stock"];
const letters = (n: number) =>
  [676, 26, 1].map((of) => String.fromCharCode(97 + (Math.floor(n / of) % 26))).join("");

export const stateCards: StateCard[] = (["normal", "extra", "missing"] as const)
  .flatMap((second) =>
    NEAR.flatMap((firstNear) =>
      FAR.flatMap((firstFar) =>
        NEAR.flatMap((secondNear) =>
          FAR.map((secondFar) => ({ second, firstNear, firstFar, secondNear, secondFar })),
        ),
      ),
    ),
  )
  .map(({ second, firstNear, firstFar, secondNear, secondFar }, n) => ({
    name: `Statecard ${letters(n)}`,
    second,
    printings: [
      {
        id: syntheticId(0x10000 + 2 * n),
        lines: [
          { shop: near, held: firstNear, price: "3.00" },
          { shop: far, held: firstFar, price: null },
          { shop: unlisted, held: "in stock", price: "0.10" },
        ],
      },
      {
        id: syntheticId(0x10001 + 2 * n),
        lines: [
          { shop: near, held: secondNear, price: "1.00" },
          { shop: far, held: secondFar, price: "2.00" },
        ],
      },
    ],
  }));

const bolt = searchLine("Lightning Bolt", "m11");
// wc97 is a memorabilia set, so its printings are extras.
const SETS: Record<Second, string> = { normal: "m11", missing: "m11", extra: "wc97" };
const cardId = (n: number) => syntheticId(0x20000 + n);
const stateLines = stateCards.flatMap(({ name, second, printings }, n) =>
  printings.map(({ id }, at) =>
    editedLine(bolt, 0, {
      id,
      name,
      oracle_id: cardId(n),
      collector_number: `${n + 1}${"ab"[at]}`,
      set: at === 0 ? "m11" : SETS[second],
      type_line: "Artifact — Statecard",
      released_at: "2020-01-01",
    }),
  ),
);

// One card with a printing for each finish a listing can have, sold in that finish alone.
export const FINISHES = ["nonfoil", "foil", "etched"] as const;
export const finishPrintings = FINISHES.map((finish, n) => ({
  finish,
  id: syntheticId(0x30000 + n),
}));
const finishLines = finishPrintings.map(({ id }, n) =>
  editedLine(bolt, 0, {
    id,
    name: "Finishcard",
    oracle_id: syntheticId(0x30010),
    collector_number: `${900 + n}`,
    finishes: FINISHES,
  }),
);

// A card due out in a year, with an older printing, so "not out yet" decides its picture.
const future = `${new Date().getUTCFullYear() + 1}-06-01`;
const soonLines = [
  { id: 0x30020, released_at: future, collector_number: "910" },
  { id: 0x30021, released_at: "2015-01-01", collector_number: "911" },
].map(({ id, ...changes }) =>
  editedLine(bolt, 0, {
    id: syntheticId(id),
    name: "Sooncard",
    oracle_id: syntheticId(0x30022),
    ...changes,
  }),
);

const madeUpLine = editedLine(bolt, 0, {
  id: syntheticId(0x30030),
  name: "Madeupcard",
  oracle_id: syntheticId(0x30031),
  collector_number: "920",
});
export const MADE_UP_CARD = { key: syntheticId(0x30031), printing: syntheticId(0x30030) };

// One card a shop has in every finish, condition and language.
export const LINES_CARD = { key: syntheticId(0x30041), printing: syntheticId(0x30040) };
const linesLine = editedLine(bolt, 0, {
  id: LINES_CARD.printing,
  name: "Linescard",
  oracle_id: LINES_CARD.key,
  collector_number: "930",
  finishes: FINISHES,
});
export const everyLine = FINISHES.flatMap((finish) =>
  conditions.flatMap((condition) => scryfallLanguages.map((lang) => ({ finish, condition, lang }))),
);

const readLines = (path: string) =>
  readFileSync(`test/fixtures/search/${path}`, "utf8").trim().split("\n");
const by = (key: "id" | "code", lines: string[]) => [
  ...new Map(
    lines.map((line) => [(JSON.parse(line) as Record<string, string>)[key], line]),
  ).values(),
];

export const realLines = by("id", [
  ...searchLines,
  ...statsLines,
  ...manaLines,
  ...textLines,
  ...setsLines,
  ...lookLines,
  ...criteriaLines,
  ...relatedLines,
  ...layoutLines,
  ...typeRuleLines,
  ...representativeLines,
  ...typeWordLines,
  ...typeCatalogLines,
  ...rulesTypeLines,
  ...setKindLines,
  ...pictureLines,
  ...frameLines,
  ...statManaRuleLines,
  ...commanderRoleLines,
  ...cardShapeLines,
  ...printingNicknameLines,
  ...flagLines,
  ...extrasLines,
  ...promoKindLines,
  ...specialFoilLines,
  ...defaultLines,
  ...copyLines,
  ...historyLines,
  twoCardReversibleLine(),
]);

export const setLines = by("code", [
  ...setListLines,
  ...setKindSetLines,
  ...extrasSetLines,
  ...defaultSetLines,
  ...readLines("history-sets.jsonl"),
  ...suggestSetLines,
]);

const idOf = (line: string) => (JSON.parse(line) as { id: string }).id;

// Every printing of olep is an extra, and all are hidden here.
const hiddenExtras = realLines
  .filter((line) => (JSON.parse(line) as { set: string }).set === "olep")
  .map(idOf);

// `left` is how many copies the shop has, or only whether it has any.
const stock = (
  scryfallId: string,
  left: number | boolean,
  shopPrice: string | null,
): ShopStockLine => ({
  scryfallId,
  finish: "nonfoil",
  condition: "near_mint",
  lang: "en",
  shopPrice,
  ...(typeof left === "number" ? { quantity: left } : { inStock: left }),
});

// The real printings a shop near by and one far away have, some without a price.
const realStock = (every: number, from: number) =>
  realLines
    .filter((_, n) => n % every === from)
    .map((line, n) => stock(idOf(line), 1 + (n % 3), n % 4 === 0 ? null : `${1 + (n % 7)}.25`));

export async function loadCrossCards(database: TestDatabase): Promise<void> {
  const { db } = database;
  await resetShops(database);
  await resetScryfall(database);
  await loadSets(database, setLines);
  await loadPrintings(database, [
    ...realLines,
    ...stateLines,
    ...finishLines,
    ...soonLines,
    madeUpLine,
    linesLine,
  ]);
  await markMissing(database, [
    ...stateCards.flatMap(({ second, printings }) =>
      second === "missing" ? [printings[1]!.id] : [],
    ),
    ...hiddenExtras,
  ]);
  // Without these row counts Postgres takes seconds to build the names.
  await database.rows(sql`ANALYZE card_printing`);
  await refreshCardNames(db);
  await loadPrices(
    database,
    realLines
      .map(
        (line) => JSON.parse(line) as { id: string; finishes: ("nonfoil" | "foil" | "etched")[] },
      )
      .filter(({ finishes }, n) => n % 3 > 0 && finishes.length > 0)
      .map(({ id, finishes }, n) => ({
        scryfallId: id,
        finish: finishes[0]!,
        price: `${(n * 37) % 90}.${10 + (n % 80)}`,
      })),
  );
  await loadShops(db, shops);

  const arrivedAt = new Date("2026-11-01T10:00:00Z");
  const held = (shop: string) =>
    stateCards.flatMap(({ printings }) =>
      printings.flatMap(({ id, lines }, at) =>
        lines
          .filter((line) => line.shop === shop && line.held !== "none")
          .map(({ held, price }) => {
            const inStock = held === "in stock";
            return stock(id, at === 0 ? (inStock ? 2 : 0) : inStock, price);
          }),
      ),
    );
  const finishes = finishPrintings.map(({ id, finish }) => ({ ...stock(id, 1, "4.00"), finish }));
  const lists: Record<string, ShopStockLine[]> = {
    [near]: [...held(near), ...finishes, ...realStock(3, 0)],
    [far]: [
      ...held(far),
      ...realStock(4, 1),
      ...everyLine.map((line) => ({ ...stock(LINES_CARD.printing, 1, null), ...line })),
    ],
    [unlisted]: [...held(unlisted), ...realStock(2, 1)],
    "test-midtown": realStock(5, 2),
  };
  for (const { slug: shop, history, inStock } of historyShops) {
    const lines = [stock(MADE_UP_CARD.printing, inStock ? 1 : 0, "1.00")];
    if (history !== "real") {
      await writeShopStock(db, { shop, source: MADE_UP_SOURCE, arrivedAt, lines });
    }
    if (history === "beside") lists[shop] = [stock(finishPrintings[0]!.id, 1, "1.00")];
    else if (history !== "made-up") lists[shop] = lines;
  }
  const later = new Date(arrivedAt.getTime() + 60_000);
  for (const [shop, lines] of Object.entries(lists)) {
    await writeShopStock(db, { shop, source: "test", arrivedAt: later, lines });
  }
}

export const AREA = { place: testPoint, miles: 10 };
export const inArea = new Set<string>([near, "test-midtown"]);
export const listedShops = new Set(shops.filter(({ listed }) => listed).map(({ slug }) => slug));
