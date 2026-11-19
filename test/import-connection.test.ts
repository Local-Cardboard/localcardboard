import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { connectForImport } from "@/db/client";
import { runImport } from "@/db/import-run";
import { rows, type Db } from "@/db/query";
import { hasRealPostgres, openTestDatabase, type TestDatabase } from "./db";

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe.runIf(hasRealPostgres)("a lost import connection", () => {
  let observer: TestDatabase;
  beforeAll(async () => {
    observer = await openTestDatabase();
    await observer.rows(sql`CREATE TABLE import_connection_writes (source text, file text)`);
  });
  afterAll(async () => {
    await observer.rows(sql`DROP TABLE import_connection_writes`);
    await observer.close();
  });

  it("returns the logged failure if its connection dies while releasing the lock", async () => {
    const connection = connectForImport();
    const session = connection.getSession();
    const execute = session.execute.bind(session);
    const name = "lost-connection-cleanup";
    try {
      const outcome = await runImport(connection, {
        name,
        staging: {},
        find: async () => ({ uri: "broken" }),
        read: async () => {
          throw new Error("broken input");
        },
        save: async () => ({}),
        readSoFar: () => {
          // The failure row uses insert(). Disconnect at the next execute(), the unlock.
          vi.spyOn(session, "execute").mockImplementationOnce(() =>
            execute(sql`SELECT pg_terminate_backend(pg_backend_pid())`),
          );
          return { lines: 2 };
        },
      });
      expect(outcome).toMatchObject({
        status: "failed",
        error: "broken input",
        counts: { lines: 2 },
      });
      expect(connection.getSession()).not.toBe(session);
      expect(
        await observer.rows(sql`SELECT status, error FROM import_run WHERE source = ${name}`),
      ).toEqual([{ status: "failed", error: "broken input" }]);
    } finally {
      await connection.close();
    }
  });

  it.each(["read", "save"] as const)("rejects an undated file paused during %s", async (phase) => {
    const connection = connectForImport();
    const name = `lost-connection-${phase}`;
    const paused = signal();
    const resume = signal();
    const leftSave = signal();
    const pause = async () => {
      paused.resolve();
      await resume.promise;
    };
    const write = async (tx: Db, file: string) => {
      await tx.execute(sql`INSERT INTO import_connection_writes VALUES (${name}, ${file})`);
      return { saved: 1 };
    };
    const source = {
      name,
      staging: {},
      find: async () => ({ uri: "new" }),
      read: async () => {},
      save: (tx: Db) => write(tx, "new"),
      readSoFar: () => ({}),
    };

    try {
      const [backend] = await rows<{ pid: number }>(
        connection.getSession(),
        sql`SELECT pg_backend_pid() AS pid`,
      );
      const old = runImport(connection, {
        ...source,
        find: async () => ({ uri: "old" }),
        read: phase === "read" ? pause : source.read,
        save: async (tx) => {
          try {
            if (phase === "save") await pause();
            return await write(tx, "old");
          } finally {
            leftSave.resolve();
          }
        },
      });
      try {
        await paused.promise;
        const pid = backend!.pid;
        expect(
          await observer.rows(sql`SELECT pg_terminate_backend(${pid}, 5000) AS stopped`),
        ).toEqual([{ stopped: true }]);
        // A failed transaction's row reconnects the client before its old save resumes.
        if (phase === "save") await old;
        expect(await runImport(observer.db, source)).toMatchObject({ status: "succeeded" });
      } finally {
        resume.resolve();
        await old;
      }
      expect(await old).toMatchObject({ status: "failed", fileUri: "old" });
      if (phase === "save") await leftSave.promise;
      expect(
        await observer.rows(sql`SELECT file FROM import_connection_writes WHERE source = ${name}`),
      ).toEqual([{ file: "new" }]);
      expect(
        await observer.rows(
          sql`SELECT file_uri, status FROM import_run WHERE source = ${name} ORDER BY file_uri`,
        ),
      ).toEqual([
        { file_uri: "new", status: "succeeded" },
        { file_uri: "old", status: "failed" },
      ]);
    } finally {
      await connection.close();
    }
  });
});
