import { hash } from "node:crypto";
import { basename, resolve } from "node:path";
import { worktreeRoot } from "./git-fixture.js";

// Which database a test run uses, decided once in vitest.config.ts:
// - "given": DATABASE_URL is set (CI, or a run pointed at a database), used unchanged.
// - "local": this machine's Postgres socket is there, so the run makes its own base
//   database, named for the worktree, and drops it at the end.
// - "pglite": TEST_DATABASE=pglite, or no Postgres at all.
export type TestDatabaseChoice =
  | { kind: "given"; url: string }
  | { kind: "local"; url: string }
  | { kind: "pglite" };

export const LOCAL_SOCKET_DIRECTORY = "/var/run/postgresql";
export const LOCAL_SOCKET = `${LOCAL_SOCKET_DIRECTORY}/.s.PGSQL.5432`;

// Postgres cuts names at 63 bytes; leave room for a worker's _w<n>.
export const MAX_DATABASE_NAME_BYTES = 63;
const MAX_BASE_NAME = MAX_DATABASE_NAME_BYTES - 4;
const PREFIX = "lcb_test_";
export const MIGRATED_TEMPLATE_PREFIX = `${PREFIX}tpl_`;

function folderDatabaseName(root: string): string {
  const safe = basename(root)
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_");
  return `${PREFIX}${safe}`.slice(0, MAX_BASE_NAME);
}

export function localBaseDatabaseName(root: string): string {
  // Different worktrees can have identical folder names, even before truncation.
  const suffix = "_" + hash("sha256", resolve(root), "hex").slice(0, 16);
  return folderDatabaseName(root).slice(0, MAX_BASE_NAME - suffix.length) + suffix;
}

// A base localBaseDatabaseName could make, or one of its workers' (worker-databases.ts).
const LOCAL_RUN_DATABASE = new RegExp(
  `^${PREFIX}[a-z0-9_]{1,${MAX_BASE_NAME - PREFIX.length}}(_w\\d+)?$`,
);
const WORKER_SUFFIX = /_w\d+$/;

// The databases named as a local run names them, but for no folder in checkouts and not
// for the running base.
export function staleTestDatabases(
  databases: string[],
  checkouts: string[],
  runningBase: string,
  activeTemplate?: string,
): string[] {
  const kept = new Set([
    runningBase,
    ...(activeTemplate ? [activeTemplate] : []),
    ...checkouts.map(localBaseDatabaseName),
    ...checkouts.map(folderDatabaseName), // Older worktrees still use the folder alone.
  ]);
  return databases.filter(
    (name) =>
      LOCAL_RUN_DATABASE.test(name) &&
      !kept.has(name) &&
      !kept.has(name.replace(WORKER_SUFFIX, "")),
  );
}

const CARD_DATABASE = "localcardboard";
const VERIFY_COPY = /^lcb_verify(?:_|$)/;

// postgres.js uses the last database= parameter when it is present.
export function databaseName({ pathname, searchParams }: URL): string {
  return searchParams.getAll("database").at(-1) ?? decodeURIComponent(pathname.slice(1));
}

export function assertSafeTestDatabase(url: string): void {
  const name = databaseName(new URL(url));
  if (!name) {
    throw new Error(
      "DATABASE_URL names no database, so Postgres would pick one: name a throwaway database, or leave DATABASE_URL unset and npm test makes one of its own",
    );
  }
  const lower = name.toLowerCase();
  if (lower === CARD_DATABASE || VERIFY_COPY.test(lower)) {
    throw new Error(
      `Tests reset the tables they touch: never point DATABASE_URL at ${name}. Leave it unset and npm test makes a database of its own`,
    );
  }
}

export function chooseTestDatabase(
  env: Record<string, string | undefined>,
  configDir: string,
  localSocketExists: boolean,
): TestDatabaseChoice {
  if (env.DATABASE_URL) {
    assertSafeTestDatabase(env.DATABASE_URL);
    if (env.TEST_DATABASE === "pglite") {
      throw new Error("Unset DATABASE_URL to run PGlite, or unset TEST_DATABASE to use Postgres");
    }
    return { kind: "given", url: env.DATABASE_URL };
  }
  if (env.TEST_DATABASE === "pglite" || !localSocketExists) return { kind: "pglite" };
  const name = localBaseDatabaseName(worktreeRoot(configDir));
  return { kind: "local", url: `postgresql:///${name}?host=${LOCAL_SOCKET_DIRECTORY}` };
}
