import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { asc, eq, sql } from "drizzle-orm";
import fc from "fast-check";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { connectForImport } from "@/db/import-client";
import { importRunLock, runImport, type ImportSource, type SourceFile } from "@/db/import-run";
import { rows } from "@/db/query";
import { importRun } from "@/db/schema";
import type { ImportDb } from "@/db/staging";
import { BRAKE_LIMITS, safetyBrake } from "@/lib/safety-brake";
import { importShopFile } from "@/lib/shop-import";
import { hasRealPostgres, resetShops } from "../db";
import { testShop } from "../fixtures";
import { withTestDatabase } from "../import-helpers";
import { runs } from "./runs";

// Any import's run: which file it loads, and what the run log says of it. A made-up source
// stands in for the real ones. Its whole snapshot is the address of its file.

const database = withTestDatabase();
beforeAll(() =>
  database.rows(sql`CREATE TABLE made_up_snapshot (source text PRIMARY KEY, file text NOT NULL)`),
);
afterAll(async () => {
  await database.rows(sql`DROP TABLE made_up_snapshot`);
  await database.rows(sql`DELETE FROM import_run WHERE source LIKE 'made-up:%'`);
});

// Each generated case has a source of its own, so none sees another's runs.
let sources = 0;
const newSource = () => `made-up:${++sources}`;

const stored = async (source: string) =>
  (
    await database.rows<{ file: string }>(
      sql`SELECT file FROM made_up_snapshot WHERE source = ${source}`,
    )
  )[0]?.file;
const logged = (source: string) =>
  database.db
    .select()
    .from(importRun)
    .where(eq(importRun.source, source))
    .orderBy(asc(importRun.id));

type Step = "find" | "read" | "save" | "saveUnchanged";
type Source = ImportSource<SourceFile, { saved: number }, { refreshed: number }>;

function madeUp(
  name: string,
  file: SourceFile,
  { fail, at, notes = [file] }: { fail?: () => unknown; at?: Step; notes?: SourceFile[] } = {},
) {
  const reached: Step[] = [];
  const reach = (step: Step) => {
    reached.push(step);
    if (step === at) throw fail ? fail() : new Error(`${step} broke`);
  };
  const source: Source = {
    name,
    staging: {},
    find: async (note) => {
      for (const noted of notes) note(noted);
      reach("find");
      return file;
    },
    read: async () => reach("read"),
    save: async (tx, found) => {
      await tx.execute(sql`INSERT INTO made_up_snapshot VALUES (${name}, ${found.uri ?? "none"})
        ON CONFLICT (source) DO UPDATE SET file = excluded.file`);
      reach("save");
      return { counts: { saved: 1 }, refresh: null };
    },
    saveUnchanged: async () => {
      reach("saveUnchanged");
      return { counts: { refreshed: 1 }, refresh: null };
    },
    readSoFar: () => ({}),
  };
  return { source, reached };
}

const FIRST = Date.parse("2026-10-28T09:05:49.381Z");
const DAY = 24 * 60 * 60 * 1000;
// Few dates, so files often have the same one, or one a day or a millisecond apart.
const fileDate = fc.option(
  fc.constantFrom(0, 1, -1, -DAY, DAY, 2 * DAY).map((after) => new Date(FIRST + after)),
  { freq: 8, nil: undefined },
);

describe("which file an import loads", () => {
  const night = fc.record({
    updatedAt: fileDate,
    force: fc.boolean(),
    fails: fc.option(fc.constantFrom<Step>("read", "save"), { freq: 5, nil: undefined }),
  });
  const nights = fc.array(
    fc.oneof({ arbitrary: night.map((each) => ({ ...each, force: false })), weight: 6 }, night),
    { minLength: 2, maxLength: 8 },
  );
  const on = (days: number) => ({
    updatedAt: new Date(FIRST + days * DAY),
    force: false,
    fails: undefined,
  });

  it("is one newer than every file loaded before, so an older file never replaces a newer one", async () => {
    await fc.assert(
      fc.asyncProperty(nights, async (offered) => {
        const name = newSource();
        let newest = -Infinity;
        let expected: string | undefined;
        const statuses: string[] = [];
        for (const [n, { updatedAt, force, fails }] of offered.entries()) {
          const uri = `file-${n}`;
          const { source, reached } = madeUp(name, { uri, updatedAt }, { at: fails });
          const outcome = await runImport(database.db, source, { force });

          const loads = force || !updatedAt || updatedAt.getTime() > newest;
          const status = loads ? (fails ? "failed" : "succeeded") : "unchanged";
          expect(outcome.status, `night ${n + 1}`).toBe(status);
          expect(reached.includes("read"), `night ${n + 1} read its file`).toBe(loads);
          statuses.push(status);
          if (status !== "succeeded") continue;
          expected = uri;
          newest = Math.max(newest, updatedAt?.getTime() ?? -Infinity);
        }
        expect(await stored(name)).toBe(expected);
        expect((await logged(name)).map((run) => run.status)).toEqual(statuses);
      }),
      {
        ...runs(7),
        // The Oct 27 file offered again after the Oct 28 one, twice.
        examples: [[[on(0), on(-1), on(-1), on(1)]]],
      },
    );
  });
});

// PGlite has one session, so its runs can't overlap.
describe.runIf(hasRealPostgres)("overlapping runs of one source", () => {
  const run = fc.record({
    updatedAt: fileDate,
    force: fc.boolean(),
    fails: fc.option(fc.constantFrom<Step>("find", "read", "save"), { freq: 5, nil: undefined }),
    ownSession: fc.oneof({ arbitrary: fc.constant(true), weight: 3 }, fc.constant(false)),
    pauses: fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 3, maxLength: 3 }),
  });

  it("end as they would one at a time, in the order each got the source's lock, which is when it started", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(run, { minLength: 2, maxLength: 4 }), async (started) => {
        const name = newSource();
        const shared = connectForImport();
        const found: { n: number; savedBefore: number }[] = [];
        const outcomes = await Promise.all(
          started.map(({ updatedAt, force, fails, ownSession, pauses }, n) => {
            const { source } = madeUp(name, { uri: `file-${n}`, updatedAt }, { at: fails });
            const { find, read, save } = source;
            const paused: Source = {
              ...source,
              find: async (note, db) => {
                const saved = sql`SELECT FROM import_run WHERE source = ${name} AND status <> 'failed'`;
                found.push({ n, savedBefore: (await rows(db, saved)).length });
                await delay(pauses[0]);
                return find(note, db);
              },
              read: async (file, stage) => {
                await delay(pauses[1]);
                return read(file, stage);
              },
              save: async (tx, file, flags) => {
                await delay(pauses[2]);
                return save(tx, file, flags);
              },
            };
            return runImport(ownSession ? connectForImport() : shared, paused, { force });
          }),
        );

        let newest = -Infinity;
        let snapshot: string | undefined;
        let saved = 0;
        for (const { n, savedBefore } of found) {
          const { updatedAt, force, fails } = started[n]!;
          expect(savedBefore, `runs saved before file-${n} was looked for`).toBe(saved);
          const loads = force || !updatedAt || updatedAt.getTime() > newest;
          const failed = fails === "find" || (loads && fails !== undefined);
          expect(outcomes[n]!.status).toBe(failed ? "failed" : loads ? "succeeded" : "unchanged");
          if (failed) continue;
          saved += 1;
          if (!loads) continue;
          snapshot = `file-${n}`;
          newest = Math.max(newest, updatedAt?.getTime() ?? -Infinity);
        }
        expect(await stored(name)).toBe(snapshot);

        // A failed run is logged after its lock is let go, so its end says nothing.
        const log = await database.rows<{ file: string; overlaps: boolean | null }>(sql`
          SELECT file_uri AS file, status <> 'failed' AND finished_at
            > lead(started_at) OVER (ORDER BY started_at) AS overlaps
          FROM import_run WHERE source = ${name} ORDER BY started_at`);
        expect(log.map(({ file }) => file)).toEqual(found.map(({ n }) => `file-${n}`));
        expect(log.filter(({ overlaps }) => overlaps)).toEqual([]);
      }),
      runs(9),
    );
  });
});

describe("a failed import", () => {
  const someFile = fc.record({
    uri: fc.constantFrom("first", "second", "third"),
    updatedAt: fileDate,
  });

  // The price or card file can be known before a later step of finding fails (#188).
  it("logs the last file it knew of, whichever step broke", async () => {
    const steps = fc.constantFrom<Step>("find", "read", "save", "saveUnchanged");
    const notes = fc.array(someFile, { maxLength: 2 });
    await fc.assert(
      fc.asyncProperty(steps, notes, someFile, async (at, noted, last) => {
        const name = newSource();
        const file = at === "saveUnchanged" ? { ...last, updatedAt: new Date(FIRST) } : last;
        if (at === "saveUnchanged") {
          await database.db.insert(importRun).values({
            source: name,
            status: "succeeded",
            startedAt: new Date(FIRST),
            finishedAt: new Date(FIRST),
            fileUpdatedAt: new Date(FIRST),
            counts: {},
          });
        }
        const known: SourceFile | undefined = at === "find" ? noted.at(-1) : file;
        const { source } = madeUp(name, file, { at, notes: noted });
        expect(await runImport(database.db, source)).toMatchObject({
          status: "failed",
          error: `${at} broke`,
          fileUri: known?.uri,
        });
        expect((await logged(name)).at(-1)).toMatchObject({
          status: "failed",
          fileUri: known?.uri ?? null,
          fileUpdatedAt: known?.updatedAt ?? null,
        });
      }),
      {
        ...runs(16),
        examples: [
          [
            "find",
            [{ uri: "first", updatedAt: new Date(FIRST) }],
            { uri: "third", updatedAt: undefined },
          ],
        ],
      },
    );
  });

  // What Postgres can't store is written as JSON writes it.
  const asLogged = (message: string) =>
    [...message]
      .map((character) => {
        const code = character.codePointAt(0)!;
        const refused = code === 0 || (code >= 0xd800 && code <= 0xdfff);
        return refused ? `\\u${code.toString(16).padStart(4, "0")}` : character;
      })
      .join("");
  const message = fc.string({
    unit: fc.oneof(
      {
        arbitrary: fc.constantFrom("\0", "\ud83d", "\udc09", "\u{1f409}", "\\u0000", "\\"),
        weight: 2,
      },
      { arbitrary: fc.string({ unit: "binary", minLength: 1, maxLength: 1 }), weight: 1 },
    ),
    maxLength: 8,
  });
  const share = fc
    .record({
      outOf: fc.integer({ min: 1, max: 1000 }),
      wouldGo: fc.integer({ min: 0, max: 1000 }),
    })
    .map(({ outOf, wouldGo }) => ({ what: "rows", wouldGo: Math.min(wouldGo, outOf), outOf }));
  // The session that logs the failure: a working one, none at all, or one that can't write.
  const logSession = fc.constantFrom("works", "works", "none", "read-only");

  function loggingWith(session: string): ImportDb {
    let first = true;
    return {
      withSession(work) {
        if (first || session === "works") {
          first = false;
          return database.db.withSession(work);
        }
        if (session === "none") throw new Error("database unavailable");
        return database.db.withSession(async (db, stage) => {
          await db.execute(sql`SET default_transaction_read_only = on`);
          return work(db, stage);
        });
      },
    };
  }

  it("keeps its own reason, what it read and what the safety brake stopped, even when it can't be logged", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Step>("find", "read", "save"),
        fc.oneof(message, fc.array(share, { minLength: 1, maxLength: 3 })),
        fc.nat(5),
        logSession,
        async (step, cause, lines, session) => {
          const name = newSource();
          const over =
            typeof cause === "string" ? [] : cause.filter((each) => each.wouldGo * 20 > each.outOf);
          const { source } = madeUp(
            name,
            { uri: "file" },
            {
              at: step,
              fail: () => {
                if (typeof cause === "string") return new Error(cause);
                safetyBrake([{ limit: BRAKE_LIMITS.tags, shares: cause }], { allowMissing: false });
                return new Error("not over the limit");
              },
            },
          );
          const outcome = await runImport(loggingWith(session), {
            ...source,
            readSoFar: () => ({ lines }),
          });

          const counts = {
            lines,
            ...(over.length > 0 ? { brakeStopped: over } : {}),
            peakMemoryMb: expect.any(Number) as number,
          };
          expect(outcome).toMatchObject({ status: "failed", fileUri: "file" });
          expect(outcome.counts).toEqual(counts);
          const { error } = outcome as { error: string };
          const [reason, ...rest] = error.split("\nCould not record the failure. ");
          if (typeof cause === "string") expect(reason).toBe(asLogged(cause));
          else expect(reason).toMatch(over.length > 0 ? /^safety brake: / : /^not over the limit$/);

          const log = await logged(name);
          if (session === "works") {
            expect(rest).toEqual([]);
            expect(log).toMatchObject([{ status: "failed", error }]);
            expect(log[0]!.counts).toEqual(counts);
          } else {
            expect(rest).toEqual([
              expect.stringMatching(
                /^(?:database unavailable$|cannot execute INSERT in a read-only)/,
              ),
            ]);
            expect(log).toEqual([]);
          }
        },
      ),
      {
        ...runs(28),
        examples: [
          ["read", '[{"slug": \0}]', 0, "works"],
          ["read", "line 3: printing isn't stored", 2, "none"],
          ["save", [{ what: "rows", wouldGo: 5, outOf: 16 }], 5, "works"],
        ],
      },
    );
  });
});

// A stand-in for the network between an import and Postgres. The first connection is cut
// as the import commits; the import finds out only that it was cut.
interface Cut {
  // Before any of the COMMIT is sent, part way through it, once it is sent, or once
  // Postgres has answered it.
  when: "never" | "before" | "during" | "sent" | "answered";
  // How many bytes of the COMMIT or of its answer still get through.
  bytes: number;
  // Whether the import can connect again.
  reconnects: boolean;
}

async function cutAtCommit<T>(folder: string, cut: Cut, work: () => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL!;
  const { host, port } = new Client({ connectionString: url });
  const path = host.startsWith("/") ? { path: `${host}/.s.PGSQL.${port}` } : { host, port };
  const sockets = new Set<Socket>();
  let connections = 0;
  const server = createServer((client) => {
    connections += 1;
    const first = connections === 1;
    sockets.add(client);
    client.on("error", () => client.destroy());
    if (!first && !cut.reconnects) return void client.destroy();
    const postgres = connect(path);
    sockets.add(postgres);
    postgres.on("error", () => postgres.destroy());
    postgres.on("close", () => client.destroy());
    client.on("close", () => postgres.end());
    let committing = false;
    client.on("data", (sent: Buffer) => {
      committing = first && cut.when !== "never" && sent.includes("commit\0");
      if (!committing || cut.when === "answered") return void postgres.write(sent);
      const through = { before: 0, during: 1 + (cut.bytes % (sent.length - 1)), sent: sent.length };
      postgres.end(sent.subarray(0, through[cut.when as keyof typeof through]));
      client.destroy();
    });
    postgres.on("data", (answer: Buffer) => {
      if (!committing) return void client.write(answer);
      // Short of its last byte, the answer still isn't one.
      client.end(answer.subarray(0, cut.bytes % answer.length));
      postgres.end();
    });
  });
  const socket = join(folder, ".s.PGSQL.5432");
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  const cutUrl = new URL(url);
  cutUrl.searchParams.set("host", folder);
  cutUrl.searchParams.set("port", "5432");
  vi.stubEnv("DATABASE_URL", cutUrl.href);
  try {
    return await work();
  } finally {
    vi.stubEnv("DATABASE_URL", url);
    for (const each of sockets) each.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

describe.runIf(hasRealPostgres)("an import whose connection is cut as it commits", () => {
  let folder: string;
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "lcb-cut-"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  afterAll(() => rm(folder, { recursive: true, force: true }));

  const cuts = fc.record<Cut>({
    when: fc.constantFrom("never", "before", "during", "sent", "answered", "answered"),
    bytes: fc.nat(40),
    reconnects: fc.oneof({ arbitrary: fc.constant(true), weight: 3 }, fc.constant(false)),
  });

  it("reports what Postgres kept, in one row, or says it may be saved when it can't look", async () => {
    await fc.assert(
      fc.asyncProperty(cuts, fc.boolean(), fc.boolean(), async (cut, skipped, another) => {
        const name = newSource();
        if (skipped) {
          await runImport(
            database.db,
            madeUp(name, { uri: "newer", updatedAt: new Date(FIRST) }).source,
          );
        }
        const file = { uri: "cut", updatedAt: skipped ? new Date(FIRST - DAY) : undefined };
        const { source } = madeUp(name, file);
        // Another run of the source can take its lock before the import connects again.
        let other: Promise<unknown> | undefined;
        const startOther = () => {
          if (another) other = runImport(database.db, madeUp(name, { uri: "other" }).source);
        };
        const { save, saveUnchanged } = source;
        const outcome = await cutAtCommit(folder, cut, () =>
          runImport(connectForImport(), {
            ...source,
            save: async (...args) => {
              startOther();
              return save(...args);
            },
            saveUnchanged: async (...args) => {
              startOther();
              return saveUnchanged!(...args);
            },
          }),
        );
        await other;
        // With no reconnect, the original COMMIT can still land between the two
        // reads below. Wait for the session to release the source lock first.
        await database.rows(sql`SELECT pg_advisory_xact_lock(${importRunLock(name)})`);

        const kept = (await logged(name)).filter((run) => run.fileUri === "cut");
        const warned =
          outcome.status === "failed" && outcome.error.includes("The file may have been saved.");
        expect(warned).toBe(cut.when !== "never" && !cut.reconnects);
        const finished = skipped ? "unchanged" : "succeeded";
        if (warned) {
          // Nothing could be looked up or logged, so only a saved run has a row.
          expect([[], [finished]]).toContainEqual(kept.map((run) => run.status));
        } else {
          expect(kept.map((run) => run.status)).toEqual([outcome.status]);
          expect(kept[0]!.counts).toEqual(outcome.counts);
        }
        if (cut.when === "never" || cut.when === "answered")
          expect(kept.map((run) => run.status)).toEqual([finished]);
        if (cut.when === "before" || cut.when === "during")
          expect(kept.map((run) => run.status)).toEqual(cut.reconnects ? ["failed"] : []);
        if (!another && !skipped)
          expect(await stored(name)).toBe(kept[0]?.status === "succeeded" ? "cut" : undefined);
      }),
      {
        ...runs(12),
        examples: [
          [{ when: "sent", bytes: 0, reconnects: false }, false, false],
          [{ when: "answered", bytes: 0, reconnects: true }, false, true],
          [{ when: "answered", bytes: 0, reconnects: false }, false, false],
        ],
      },
    );
  });
});

describe("loading the shop file", () => {
  let folder: string;
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "lcb-shops-"));
  });
  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
    await resetShops(database);
    await database.rows(sql`DELETE FROM import_run WHERE source = 'shops'`);
  });

  interface Entry {
    slug: string;
    phone: string;
    listed: boolean;
    events: number;
  }
  const entry = fc.record<Entry>({
    slug: fc.constantFrom("east", "west", "north"),
    phone: fc.constantFrom("(918) 555-0100", "(918) 555-0199"),
    listed: fc.boolean(),
    events: fc.nat(2),
  });
  const entries = fc.uniqueArray(entry, { maxLength: 3, selector: ({ slug }) => slug });
  const shopOf = ({ events, slug, ...rest }: Entry) =>
    testShop(slug, {
      ...rest,
      ...(events > 0 && {
        scheduleCheckedOn: "2026-10-28",
        weeklyEvents: Array.from({ length: events }, () => ({
          day: "thu" as const,
          startsAt: "18:00",
          format: "commander" as const,
        })),
      }),
    });
  // What each kind of bad file holds, given valid shops. A missing file holds nothing.
  const bad: Record<string, (shops: object[]) => string | undefined> = {
    "a repeated shop": (shops) => JSON.stringify([...shops, testShop("twin"), testShop("twin")]),
    "a state in full": (shops) =>
      JSON.stringify([...shops, { ...testShop("x"), state: "Oklahoma" }]),
    "cut short": (shops) => JSON.stringify([...shops, testShop("x")]).slice(0, -3),
    "a raw NUL": () => '[{"slug": \0}]',
    "no such file": () => undefined,
  };
  const file = fc.record({
    shops: entries,
    problem: fc.option(fc.constantFrom(...Object.keys(bad)), { nil: undefined, freq: 2 }),
    // The same file again, whatever this one holds.
    again: fc.boolean(),
  });

  it("logs each run once, as it was reported, and changes the shops only when the run succeeds", async () => {
    let files = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(file, { minLength: 1, maxLength: 3 }), async (given) => {
        await resetShops(database);
        await database.rows(sql`DELETE FROM import_run WHERE source = 'shops'`);
        const held = new Map<string, Entry>();
        const reported: {
          status: string;
          fileUri: string;
          counts: object;
          error: string | null;
        }[] = [];
        for (const { shops, problem, again } of given) {
          const path = join(folder, `shops-${++files}.json`);
          const valid = shops.map(shopOf);
          const text = problem ? bad[problem]!(valid) : JSON.stringify(valid);
          if (text !== undefined) await writeFile(path, text);
          for (let time = 0; time < (again ? 2 : 1); time++) {
            const outcome = await importShopFile(database.db, path);
            expect(outcome.status, problem).toBe(problem ? "failed" : "succeeded");
            const error = outcome.status === "failed" ? outcome.error : null;
            reported.push({ status: outcome.status, fileUri: path, counts: outcome.counts, error });
            if (!problem) for (const shop of shops) held.set(shop.slug, shop);

            const log = (await logged("shops")).map(({ status, fileUri, counts, error: why }) => ({
              status,
              fileUri,
              counts,
              error: why,
            }));
            expect(log).toEqual(reported);
            const shopsNow = await database.rows<Entry>(sql`
              SELECT slug, phone, listed,
                (SELECT count(*)::int FROM shop_weekly_event WHERE shop_id = shop.id) AS events
              FROM shop ORDER BY slug`);
            expect(shopsNow).toEqual(
              [...held.values()]
                .sort((a, b) => (a.slug < b.slug ? -1 : 1))
                .map((each) => ({
                  slug: each.slug,
                  phone: each.phone,
                  listed: each.listed,
                  events: each.events,
                })),
            );
          }
        }
      }),
      runs(7),
    );
  });
});
