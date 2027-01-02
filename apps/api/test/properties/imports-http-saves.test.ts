// What an import leaves in the database, night after night and when its connection dies.
import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectForImport } from "@/db/import-client";
import { runImport, type ImportSource, type SourceFile } from "@/db/import-run";
import { rows, type Db } from "@/db/query";
import { searchPublication } from "@/db/schema";
import { createHttpClient } from "@/lib/http-client";
import { TYPE_CATALOGS as CATALOGS } from "@/lib/scryfall/api";
import { importScryfall } from "@/lib/scryfall/import";
import { hasRealPostgres, resetScryfall } from "../db";
import { dayAfter, withTestDatabase } from "../import-helpers";
import { fakeScryfall, fixtureSetList, ids, line } from "../scryfall-fixtures";
import { runs } from "./runs";

const database = withTestDatabase(resetScryfall);

const TYPES = ["Artifact", "Communicator", "Elf", "Legendary", "Saga", "Siege", "Time Lord"];

describe("the types t: knows", () => {
  // They were once a list in our code, which missed a new set's (#106).
  it("are exactly those in Scryfall's catalogs at the last finished run, and search is told of each change", async () => {
    const night = fc.record({
      // Which catalogs change, and to what. The others stay as they were.
      changes: fc.array(
        fc.tuple(
          fc.constantFrom(...CATALOGS),
          fc.uniqueArray(fc.constantFrom(...TYPES), { minLength: 1, maxLength: 4 }),
        ),
        { maxLength: 3 },
      ),
      newCardFile: fc.boolean(),
      // A catalog Scryfall can't give fails the run.
      missing: fc.oneof(
        { arbitrary: fc.constant(undefined), weight: 4 },
        { arbitrary: fc.constantFrom(...CATALOGS), weight: 1 },
      ),
    });
    const catalogOf = (data: string[]) => ({ object: "catalog", total_values: data.length, data });
    const seen = { unchangedFile: 0, changedTypes: 0 };

    await fc.assert(
      fc.asyncProperty(fc.array(night, { minLength: 1, maxLength: 4 }), async (nights) => {
        await resetScryfall(database);
        await database.db.delete(searchPublication);
        const types = new Map(CATALOGS.map((name, i) => [name, [TYPES[i % TYPES.length]!]]));
        const fake = fakeScryfall({
          lines: [line(ids.bolt)],
          sets: fixtureSetList.data.slice(0, 2),
        });
        const client = createHttpClient({ fetch: fake.fetch, sleep: async () => {} });
        const stored = async () =>
          (
            await database.rows<{ listed: string }>(
              sql`SELECT catalog || ': ' || type AS listed FROM card_type`,
            )
          )
            .map(({ listed }) => listed)
            .sort();
        const revisions = async () => {
          const [row] = await database.db.select().from(searchPublication);
          return { revision: row?.revision ?? 0n, full: row?.fullRevision ?? 0n };
        };
        const run = async (missing?: string) => {
          fake.state.catalogs = Object.fromEntries(
            [...types].flatMap(([name, data]) =>
              name === missing ? [] : [[name, catalogOf(data)]],
            ),
          );
          return importScryfall({ db: database.db, client });
        };
        expect((await run()).status).toBe("succeeded");

        for (const { changes, newCardFile, missing } of nights) {
          const before = await stored();
          const told = await revisions();
          for (const [name, data] of changes) types.set(name, data);
          if (newCardFile) fake.state.updatedAt = dayAfter(fake.state.updatedAt);
          const { status } = await run(missing);
          const after = await stored();
          const now = await revisions();
          if (missing) {
            expect(status).toBe("failed");
            expect(after).toEqual(before);
            expect(now).toEqual(told);
            continue;
          }
          const listed = [...types].flatMap(([name, data]) =>
            data.map((type) => `${name}: ${type}`),
          );
          expect(after).toEqual(listed.sort());
          const changed = after.join() !== before.join();
          expect(now.revision > told.revision, "search told").toBe(changed);
          expect(now.full > told.full, "search told to rebuild in full").toBe(changed);
          if (status === "unchanged") seen.unchangedFile++;
          if (changed) seen.changedTypes++;
        }
      }),
      {
        ...runs(5),
        examples: [
          // The night after a set's release: a new type, with no new card file.
          [
            [
              {
                changes: [["artifact-types", ["Artifact", "Communicator"]]],
                newCardFile: false,
                missing: undefined,
              },
            ],
          ],
        ],
      },
    );
    expect(seen.unchangedFile).toBeGreaterThan(0);
    expect(seen.changedTypes).toBeGreaterThan(0);
  }, 60_000);
});

const SOURCE = "properties-lost-session";
const staging = {
  lines: { name: "properties_session_lines", columns: { line: "text" }, primaryKey: "line" },
} as const;

describe.runIf(hasRealPostgres)("an import whose connection dies", () => {
  beforeAll(async () => {
    await database.rows(sql`CREATE TABLE properties_snapshot AS SELECT 'none'::text AS file`);
    await database.rows(sql`CREATE TABLE properties_statement (step text, pid integer)`);
  });
  afterAll(() => database.rows(sql`DROP TABLE properties_snapshot, properties_statement`));

  const newer: ImportSource<SourceFile, { saved: number }> = {
    name: SOURCE,
    staging: {},
    find: async () => ({ uri: "newer" }),
    read: async () => {},
    save: async (tx) => {
      await tx.execute(sql`UPDATE properties_snapshot SET file = 'newer'`);
      return { counts: { saved: 1 }, refresh: null };
    },
    readSoFar: () => ({}),
  };

  // Its queued statements once ran on a new connection, over a newer run's data (#490).
  it("runs nothing on another one, keeps nothing it was saving, and leaves a newer run's save alone", async () => {
    const lost = fc.record({
      finds: fc.nat(2),
      reads: fc.nat(2),
      lines: fc.nat(3),
      saves: fc.integer({ min: 1, max: 3 }),
      // Where it dies: at one of the points before, between and after its statements.
      dies: fc.nat(40),
      // A running statement (or COPY) and writes waiting for their turn on that session.
      running: fc.boolean(),
      waiting: fc.nat(3),
      newerFirst: fc.boolean(),
    });
    const calm = { finds: 0, reads: 0, lines: 0, saves: 1, running: false, waiting: 0 };
    const phases = new Set<string>();
    await fc.assert(
      fc.asyncProperty(lost, async (plan) => {
        await database.rows(sql`TRUNCATE properties_statement`);
        await database.rows(sql`UPDATE properties_snapshot SET file = 'none'`);
        await database.rows(sql`DELETE FROM import_run WHERE source = ${SOURCE}`);
        const { finds, reads, lines, saves, running, waiting } = plan;
        const points = finds + 1 + (reads + 2) + lines + saves;
        let point = 0;
        let pid = 0;
        let session!: Db;
        let lateStatement: string | undefined;
        const statement = (db: Db, step: string) =>
          db.execute(sql`INSERT INTO properties_statement VALUES (${step}, pg_backend_pid())`);

        // Queue writes outside pg. Even after a failure, try every remaining write
        // on the original handle so a reconnect that replays them is still observable.
        const send = async (db: Db, sleep: boolean) => {
          if (sleep) await Promise.allSettled([db.execute(sql`SELECT pg_sleep(20)`)]);
          for (let i = 0; i < waiting; i++) {
            await Promise.allSettled([statement(db, "waiting")]);
          }
        };
        const finish = async (db: Db) => {
          const [late] = await Promise.allSettled([statement(db, "late")]);
          lateStatement = late.status;
          if (plan.newerFirst) await runImport(database.db, newer);
        };
        const disconnect = async () => {
          await database.rows(sql`SELECT pg_terminate_backend(${pid})`);
          // Given a time to wait, Postgres would look only every 100 ms.
          const alive = sql`SELECT FROM pg_stat_activity WHERE pid = ${pid}`;
          while ((await database.rows(alive)).length > 0);
        };
        let cutCopy: Promise<void> | undefined;
        const reach = async (db: Db, phase: string) => {
          if (point++ !== plan.dies % points) return;
          phases.add(phase);
          if (phase === "copy") {
            cutCopy = disconnect();
            return cutCopy;
          }
          await Promise.all([send(db, running), disconnect()]);
          await finish(db);
        };
        async function* staged() {
          for (let i = 0; i < lines; i++) {
            yield [`line ${i}`];
            await reach(session, "copy");
          }
        }

        const older = await runImport(connectForImport(), {
          name: SOURCE,
          staging,
          find: async (_note, db) => {
            session = db;
            [{ pid }] = (await rows<{ pid: number }>(db, sql`SELECT pg_backend_pid() AS pid`)) as [
              { pid: number },
            ];
            for (let i = 0; i < finds; i++) {
              await reach(db, "find");
              await statement(db, "find");
            }
            await reach(db, "find");
            return { uri: "older" };
          },
          read: async (_file, stage) => {
            for (let i = 0; i < reads; i++) {
              await reach(session, "read");
              await statement(session, "read");
            }
            await reach(session, "read");
            try {
              await stage(staging.lines, staged());
            } finally {
              // The generator cannot wait for the COPY that consumes it.
              if (cutCopy) {
                await cutCopy;
                await send(session, false);
                await finish(session);
              }
            }
            await reach(session, "read");
          },
          save: async (tx) => {
            await tx.execute(sql`UPDATE properties_snapshot SET file = 'older'`);
            for (let i = 0; i < saves; i++) {
              if (i > 0) await reach(tx, "save");
              await statement(tx, "save");
            }
            await reach(tx, "save");
            return { counts: { saved: 1 }, refresh: null };
          },
          readSoFar: () => ({}),
        } satisfies ImportSource<SourceFile, { saved: number }>);
        expect(lateStatement, "a statement sent after the connection died").toBe("rejected");
        const [snapshot] = await database.rows<{ file: string }>(
          sql`SELECT file FROM properties_snapshot`,
        );
        expect(snapshot!.file, "the snapshot when the older run ends").not.toBe("older");
        if (!plan.newerFirst) await runImport(database.db, newer);

        expect(older).toMatchObject({ status: "failed" });
        expect(await database.rows(sql`SELECT file FROM properties_snapshot`)).toEqual([
          { file: "newer" },
        ]);
        expect(
          await database.rows(sql`SELECT DISTINCT step FROM properties_statement
            WHERE pid <> ${pid} OR step IN ('save', 'late')`),
        ).toEqual([]);
        expect(
          await database.rows(sql`SELECT file_uri, status FROM import_run
            WHERE source = ${SOURCE} ORDER BY file_uri`),
        ).toEqual([
          { file_uri: "newer", status: "succeeded" },
          { file_uri: older.fileUri ?? null, status: "failed" },
        ]);
      }),
      {
        ...runs(30),
        examples: [
          [{ ...calm, saves: 2, dies: 3, running: true, waiting: 3, newerFirst: true }],
          [{ ...calm, lines: 2, dies: 2, waiting: 1, newerFirst: true }],
          [{ ...calm, dies: 1, newerFirst: false }],
          [{ ...calm, dies: 0, newerFirst: false }],
        ],
      },
    );
    expect(phases).toEqual(new Set(["find", "read", "copy", "save"]));
  });
});
