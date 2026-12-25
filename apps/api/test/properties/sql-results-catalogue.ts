import { sql } from "drizzle-orm";
import { afterAll, beforeAll, vi } from "vitest";
import type { Db } from "@/db/query";
import { search, type SearchCard, type SearchRequest } from "@/db/search/engine";
import type { Finish } from "@/db/schema";
import { loadShops } from "@/db/shops";
import { processPrintingLine } from "@/lib/scryfall/printings";
import { setShape } from "@/lib/scryfall/shapes";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "../db";
import { testShops } from "../search-fixtures";

// Small made-up catalogues for the property tests of search results. Each is written in a
// transaction that is undone, so a run takes milliseconds and leaves the tables empty.

export type Fields = Record<string, unknown>;

export interface MadePrinting extends Fields {
  id: string;
  oracle_id: string | null;
  name: string;
  set: string;
  set_id: string;
  collector_number: string;
  lang: string;
  released_at: string;
  finishes: Finish[];
}

export interface MadeSet {
  code: string;
  type: string;
  id?: string;
  name?: string;
  block?: string | null;
  parent?: string | null;
  missing?: boolean;
}

export interface MadeStock {
  shop: string;
  scryfallId: string;
  finish: Finish;
  lang?: string;
  condition?: string;
  shopPrice: string | null;
  inStock?: boolean;
}

export interface MadePrice {
  scryfallId: string;
  finish: Finish;
  price: string;
}

export interface Catalogue {
  sets?: MadeSet[];
  printings: MadePrinting[];
  // IDs of printings Scryfall no longer lists.
  missing?: string[];
  // Digital-only printings, which only the print counts read.
  digital?: {
    id: string;
    oracleId: string | null;
    set: string;
    setId: string | null;
    variation: boolean;
  }[];
  prices?: MadePrice[];
  stock?: MadeStock[];
}

const hex = (n: number, digits: number) => n.toString(16).padStart(digits, "0");

// IDs that differ by kind, and sort by `order` before `n`.
export const printingIdOf = (n: number, order = 0) =>
  `${hex(order, 8)}-0000-4000-8000-${hex(n, 12)}`;
export const oracleIdOf = (n: number) => `0c000000-0000-4000-8000-${hex(n, 12)}`;
export const pictureIdOf = (n: number) => `a7000000-0000-4000-8000-${hex(n, 12)}`;
export const setIdFor = (code: string) =>
  `5e700000-0000-4000-8000-${Buffer.from(code).toString("hex").padStart(12, "0").slice(-12)}`;

export const copyOf = (
  scryfallId: string,
  shop: string,
  changes: Partial<MadeStock> = {},
): MadeStock => ({ scryfallId, shop, finish: "nonfoil", shopPrice: "1.00", ...changes });

// A plain paper printing, which every other printing here changes.
export function madePrinting(id: string, card: number, changes: Fields = {}): MadePrinting {
  const set = typeof changes.set === "string" ? changes.set : "aaa";
  return {
    id,
    oracle_id: oracleIdOf(card),
    name: `Card ${card}`,
    layout: "normal",
    set,
    set_id: setIdFor(set),
    collector_number: "1",
    lang: "en",
    released_at: "2020-01-01",
    rarity: "common",
    finishes: ["nonfoil"],
    legalities: { vintage: "legal" },
    games: ["paper"],
    border_color: "black",
    frame: "2015",
    digital: false,
    colors: [],
    color_identity: [],
    cmc: 1,
    keywords: [],
    type_line: "Artifact",
    oracle_text: "",
    ...changes,
  };
}

function storedPrinting(printing: MadePrinting): unknown {
  const read = processPrintingLine(JSON.stringify(printing), 1);
  if (read.kind !== "printing") throw new Error(`not a paper printing: ${JSON.stringify(read)}`);
  return JSON.parse(read.printing.json);
}

function storedSet(set: MadeSet): { data: unknown; missing: boolean } {
  const data = setShape.parse({
    id: set.id ?? setIdFor(set.code),
    code: set.code,
    name: set.name ?? `Set ${set.code}`,
    set_type: set.type,
    released_at: "2020-01-01",
    block_code: set.block ?? null,
    parent_set_code: set.parent ?? null,
    icon_svg_uri: "https://svgs.scryfall.io/sets/default.svg",
    digital: false,
  });
  return { data, missing: set.missing ?? false };
}

export async function fill(tx: Db, catalogue: Catalogue): Promise<void> {
  const { sets = [], missing = [], digital = [], prices = [], stock = [] } = catalogue;
  const list = (rows: unknown[]) => {
    const json = JSON.stringify(rows);
    return sql`${json}::text::jsonb`;
  };
  if (sets.length > 0) {
    const setRows = list(sets.map(storedSet));
    await tx.execute(sql`INSERT INTO card_set (data, missing_since)
      SELECT data, CASE WHEN missing THEN DATE '2026-11-05' END
      FROM jsonb_to_recordset(${setRows}) AS x (data jsonb, missing boolean)`);
  }
  const gone = new Set(missing);
  const printings = catalogue.printings.map((printing) => ({
    data: storedPrinting(printing),
    missing: gone.has(printing.id),
  }));
  const printingRows = list(printings);
  await tx.execute(sql`INSERT INTO card_printing (data, missing_since)
    SELECT data, CASE WHEN missing THEN DATE '2026-11-05' END
    FROM jsonb_to_recordset(${printingRows}) AS x (data jsonb, missing boolean)`);
  if (digital.length > 0) {
    const digitalRows = list(digital);
    await tx.execute(sql`INSERT INTO digital_printing (scryfall_id, oracle_id, set_code, set_id, variation)
      SELECT id, "oracleId", "set", "setId", variation FROM jsonb_to_recordset(${digitalRows})
        AS x (id uuid, "oracleId" uuid, "set" text, "setId" uuid, variation boolean)`);
  }
  if (prices.length > 0) {
    const priceRows = list(prices);
    await tx.execute(sql`INSERT INTO card_price (scryfall_id, provider, finish, price, currency, price_date)
      SELECT "scryfallId", 'tcgplayer', finish, price, 'USD', DATE '2026-11-05'
      FROM jsonb_to_recordset(${priceRows}) AS x ("scryfallId" uuid, finish text, price numeric)`);
  }
  if (stock.length > 0) {
    const stockRows = list(stock);
    await tx.execute(sql`INSERT INTO stock_line
        (shop_id, scryfall_id, finish, condition, lang, in_stock, shop_price, source)
      SELECT shop.id, "scryfallId", finish, coalesce(condition, 'near_mint'), coalesce(x.lang, 'en'),
        coalesce("inStock", true), "shopPrice", 'test'
      FROM jsonb_to_recordset(${stockRows}) AS x (shop text, "scryfallId" uuid, finish text,
        condition text, lang text, "inStock" boolean, "shopPrice" numeric)
      JOIN shop ON shop.slug = x.shop`);
  }
}

// Runs `work` on the database as if it held only the catalogue, then undoes everything.
export async function undone<T>(database: TestDatabase, work: (tx: Db) => Promise<T>): Promise<T> {
  const undo = new Error("undo");
  let result: T | undefined;
  await database.db
    .transaction(async (tx: Db) => {
      result = await work(tx);
      throw undo;
    })
    .catch((error: unknown) => {
      if (error !== undo) throw error;
    });
  return result as T;
}

// The test file's database, holding testShops and nothing else.
export function emptyCatalogue(): { readonly database: TestDatabase } {
  // PGlite runs Postgres in WebAssembly several times slower than a native server.
  // Match databaseRuns's 20 s interrupt limit in sql-results-model.ts without changing vitest.config.ts.
  if (!hasRealPostgres && process.env.LCB_PROOFS !== "full") {
    vi.setConfig({ testTimeout: 25_000 });
  }
  const held: { database?: TestDatabase } = {};
  beforeAll(async () => {
    held.database = await openTestDatabase();
    await resetShops(held.database);
    await resetScryfall(held.database);
    await loadShops(held.database.db, testShops);
  });
  afterAll(async () => {
    if (!held.database) return;
    await resetShops(held.database);
    await held.database.close();
  });
  return {
    get database() {
      return held.database!;
    },
  };
}

export type Found = Extract<Awaited<ReturnType<typeof search>>, { ok: true }>;

export async function found(
  db: Db,
  text: string,
  options: Omit<SearchRequest, "text"> = {},
): Promise<Found> {
  const result = await search(db, { text, pageSize: 5_000, ...options });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result;
}

export const idsOf = (result: { cards: SearchCard[] }) =>
  result.cards.map((card) => card.printing.scryfallId);

// Every printing the search matches, extras and unstocked ones too.
export const EVERY = "unique:prints include:extras include:unstocked";
