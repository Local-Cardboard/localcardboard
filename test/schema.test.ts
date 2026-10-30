import { is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadShops } from "@/db/shops";
import * as schema from "@/db/schema";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import {
  loadPrintings,
  loadStock,
  printingId,
  searchLine,
  testShops,
  type TestStockLine,
} from "./search-fixtures";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

afterAll(async () => {
  await database.close();
});

interface DatabaseColumn {
  table_name: string;
  column_name: string;
  is_nullable: "YES" | "NO";
  is_generated: "ALWAYS" | "NEVER";
}

// What the schema says about each column, by "table.column".
function schemaColumns() {
  const columns = new Map<string, { notNull: boolean; generated: boolean }>();
  for (const value of Object.values(schema)) {
    if (!is(value, PgTable)) continue;
    const table = getTableConfig(value);
    const inPrimaryKey = new Set(
      table.primaryKeys.flatMap((key) => key.columns.map((column) => column.name)),
    );
    for (const column of table.columns) {
      columns.set(`${table.name}.${column.name}`, {
        notNull: column.notNull || inPrimaryKey.has(column.name),
        generated: column.generated !== undefined,
      });
    }
  }
  return columns;
}

describe("the migrated database", () => {
  // drizzle-kit leaves NOT NULL off a generated column it adds or changes, while its
  // snapshot says the rule is there, so nothing else would notice.
  it("has the schema's NOT NULL and generated rules on every column", async () => {
    const expected = schemaColumns();
    const tables = [...new Set([...expected.keys()].map((key) => key.split(".")[0]!))];
    const tableList = sql.join(
      tables.map((table) => sql`${table}`),
      sql`, `,
    );
    const actual = await database.rows<DatabaseColumn>(sql`
      SELECT table_name, column_name, is_nullable, is_generated
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN (${tableList})`);
    const found = new Map(actual.map((row) => [`${row.table_name}.${row.column_name}`, row]));

    const problems: string[] = [];
    for (const [key, want] of expected) {
      const [table, column] = key.split(".");
      const alter = `ALTER TABLE ${table} ALTER COLUMN ${column}`;
      const got = found.get(key);
      if (!got) {
        problems.push(`${key}: not in the database; run npm run db:generate`);
        continue;
      }
      const notNull = got.is_nullable === "NO";
      if (want.notNull && !notNull) {
        problems.push(`${key}: NOT NULL in the schema only; add ${alter} SET NOT NULL;`);
      } else if (!want.notNull && notNull) {
        problems.push(`${key}: NOT NULL in the database only; add ${alter} DROP NOT NULL;`);
      }
      const generated = got.is_generated === "ALWAYS";
      if (want.generated && !generated) {
        problems.push(`${key}: generated in the schema only; run npm run db:generate`);
      } else if (!want.generated && generated) {
        problems.push(`${key}: generated in the database only; add ${alter} DROP EXPRESSION;`);
      }
    }
    for (const key of found.keys()) {
      if (!expected.has(key)) problems.push(`${key}: not in the schema; run npm run db:generate`);
    }
    expect(problems).toEqual([]);
  });
});

describe("the stock table", () => {
  const shock = (changes: Partial<TestStockLine> = {}): TestStockLine => ({
    shop: "test-downtown",
    scryfallId: printingId("Shock"),
    ...changes,
  });

  beforeEach(async () => {
    await resetShops(database);
    await resetScryfall(database);
    await loadShops(database.db, testShops);
    await loadPrintings(database, [searchLine("Shock")]);
  });

  it("keeps one row per shop, printing, finish, condition and language", async () => {
    await loadStock(database, [
      shock(),
      shock({ shop: "test-midtown" }),
      shock({ finish: "foil" }),
      shock({ condition: "lightly_played" }),
      shock({ lang: "ja" }),
    ]);
    await expect(loadStock(database, [shock({ quantity: 3 })])).rejects.toThrow();
  });

  it("takes a quantity, or only an in-stock flag", async () => {
    await loadStock(database, [
      shock({ quantity: 4 }),
      shock({ shop: "test-midtown", quantity: null, inStock: true }),
      shock({ finish: "foil", quantity: 0 }),
    ]);
    const rows = await database.rows<{ quantity: number | null; in_stock: boolean }>(
      sql`SELECT quantity, in_stock FROM stock_line ORDER BY quantity NULLS LAST`,
    );
    expect(rows).toEqual([
      { quantity: 0, in_stock: false },
      { quantity: 4, in_stock: true },
      { quantity: null, in_stock: true },
    ]);
  });

  it.each([
    ["a finish that isn't nonfoil, foil or etched", shock({ finish: "gilded" as "foil" })],
    ["a negative quantity", shock({ quantity: -1, inStock: false })],
    ["a quantity that disagrees with the in-stock flag", shock({ quantity: 0, inStock: true })],
    ["a shop price of zero", shock({ shopPrice: "0.00" })],
    ["a negative shop price", shock({ shopPrice: "-1.00" })],
    ["a condition outside the five", shock({ condition: "mint" })],
    ["a language that isn't a Scryfall code", shock({ lang: "xx" })],
    [
      "a printing that isn't in Scryfall's file",
      shock({ scryfallId: "00000000-0000-4000-8000-000000000000" }),
    ],
  ])("rejects %s", async (_, line) => {
    await expect(loadStock(database, [line])).rejects.toThrow();
  });

  it("takes each of the five conditions", async () => {
    const conditions = [
      "near_mint",
      "lightly_played",
      "moderately_played",
      "heavily_played",
      "damaged",
    ];
    await loadStock(
      database,
      conditions.map((condition) => shock({ condition })),
    );
  });
});
