import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openTestDatabase, type TestDatabase } from "./db";

let db: TestDatabase;

beforeAll(async () => {
  db = await openTestDatabase();
});

afterAll(async () => {
  await db.close();
});

describe("database extensions", () => {
  it("has postgis and pg_trgm installed", async () => {
    const rows = await db.rows<{ extname: string }>(
      sql`SELECT extname FROM pg_extension WHERE extname IN ('postgis', 'pg_trgm') ORDER BY extname`,
    );
    expect(rows.map((row) => row.extname)).toEqual(["pg_trgm", "postgis"]);
  });

  it("finds a nearby point and leaves out a far one", async () => {
    // Downtown Tulsa to Broken Arrow is about 25 km; downtown Tulsa to Oklahoma City is about 160 km.
    const rows = await db.rows<{ name: string }>(sql`
      WITH places(name, location) AS (
        VALUES
          ('Broken Arrow', ST_SetSRID(ST_MakePoint(-95.7975, 36.0526), 4326)::geography),
          ('Oklahoma City', ST_SetSRID(ST_MakePoint(-97.5164, 35.4676), 4326)::geography)
      )
      SELECT name FROM places
      WHERE ST_DWithin(location, ST_SetSRID(ST_MakePoint(-95.9928, 36.154), 4326)::geography, 40000)
    `);
    expect(rows.map((row) => row.name)).toEqual(["Broken Arrow"]);
  });

  it("matches a misspelled card name", async () => {
    const rows = await db.rows<{ score: number }>(
      sql`SELECT similarity('lightning blot', 'lightning bolt') AS score`,
    );
    expect(Number(rows[0]?.score)).toBeGreaterThan(0.5);
  });
});
