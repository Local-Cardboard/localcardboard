import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readShownPrinting, shownPrintingJson, type ShownPrinting } from "@/db/shown-printings";
import { openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import {
  loadPrintings,
  markMissing,
  printingId,
  searchLines,
  TWO_CARD_REVERSIBLE_ID,
  twoCardReversibleLine,
} from "./search-fixtures";

// The shown printings module (spec #187, "The shown printings module"): which printings
// search and screens may show, and each card's key.
// Each check reads a printing the way the search engine does: through shownPrintingJson
// and readShownPrinting.

let database: TestDatabase;

beforeAll(async () => (database = await openTestDatabase()));
beforeEach(async () => {
  await resetScryfall(database);
  await loadPrintings(database, [...searchLines, twoCardReversibleLine()]);
});
afterAll(() => database.close());

const BOLT_ORACLE_ID = "4457ed35-7c10-48c8-9776-456485fdf070";
const BOLT_LEA = "d573ef03-4730-45aa-93dd-e45ac1dbaf4a";
const BOLT_M11 = "e768c957-3a1f-42f5-853a-96942f645df5";

// A printing that is not a shown printing comes back as null.
async function shown(id: string): Promise<ShownPrinting | null> {
  const [found] = await database.rows<{ shown: string | null }>(
    sql`SELECT ${shownPrintingJson(sql`${id}::uuid`)} AS shown`,
  );
  return found!.shown === null ? null : readShownPrinting(found!.shown);
}

const ids = async (printingIds: string[]) =>
  (await Promise.all(printingIds.map(shown))).map((found) => found?.printing.scryfallId ?? null);

describe("shown printings", () => {
  it("never show a printing with a content warning", async () => {
    // Invoke Prejudice's one printing has a content warning.
    expect(await ids([printingId("Invoke Prejudice"), BOLT_LEA])).toEqual([null, BOLT_LEA]);
  });

  it("never show a missing printing", async () => {
    await markMissing(database, [BOLT_LEA]);
    expect(await ids([BOLT_LEA, BOLT_M11])).toEqual([null, BOLT_M11]);
  });

  it("carry the printing's display fields, and its card's key: its oracle ID", async () => {
    const bolt = { cardKey: BOLT_ORACLE_ID, oracleId: BOLT_ORACLE_ID, name: "Lightning Bolt" };
    const picture = (grid: string) => ({
      face: 0,
      name: bolt.name,
      urls: expect.objectContaining({ grid }),
    });
    expect(await Promise.all([BOLT_M11, BOLT_LEA].map(shown))).toEqual([
      {
        ...bolt,
        printing: {
          scryfallId: BOLT_M11,
          setCode: "m11",
          collectorNumber: "149",
          releasedAt: "2010-07-16",
          images: [picture(`https://cards.scryfall.io/grid/front/e/7/${BOLT_M11}.webp?1783941805`)],
        },
      },
      {
        ...bolt,
        printing: {
          scryfallId: BOLT_LEA,
          setCode: "lea",
          collectorNumber: "161",
          releasedAt: "1993-08-05",
          images: [picture(`https://cards.scryfall.io/grid/front/d/5/${BOLT_LEA}.webp?1783948684`)],
        },
      },
    ]);
  });

  it("key a reversible card whose sides are different cards by its printing", async () => {
    expect(await shown(TWO_CARD_REVERSIBLE_ID)).toMatchObject({
      cardKey: TWO_CARD_REVERSIBLE_ID,
      oracleId: null,
      printing: {
        images: [
          { face: 0, urls: expect.objectContaining({ grid: expect.any(String) }) },
          { face: 1, urls: expect.objectContaining({ grid: expect.any(String) }) },
        ],
      },
    });
  });
});
