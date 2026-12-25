import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { connectForImport } from "@/db/client";
import { importRunLock, runImport, type ImportSource, type SourceFile } from "@/db/import-run";
import { rows, type Db } from "@/db/query";
import type { ImportDb } from "@/db/staging";
import { hasRealPostgres } from "./db";
import { withTestDatabase } from "./import-helpers";

function signal<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function observedImport() {
  const connection = connectForImport();
  const firstSession = signal<Db>();
  const handle: ImportDb = {
    withSession: (work) =>
      connection.withSession((db, stage) => {
        firstSession.resolve(db);
        return work(db, stage);
      }),
  };
  return { handle, firstSession: firstSession.promise };
}

async function backendPid(db: Db) {
  const [backend] = await rows<{ pid: number }>(db, sql`SELECT pg_backend_pid() AS pid`);
  return backend!.pid;
}

async function stopBackend(observer: Db, pid: number) {
  expect(await rows(observer, sql`SELECT pg_terminate_backend(${pid}, 5000) AS stopped`)).toEqual([
    { stopped: true },
  ]);
}

const lines = { name: "import_connection_lines", columns: { line: "text" }, primaryKey: "line" };

function snapshot(
  name: string,
  uri: string,
  updatedAt?: Date,
): ImportSource<SourceFile, { saved: number }> {
  return {
    name,
    staging: {},
    find: async () => ({ uri, updatedAt }),
    read: async () => {},
    save: async (tx, file) => {
      await tx.execute(sql`UPDATE import_connection_snapshot SET file = ${file.uri}`);
      return { counts: { saved: 1 }, refresh: "full" };
    },
    readSoFar: () => ({}),
  };
}

describe.runIf(hasRealPostgres)("an import's physical session", () => {
  const observer = withTestDatabase();
  const saved = () => observer.rows(sql`SELECT file FROM import_connection_snapshot`);
  const logged = (source: string) =>
    observer.rows(
      sql`SELECT file_uri, status FROM import_run WHERE source = ${source} ORDER BY file_uri`,
    );
  beforeAll(() =>
    observer.rows(sql`CREATE TABLE import_connection_snapshot AS SELECT 'initial'::text AS file`),
  );
  afterEach(async () => {
    await expect
      .poll(() =>
        observer.rows(sql`SELECT pid, state FROM pg_stat_activity
      WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid()`),
      )
      .toEqual([]);
  });
  afterAll(() => observer.rows(sql`DROP TABLE import_connection_snapshot`));

  it("rejects queued work and rolls back a paused save even after a later run commits", async () => {
    await observer.rows(sql`UPDATE import_connection_snapshot SET file = 'initial'`);
    const { handle, firstSession } = observedImport();
    const paused = signal<Db>();
    const resume = signal();
    const source = snapshot("lost-save", "old");
    const old = runImport(handle, {
      ...source,
      save: async (tx, file, flags) => {
        await tx.execute(sql`UPDATE import_connection_snapshot SET file = 'uncommitted'`);
        paused.resolve(tx);
        await resume.promise;
        return source.save(tx, file, flags);
      },
    });

    try {
      const tx = await paused.promise;
      const db = await firstSession;
      const pid = await backendPid(tx);
      await observer.db.transaction(async (blocker) => {
        await blocker.execute(sql`SELECT pg_advisory_xact_lock(455, 1)`);
        const running = rows(tx, sql`SELECT pg_advisory_xact_lock(455, 1)`);
        await expect
          .poll(() =>
            rows(blocker, sql`SELECT 1 WHERE pg_backend_pid() = ANY(pg_blocking_pids(${pid}))`),
          )
          .toHaveLength(1);
        const pending = Promise.allSettled([running, rows(db, sql`SELECT 1`)]);
        await stopBackend(blocker, pid);
        expect((await pending).map((query) => query.status)).toEqual(["rejected", "rejected"]);
      });

      expect(await saved()).toEqual([{ file: "initial" }]);
      expect(await runImport(observer.db, snapshot(source.name, "new"))).toMatchObject({
        status: "succeeded",
      });
    } finally {
      resume.resolve();
      await old;
    }
    expect(await old).toMatchObject({ status: "failed", fileUri: "old" });
    expect(await saved()).toEqual([{ file: "new" }]);
    expect(await logged(source.name)).toEqual([
      { file_uri: "new", status: "succeeded" },
      { file_uri: "old", status: "failed" },
    ]);
  });

  it.each(["find", "read"] as const)(
    "logs the file if the idle session dies during %s",
    async (phase) => {
      const { handle, firstSession } = observedImport();
      const paused = signal();
      const resume = signal();
      const pause = () => {
        paused.resolve();
        return resume.promise;
      };
      const source = snapshot(`lost-${phase}`, "old");
      const forced = phase === "find";
      const file = forced ? { uri: "old", updatedAt: new Date("2026-10-27") } : { uri: "old" };
      const old = runImport(
        handle,
        {
          ...source,
          find: async () => {
            if (phase === "find") await pause();
            return file;
          },
          read: phase === "read" ? pause : source.read,
        },
        { force: forced },
      );

      try {
        await paused.promise;
        await stopBackend(observer.db, await backendPid(await firstSession));
        const newer = snapshot(source.name, "new", new Date("2026-10-28"));
        expect((await runImport(observer.db, newer)).status).toBe("succeeded");
      } finally {
        resume.resolve();
        await old;
      }
      expect(await old).toMatchObject({
        status: "failed",
        fileUri: "old",
        error: expect.stringContaining("terminating connection due to administrator command"),
      });
      expect(await saved()).toEqual([{ file: "new" }]);
      expect(
        await observer.rows(sql`SELECT file_uri, (file_updated_at AT TIME ZONE 'UTC')::date::text AS date
          FROM import_run WHERE source = ${source.name} AND status = 'failed'`),
      ).toEqual([{ file_uri: "old", date: forced ? "2026-10-27" : null }]);
    },
  );

  it("keeps the next COPY on the same handle behind a blocked failure log after backend loss", async () => {
    const { handle, firstSession } = observedImport();
    const reading = signal();
    const finishRead = signal();
    const copying = signal();
    const finishCopy = signal();
    const events: string[] = [];
    async function* secondFile() {
      yield ["new"];
      copying.resolve();
      await finishCopy.promise;
    }
    const source = snapshot("same-handle-loss", "first");
    const first = runImport(handle, {
      ...source,
      read: async () => {
        reading.resolve();
        await finishRead.promise;
        throw new Error("broken old file");
      },
      readSoFar: () => ({ lines: 1 }),
    }).then((outcome) => {
      events.push(outcome.status);
      return outcome;
    });
    let second: ReturnType<typeof runImport> | undefined;
    try {
      await reading.promise;
      await stopBackend(observer.db, await backendPid(await firstSession));
      await observer.db.transaction(async (blocker) => {
        await blocker.execute(sql`LOCK TABLE import_run IN SHARE MODE`);
        second = runImport(handle, {
          ...source,
          staging: { lines },
          find: async () => {
            events.push("found second");
            return { uri: "second" };
          },
          read: (_file, stage) => stage(lines, secondFile()),
        });
        finishRead.resolve();
        await expect
          .poll(() =>
            rows(
              blocker,
              sql`SELECT 1 FROM pg_locks
          WHERE relation = 'import_run'::regclass AND mode = 'RowExclusiveLock' AND NOT granted`,
            ),
          )
          .toHaveLength(1);
        expect(events).toEqual([]);
      });
      await copying.promise;
      expect(events).toEqual(["failed", "found second"]);
      expect(await first).toMatchObject({
        status: "failed",
        fileUri: "first",
        error: "broken old file",
        counts: { lines: 1 },
      });
      expect(
        await observer.rows(
          sql`SELECT file_uri, status, error FROM import_run WHERE source = ${source.name}`,
        ),
      ).toEqual([{ file_uri: "first", status: "failed", error: "broken old file" }]);
    } finally {
      finishRead.resolve();
      finishCopy.resolve();
      await Promise.all([first, second]);
    }
    expect(await second).toMatchObject({ status: "succeeded", fileUri: "second" });
  });

  function loseCommitReply(
    nextSource?: string,
    pending?: ImportDb,
    overrideLockTimeout?: { ms: number; onFiveSecondSet: () => void },
  ): ImportDb {
    const connection = pending ?? connectForImport();
    let first = true;
    return {
      withSession(work) {
        if (!first) {
          if (pending) {
            return observer.db.withSession((db, stage) => {
              if (!overrideLockTimeout) return work(db, stage);
              const execute = db.execute.bind(db);
              db.execute = ((query: Parameters<typeof execute>[0]) => {
                const chunks = (query as { queryChunks?: { value?: unknown }[] }).queryChunks;
                const matches = chunks?.some(({ value }) => {
                  const text = Array.isArray(value)
                    ? value.join("")
                    : typeof value === "string"
                      ? value
                      : "";
                  return text.includes("SET lock_timeout = '5s'");
                });
                if (matches) {
                  overrideLockTimeout.onFiveSecondSet();
                  return execute(
                    sql`SELECT set_config('lock_timeout', ${`${overrideLockTimeout.ms}ms`}, false)`,
                  );
                }
                return execute(query);
              }) as typeof execute;
              return work(db, stage);
            });
          }
          if (!nextSource) throw new Error("database unavailable");
          // The next import got the source's lock before the importer reconnected.
          return observer.db.transaction(async (tx) => {
            await tx.execute(sql`SELECT pg_advisory_xact_lock(${importRunLock(nextSource)})`);
            return connection.withSession(work);
          });
        }
        first = false;
        return connection.withSession((db, stage) => {
          const transaction = db.transaction.bind(db);
          db.transaction = async (save) => {
            await transaction(save);
            // The importer never receives the transaction's result.
            throw new Error("connection lost");
          };
          return work(db, stage);
        });
      },
    };
  }

  it("reports the committed save once when the reply is lost", async () => {
    const source = snapshot("lost-answer", "file", new Date("2026-10-27"));
    const outcome = await runImport(loseCommitReply(source.name), source);
    expect(outcome).toMatchObject({ status: "succeeded", fileUri: "file", counts: { saved: 1 } });
    expect(await saved()).toEqual([{ file: "file" }]);
    expect(await logged(source.name)).toEqual([{ file_uri: "file", status: "succeeded" }]);
    expect(await runImport(loseCommitReply(source.name), source)).toMatchObject({
      status: "unchanged",
    });
    expect(await logged(source.name)).toHaveLength(2);
  });

  it.each(["before", "after"])(
    "records one save when commit finishes %s the lock wait expires",
    async (when) => {
      const source = snapshot(`late-${when}`, "file");
      let sawFiveSecondLockTimeout = false;
      let report!: ReturnType<typeof runImport>;
      await connectForImport().withSession((db, stage) =>
        db.transaction(async (tx) => {
          // The save finishes in a savepoint. Hold the commit until recovery is waiting.
          const pending: ImportDb = { withSession: (work) => work(tx, stage) };
          const blocked = sql`SELECT pid FROM pg_locks
            WHERE NOT granted AND ${await backendPid(tx)} = ANY(pg_blocking_pids(pid))`;
          report = runImport(
            loseCommitReply(
              undefined,
              pending,
              when === "after"
                ? { ms: 250, onFiveSecondSet: () => void (sawFiveSecondLockTimeout = true) }
                : undefined,
            ),
            source,
          );
          if (when === "before") {
            await expect.poll(() => observer.rows(blocked), { interval: 10 }).toHaveLength(1);
          } else {
            expect(await report).toMatchObject({
              status: "failed",
              error: expect.stringMatching(/may have been saved.*lock timeout/s),
            });
            expect(sawFiveSecondLockTimeout).toBe(true);
          }
        }),
      );
      if (when === "before") expect(await report).toMatchObject({ status: "succeeded" });
      expect(await logged(source.name)).toEqual([{ file_uri: "file", status: "succeeded" }]);
    },
    10_000,
  );

  it("warns that the file may be saved when the run can't be checked", async () => {
    const source = snapshot("lost-twice", "uncertain");
    expect(await runImport(loseCommitReply(), source)).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/connection lost.*may have been saved.*database unavailable/s),
    });
    expect(await logged(source.name)).toEqual([{ file_uri: "uncertain", status: "succeeded" }]);
  });

  it("keeps the reason a run failed when the failure can't be logged", async () => {
    const outcome = await runImport(loseCommitReply(), {
      ...snapshot("unlogged-failure", "file"),
      read: async () => {
        throw new Error("line 3: printing isn't stored");
      },
    });
    expect(outcome).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/line 3: printing isn't stored.*database unavailable/s),
    });
  });

  it("logs a duplicate-key COPY failure and releases a waiting run of that source", async () => {
    const copying = signal();
    const sendDuplicate = signal();
    async function* duplicates() {
      yield ["same"];
      copying.resolve();
      await sendDuplicate.promise;
      yield ["same"];
    }
    const source = snapshot("duplicate-copy", "duplicate");
    const first = runImport(connectForImport(), {
      ...source,
      staging: { lines },
      read: (_file, stage) => stage(lines, duplicates()),
    });
    await copying.promise;
    const waiter = runImport(observer.db, snapshot(source.name, "retry"));
    try {
      await expect
        .poll(() =>
          observer.rows(sql`SELECT 1 FROM pg_locks
        WHERE locktype = 'advisory' AND NOT granted
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`),
        )
        .toHaveLength(1);
    } finally {
      sendDuplicate.resolve();
      await Promise.all([first, waiter]);
    }
    expect(await first).toMatchObject({
      status: "failed",
      fileUri: "duplicate",
      error: expect.stringContaining("duplicate key"),
    });
    expect(await waiter).toMatchObject({ status: "succeeded", fileUri: "retry" });
    expect(await logged(source.name)).toEqual([
      { file_uri: "duplicate", status: "failed" },
      { file_uri: "retry", status: "succeeded" },
    ]);
    expect(await saved()).toEqual([{ file: "retry" }]);
  });
});
