import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows, type Db } from "@/db/query";
import { createStaging, insertRows, type Stager, type StagingRow } from "@/db/staging";
import { openTestDatabase, type TestDatabase } from "./db";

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

async function roundTrip(db: Db, stage: Stager) {
  await createStaging(db, TABLES);
  await stage(TABLES.sample, sample);
  return rows(db, sql`SELECT id, note, data FROM staging_test ORDER BY id`);
}

describe("staging", () => {
  // Real Postgres also stages the Scryfall sets and symbols by inserts.
  it("stages text and JSON exactly as given by inserts", async () => {
    const staged = await database.db.withSession((db) =>
      roundTrip(db, (table, rows) => insertRows(db, table, rows)),
    );
    expect(staged).toEqual(asStaged);
  });

  // COPY on real Postgres, inserts on PGlite: how the import tests stage rows.
  it("stages text and JSON exactly as given through an import session", async () => {
    expect(await database.db.withSession(roundTrip)).toEqual(asStaged);
  });
});
