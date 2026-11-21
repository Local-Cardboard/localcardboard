import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import { loadPrintings, searchLines } from "./search-fixtures";

// Decision 71's limit, written out so a change to the engine's constant fails here.
// The other time-limit tests in search-names.test.ts pass shorter limits.
const DEFAULT_LIMIT_MS = 5_000;

// PGlite doesn't enforce statement timeouts.
describe.runIf(hasRealPostgres)("search's default time limit", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await openTestDatabase();
    await resetScryfall(database);
    await loadPrintings(database, searchLines);
  });

  afterAll(async () => {
    await database.close();
  });

  // Holding a lock on the printings makes the search wait past its limit.
  it(
    "stops a search still running after 5 seconds, and asks for a narrower one (decision 71)",
    { timeout: 20_000 },
    async () => {
      const other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      try {
        const { result, elapsed } = await other.begin(async (tx) => {
          await tx`LOCK TABLE card_printing IN ACCESS EXCLUSIVE MODE`;
          const start = performance.now();
          const result = await search(database.db, { text: "bolt shop:nowhere" });
          return { result, elapsed: performance.now() - start };
        });
        expect(result).toMatchObject({
          ok: false,
          refusal: "timed-out",
          message: expect.stringMatching(/narrow your search/i),
          warnings: [{ text: "shop:nowhere", kind: "no-such-shop" }],
        });
        expect(elapsed).toBeGreaterThanOrEqual(DEFAULT_LIMIT_MS - 100);
        expect(elapsed).toBeLessThan(DEFAULT_LIMIT_MS + 1_500);
      } finally {
        await other.end();
      }
    },
  );
});
