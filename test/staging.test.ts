import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createStaging, dropStaging, insertRows, type RowStager } from "@/db/staging";
import { hasRealPostgres, openTestDatabase, testStager, type TestDatabase } from "./db";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

afterAll(async () => {
  await database.close();
});

const TABLES = {
  sample: {
    name: "staging_test",
    columns: { id: "integer", note: "text", data: "jsonb" },
    primaryKey: "id",
  },
} as const;

// Text COPY's format would garble unless escaped: `\N` alone means null to it.
const awkward = "tab\there, new\nline, return\r, back\\slash, \\N";
const json = JSON.stringify({ path: "C:\\cards", quote: '"', lines: "a\nb" });

describe("staging", () => {
  it("stages text and JSON exactly as given, by inserts and (on real Postgres) COPY", async () => {
    // Real Postgres also stages the Scryfall sets and symbols by inserts.
    const stagers: RowStager[] = [insertRows, ...(hasRealPostgres ? [testStager(database)] : [])];
    for (const stage of stagers) {
      await createStaging(database.db, TABLES);
      await stage(database.db, TABLES.sample, [
        [1, awkward, json],
        [2, "plain", "[]"],
      ]);
      expect(await database.rows(sql`SELECT id, note, data FROM staging_test ORDER BY id`)).toEqual(
        [
          { id: 1, note: awkward, data: JSON.parse(json) },
          { id: 2, note: "plain", data: [] },
        ],
      );
    }
    await dropStaging(database.db, TABLES);
  });
});
