import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, expect, vi } from "vitest";
import { searchPublication } from "@/db/schema";
import { openTestDatabase, type TestDatabase } from "./db";

// A test database the calling file or block opens once, resets before each test and
// closes at its end.
export function withTestDatabase(reset?: (database: TestDatabase) => Promise<void>) {
  let opened: TestDatabase | undefined;
  beforeAll(async () => {
    opened = await openTestDatabase();
  });
  beforeEach(async () => {
    await opened!.db.delete(searchPublication);
    await reset?.(opened!);
  });
  // A publication left here would decide what a later file's searches answer from.
  afterAll(async () => {
    await opened?.db.delete(searchPublication);
    await opened?.close();
  });
  return new Proxy({} as TestDatabase, { get: (_, key) => Reflect.get(opened!, key) });
}

export async function expectPublication(
  database: TestDatabase,
  revision: bigint,
  fullRevision: bigint,
) {
  expect(await database.db.select().from(searchPublication)).toEqual([
    { id: 1, revision, fullRevision, publishedRevision: 0n, generation: null },
  ]);
}

// The same moment a day later, as Scryfall's bulk-data list writes it.
export const dayAfter = (updatedAt: string) =>
  new Date(Date.parse(updatedAt) + 24 * 60 * 60 * 1000).toISOString().replace("Z", "+00:00");

// The statements of this database that wait for a lock, seen from another connection.
export const waitingOnLock = (other: postgres.Sql) => other`SELECT 1 FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock'`;

export const lockWaits = (other: postgres.Sql, count: number, timeout = 4_000) =>
  vi.waitFor(async () => expect(await waitingOnLock(other)).toHaveLength(count), {
    timeout,
    interval: 10,
  });
