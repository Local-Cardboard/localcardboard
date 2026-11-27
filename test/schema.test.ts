import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { is, sql, type SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { rows } from "@/db/query";
import * as schema from "@/db/schema";
import { openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import {
  criteriaLines,
  editedLine,
  loadPrintings,
  printingId,
  searchLine,
} from "./search-fixtures";

function splitSqlStatements(ddl: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let quote: "'" | '"' | undefined;
  let escapeString = false;
  for (let i = 0; i < ddl.length; i++) {
    const ch = ddl[i];
    if (quote) {
      if (escapeString && ch === "\\") {
        i++;
      } else if (ch === quote) {
        if (ddl[i + 1] === quote) i++;
        else {
          quote = undefined;
          escapeString = false;
        }
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      const prev = ddl[i - 1] ?? "";
      const beforePrev = ddl[i - 2] ?? "";
      escapeString =
        ch === "'" && (prev === "E" || prev === "e") && !/[A-Za-z0-9_$]/.test(beforePrev);
    } else if (ch === ";") {
      const statement = ddl.slice(start, i).trim();
      if (statement) statements.push(statement);
      start = i + 1;
    }
  }
  const rest = ddl.slice(start).trim();
  if (rest) statements.push(rest);
  return statements;
}

function schemaDdlStatements(): string[] {
  const drizzleKit = join("node_modules", ".bin", "drizzle-kit");
  const ddl = execFileSync(drizzleKit, ["export"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return splitSqlStatements(ddl);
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

  // Expression indexes (exactNamesOf, flavorNameOf), CHECK constraints, column types,
  // defaults, enums and generated formulas can drift from src/db/schema.ts without
  // changing any column's name or nullability. It runs drizzle-kit export as a command,
  // so it has a command test's time.
  it("matches src/db/schema.ts and src/db/card-names.ts on every column type, default, enum, index, constraint, generated expression and view", async () => {
    const tables = [
      ...new Set([...schemaColumns().keys()].map((key) => key.split(".")[0]!)),
    ].sort();
    const tableList = sql.join(
      tables.map((table) => sql`${table}`),
      sql`, `,
    );
    const statements = schemaDdlStatements();
    const expectedSchema = "schema_expected";
    const normalize = (text: string) => text.replaceAll(`${expectedSchema}.`, "public.");

    interface NamedDef {
      key: string;
      def: string;
    }

    const readCatalog = async (query: <T>(statement: SQL) => Promise<T[]>, namespace: string) => {
      const columnTypes = await query<NamedDef>(sql`
        SELECT c.relname || '.' || a.attname AS key, format_type(a.atttypid, a.atttypmod) AS def
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ${namespace} AND c.relname IN (${tableList})
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY 1`);
      const defaults = await query<NamedDef>(sql`
        SELECT c.relname || '.' || a.attname AS key, pg_get_expr(d.adbin, d.adrelid) AS def
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = ${namespace} AND c.relname IN (${tableList})
          AND a.attgenerated = '' AND NOT a.attisdropped
        ORDER BY 1`);
      const enums = await query<NamedDef>(sql`
        SELECT t.typname AS key, string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) AS def
        FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
        JOIN pg_enum e ON e.enumtypid = t.oid
        WHERE n.nspname = ${namespace} AND t.typtype = 'e'
        GROUP BY t.typname
        ORDER BY 1`);
      const indexes = await query<NamedDef>(sql`
        SELECT c.relname || '.' || i.relname AS key, pg_get_indexdef(i.oid) AS def
        FROM pg_index idx
        JOIN pg_class i ON i.oid = idx.indexrelid
        JOIN pg_class c ON c.oid = idx.indrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ${namespace} AND c.relname IN (${tableList})
        ORDER BY 1`);
      const constraints = await query<NamedDef>(sql`
        SELECT c.relname || '.' || con.conname AS key, pg_get_constraintdef(con.oid) AS def
        FROM pg_constraint con
        JOIN pg_class c ON c.oid = con.conrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ${namespace} AND c.relname IN (${tableList})
        ORDER BY 1`);
      const generated = await query<NamedDef>(sql`
        SELECT c.relname || '.' || a.attname AS key, pg_get_expr(d.adbin, d.adrelid) AS def
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = ${namespace} AND c.relname IN (${tableList})
          AND a.attgenerated = 's' AND NOT a.attisdropped
        ORDER BY 1`);
      // A view's definition holds rules it was built from, such as card_name's shown
      // printings and extras (src/db/card-names.ts), which can change in their modules.
      // Not an extension's views, such as PostGIS's geometry_columns.
      const views = await query<NamedDef>(sql`
        SELECT c.relname AS key, pg_get_viewdef(c.oid) AS def
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ${namespace} AND c.relkind IN ('v', 'm')
          AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
        ORDER BY 1`);
      const asMap = (list: NamedDef[]) =>
        new Map(list.map(({ key, def }) => [key, normalize(def)]));
      return {
        views: asMap(views),
        columnTypes: asMap(columnTypes),
        defaults: asMap(defaults),
        enums: asMap(enums),
        indexes: asMap(indexes),
        constraints: asMap(constraints),
        generated: asMap(generated),
      };
    };

    const diff = (kind: string, actual: Map<string, string>, expected: Map<string, string>) => {
      const issues: string[] = [];
      for (const [key, want] of expected) {
        const got = actual.get(key);
        if (got === undefined) {
          issues.push(`${kind} ${key}: missing from migrations; run npm run db:generate`);
        } else if (got !== want) {
          issues.push(
            `${kind} ${key}: differs from the schema drizzle.config.ts names; run npm run db:generate\n  migrated: ${got}\n  schema:   ${want}`,
          );
        }
      }
      for (const key of actual.keys()) {
        if (!expected.has(key)) {
          issues.push(`${kind} ${key}: in migrations only; run npm run db:generate`);
        }
      }
      return issues;
    };

    const problems = await database.db.transaction(async (tx) => {
      const query = <T>(statement: SQL) => rows<T>(tx, statement);
      const actual = await readCatalog(query, "public");
      await tx.execute(sql.raw(`CREATE SCHEMA "${expectedSchema}"`));
      await tx.execute(sql.raw(`SET LOCAL search_path TO "${expectedSchema}", public`));
      for (const statement of statements) {
        await tx.execute(sql.raw(statement));
      }
      const expected = await readCatalog(query, expectedSchema);
      await tx.execute(sql.raw(`DROP SCHEMA "${expectedSchema}" CASCADE`));
      return [
        ...diff("column type", actual.columnTypes, expected.columnTypes),
        ...diff("default", actual.defaults, expected.defaults),
        ...diff("enum", actual.enums, expected.enums),
        ...diff("index", actual.indexes, expected.indexes),
        ...diff("constraint", actual.constraints, expected.constraints),
        ...diff("generated column", actual.generated, expected.generated),
        ...diff("view", actual.views, expected.views),
      ];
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
      sibling_columns: { name: string; type: string; enum_first: string | null }[];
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

describe("the printing lookup columns", () => {
  beforeEach(async () => {
    await resetScryfall(database);
    await loadPrintings(database, criteriaLines);
  });

  // Each worked out by hand from the fixture printings' Scryfall data (criteriaLines).
  it("hold each printing's layout, meld role, flags, promo types and picture flags (decision 52)", async () => {
    const printings = await database.db
      .select({
        printing: sql<string>`${schema.cardPrinting.setCode} || ' ' || ${schema.cardPrinting.collectorNumber}`,
        layout: schema.cardPrinting.layout,
        meldRole: schema.cardPrinting.meldRole,
        gameChanger: schema.cardPrinting.gameChanger,
        reserved: schema.cardPrinting.reserved,
        booster: schema.cardPrinting.booster,
        promo: schema.cardPrinting.promo,
        storySpotlight: schema.cardPrinting.storySpotlight,
        reprint: schema.cardPrinting.reprint,
        promoTypes: schema.cardPrinting.promoTypes,
        fullArt: schema.cardPrinting.fullArt,
        highresImage: schema.cardPrinting.highresImage,
        textless: schema.cardPrinting.textless,
        oversized: schema.cardPrinting.oversized,
        variation: schema.cardPrinting.variation,
      })
      .from(schema.cardPrinting)
      .orderBy(schema.cardPrinting.setCode, schema.cardPrinting.collectorNumber);
    const none = {
      meldRole: null,
      gameChanger: false,
      reserved: false,
      booster: false,
      promo: false,
      storySpotlight: false,
      reprint: false,
      promoTypes: [],
      fullArt: false,
      highresImage: true,
      textless: false,
      oversized: false,
      variation: false,
    };
    expect(printings).toEqual([
      { ...none, printing: "afra 1", layout: "art_series" },
      { ...none, printing: "dom 103", layout: "normal", booster: true, storySpotlight: true },
      { ...none, printing: "emn 15", layout: "meld", booster: true, meldRole: "meld_part" },
      { ...none, printing: "emn 15b", layout: "meld", booster: true, meldRole: "meld_result" },
      {
        ...none,
        printing: "iko 387",
        layout: "normal",
        promoTypes: ["godzillaseries", "boosterfun"],
      },
      { ...none, printing: "mid 47", layout: "transform", booster: true, reprint: true },
      {
        ...none,
        printing: "mir 87†",
        layout: "normal",
        booster: true,
        highresImage: false,
        variation: true,
      },
      { ...none, printing: "opca 78", layout: "planar", oversized: true },
      {
        ...none,
        printing: "p07 6",
        layout: "normal",
        promo: true,
        reprint: true,
        promoTypes: ["playerrewards"],
        fullArt: true,
        textless: true,
      },
      {
        ...none,
        printing: "pltr 120s",
        layout: "normal",
        promo: true,
        promoTypes: ["prerelease", "datestamped", "universesbeyond"],
      },
      {
        ...none,
        printing: "pmei 2020-8",
        layout: "modal_dfc",
        promo: true,
        reprint: true,
        promoTypes: ["mediainsert"],
      },
      // A reprint: its related cards list the first printing's ID, so its name finds its
      // entry.
      { ...none, printing: "sld 1336b", layout: "meld", meldRole: "meld_result", reprint: true },
      { ...none, printing: "tfra 16", layout: "emblem" },
      { ...none, printing: "tfrc 3", layout: "token", reprint: true },
      { ...none, printing: "unf 230a", layout: "normal", booster: true },
      { ...none, printing: "unk MZ05a", layout: "normal", promoTypes: ["playtest"] },
      {
        ...none,
        printing: "usg 321",
        layout: "normal",
        booster: true,
        gameChanger: true,
        reserved: true,
      },
    ]);
  });

  // Each worked out by hand from the fixture printings' Scryfall data (criteriaLines).
  // A field counts when it is on the card or on any face, and isn't empty: The
  // Convincing General's artist is "", and most have no multiverse IDs ([]).
  it("list the fields each printing has, and its card back (decision 52)", async () => {
    const printings = await database.db
      .select({
        printing: sql<string>`${schema.cardPrinting.setCode} || ' ' || ${schema.cardPrinting.collectorNumber}`,
        presentFields: schema.cardPrinting.presentFields,
        cardBackId: schema.cardPrinting.cardBackId,
      })
      .from(schema.cardPrinting)
      .orderBy(schema.cardPrinting.setCode, schema.cardPrinting.collectorNumber);
    const standardBack = "0aeebaf5-8c7d-4636-9e82-8c27447861f7";
    const ids = ["tcgplayer_id", "cardmarket_id"];
    const picture = ["illustration_id", "artist"];
    expect(printings).toEqual([
      // An art card: its picture is on its faces.
      { printing: "afra 1", presentFields: picture, cardBackId: null },
      {
        printing: "dom 103",
        presentFields: [
          ...["watermark", "multiverse_ids", "arena_id", "mtgo_id", ...ids],
          ...[...picture, "flavor_text", "card_back_id"],
        ],
        cardBackId: standardBack,
      },
      {
        printing: "emn 15",
        presentFields: [
          ...["multiverse_ids", "mtgo_id", ...ids, ...picture, "flavor_text", "all_parts"],
          ...["card_back_id", "security_stamp"],
        ],
        cardBackId: "b226f2b2-3d2e-4a4f-92fc-0bb52ca107b3",
      },
      {
        printing: "emn 15b",
        presentFields: ["multiverse_ids", ...picture, "flavor_text", "all_parts", "card_back_id"],
        cardBackId: standardBack,
      },
      // Japanese, with its printed name and text, and a Godzilla name.
      {
        printing: "iko 387",
        presentFields: [
          ...["arena_id", ...ids, ...picture, "flavor_name", "printed_name", "printed_text"],
          ...["card_back_id", "security_stamp"],
        ],
        cardBackId: standardBack,
      },
      // Two-faced, without a card back of its own: its colour indicator, pictures and
      // flavour text are on its faces.
      {
        printing: "mid 47",
        presentFields: [
          ...["color_indicator", "multiverse_ids", "arena_id", "mtgo_id", ...ids, "resource_id"],
          ...[...picture, "flavor_text", "all_parts"],
        ],
        cardBackId: null,
      },
      {
        printing: "mir 87†",
        presentFields: ["cardmarket_id", ...picture, "card_back_id"],
        cardBackId: standardBack,
      },
      {
        printing: "opca 78",
        presentFields: ["multiverse_ids", ...ids, ...picture, "card_back_id"],
        cardBackId: "7840c131-f96b-4700-9347-2215c43156e6",
      },
      {
        printing: "p07 6",
        presentFields: [...ids, ...picture, "card_back_id"],
        cardBackId: standardBack,
      },
      {
        printing: "pltr 120s",
        presentFields: [...ids, ...picture, "flavor_text", "card_back_id", "security_stamp"],
        cardBackId: standardBack,
      },
      // Japanese and two-faced: its printed names and texts are on its faces.
      {
        printing: "pmei 2020-8",
        presentFields: [
          ...["watermark", ...ids, ...picture, "flavor_text", "printed_name", "printed_text"],
          "security_stamp",
        ],
        cardBackId: null,
      },
      {
        printing: "sld 1336b",
        presentFields: [...picture, "flavor_text", "all_parts", "card_back_id"],
        cardBackId: standardBack,
      },
      {
        printing: "tfra 16",
        presentFields: [...picture, "all_parts", "card_back_id"],
        cardBackId: standardBack,
      },
      {
        printing: "tfrc 3",
        presentFields: [...picture, "all_parts", "card_back_id"],
        cardBackId: standardBack,
      },
      // An Attraction, with its lights and its own card back.
      {
        printing: "unf 230a",
        presentFields: [
          ...["multiverse_ids", ...ids, ...picture, "all_parts", "card_back_id"],
          ...["attraction_lights", "security_stamp"],
        ],
        cardBackId: "76743858-dd9d-4e14-aad6-6cbad9ddc180",
      },
      {
        printing: "unk MZ05a",
        presentFields: ["tcgplayer_id", "flavor_text", "card_back_id"],
        cardBackId: standardBack,
      },
      {
        printing: "usg 321",
        presentFields: [
          ...["multiverse_ids", "mtgo_id", ...ids, ...picture, "flavor_text", "card_back_id"],
        ],
        cardBackId: standardBack,
      },
    ]);
  });

  // Art tags are matched by illustration ID (decision 57), and a two-faced printing
  // has its pictures only on its faces (research note scryfall-tags.md §6). Each
  // worked out by hand from the fixture printings' Scryfall data.
  it("list each printing's illustration IDs, its own and each face's, without repeats (decision 52)", async () => {
    const delver = criteriaLines.find((line) => line.includes("Delver of Secrets"))!;
    const delverFront = "9b572479-d64a-4d61-bd09-2c9a95138ddb";
    await loadPrintings(database, [
      // A split card repeats its own picture on its first face.
      searchLine("Fire // Ice"),
      // Some two-faced tokens and art cards show one picture on both faces (Thopter,
      // tust 6): Delver with its front's picture on its back too.
      editedLine(delver, 1, {
        card_faces: (JSON.parse(delver) as { card_faces: object[] }).card_faces.map((face) => ({
          ...face,
          illustration_id: delverFront,
        })),
      }),
    ]);
    const printings = await database.db
      .select({
        printing: sql<string>`${schema.cardPrinting.setCode} || ' ' || ${schema.cardPrinting.collectorNumber}`,
        illustrationIds: schema.cardPrinting.illustrationIds,
      })
      .from(schema.cardPrinting)
      .orderBy(schema.cardPrinting.setCode, schema.cardPrinting.collectorNumber);
    expect(printings).toEqual([
      // An art card: one picture on each face.
      {
        printing: "afra 1",
        illustrationIds: [
          "396f7bb4-74f7-4705-a367-22d198d8707f",
          "8012dcf9-0117-4ec6-9c00-b9431aa3fa37",
        ],
      },
      { printing: "dmr 215", illustrationIds: ["c890cb20-7e04-4ad0-96a6-8854cd409c14"] },
      { printing: "dom 103", illustrationIds: ["cc45c104-0161-4c15-86f3-d38677095d87"] },
      { printing: "emn 15", illustrationIds: ["4c8cee4a-a9a4-42eb-9cbf-fcc6c6344d00"] },
      { printing: "emn 15b", illustrationIds: ["9528e065-5297-4d91-bf75-3c175b54f0d4"] },
      { printing: "iko 387", illustrationIds: ["4548a608-b620-4440-8c93-7de467539ac2"] },
      // Two-faced: each face has its own picture, and the card none.
      {
        printing: "mid 47",
        illustrationIds: [delverFront, "83f0906b-d0e5-4725-ab5b-e33ed3387123"],
      },
      { printing: "mid s1", illustrationIds: [delverFront] },
      { printing: "mir 87†", illustrationIds: ["781fe7af-3540-4c3e-8460-40ccfca21ee6"] },
      { printing: "opca 78", illustrationIds: ["b1188b1e-7a18-47b7-a9b3-1d91445369a9"] },
      { printing: "p07 6", illustrationIds: ["54ed2009-82fe-459e-ba96-40e1e57fa80c"] },
      { printing: "pltr 120s", illustrationIds: ["783f5df7-2f48-424a-b462-aecef92d609f"] },
      {
        printing: "pmei 2020-8",
        illustrationIds: [
          "54ab23c2-34a0-4ab8-9910-75464c93b3fe",
          "9a70a043-88df-4fbb-a320-fa96a17fddab",
        ],
      },
      { printing: "sld 1336b", illustrationIds: ["b2d02ac7-0fab-4302-a08c-9ab46e881c56"] },
      { printing: "tfra 16", illustrationIds: ["2a2b1e3d-60cf-4fcb-8a32-d08aeaca1a4d"] },
      { printing: "tfrc 3", illustrationIds: ["b4e06409-cc4b-4e0e-b6c5-0b03c86c5a21"] },
      { printing: "unf 230a", illustrationIds: ["45495861-aaf8-4e3f-b0a6-a251af6a2ee1"] },
      // The Convincing General has no picture: an empty list, not null.
      { printing: "unk MZ05a", illustrationIds: [] },
      { printing: "usg 321", illustrationIds: ["9f670261-15a3-4f13-a0f2-5a29982585e9"] },
    ]);
  });

  // Gaea's Cradle has three of the flags and a high-resolution image; without all eleven
  // flags, each reads false.
  it("reads a flag Scryfall leaves out as false", async () => {
    const cradle = criteriaLines.find((line) => line.includes('"name": "Gaea\'s Cradle"'));
    const withoutFlags = JSON.parse(cradle!) as Record<string, unknown>;
    const flagFields = [
      ...["game_changer", "reserved", "booster", "promo", "story_spotlight", "reprint"],
      ...["full_art", "highres_image", "textless", "oversized", "variation"],
    ];
    for (const flag of flagFields) {
      delete withoutFlags[flag];
    }
    await resetScryfall(database);
    await loadPrintings(database, [JSON.stringify(withoutFlags)]);
    const flags = await database.db
      .select({
        gameChanger: schema.cardPrinting.gameChanger,
        reserved: schema.cardPrinting.reserved,
        booster: schema.cardPrinting.booster,
        promo: schema.cardPrinting.promo,
        storySpotlight: schema.cardPrinting.storySpotlight,
        reprint: schema.cardPrinting.reprint,
        fullArt: schema.cardPrinting.fullArt,
        highresImage: schema.cardPrinting.highresImage,
        textless: schema.cardPrinting.textless,
        oversized: schema.cardPrinting.oversized,
        variation: schema.cardPrinting.variation,
      })
      .from(schema.cardPrinting);
    const allFalse = {
      gameChanger: false,
      reserved: false,
      booster: false,
      promo: false,
      storySpotlight: false,
      reprint: false,
      fullArt: false,
      highresImage: false,
      textless: false,
      oversized: false,
      variation: false,
    };
    expect(flags).toEqual([allFalse]);
  });

  // For order:penny and order:spoiled (#146): Shock m21 has a Penny Dreadful rank and no
  // preview; a made-up Shock was previewed and has no rank.
  it("hold each printing's Penny Dreadful rank and preview date, null when it has none (decision 52)", async () => {
    await resetScryfall(database);
    const preview = {
      source: "Wizards of the Coast",
      source_uri: "https://magic.wizards.com/",
      previewed_at: "2020-06-19",
    };
    await loadPrintings(database, [
      searchLine("Shock"),
      editedLine(searchLine("Shock"), 1, { set: "zzz", penny_rank: undefined, preview }),
    ]);
    const printings = await database.db
      .select({
        set: schema.cardPrinting.setCode,
        pennyRank: schema.cardPrinting.pennyRank,
        previewedAt: schema.cardPrinting.previewedAt,
      })
      .from(schema.cardPrinting)
      .orderBy(schema.cardPrinting.setCode);
    expect(printings).toEqual([
      { set: "m21", pennyRank: 1249, previewedAt: null },
      { set: "zzz", pennyRank: null, previewedAt: "2020-06-19" },
    ]);
  });
});
