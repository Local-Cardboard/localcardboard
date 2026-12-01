import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { shownPrintings } from "@/db/shown-printings";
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
// search and screens may show (decisions 49 and 33), and each card's key (decision 47).

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetScryfall(database);
  await loadPrintings(database, [...searchLines, twoCardReversibleLine()]);
});

afterAll(async () => {
  await database.close();
});

const BOLT_ORACLE_ID = "4457ed35-7c10-48c8-9776-456485fdf070";
const BOLT_LEA = "d573ef03-4730-45aa-93dd-e45ac1dbaf4a";
const BOLT_M11 = "e768c957-3a1f-42f5-853a-96942f645df5";

const ids = async (printingIds: string[]) =>
  (await shownPrintings(database.db, printingIds)).map(({ printing }) => printing.scryfallId);

describe("shown printings", () => {
  it("never show a printing with a content warning (decision 49)", async () => {
    // Invoke Prejudice's one printing has a content warning.
    expect(await ids([printingId("Invoke Prejudice"), BOLT_LEA])).toEqual([BOLT_LEA]);
  });

  it("never show a missing printing (decision 33)", async () => {
    await markMissing(database, [BOLT_LEA]);
    expect(await ids([BOLT_LEA, BOLT_M11])).toEqual([BOLT_M11]);
  });

  it("carry the printing's display fields, and its card's key: its oracle ID", async () => {
    expect(await shownPrintings(database.db, [BOLT_M11, BOLT_LEA])).toEqual([
      {
        cardKey: BOLT_ORACLE_ID,
        oracleId: BOLT_ORACLE_ID,
        name: "Lightning Bolt",
        printing: {
          scryfallId: BOLT_M11,
          setCode: "m11",
          collectorNumber: "149",
          releasedAt: "2010-07-16",
        },
      },
      {
        cardKey: BOLT_ORACLE_ID,
        oracleId: BOLT_ORACLE_ID,
        name: "Lightning Bolt",
        printing: {
          scryfallId: BOLT_LEA,
          setCode: "lea",
          collectorNumber: "161",
          releasedAt: "1993-08-05",
        },
      },
    ]);
  });

  it("key a reversible card whose sides are different cards by its printing (decision 47)", async () => {
    const [reversible] = await shownPrintings(database.db, [TWO_CARD_REVERSIBLE_ID]);
    expect(reversible).toMatchObject({ cardKey: TWO_CARD_REVERSIBLE_ID, oracleId: null });
  });
});
