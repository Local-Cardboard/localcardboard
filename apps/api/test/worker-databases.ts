import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import type { TestProject } from "vitest/node";
import {
  acquireLocalPostgresLock,
  acquirePgliteLock,
  acquireSharedPostgresLock,
  needsLocalPostgresLock,
  parallelTestRuns,
} from "./local-postgres-lock.js";
import type { LocalWorkerCapacity } from "./local-postgres-workers.js";
import {
  databaseName,
  LOCAL_SOCKET_DIRECTORY,
  MAX_DATABASE_NAME_BYTES,
  MIGRATED_TEMPLATE_PREFIX,
  staleTestDatabases,
  type TestDatabaseChoice,
} from "./test-database.js";
import { anyTestFileNeedsDatabase } from "./test-db-usage.js";

// On Postgres, each vitest worker runs its test files on a database of its own, named for
// the base database and the worker's VITEST_POOL_ID (ci becomes ci_w1), so files run in
// parallel without emptying each other's tables. The global setup migrates one template,
// worker 0's name (ci_w0), and each worker's database is a copy of it, so the migrations run
// once a run, not once a worker. The base database only holds the connection that makes and
// drops them. A "local" run makes its base too, and drops it.
// A run on this machine's Postgres waits for any other to finish, and a run on PGlite for any
// other on PGlite (local-postgres-lock.ts). LCB_TEST_RUNS lets several share the server.

declare module "vitest" {
  export interface ProvidedContext {
    testDatabase: TestDatabaseChoice;
    allowedLocalWorkers: number;
    localWorkerCapacity?: LocalWorkerCapacity;
    testDatabaseSkipped?: boolean;
  }
}

function withDatabaseName(url: URL, name: string): string {
  url.pathname = `/${encodeURI(name)}`;
  if (url.searchParams.has("database")) {
    const options = url.search
      .slice(1)
      .split("&")
      .filter((option) => !new URLSearchParams(`?${option}`).has("database"))
      .join("&");
    url.search = options ? `?${options}` : "";
  }
  return url.href;
}

export function workerDatabaseUrl(base: string, poolId: string): string {
  const url = new URL(base);
  const name = `${databaseName(url)}_w${poolId}`;
  if (Buffer.byteLength(name) > MAX_DATABASE_NAME_BYTES) {
    throw new Error(
      `The worker database name exceeds PostgreSQL's ${MAX_DATABASE_NAME_BYTES}-byte limit. Name a shorter throwaway database in DATABASE_URL.`,
    );
  }
  const worker = withDatabaseName(url, name);
  if (decodeURI(url.pathname.slice(1)) !== name) {
    throw new Error(
      "Both PostgreSQL clients must be able to read the worker database name from the URL path. Name another throwaway database in DATABASE_URL.",
    );
  }
  return worker;
}

async function onBase(base: string, work: (sql: postgres.Sql) => Promise<unknown>) {
  const sql = postgres(base, { max: 1, onnotice: () => {} });
  try {
    await work(sql);
  } finally {
    await sql.end();
  }
}

// Makes the database at url as a copy of template, unless it is there. createdb copies
// template1.
// With synchronous_commit off, VACUUM can't mark newly inserted pages all-visible (LCB-301).
// A big statement can take seconds to compile. Postgres compiles one when an earlier file's
// row counts make its tables look large.
export async function createDatabase(
  base: string,
  url: string,
  template = "template1",
): Promise<void> {
  const name = databaseName(new URL(url));
  await onBase(base, async (sql) => {
    const [found] = await sql`SELECT 1 FROM pg_database WHERE datname = ${name}`;
    if (found) return;
    await sql`CREATE DATABASE ${sql.identifier(name)} TEMPLATE ${sql.identifier(template)}`;
    await sql`ALTER DATABASE ${sql.identifier(name)} SET synchronous_commit = on`;
    await sql`ALTER DATABASE ${sql.identifier(name)} SET jit = off`;
  });
}

// Worker 0's database, as Vitest numbers workers from 1. Dropping a base's worker databases
// drops it too.
function templateUrl(base: string): string {
  return workerDatabaseUrl(base, "0");
}

// The template takes 0 and Vitest numbers workers from 1 without leading
// zeroes. A 60-byte base has room for only one more byte after "_w".
// Leave an unmarked database alone, even if a proof died before marking it.
const shortProofIds = ["m", "p"];

export function migrationProofDatabaseUrl(base: string, occupied: string[] = []): string {
  const prefix = databaseName(new URL(base)) + "_w";
  if (Buffer.byteLength(prefix + "00") <= MAX_DATABASE_NAME_BYTES)
    return workerDatabaseUrl(base, "00");
  const free = shortProofIds.find((id) => !occupied.includes(prefix + id));
  if (!free) throw new Error("Both migration proof database names are in use.");
  return workerDatabaseUrl(base, free);
}

export function templateDatabaseName(base: string): string {
  return databaseName(new URL(templateUrl(base)));
}

// Stable digest of every Drizzle migration file so local Postgres runs can reuse one
// pre-migrated template database across runs until migrations change.
export function migrationsDigest(migrationsFolder: string): string | undefined {
  if (!existsSync(migrationsFolder)) return undefined;
  const entries = readdirSync(migrationsFolder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));
  const hash = createHash("sha256");
  let counted = 0;
  for (const entry of entries) {
    const sqlPath = join(migrationsFolder, entry.name, "migration.sql");
    if (!existsSync(sqlPath)) continue;
    hash.update(entry.name).update("\0").update(readFileSync(sqlPath)).update("\0");
    counted++;
  }
  return counted > 0 ? hash.digest("hex").slice(0, 24) : undefined;
}

export function cachedTemplateDatabaseName(root: string): string | undefined {
  const digest = migrationsDigest(join(root, "drizzle"));
  return digest ? `${MIGRATED_TEMPLATE_PREFIX}${digest}` : undefined;
}

async function ensureCachedTemplate(base: string, root: string, cachedName: string): Promise<void> {
  let exists = false;
  await onBase(base, async (sql) => {
    const [found] = await sql`SELECT 1 FROM pg_database WHERE datname = ${cachedName}`;
    exists = Boolean(found);
  });
  if (exists) return;
  // Migrate into this run's _w0 first, then rename atomically so an interrupted migration
  // never leaves a half-migrated cached template behind.
  await migrateTemplate(base, root);
  const staging = templateDatabaseName(base);
  await onBase(base, async (sql) => {
    try {
      await sql`ALTER DATABASE ${sql.identifier(staging)} RENAME TO ${sql.identifier(cachedName)}`;
    } catch (error) {
      // A run going at the same time made it first. Teardown drops ours. Postgres says
      // duplicate_database, or unique_violation when both rename at the same moment.
      const { code } = error as { code?: string };
      if (code !== "42P04" && code !== "23505") throw error;
    }
  });
}

// Vitest's project root holds the backend migrations, even when it's below the Git root.
async function migrateTemplate(base: string, root: string): Promise<void> {
  const url = templateUrl(base);
  await createDatabase(base, url);
  const client = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await migrate(drizzle({ client }), { migrationsFolder: join(root, "drizzle") });
  } finally {
    await client.end();
  }
}

// Drops this base's worker databases, an earlier run's that was killed midway too.
async function dropWorkerDatabases(base: string): Promise<void> {
  const prefix = `${databaseName(new URL(base))}_w`;
  const shortProof = Buffer.byteLength(prefix) === MAX_DATABASE_NAME_BYTES - 1;
  await onBase(base, async (sql) => {
    const named = await sql<{ datname: string }[]>`
      SELECT datname FROM pg_database WHERE starts_with(datname, ${prefix})`;
    for (const { datname } of named) {
      if (/^\d+$/.test(datname.slice(prefix.length))) await dropDatabase(sql, datname);
      // Non-numeric names aren't reserved for workers. Only reclaim a proof
      // created by this role and marked by the migration test.
      else if (shortProof && shortProofIds.includes(datname.slice(prefix.length))) {
        const [owned] = await sql`
          SELECT 1 FROM pg_database WHERE datname = ${datname}
            AND pg_get_userbyid(datdba) = current_user
            AND shobj_description(oid, 'pg_database') = 'Local Cardboard migration proof'`;
        if (owned) await dropDatabase(sql, datname);
      }
    }
  });
}

// Ends this role's sessions in the database, then drops it. Not WITH (FORCE): Postgres
// refuses that to a non-superuser while autovacuum works in the database, as autovacuum
// runs as no role whose privileges it could have (LOC-112). A plain DROP DATABASE ends
// autovacuum itself.
export async function dropDatabase(sql: postgres.Sql, name: string): Promise<void> {
  await sql`
    SELECT pg_terminate_backend(pid, 5000) FROM pg_stat_activity
    WHERE datname = ${name} AND usename = current_user`;
  const database = sql.identifier(name);
  await sql`DROP DATABASE IF EXISTS ${database}`;
}

// The maintenance database, where a "local" run makes and drops its base.
export function maintenanceUrl(base: string): string {
  return withDatabaseName(new URL(base), "postgres");
}

// One line, and Vitest 5 crashes mapping this module's stack frames.
function oneLineError(message: string): Error {
  const error = new Error(message);
  error.stack = message;
  return error;
}

async function createLocalBase(base: string): Promise<void> {
  try {
    await createDatabase(maintenanceUrl(base), base);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw oneLineError(
      `Local Postgres at ${LOCAL_SOCKET_DIRECTORY} failed (${reason}); run with TEST_DATABASE=pglite to use PGlite`,
    );
  }
}

export function refuseWorkersOverLimit(requested: number, allowed: number): void {
  if (requested <= allowed) return;
  throw oneLineError(
    `--maxWorkers=${requested} exceeds the safe local Postgres limit (${allowed} workers right now). Omit --maxWorkers so vitest.config.ts sizes the run, or pass --maxWorkers=${allowed} or lower.`,
  );
}

async function dropLocalBase(base: string): Promise<void> {
  await onBase(maintenanceUrl(base), (sql) => dropDatabase(sql, databaseName(new URL(base))));
}

// The folder of every checkout of the repository at root, or undefined when git can't say.
export function listedCheckouts(root: string): string[] | undefined {
  const listed = spawnSync("git", ["worktree", "list", "--porcelain", "-z"], {
    cwd: root,
    encoding: "utf8",
  });
  if (listed.status !== 0) return undefined;
  return listed.stdout
    .split("\0")
    .flatMap((line) => (line.startsWith("worktree ") ? [line.slice("worktree ".length)] : []));
}

// A run killed before its teardown leaves its databases, and only a later run in the same
// folder drops them, so a removed worktree's stay for good (LOC-133). The run holding the
// local Postgres lock drops those, as no other run is going.
export async function dropStaleTestDatabases(
  base: string,
  root: string,
  activeTemplate?: string,
): Promise<void> {
  const checkouts = listedCheckouts(root);
  if (!checkouts) {
    process.stderr.write(
      `git worktree list failed in ${root}, so this run drops no removed checkout's test databases\n`,
    );
    return;
  }
  await onBase(maintenanceUrl(base), async (sql) => {
    const owned = await sql<{ datname: string }[]>`
      SELECT datname FROM pg_database WHERE pg_get_userbyid(datdba) = current_user`;
    const names = owned.map(({ datname }) => datname);
    const stale = staleTestDatabases(names, checkouts, databaseName(new URL(base)), activeTemplate);
    if (stale.length === 0) return;
    process.stderr.write(`Dropping test databases of removed checkouts: ${stale.join(", ")}\n`);
    for (const name of stale) await dropDatabase(sql, name);
  });
}

function scheduledTestFiles(project: TestProject): string[] | undefined {
  const state = (project as { vitest?: { state?: { getPaths?: () => string[] } } }).vitest?.state;
  return typeof state?.getPaths === "function" ? state.getPaths() : undefined;
}

// Vitest's globalSetup: runs once before the workers start, and its return after they end.
export default async function setup(project: TestProject) {
  const scheduled = scheduledTestFiles(project);
  const skipTestDatabase =
    process.env.LCB_TEST_FORCE_DB !== "1" &&
    scheduled !== undefined &&
    scheduled.length > 0 &&
    !anyTestFileNeedsDatabase(scheduled, project.config.root);
  if (typeof project.provide === "function") {
    project.provide("testDatabaseSkipped", skipTestDatabase);
  }
  if (skipTestDatabase) return;

  const { testDatabase, allowedLocalWorkers, localWorkerCapacity } = project.getProvidedContext();
  if (testDatabase.kind === "pglite") {
    const { release } = await acquirePgliteLock();
    return release;
  }
  const base = testDatabase.url;
  const local = needsLocalPostgresLock(testDatabase, process.env);
  // Before the lock, so a refused run doesn't wait for another to finish.
  if (local) {
    const { maxWorkers } = project.config;
    refuseWorkersOverLimit(maxWorkers, allowedLocalWorkers);
    if (localWorkerCapacity) {
      const { cap, summary } = localWorkerCapacity;
      process.stderr.write(
        `This run can start up to ${maxWorkers} of ${cap} workers. ${summary}\n`,
      );
    }
  }
  const template =
    testDatabase.kind === "local" ? cachedTemplateDatabaseName(project.config.root) : undefined;
  // Read only for a local run, as the setting is about this machine's Postgres.
  const runs = local ? parallelTestRuns(process.env) : 1;
  const dropStale = () => dropStaleTestDatabases(base, project.config.root, template);
  const lock = !local
    ? undefined
    : runs === 1
      ? await acquireLocalPostgresLock()
      : await acquireSharedPostgresLock({
          runs,
          base: databaseName(new URL(base)),
          whenAlone: dropStale,
        });
  const previousTemplate = process.env.LCB_TEST_TEMPLATE_DB;
  const teardown = async () => {
    try {
      if (previousTemplate === undefined) delete process.env.LCB_TEST_TEMPLATE_DB;
      else process.env.LCB_TEST_TEMPLATE_DB = previousTemplate;
      await dropWorkerDatabases(base);
      if (testDatabase.kind === "local") await dropLocalBase(base);
    } finally {
      await lock?.release();
    }
  };
  try {
    if (testDatabase.kind === "local") await createLocalBase(base);
    await dropWorkerDatabases(base);
    const cachedTemplate = lock?.held ? template : undefined;
    if (lock?.held && runs === 1) await dropStale();
    if (cachedTemplate) {
      await ensureCachedTemplate(base, project.config.root, cachedTemplate);
      process.env.LCB_TEST_TEMPLATE_DB = cachedTemplate;
    } else {
      delete process.env.LCB_TEST_TEMPLATE_DB;
      await migrateTemplate(base, project.config.root);
    }
  } catch (error) {
    // A migration that fails here would leave the template and a local base behind. Throws
    // the first error, as a setup that failed earlier may have made no base to drop.
    await teardown().catch(() => {});
    throw error;
  }
  return teardown;
}
