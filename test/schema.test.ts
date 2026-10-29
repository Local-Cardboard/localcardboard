import { is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { openTestDatabase, type TestDatabase } from "./db";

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
    const actual = await database.rows<DatabaseColumn>(sql`
      SELECT table_name, column_name, is_nullable, is_generated
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN (${sql.join(
        tables.map((table) => sql`${table}`),
        sql`, `,
      )})`);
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
