import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { postgis } from "@electric-sql/pglite-postgis";
import { sql, type SQL } from "drizzle-orm";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll } from "vitest";
import { connectForImport } from "@/db/client";
import { rows, type Db } from "@/db/query";
import { insertRows, type ImportDb } from "@/db/staging";
import { TAG_FILES } from "@/lib/scryfall/tags";
import { assertSafeTestDatabase } from "./test-database";

const migrationsFolder = "./drizzle";

export interface TestDatabase {
  backend: "postgres" | "pglite";
  // Stages rows as the imports do: COPY on real Postgres, inserts on PGlite.
  db: Db & ImportDb;
  rows<T>(query: SQL): Promise<T[]>;
  close(): Promise<void>;
}

// Each database openTestDatabase opened that isn't closed yet, and where it was opened.
// On Postgres a worker's files share this module, so one a file leaves open stays open.
const openDatabases = new Map<TestDatabase, string>();

// Closes each database still open, and says where each was opened:
// test/worker-database-setup.ts fails the file that left one open.
export async function closeOpenTestDatabases(): Promise<string[]> {
  const open = [...openDatabases];
  await Promise.allSettled(open.map(([database]) => database.close()));
  openDatabases.clear();
  return open.map(([, opened]) => opened);
}

// Real Postgres when DATABASE_URL is set (CI, the source of truth);
// otherwise an in-process PGlite with the same extensions.
export async function openTestDatabase(): Promise<TestDatabase> {
  const opened = (new Error().stack ?? "")
    .split("\n")
    .slice(1)
    .filter((frame) => !frame.includes("/node_modules/"))
    .join("\n");
  const database = await connectTestDatabase();
  const close = database.close;
  database.close = async () => {
    try {
      await close();
    } finally {
      openDatabases.delete(database);
    }
  };
  openDatabases.set(database, opened);
  return database;
}

async function connectTestDatabase(): Promise<TestDatabase> {
  const url = process.env.DATABASE_URL;

  if (url) {
    assertSafeTestDatabase(url);
    const client = postgres(url, { max: 1, max_lifetime: 0, onnotice: () => {} });
    const db = drizzlePostgres({ client });
    await migratePostgres(db, { migrationsFolder });
    return {
      backend: "postgres",
      db: Object.assign(db, connectForImport()),
      rows: (query) => rows(db, query),
      close: () => client.end(),
    };
  }

  const client = new PGlite({ extensions: { postgis, pg_trgm } });
  const db = drizzlePglite({ client });
  // PGlite has one physical session. Reset its locks and temporary tables
  // where a real import would close its connection.
  const connection: ImportDb = {
    async withSession(work) {
      try {
        return await work(db, (table, rows) => insertRows(db, table, rows));
      } finally {
        await db.execute(sql`DISCARD ALL`);
      }
    },
  };
  await migratePglite(db, { migrationsFolder });
  return {
    backend: "pglite",
    db: Object.assign(db, connection),
    rows: (query) => rows(db, query),
    close: () => client.close(),
  };
}

export const hasRealPostgres = Boolean(process.env.DATABASE_URL);

// Empties the shop tables, for tests that load their own shops.
export async function resetShops(database: TestDatabase): Promise<void> {
  await database.rows(
    sql`TRUNCATE stock_line, dropped_stock_line, stock_arrival, shop_weekly_event, shop RESTART IDENTITY`,
  );
}

// Empties the Scryfall tables, the prices and stock that point at them, and the run log.
export async function resetScryfall(database: TestDatabase): Promise<void> {
  await database.rows(
    sql`TRUNCATE stock_line, dropped_stock_line, card_price, card_printing, card_set, card_symbol, card_keyword, digital_printing, card_type, import_run RESTART IDENTITY`,
  );
}

// Empties the tag tables and the tag imports' runs.
export async function resetTags(database: TestDatabase): Promise<void> {
  const sources = sql.join(
    Object.values(TAG_FILES).map(({ source }) => sql`${source}`),
    sql`, `,
  );
  await database.rows(sql`TRUNCATE tagging, tag`);
  await database.rows(sql`DELETE FROM import_run WHERE source IN (${sources})`);
}

export async function resetMoxfieldPace(database: TestDatabase): Promise<void> {
  await database.rows(sql`TRUNCATE moxfield_pace`);
}

export interface WatchedDatabase {
  loadUnlessHeld(load: () => Promise<void>): Promise<void>;
}

// Closing the database drops the watch.
export async function watchDatabaseWrites(
  database: TestDatabase,
  { leftEmpty = [] }: { leftEmpty?: string[] } = {},
): Promise<WatchedDatabase> {
  // Not an extension's tables, such as PostGIS's spatial_ref_sys.
  await database.rows(sql`
    DO $$
    DECLARE name text;
    BEGIN
      DROP SCHEMA IF EXISTS _test_watch CASCADE;
      CREATE SCHEMA _test_watch;
      CREATE FUNCTION _test_watch.count_write() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN
        PERFORM nextval(format('_test_watch.%I', TG_TABLE_NAME)::regclass);
        RETURN NULL;
      END $f$;
      FOR name IN
        SELECT c.relname FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
          AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
      LOOP
        EXECUTE format('CREATE SEQUENCE _test_watch.%I', name);
        EXECUTE format('CREATE TRIGGER _test_watch_trig
          AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.%I
          FOR EACH STATEMENT EXECUTE FUNCTION _test_watch.count_write()', name);
      END LOOP;
    END $$`);
  const close = database.close.bind(database);
  database.close = async () => {
    try {
      await database.rows(sql`DROP SCHEMA IF EXISTS _test_watch CASCADE`);
    } finally {
      await close();
    }
  };

  // A statement that fails before its trigger fires, such as an insert missing a column,
  // still takes the next value of its table's identity sequence.
  const sequenceOwners = new Map(
    (
      await database.rows<{ sequence: string; owner: string }>(sql`
        SELECT s.relname AS sequence, t.relname AS owner
        FROM pg_depend d
        JOIN pg_class s ON s.oid = d.objid
        JOIN pg_class t ON t.oid = d.refobjid
        WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass
          AND d.deptype IN ('a', 'i') AND s.relkind = 'S'
          AND s.relnamespace = 'public'::regnamespace`)
    ).map(({ sequence, owner }) => [sequence, owner]),
  );
  let sequenceValues = new Map<string, string | null>();
  const takeWritten = async () => {
    const sequences = await database.rows<{ schema: string; name: string; value: string | null }>(
      sql`
        SELECT schemaname AS schema, sequencename AS name, last_value::text AS value
        FROM pg_sequences WHERE schemaname IN ('_test_watch', 'public')`,
    );
    const watched = sequences.filter(({ schema }) => schema === "_test_watch");
    const owned = sequences.filter(({ schema }) => schema === "public");
    const triggered = watched.filter(({ value }) => value !== null).map(({ name }) => name);
    if (triggered.length > 0) {
      await database.rows(sql`
        SELECT setval(format('_test_watch.%I', sequencename)::regclass, 1, false)
        FROM pg_sequences WHERE schemaname = '_test_watch' AND last_value IS NOT NULL`);
    }
    const advanced = owned
      .filter(({ name, value }) => sequenceValues.get(name) !== value)
      .map(({ name }) => sequenceOwners.get(name) ?? name);
    sequenceValues = new Map(owned.map(({ name, value }) => [name, value]));
    return [...new Set([...triggered, ...advanced])];
  };
  const emptied = sql.join(
    leftEmpty.map((name) => sql.identifier(name)),
    sql`, `,
  );
  let held: (() => Promise<void>) | undefined;

  return {
    async loadUnlessHeld(load) {
      const written = await takeWritten();
      if (load === held && written.length === 0) return;
      const onlyEmptied = load === held && written.every((name) => leftEmpty.includes(name));
      held = undefined;
      if (onlyEmptied) {
        await database.rows(sql`TRUNCATE ${emptied} RESTART IDENTITY`);
      } else {
        await load();
        for (const name of leftEmpty) {
          const table = sql.identifier(name);
          const [row] = await database.rows(sql`SELECT FROM ${table} LIMIT 1`);
          if (row) throw new Error(`leftEmpty names ${name}, but the load leaves rows in it`);
        }
      }
      await takeWritten();
      held = load;
    },
  };
}

export function layeredLoad(load: () => Promise<void>) {
  let current = load;
  return {
    current: () => current,
    also(extra: () => Promise<void>): void {
      let outer: () => Promise<void>;
      beforeAll(() => {
        outer = current;
        current = async () => {
          await outer();
          await extra();
        };
      });
      afterAll(() => {
        current = outer;
      });
    },
  };
}
