import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { phraseCaseFolded, phraseValueCaseFolded } from "@/db/fold";
import { openTestDatabase, type TestDatabase } from "./db";

// A quoted phrase's capitals fold the same way in Postgres, whatever the database's
// locale, and in the value the search daemon and Postgres both match (LCB-159).

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

afterAll(async () => {
  await database.close();
});

// Each name as Postgres folds it when its collation is C, as in a database whose locale
// is C, and when it has the database's own collation.
async function foldedInPostgres(name: string): Promise<{ c: string; own: string }> {
  const [row] = await database.rows<{ c: string; own: string }>(
    sql`SELECT ${phraseCaseFolded(sql`${name}::text COLLATE "C"`)} AS c,
      ${phraseCaseFolded(sql`${name}::text`)} AS own`,
  );
  return row!;
}

describe("folding a quoted phrase's capitals", () => {
  it("lowers every alphabet's capitals in a database whose locale is C", async () => {
    expect(await foldedInPostgres("LIM-DÛL THE NECROMANCER")).toEqual({
      c: "lim-dûl the necromancer",
      own: "lim-dûl the necromancer",
    });
    expect(await foldedInPostgres("ÆTHER VIAL")).toEqual({
      c: "aether vial",
      own: "aether vial",
    });
  });

  it("folds a typed phrase as Postgres folds a name", async () => {
    const typed = ["LIM-DÛL", "ÆTHER VIAL", "ÉOWYN", "ΑΣ ΟΔΟΣ", "İSTANBUL", "ǅ", "K"];
    for (const phrase of typed) {
      const { c, own } = await foldedInPostgres(phrase);
      expect([phrase, phraseValueCaseFolded(phrase)]).toEqual([phrase, c]);
      expect([phrase, own]).toEqual([phrase, c]);
    }
  });

  it("lowers each letter on its own", () => {
    expect(phraseValueCaseFolded("ΑΣ ΟΔΟΣ")).toBe("ασ οδοσ");
    expect(phraseValueCaseFolded("İSTANBUL")).toBe("istanbul");
    expect(phraseValueCaseFolded("Æther Vial")).toBe("aether vial");
  });
});
