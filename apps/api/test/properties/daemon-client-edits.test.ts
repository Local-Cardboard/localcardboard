import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { refreshCardNames } from "@/db/card-names";
import { countChanged } from "@/db/query";
import { readSearchState, refreshFor } from "@/db/search-edits";
import { refreshSearchFacts } from "@/db/search-facts";
import { loadShops } from "@/db/shops";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "../db";
import { loadPrintings, loadStock, printingId, searchLines, testShops } from "../search-fixtures";
import { runs } from "./runs";

// What a search daemon must read again after an edit to each table: all of its cards, only
// the shops and their stock, or nothing. A new table joins one of the lists.
const FULL = [
  ...["card_keyword", "card_name_index", "card_name_mwkey", "card_name_vkey", "card_name_vocab"],
  ...["card_price", "card_printing", "card_printing_image", "card_set", "card_type"],
  ...["digital_printing", "tag", "tagging"],
];
const STOCK = ["shop", "stock_arrival", "stock_line"];
const NOTHING = [
  ...["card_printing_hash", "card_rulings", "card_search_facts", "card_symbol", "deck_submission"],
  ...["dropped_stock_line", "import_run", "moxfield_pace", "printing_search_facts"],
  ...["search_facts_state", "search_publication", "set_symbol", "shop_click", "shop_weekly_event"],
];
const TABLES = [...FULL, ...STOCK, ...NOTHING];

interface Table {
  name: string;
  columns: string;
  first: string;
}

describe.runIf(hasRealPostgres)("an edit made in the database by hand", () => {
  let database: TestDatabase;
  // Only a superuser may set session_replication_role. CI's account is one (LCB-485).
  let superuser: boolean;
  const tables = new Map<string, Table>();

  const edits = {
    // One row, or none in an empty table.
    "update a row": ({ name, first }: Table) =>
      `UPDATE public.${name} SET ${first} = ${first}
        WHERE ctid = (SELECT ctid FROM public.${name} LIMIT 1) RETURNING 1`,
    "delete a row": ({ name }: Table) =>
      `DELETE FROM public.${name}
        WHERE ctid = (SELECT ctid FROM public.${name} LIMIT 1) RETURNING 1`,
    "put rows back": ({ name, columns }: Table) =>
      `INSERT INTO public.${name} (${columns}) OVERRIDING SYSTEM VALUE
        SELECT ${columns} FROM pg_temp.kept_${name} ON CONFLICT DO NOTHING RETURNING 1`,
  };

  beforeAll(async () => {
    database = await openTestDatabase();
    const [account] = await database.rows<{ rolsuper: boolean }>(
      sql`SELECT rolsuper FROM pg_roles WHERE rolname = current_user`,
    );
    superuser = account!.rolsuper;
    if (!superuser) {
      process.stderr.write(
        "daemon-client-edits.test.ts skips: this database role isn't a Postgres superuser.\n",
      );
      return;
    }
    await resetShops(database);
    await resetScryfall(database);
    await loadShops(database.db, testShops);
    await loadPrintings(database, searchLines);
    await refreshCardNames(database.db);
    await refreshSearchFacts(database.db);
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: printingId("Lightning Bolt", "lea") },
    ]);
    const found = await database.rows<Table>(sql`
      SELECT c.relname AS name,
        string_agg(quote_ident(attname), ', ' ORDER BY attnum) AS columns,
        min(quote_ident(attname)) FILTER (WHERE attidentity = '') AS first
      FROM pg_class c JOIN pg_attribute a ON attrelid = c.oid AND attnum > 0
        AND NOT attisdropped AND attgenerated = ''
      WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
        AND c.relname <> 'spatial_ref_sys'
      GROUP BY c.relname`);
    // A row can go and come back without the rows that point to it.
    await database.db.execute(sql`SET session_replication_role = replica`);
    await database.db.execute(sql`SET synchronous_commit = off`);
    for (const table of found) {
      tables.set(table.name, table);
      await database.db.execute(
        sql.raw(`CREATE TEMP TABLE kept_${table.name} AS SELECT ${table.columns}
          FROM public.${table.name}`),
      );
    }
  });

  beforeEach((context) => context.skip(!superuser, "Needs a Postgres superuser"));

  afterAll(async () => {
    if (!superuser) return database.close();
    for (const table of tables.values()) {
      await database.db.execute(sql.raw(edits["put rows back"](table)));
      await database.db.execute(sql.raw(`DROP TABLE pg_temp.kept_${table.name}`));
    }
    await database.db.execute(sql`RESET session_replication_role`);
    await database.db.execute(sql`RESET synchronous_commit`);
    await resetShops(database);
    await resetScryfall(database);
    await database.close();
  });

  type Edit = keyof typeof edits | "empty the table";
  const statement = fc.record({
    table: fc.oneof(
      fc.constantFrom(...FULL),
      fc.constantFrom(...STOCK),
      fc.constantFrom(...NOTHING),
    ),
    // Emptying a table is slow, as it gets a new file.
    edit: fc.oneof(
      {
        arbitrary: fc.constantFrom<Edit>("update a row", "delete a row", "put rows back"),
        weight: 9,
      },
      { arbitrary: fc.constant<Edit>("empty the table"), weight: 1 },
    ),
  });
  // Edits of one kind of table come together often, so a stock refresh is common.
  const step = fc.record({
    statements: fc.oneof(
      fc.array(statement, { maxLength: 3 }),
      fc.array(
        statement.filter(({ table }) => !FULL.includes(table)),
        { minLength: 1, maxLength: 3 },
      ),
    ),
    commits: fc.integer({ min: 0, max: 7 }).map((n) => n > 0),
  });

  const readState = async () => {
    // Postgres otherwise reports a connection's counts up to a second late.
    await database.db.execute(sql`SELECT pg_stat_force_next_flush()`);
    return readSearchState(database.db);
  };

  it("makes the search daemon read again all the cards, only the stock, or nothing, by the tables it changed (#1128)", async () => {
    expect([...tables.keys()].sort()).toEqual([...TABLES].sort());
    const undone = new Error("rolled back");
    // Reading the state takes Postgres 50 ms, so each run starts from the one before it.
    let before = await readState();
    expect(refreshFor(undefined, before)).toBe("full");
    await fc.assert(
      fc.asyncProperty(step, async ({ statements, commits }) => {
        const changed = new Set<string>();
        await database.db
          .transaction(async (tx) => {
            for (const { table, edit } of statements) {
              if (edit === "empty the table") {
                // Other tables point to this one, and TRUNCATE empties them with it.
                const cascaded = await tx.execute(sql`
                  WITH RECURSIVE emptied AS (
                    SELECT ${table}::regclass::oid AS id
                    UNION SELECT conrelid FROM pg_constraint
                      JOIN emptied ON confrelid = id WHERE contype = 'f')
                  SELECT id::regclass::text AS name FROM emptied`);
                for (const { name } of cascaded as unknown as { name: string }[]) changed.add(name);
                await tx.execute(sql.raw(`TRUNCATE public.${table} CASCADE`));
              } else if ((await countChanged(tx, edits[edit](tables.get(table)!))) > 0) {
                changed.add(table);
              }
            }
            if (!commits) throw undone;
          })
          .catch((error: unknown) => {
            if (error !== undone) throw error;
          });
        const now = await readState();
        const refresh = refreshFor(before, now);
        before = now;
        // Postgres also counts rows that were rolled back. That costs one refresh too many.
        if (!commits) return;
        const has = (names: string[]) => names.some((name) => changed.has(name));
        expect({ changed: [...changed], refresh }).toEqual({
          changed: [...changed],
          refresh: has(FULL) ? "full" : has(STOCK) ? "stock" : null,
        });
      }),
      {
        ...runs(20),
        examples: [
          [{ statements: [{ table: "stock_line", edit: "update a row" }], commits: true }],
          [{ statements: [{ table: "card_price", edit: "empty the table" }], commits: true }],
          [{ statements: [], commits: true }],
        ],
      },
    );
  });
});
