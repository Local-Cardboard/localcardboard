import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectForImport } from "@/db/client";
import { rows, type Db } from "@/db/query";
import { createStaging, dropStaging, insertRows, type StagingRow } from "@/db/staging";
import { hasRealPostgres, openTestDatabase, type TestDatabase } from "./db";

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
const sample: StagingRow[] = [
  [1, awkward, json],
  [2, "plain", "[]"],
];
const asStaged = [
  { id: 1, note: awkward, data: JSON.parse(json) },
  { id: 2, note: "plain", data: [] },
];

// Stages the sample rows on `db` with `stage`, then reads them back.
async function roundTrip(db: Db, stage: (rows: StagingRow[]) => Promise<void>) {
  await createStaging(db, TABLES);
  try {
    await stage(sample);
    return await rows(db, sql`SELECT id, note, data FROM staging_test ORDER BY id`);
  } finally {
    await dropStaging(db, TABLES);
  }
}

describe("staging", () => {
  // Real Postgres also stages the Scryfall sets and symbols by inserts.
  it("stages text and JSON exactly as given by inserts", async () => {
    const { db } = database;
    expect(await roundTrip(db, (rows) => insertRows(db, TABLES.sample, rows))).toEqual(asStaged);
  });

  // COPY on real Postgres, inserts on PGlite: how the import tests stage rows.
  it("stages text and JSON exactly as given through the test database's own stager", async () => {
    const { db } = database;
    expect(await roundTrip(db, (rows) => db.stageRows(TABLES.sample, rows))).toEqual(asStaged);
  });

  // The nightly imports' connection, which stages with COPY.
  it.runIf(hasRealPostgres)(
    "stages text and JSON exactly as given through an import connection",
    async () => {
      const db = connectForImport();
      try {
        expect(await roundTrip(db, (rows) => db.stageRows(TABLES.sample, rows))).toEqual(asStaged);
      } finally {
        await db.$client.end();
      }
    },
  );
});
