import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { hasRealPostgres } from "./db";
import { createDatabase, dropDatabase } from "./worker-databases";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function connect(url: string) {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  cleanups.push(() => sql.end());
  return sql;
}

// Autovacuum, which WITH (FORCE) can't end for a non-superuser (LOC-112), starts on its own
// schedule, so no test can bring it into a database. This checks the sessions FORCE ended.
// DROP DATABASE waits for a checkpoint, which waits behind everything else the machine is
// writing to disk. On the home server that took 14 s with 3 GB queued (LOC-128).
describe.runIf(hasRealPostgres)("dropDatabase", { timeout: 60_000 }, () => {
  it("ends this role's sessions in the database and drops it", async () => {
    const base = process.env.DATABASE_URL!;
    const sql = connect(base);
    const name = `lcb_test_drop_${process.pid}`;
    const url = new URL(base);
    url.pathname = `/${name}`;
    await createDatabase(base, url.href);
    cleanups.push(() => dropDatabase(sql, name));
    const left = connect(url.href);
    await left`SELECT 1`;

    await dropDatabase(sql, name);

    expect(await sql`SELECT datname FROM pg_database WHERE datname = ${name}`).toEqual([]);
  });
});
