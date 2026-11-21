// Which database a test run uses, decided once in vitest.config.ts:
// - "given": DATABASE_URL is set (CI, or a run pointed at a database), used unchanged.
// - "local": this machine's Postgres socket is there, so the run makes its own base
//   database, named for the checkout folder, and drops it at the end.
// - "pglite": TEST_DATABASE=pglite, or no Postgres at all.
export type TestDatabaseChoice =
  | { kind: "given"; url: string }
  | { kind: "local"; url: string }
  | { kind: "pglite" };

export const LOCAL_SOCKET_DIRECTORY = "/var/run/postgresql";
export const LOCAL_SOCKET = `${LOCAL_SOCKET_DIRECTORY}/.s.PGSQL.5432`;

// Postgres cuts names at 63 bytes; leave room for a worker's _w<n>.
const MAX_BASE_NAME = 59;

export function localBaseDatabaseName(checkoutFolder: string): string {
  const safe = checkoutFolder.toLowerCase().replace(/[^a-z0-9_]+/g, "_");
  return `lcb_test_${safe}`.slice(0, MAX_BASE_NAME);
}

export function chooseTestDatabase(
  env: Record<string, string | undefined>,
  checkoutFolder: string,
  localSocketExists: boolean,
): TestDatabaseChoice {
  if (env.DATABASE_URL) return { kind: "given", url: env.DATABASE_URL };
  if (env.TEST_DATABASE === "pglite" || !localSocketExists) return { kind: "pglite" };
  const name = localBaseDatabaseName(checkoutFolder);
  return { kind: "local", url: `postgresql:///${name}?host=${LOCAL_SOCKET_DIRECTORY}` };
}
