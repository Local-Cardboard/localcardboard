import { existsSync } from "node:fs";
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
import { cardName } from "@/db/card-names";
import { connectForImport } from "@/db/import-client";
import { rows, type Db } from "@/db/query";
import { insertRows, type ImportDb } from "@/db/staging";
import { TAG_FILES } from "@/lib/scryfall/tags";
import {
  pgliteSnapshotPath,
  readPgliteSnapshot,
  removePgliteSnapshot,
  writePgliteSnapshot,
} from "./pglite-snapshot";
import { assertSafeTestDatabase } from "./test-database";

const migrationsFolder = "./drizzle";

export interface TestDatabase {
  backend: "postgres" | "pglite";
  db: Db & ImportDb;
  rows<T>(query: SQL): Promise<T[]>;
  close(): Promise<void>;
}

// Each database openTestDatabase opened that isn't closed yet, and where it was opened.
// On Postgres a worker's files share this module, so one a file leaves open stays open.
const openDatabases = new Map<TestDatabase, string>();

export async function closeOpenTestDatabases(): Promise<string[]> {
  const open = [...openDatabases];
  await Promise.allSettled(open.map(([database]) => database.close()));
  openDatabases.clear();
  return open.map(([, opened]) => opened);
}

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

// Worker databases are cloned from an already-migrated template in globalSetup, so
// openTestDatabase skips re-reading and hashing every migration on each test file.
const migratedUrls = new Set<string>();

export function markDatabaseMigrated(url: string): void {
  migratedUrls.add(url);
}

interface SharedPglite {
  client: PGlite;
  db: Db & ImportDb;
  baselineTables: Set<string>;
  baselineMatviews: string[];
}

interface SharedPgliteSlot {
  state: "idle" | "booting" | "inUse";
  instance?: SharedPglite;
}

// Keyed by a Symbol on globalThis so the worker-owned PGlite survives vi.resetModules()
// without showing up in test-isolation's Object.getOwnPropertyNames(globalThis) check.
const SHARED_PGLITE_KEY = Symbol.for("lcb.test.sharedPglite");

// Each Vitest worker reuses one booted, migrated PGlite instance across sequential test
// files and resets user tables between handles, matching how Postgres workers share one
// database. A concurrent openTestDatabase() while the shared slot is booting or in use
// gets its own dedicated instance.
function getSharedPgliteSlot(): SharedPgliteSlot {
  const store = globalThis as Record<symbol, SharedPgliteSlot | undefined>;
  let slot = store[SHARED_PGLITE_KEY];
  if (!slot) {
    slot = { state: "idle" };
    store[SHARED_PGLITE_KEY] = slot;
  }
  return slot;
}

export async function resetSharedPglite(): Promise<void> {
  const slot = getSharedPgliteSlot();
  const previous = slot.instance;
  slot.instance = undefined;
  slot.state = "idle";
  await previous?.client.close().catch(() => {});
}

async function listPublicTables(db: Db): Promise<string[]> {
  const found = await rows<{ name: string }>(
    db,
    sql`SELECT c.relname AS name FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
        AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')`,
  );
  return found.map(({ name }) => name);
}

async function listPublicMatviews(db: Db): Promise<string[]> {
  const found = await rows<{ name: string }>(
    db,
    sql`SELECT matviewname AS name FROM pg_matviews WHERE schemaname = 'public'`,
  );
  return found.map(({ name }) => name);
}

const realTimers = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };

function onRealTimers<T>(work: () => T): T {
  const { setTimeout, clearTimeout } = globalThis;
  const real = (run: () => void, ms?: number) => realTimers.setTimeout(() => onRealTimers(run), ms);
  Object.assign(globalThis, { setTimeout: real, clearTimeout: realTimers.clearTimeout });
  try {
    return work();
  } finally {
    Object.assign(globalThis, { setTimeout, clearTimeout });
  }
}

// PGlite waits for Postgres's timeouts, such as statement_timeout, on this process's
// setTimeout, and leaves the timer set after the statement ends. On a test's fake clock it
// would count as one of the test's own timers. Postgres reads the real time, so if the fake
// clock ran it early, it would set another each time.
class RealTimersPGlite extends PGlite {
  override execProtocolRawSync(message: Uint8Array): Uint8Array {
    return onRealTimers(() => super.execProtocolRawSync(message));
  }
}

function wrapPglite(
  client: PGlite,
  db = drizzlePglite({ client }),
): { client: PGlite; db: Db & ImportDb } {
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
  return { client, db: Object.assign(db, connection) };
}

async function bootPglite(): Promise<{ client: PGlite; db: Db & ImportDb }> {
  const snapshotPath = pgliteSnapshotPath(migrationsFolder);
  if (snapshotPath) {
    const loadDataDir = readPgliteSnapshot(snapshotPath);
    if (loadDataDir) {
      let restored: PGlite | undefined;
      try {
        restored = new RealTimersPGlite({ loadDataDir, extensions: { postgis, pg_trgm } });
        await restored.waitReady;
        await restored.query("SELECT 1");
        return wrapPglite(restored);
      } catch {
        await restored?.close().catch(() => {});
        removePgliteSnapshot(snapshotPath);
      }
    }
  }

  const client = new RealTimersPGlite({ extensions: { postgis, pg_trgm } });
  const db = drizzlePglite({ client });
  await migratePglite(db, { migrationsFolder });
  if (snapshotPath && !existsSync(snapshotPath)) {
    try {
      const dumped = await client.dumpDataDir("none");
      await writePgliteSnapshot(snapshotPath, dumped);
    } catch {
      // Snapshot saving is a best-effort speedup; never fail the test run.
    }
  }
  return wrapPglite(client, db);
}

async function releaseSharedPglite(slot: SharedPgliteSlot, shared: SharedPglite): Promise<void> {
  try {
    await shared.db.execute(sql`DISCARD ALL`);
    await shared.db.execute(sql`DROP SCHEMA IF EXISTS _test_watch CASCADE`);
    const currentTables = await listPublicTables(shared.db);
    for (const table of currentTables) {
      if (!shared.baselineTables.has(table)) {
        await shared.db.execute(sql`DROP TABLE IF EXISTS public.${sql.identifier(table)} CASCADE`);
      }
    }
    const list = sql.join(
      [...shared.baselineTables].map((name) => sql`public.${sql.identifier(name)}`),
      sql`, `,
    );
    await shared.db.execute(sql`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
    for (const view of shared.baselineMatviews) {
      await shared.db.execute(sql`REFRESH MATERIALIZED VIEW public.${sql.identifier(view)}`);
    }
    if (slot.instance === shared) slot.state = "idle";
  } catch {
    if (slot.instance === shared) {
      slot.instance = undefined;
      slot.state = "idle";
    }
    await shared.client.close().catch(() => {});
  }
}

function pgliteHandle(db: Db & ImportDb, close: () => Promise<void>): TestDatabase {
  return { backend: "pglite", db, rows: (query) => rows(db, query), close };
}

async function connectTestDatabase(): Promise<TestDatabase> {
  const url = process.env.DATABASE_URL;

  if (url) {
    assertSafeTestDatabase(url);
    const client = postgres(url, { max: 1, max_lifetime: 0, onnotice: () => {} });
    const db = drizzlePostgres({ client });
    if (!migratedUrls.has(url)) {
      await migratePostgres(db, { migrationsFolder });
      migratedUrls.add(url);
    }
    return {
      backend: "postgres",
      db: Object.assign(db, connectForImport()),
      rows: (query) => rows(db, query),
      close: () => client.end(),
    };
  }

  const slot = getSharedPgliteSlot();

  if (slot.state === "idle" && !slot.instance) {
    // Reserve synchronously before awaiting so simultaneous first opens take the dedicated path.
    slot.state = "booting";
    let booted: { client: PGlite; db: Db & ImportDb } | undefined;
    try {
      booted = await bootPglite();
      const shared: SharedPglite = {
        ...booted,
        baselineTables: new Set(await listPublicTables(booted.db)),
        baselineMatviews: await listPublicMatviews(booted.db),
      };
      slot.instance = shared;
      slot.state = "inUse";
      return pgliteHandle(shared.db, () => releaseSharedPglite(slot, shared));
    } catch (error) {
      slot.state = "idle";
      await booted?.client.close().catch(() => {});
      throw error;
    }
  }

  if (slot.state === "idle" && slot.instance) {
    const shared = slot.instance;
    slot.state = "inUse";
    return pgliteHandle(shared.db, () => releaseSharedPglite(slot, shared));
  }

  const dedicated = await bootPglite();
  return pgliteHandle(dedicated.db, () => dedicated.client.close());
}

export const hasRealPostgres = Boolean(process.env.DATABASE_URL);

export async function resetShops(database: TestDatabase): Promise<void> {
  await database.rows(
    sql`TRUNCATE shop_click, stock_line, dropped_stock_line, stock_arrival, shop_weekly_event, shop RESTART IDENTITY`,
  );
}

export async function resetScryfall(database: TestDatabase): Promise<void> {
  await database.rows(
    sql`TRUNCATE shop_click, stock_line, dropped_stock_line, card_price, printing_search_facts, card_search_facts, search_facts_state, card_printing_hash, card_printing_image, card_printing, card_set, set_symbol, card_symbol, card_rulings, card_keyword, digital_printing, card_type, import_run, card_name_index, card_name_vocab, card_name_vkey, card_name_mwkey RESTART IDENTITY`,
  );
  await database.rows(sql`REFRESH MATERIALIZED VIEW ${cardName}`);
}

export async function resetTags(database: TestDatabase): Promise<void> {
  const sources = sql.join(
    Object.values(TAG_FILES).map(({ source }) => sql`${source}`),
    sql`, `,
  );
  await database.rows(sql`TRUNCATE tagging, tag`);
  await database.rows(sql`DELETE FROM import_run WHERE source IN (${sources})`);
}

export interface WatchedDatabase {
  loadUnlessHeld(load: () => Promise<void>): Promise<void>;
}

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
