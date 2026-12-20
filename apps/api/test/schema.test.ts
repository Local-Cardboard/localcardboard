import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { is, sql, type SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { rows } from "@/db/query";
import * as schema from "@/db/schema";
import { findWrittenCards } from "@/db/written-cards";
import { openTestDatabase, resetScryfall, resetTags, type TestDatabase } from "./db";
import { loadPrintings, printingId, searchLine } from "./search-fixtures";

function schemaDdlStatements(): string[] {
  const drizzleKit = join("../..", "node_modules", ".bin", "drizzle-kit");
  const ddl = execFileSync(drizzleKit, ["export"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  // Each statement ends a line with its semicolon.
  return ddl
    .split(/;\s*$/m)
    .map((statement) => statement.trim())
    .filter(Boolean);
}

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

// The schema's tables, as a list for IN (...).
function schemaTableList() {
  const tables = new Set([...schemaColumns().keys()].map((key) => key.split(".")[0]!));
  return sql.join(
    [...tables].map((table) => sql`${table}`),
    sql`, `,
  );
}

describe("the migrated database", () => {
  // A search reads these for every printing. With Postgres's default storage it
  // compresses the longest, and moves some out of the row, to keep the row under 2 kB
  // beside the stored card (drizzle/20261121105823_printing_columns_stay_in_row).
  it("keeps every lookup column of a printing in its row (storage MAIN)", async () => {
    const elsewhere = await database.rows<{ column_name: string }>(sql`
      SELECT attname AS column_name FROM pg_attribute
      WHERE attrelid = 'card_printing'::regclass AND attnum > 0 AND NOT attisdropped
        AND attlen = -1 AND attname <> 'data' AND attstorage <> 'm'`);
    const problems = elsewhere.map(
      ({ column_name }) =>
        `card_printing.${column_name}: add a migration with ALTER TABLE card_printing ALTER COLUMN ${column_name} SET STORAGE MAIN`,
    );
    expect(problems).toEqual([]);
  });

  it("leaves no pending pages in card_printing_exact_names_idx after printing writes", async () => {
    await resetScryfall(database);
    const pendingPages = async () => {
      const [row] = await database.rows<{ pages: number }>(
        sql`SELECT gin_clean_pending_list('card_printing_exact_names_idx'::regclass)::int AS pages`,
      );
      return row?.pages;
    };
    try {
      await loadPrintings(database, [searchLine("Lightning Bolt", "m11"), searchLine("Shock")]);
      expect(await pendingPages()).toBe(0);

      await expect(
        database.db.transaction(async (tx) => {
          await tx.execute(
            sql`UPDATE card_printing SET data = jsonb_set(data, '{collector_number}', '"999"')`,
          );
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      expect(await pendingPages()).toBe(0);

      expect(
        await findWrittenCards(database.db, [{ section: "main", name: "Lightning Bolt" }]),
      ).toMatchObject([{ found: "card", by: "name", name: "Lightning Bolt" }]);
    } finally {
      await resetScryfall(database);
    }
  });

  it("leaves no pending pages in tag_squashed_names_idx after tag writes", async () => {
    await resetTags(database);
    const pendingPages = async () => {
      const [row] = await database.rows<{ pages: number }>(
        sql`SELECT gin_clean_pending_list('tag_squashed_names_idx'::regclass)::int AS pages`,
      );
      return row?.pages;
    };
    const id = "00000000-0000-4000-8000-000000000042";
    try {
      await database.rows(
        sql`INSERT INTO tag (id, kind, slug, label, aliases, parent_ids, child_ids)
          VALUES (${id}, 'art', 'doppelganger', 'Doppelgänger',
                  ARRAY['kolaghan''s clan', '絶対領域'], ARRAY[]::uuid[], ARRAY[]::uuid[])`,
      );
      expect(await pendingPages()).toBe(0);
      const [stored] = await database.rows<{ squashed_names: string[] }>(
        sql`SELECT squashed_names FROM tag WHERE id = ${id}`,
      );
      expect([...stored!.squashed_names].sort()).toEqual([
        "doppelganger",
        "kolaghansclan",
        "絶対領域",
      ]);

      await expect(
        database.db.transaction(async (tx) => {
          await tx.execute(sql`UPDATE tag SET aliases = ARRAY['renamed-alias'] WHERE id = ${id}`);
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      expect(await pendingPages()).toBe(0);

      const [afterRollback] = await database.rows<{ squashed_names: string[] }>(
        sql`SELECT squashed_names FROM tag WHERE id = ${id}`,
      );
      expect([...afterRollback!.squashed_names].sort()).toEqual([
        "doppelganger",
        "kolaghansclan",
        "絶対領域",
      ]);
    } finally {
      await resetTags(database);
    }
  });

  // drizzle-kit leaves NOT NULL off a generated column it adds or changes, while its
  // snapshot says the rule is there, so nothing else would notice.
  it("has the schema's NOT NULL and generated rules on every column", async () => {
    const expected = schemaColumns();
    const tableList = schemaTableList();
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

  // Expression indexes (exactNamesOf, flavorNameOf), CHECK constraints, column types,
  // defaults, enums and generated formulas can drift from src/db/schema.ts without
  // changing any column's name or nullability. It runs drizzle-kit export as a command,
  // so it has a command test's time.
  it("matches src/db/schema.ts and src/db/card-names.ts on every column type, default, enum, index, constraint, generated expression and view", async () => {
    const tableList = schemaTableList();
    const statements = schemaDdlStatements();
    const expectedSchema = "schema_expected";

    // Each kind of definition, by key, in one namespace.
    const readCatalog = async (query: <T>(statement: SQL) => Promise<T[]>, namespace: string) => {
      const inTables = sql`n.nspname = ${namespace} AND c.relname IN (${tableList})`;
      const ofColumn = sql`FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace`;
      const withExpr = sql`${ofColumn} JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum`;
      const column = sql`c.relname || '.' || a.attname AS key`;
      const kinds = {
        "column type": sql`SELECT ${column}, format_type(a.atttypid, a.atttypmod) AS def ${ofColumn}
          WHERE ${inTables} AND a.attnum > 0 AND NOT a.attisdropped`,
        default: sql`SELECT ${column}, pg_get_expr(d.adbin, d.adrelid) AS def ${withExpr}
          WHERE ${inTables} AND a.attgenerated = '' AND NOT a.attisdropped`,
        "generated column": sql`SELECT ${column}, pg_get_expr(d.adbin, d.adrelid) AS def ${withExpr}
          WHERE ${inTables} AND a.attgenerated = 's' AND NOT a.attisdropped`,
        enum: sql`SELECT t.typname AS key, string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) AS def
          FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace JOIN pg_enum e ON e.enumtypid = t.oid
          WHERE n.nspname = ${namespace} AND t.typtype = 'e' GROUP BY t.typname`,
        index: sql`SELECT c.relname || '.' || i.relname AS key, pg_get_indexdef(i.oid) AS def
          FROM pg_index idx JOIN pg_class i ON i.oid = idx.indexrelid JOIN pg_class c ON c.oid = idx.indrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${inTables}`,
        constraint: sql`SELECT c.relname || '.' || con.conname AS key, pg_get_constraintdef(con.oid) AS def
          FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${inTables}`,
        // A view's definition holds rules it was built from, such as card_name's shown
        // printings and extras (src/db/card-names.ts). Not an extension's views, such as
        // PostGIS's geometry_columns.
        view: sql`SELECT c.relname AS key, pg_get_viewdef(c.oid) AS def
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = ${namespace} AND c.relkind IN ('v', 'm')
            AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')`,
      };
      const catalog = new Map<string, Map<string, string>>();
      for (const [kind, select] of Object.entries(kinds)) {
        const found = await query<{ key: string; def: string }>(sql`${select} ORDER BY 1`);
        const normalize = (def: string) => def.replaceAll(`${expectedSchema}.`, "public.");
        catalog.set(kind, new Map(found.map(({ key, def }) => [key, normalize(def)])));
      }
      return catalog;
    };

    const problems = await database.db.transaction(async (tx) => {
      const query = <T>(statement: SQL) => rows<T>(tx, statement);
      const actual = await readCatalog(query, "public");
      await tx.execute(sql.raw(`CREATE SCHEMA "${expectedSchema}"`));
      await tx.execute(sql.raw(`SET LOCAL search_path TO "${expectedSchema}", public`));
      for (const statement of statements) await tx.execute(sql.raw(statement));
      const expected = await readCatalog(query, expectedSchema);
      await tx.execute(sql.raw(`DROP SCHEMA "${expectedSchema}" CASCADE`));

      const issues: string[] = [];
      for (const [kind, want] of expected) {
        const got = actual.get(kind)!;
        for (const [key, def] of want) {
          if (!got.has(key)) {
            issues.push(`${kind} ${key}: missing from migrations; run npm run db:generate`);
          } else if (got.get(key) !== def) {
            issues.push(
              `${kind} ${key}: differs from the schema drizzle.config.ts names; run npm run db:generate\n  migrated: ${got.get(key)}\n  schema:   ${def}`,
            );
          }
        }
        for (const key of got.keys()) {
          if (!want.has(key))
            issues.push(`${kind} ${key}: in migrations only; run npm run db:generate`);
        }
      }
      return issues;
    });
    expect(problems).toEqual([]);
  }, 30_000);

  // Postgres sorts 'NaN'::numeric above every finite number, so `price > 0` alone lets
  // NaN in (#561, #583). Every CHECK constraint on a numeric column must refuse 'NaN',
  // including multi-column constraints where another branch could still satisfy the CHECK.
  it("refuses 'NaN' in every CHECK constraint on a numeric column", async () => {
    const checks = await database.rows<{
      table_name: string;
      constraint_name: string;
      column_name: string;
      definition: string;
      sibling_columns: {
        name: string;
        type: string;
        enum_first: string | null;
      }[];
    }>(sql`
      SELECT c.relname AS table_name, con.conname AS constraint_name,
             a.attname AS column_name, pg_get_constraintdef(con.oid) AS definition,
             COALESCE((
               SELECT json_agg(json_build_object(
                 'name', sib.attname,
                 'type', format_type(sib.atttypid, sib.atttypmod),
                 'enum_first', (
                   SELECT e.enumlabel FROM pg_enum e
                   WHERE e.enumtypid = sib.atttypid
                   ORDER BY e.enumsortorder LIMIT 1
                 )
               ) ORDER BY sib.attnum)
               FROM pg_attribute sib
               WHERE sib.attrelid = con.conrelid
                 AND sib.attnum = ANY(con.conkey)
                 AND sib.attnum <> a.attnum
             ), '[]'::json) AS sibling_columns
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = ANY(con.conkey)
      WHERE n.nspname = 'public' AND con.contype = 'c' AND a.atttypid = 'numeric'::regtype
      ORDER BY 1, 2, 3`);
    expect(checks.map(({ constraint_name }) => constraint_name)).toEqual(
      expect.arrayContaining(["card_price_price", "stock_line_shop_price"]),
    );

    const probeValuesFor = (sibling: {
      name: string;
      type: string;
      enum_first: string | null;
    }): string[] => {
      const { type, enum_first: enumFirst } = sibling;
      if (enumFirst !== null) {
        return [`NULL::${type}`, `'${enumFirst.replaceAll("'", "''")}'::${type}`];
      }
      if (/^(?:numeric|integer|bigint|smallint|real|double precision)/.test(type)) {
        return [`NULL::${type}`, `0::${type}`, `1::${type}`, `-1::${type}`];
      }
      if (type === "boolean") return ["NULL::boolean", "true", "false"];
      if (/^(?:text|character)/.test(type)) return [`NULL::${type}`, `''::${type}`, `'x'::${type}`];
      if (/^(?:date|timestamp)/.test(type)) return [`NULL::${type}`, `'2026-01-01'::${type}`];
      return [`NULL::${type}`];
    };

    const acceptsNaN = async (
      definition: string,
      columnName: string,
      siblings: { name: string; type: string; enum_first: string | null }[],
    ): Promise<boolean> => {
      const quoteId = (name: string) => `"${name.replaceAll('"', '""')}"`;
      const expr = definition.replace(/^CHECK\s*\(([\s\S]+)\)$/, "$1");
      const fromParts = [`(VALUES ('NaN'::numeric)) AS p0(${quoteId(columnName)})`];
      for (let i = 0; i < siblings.length; i++) {
        const sibling = siblings[i]!;
        const valueList = probeValuesFor(sibling)
          .map((value) => `(${value})`)
          .join(", ");
        fromParts.push(`(VALUES ${valueList}) AS p${i + 1}(${quoteId(sibling.name)})`);
      }
      const fromClause = fromParts.join(" CROSS JOIN ");
      const probe = sql.raw(
        `SELECT bool_or((${expr}) IS NOT FALSE) AS accepts_nan FROM ${fromClause}`,
      );
      const [row] = await database.rows<{ accepts_nan: boolean }>(probe);
      return Boolean(row?.accepts_nan);
    };

    // Guard the multi-column evaluator itself against disjunctions like (a <> 'NaN' OR b > 0).
    expect(
      await acceptsNaN("CHECK (((price <> 'NaN'::numeric) OR (quantity > 0)))", "price", [
        { name: "quantity", type: "integer", enum_first: null },
      ]),
    ).toBe(true);
    expect(
      await acceptsNaN(
        "CHECK (((price <> 'NaN'::numeric) AND ((quantity IS NULL) OR (quantity > 0))))",
        "price",
        [{ name: "quantity", type: "integer", enum_first: null }],
      ),
    ).toBe(false);

    const accepting: string[] = [];
    for (const check of checks) {
      const col = `"${check.column_name.replaceAll('"', '""')}"`;
      const siblings = Array.isArray(check.sibling_columns) ? check.sibling_columns : [];
      if (await acceptsNaN(check.definition, check.column_name, siblings)) {
        accepting.push(
          `${check.table_name}.${check.constraint_name} accepts 'NaN'::numeric on ${check.column_name}; add AND ${col} <> 'NaN'`,
        );
      }
    }
    expect(accepting).toEqual([]);
  });
});

describe("the price table", () => {
  beforeEach(async () => {
    await resetScryfall(database);
    await loadPrintings(database, [searchLine("Shock")]);
  });

  const insert = (price: string) =>
    database.rows(sql`INSERT INTO card_price (scryfall_id, provider, finish, price, currency, price_date)
      VALUES (${printingId("Shock")}, 'tcgplayer', 'nonfoil', ${price}, 'USD', '2026-11-24')`);

  it("takes a price above 0", async () => {
    await insert("0.01");
    expect(await database.rows(sql`SELECT price FROM card_price`)).toEqual([{ price: "0.01" }]);
  });

  it.each([
    ["0.00", /card_price_price/],
    ["-1.00", /card_price_price/],
    ["NaN", /card_price_price/],
    ["Infinity", /numeric field overflow/],
  ])("refuses a price of %s", async (price, refusal) => {
    await expect(insert(price)).rejects.toMatchObject({
      cause: { message: expect.stringMatching(refusal) },
    });
  });
});
