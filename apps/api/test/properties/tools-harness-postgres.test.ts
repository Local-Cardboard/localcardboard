// The databases a test run makes and drops on a real server.
import fc from "fast-check";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { hasRealPostgres } from "../db";
import { createDatabase, dropDatabase } from "../worker-databases";
import { runs } from "./runs";

const own = `lcb_test_harness_${process.pid}`;

// Marks that mean something to SQL or to a client, anywhere in the name.
const name = fc
  .tuple(
    fc.constantFrom("", ".", '"', "Run.", "a.b", "select ", 'x"; --', "é日", "%2B+", "-"),
    fc.constantFrom("", ".", ".cards", '"', " X", "%"),
    fc.nat(99),
  )
  .map(([start, end, n]) => `${start}${own}_${n}${end}`);

describe.runIf(hasRealPostgres)("a test database", () => {
  const given = inject("testDatabase");
  const base = given.kind === "pglite" ? "" : given.url;
  // The same server, on the database of this name.
  const urlOf = (database: string) => {
    const url = new URL(base);
    url.searchParams.delete("database");
    url.pathname = `/${encodeURIComponent(database)}`;
    return url.href;
  };
  let sql: postgres.Sql;
  const sent: string[] = [];

  beforeAll(() => {
    const debug = (_connection: number, query: string) => void sent.push(query);
    sql = postgres(base, { max: 1, onnotice: () => {}, debug });
  });
  afterAll(() => sql.end());

  const existing = async () => {
    const rows = await sql<{ datname: string }[]>`
      SELECT datname FROM pg_database WHERE strpos(datname, ${own}) > 0`;
    return rows.map(({ datname }) => datname).toSorted();
  };

  // A dot in the name made it two names, and neither was made (#855). A server with
  // synchronous_commit off gave it to the copies, so VACUUM couldn't mark new pages
  // all-visible (LCB-301). WITH (FORCE) is refused to a role that isn't a superuser while
  // autovacuum works in the database, so the run failed and the database stayed (LOC-112).
  it("is made under exactly its name, keeps commits synchronous, and goes alone, with this role's sessions in it", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(name, { minLength: 2, maxLength: 2 }),
        fc.array(fc.constantFrom("idle", "in a transaction"), { maxLength: 2 }),
        async ([made, neighbour], sessions) => {
          const clients: postgres.Sql[] = [];
          const open = (database: string) => {
            const client = postgres(urlOf(database), {
              max: 1,
              onnotice: () => {},
              onclose: () => {},
            });
            clients.push(client);
            return client;
          };
          try {
            for (const database of [made!, neighbour!, made!])
              await createDatabase(base, urlOf(database));
            expect(await existing()).toEqual([made!, neighbour!].toSorted());

            const [commit] = await open(made!)<{ setting: string; source: string }[]>`
              SELECT setting, source FROM pg_settings WHERE name = 'synchronous_commit'`;
            expect(commit).toEqual({ setting: "on", source: "database" });
            for (const state of sessions) {
              await open(made!).unsafe(state === "idle" ? "SELECT 1" : "BEGIN; SELECT 1");
            }
            const beside = open(neighbour!);
            const pid = async () =>
              (await beside<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid;
            const before = await pid();

            sent.length = 0;
            await dropDatabase(sql, made!);
            await dropDatabase(sql, made!);
            expect(sent.join("\n")).not.toMatch(/\bFORCE\b/i);
            expect(await existing()).toEqual([neighbour]);
            expect(await pid()).toBe(before);
          } finally {
            await Promise.all(clients.map((client) => client.end({ timeout: 0 })));
            for (const database of await existing()) {
              await sql`DROP DATABASE ${sql.identifier(database)}`;
            }
          }
        },
      ),
      { ...runs(2), examples: [[[`run.${own}`, own], ["idle"]]] },
    );
  }, 120_000);
});
