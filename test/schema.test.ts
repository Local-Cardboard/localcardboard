import { is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadShops } from "@/db/shops";
import * as schema from "@/db/schema";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import {
  criteriaLines,
  editedLine,
  loadPrintings,
  loadStock,
  printingId,
  searchLine,
  testShops,
  type TestStockLine,
} from "./search-fixtures";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

afterAll(async () => {
  await database.close();
});

interface DatabaseColumn {
  table_name: string;
  column_name: string;
  is_nullable: "YES" | "NO";
  is_generated: "ALWAYS" | "NEVER";
}

// What the schema says about each column, by "table.column".
function schemaColumns() {
  const columns = new Map<string, { notNull: boolean; generated: boolean }>();
  for (const value of Object.values(schema)) {
    if (!is(value, PgTable)) continue;
    const table = getTableConfig(value);
    const inPrimaryKey = new Set(
      table.primaryKeys.flatMap((key) => key.columns.map((column) => column.name)),
    );
    for (const column of table.columns) {
      columns.set(`${table.name}.${column.name}`, {
        notNull: column.notNull || inPrimaryKey.has(column.name),
        generated: column.generated !== undefined,
      });
    }
  }
  return columns;
}

describe("the migrated database", () => {
  // drizzle-kit leaves NOT NULL off a generated column it adds or changes, while its
  // snapshot says the rule is there, so nothing else would notice.
  it("has the schema's NOT NULL and generated rules on every column", async () => {
    const expected = schemaColumns();
    const tables = [...new Set([...expected.keys()].map((key) => key.split(".")[0]!))];
    const tableList = sql.join(
      tables.map((table) => sql`${table}`),
      sql`, `,
    );
    const actual = await database.rows<DatabaseColumn>(sql`
      SELECT table_name, column_name, is_nullable, is_generated
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN (${tableList})`);
    const found = new Map(actual.map((row) => [`${row.table_name}.${row.column_name}`, row]));

    const problems: string[] = [];
    for (const [key, want] of expected) {
      const [table, column] = key.split(".");
      const alter = `ALTER TABLE ${table} ALTER COLUMN ${column}`;
      const got = found.get(key);
      if (!got) {
        problems.push(`${key}: not in the database; run npm run db:generate`);
        continue;
      }
      const notNull = got.is_nullable === "NO";
      if (want.notNull && !notNull) {
        problems.push(`${key}: NOT NULL in the schema only; add ${alter} SET NOT NULL;`);
      } else if (!want.notNull && notNull) {
        problems.push(`${key}: NOT NULL in the database only; add ${alter} DROP NOT NULL;`);
      }
      const generated = got.is_generated === "ALWAYS";
      if (want.generated && !generated) {
        problems.push(`${key}: generated in the schema only; run npm run db:generate`);
      } else if (!want.generated && generated) {
        problems.push(`${key}: generated in the database only; add ${alter} DROP EXPRESSION;`);
      }
    }
    for (const key of found.keys()) {
      if (!expected.has(key)) problems.push(`${key}: not in the schema; run npm run db:generate`);
    }
    expect(problems).toEqual([]);
  });
});

describe("the printing lookup columns", () => {
  beforeEach(async () => {
    await resetScryfall(database);
    await loadPrintings(database, criteriaLines);
  });

  // Each worked out by hand from the fixture printings' Scryfall data (criteriaLines).
  it("hold each printing's layout, meld role, flags, promo types and picture flags (decision 52)", async () => {
    const printings = await database.db
      .select({
        printing: sql<string>`${schema.cardPrinting.setCode} || ' ' || ${schema.cardPrinting.collectorNumber}`,
        layout: schema.cardPrinting.layout,
        meldRole: schema.cardPrinting.meldRole,
        gameChanger: schema.cardPrinting.gameChanger,
        reserved: schema.cardPrinting.reserved,
        booster: schema.cardPrinting.booster,
        promo: schema.cardPrinting.promo,
        storySpotlight: schema.cardPrinting.storySpotlight,
        reprint: schema.cardPrinting.reprint,
        promoTypes: schema.cardPrinting.promoTypes,
        fullArt: schema.cardPrinting.fullArt,
        highresImage: schema.cardPrinting.highresImage,
        textless: schema.cardPrinting.textless,
        oversized: schema.cardPrinting.oversized,
        variation: schema.cardPrinting.variation,
      })
      .from(schema.cardPrinting)
      .orderBy(schema.cardPrinting.setCode, schema.cardPrinting.collectorNumber);
    const none = {
      meldRole: null,
      gameChanger: false,
      reserved: false,
      booster: false,
      promo: false,
      storySpotlight: false,
      reprint: false,
      promoTypes: [],
      fullArt: false,
      highresImage: true,
      textless: false,
      oversized: false,
      variation: false,
    };
    expect(printings).toEqual([
      { ...none, printing: "afra 1", layout: "art_series" },
      { ...none, printing: "dom 103", layout: "normal", booster: true, storySpotlight: true },
      { ...none, printing: "emn 15", layout: "meld", booster: true, meldRole: "meld_part" },
      { ...none, printing: "emn 15b", layout: "meld", booster: true, meldRole: "meld_result" },
      {
        ...none,
        printing: "iko 387",
        layout: "normal",
        promoTypes: ["godzillaseries", "boosterfun"],
      },
      { ...none, printing: "mid 47", layout: "transform", booster: true, reprint: true },
      {
        ...none,
        printing: "mir 87†",
        layout: "normal",
        booster: true,
        highresImage: false,
        variation: true,
      },
      { ...none, printing: "opca 78", layout: "planar", oversized: true },
      {
        ...none,
        printing: "p07 6",
        layout: "normal",
        promo: true,
        reprint: true,
        promoTypes: ["playerrewards"],
        fullArt: true,
        textless: true,
      },
      {
        ...none,
        printing: "pltr 120s",
        layout: "normal",
        promo: true,
        promoTypes: ["prerelease", "datestamped", "universesbeyond"],
      },
      {
        ...none,
        printing: "pmei 2020-8",
        layout: "modal_dfc",
        promo: true,
        reprint: true,
        promoTypes: ["mediainsert"],
      },
      // A reprint: its related cards list the first printing's ID, so its name finds its
      // entry.
      { ...none, printing: "sld 1336b", layout: "meld", meldRole: "meld_result", reprint: true },
      { ...none, printing: "tfra 16", layout: "emblem" },
      { ...none, printing: "tfrc 3", layout: "token", reprint: true },
      { ...none, printing: "unf 230a", layout: "normal", booster: true },
      { ...none, printing: "unk MZ05a", layout: "normal", promoTypes: ["playtest"] },
      {
        ...none,
        printing: "usg 321",
        layout: "normal",
        booster: true,
        gameChanger: true,
        reserved: true,
      },
    ]);
  });

  // Each worked out by hand from the fixture printings' Scryfall data (criteriaLines).
  // A field counts when it is on the card or on any face, and isn't empty: The
  // Convincing General's artist is "", and most have no multiverse IDs ([]).
  it("list the fields each printing has, and its card back (decision 52)", async () => {
    const printings = await database.db
      .select({
        printing: sql<string>`${schema.cardPrinting.setCode} || ' ' || ${schema.cardPrinting.collectorNumber}`,
        presentFields: schema.cardPrinting.presentFields,
        cardBackId: schema.cardPrinting.cardBackId,
      })
      .from(schema.cardPrinting)
      .orderBy(schema.cardPrinting.setCode, schema.cardPrinting.collectorNumber);
    const standardBack = "0aeebaf5-8c7d-4636-9e82-8c27447861f7";
    const ids = ["tcgplayer_id", "cardmarket_id"];
    const picture = ["illustration_id", "artist"];
    expect(printings).toEqual([
      // An art card: its picture is on its faces.
      { printing: "afra 1", presentFields: picture, cardBackId: null },
      {
        printing: "dom 103",
        presentFields: [
          ...["watermark", "multiverse_ids", "arena_id", "mtgo_id", ...ids],
          ...[...picture, "flavor_text", "card_back_id"],
        ],
        cardBackId: standardBack,
      },
      {
        printing: "emn 15",
        presentFields: [
          ...["multiverse_ids", "mtgo_id", ...ids, ...picture, "flavor_text", "all_parts"],
          ...["card_back_id", "security_stamp"],
        ],
        cardBackId: "b226f2b2-3d2e-4a4f-92fc-0bb52ca107b3",
      },
      {
        printing: "emn 15b",
        presentFields: ["multiverse_ids", ...picture, "flavor_text", "all_parts", "card_back_id"],
        cardBackId: standardBack,
      },
      // Japanese, with its printed name and text, and a Godzilla name.
      {
        printing: "iko 387",
        presentFields: [
          ...["arena_id", ...ids, ...picture, "flavor_name", "printed_name", "printed_text"],
          ...["card_back_id", "security_stamp"],
        ],
        cardBackId: standardBack,
      },
      // Two-faced, without a card back of its own: its colour indicator, pictures and
      // flavour text are on its faces.
      {
        printing: "mid 47",
        presentFields: [
          ...["color_indicator", "multiverse_ids", "arena_id", "mtgo_id", ...ids, "resource_id"],
          ...[...picture, "flavor_text", "all_parts"],
        ],
        cardBackId: null,
      },
      {
        printing: "mir 87†",
        presentFields: ["cardmarket_id", ...picture, "card_back_id"],
        cardBackId: standardBack,
      },
      {
        printing: "opca 78",
        presentFields: ["multiverse_ids", ...ids, ...picture, "card_back_id"],
        cardBackId: "7840c131-f96b-4700-9347-2215c43156e6",
      },
      {
        printing: "p07 6",
        presentFields: [...ids, ...picture, "card_back_id"],
        cardBackId: standardBack,
      },
      {
        printing: "pltr 120s",
        presentFields: [...ids, ...picture, "flavor_text", "card_back_id", "security_stamp"],
        cardBackId: standardBack,
      },
      // Japanese and two-faced: its printed names and texts are on its faces.
      {
        printing: "pmei 2020-8",
        presentFields: [
          ...["watermark", ...ids, ...picture, "flavor_text", "printed_name", "printed_text"],
          "security_stamp",
        ],
        cardBackId: null,
      },
      {
        printing: "sld 1336b",
        presentFields: [...picture, "flavor_text", "all_parts", "card_back_id"],
        cardBackId: standardBack,
      },
      {
        printing: "tfra 16",
        presentFields: [...picture, "all_parts", "card_back_id"],
        cardBackId: standardBack,
      },
      {
        printing: "tfrc 3",
        presentFields: [...picture, "all_parts", "card_back_id"],
        cardBackId: standardBack,
      },
      // An Attraction, with its lights and its own card back.
      {
        printing: "unf 230a",
        presentFields: [
          ...["multiverse_ids", ...ids, ...picture, "all_parts", "card_back_id"],
          ...["attraction_lights", "security_stamp"],
        ],
        cardBackId: "76743858-dd9d-4e14-aad6-6cbad9ddc180",
      },
      {
        printing: "unk MZ05a",
        presentFields: ["tcgplayer_id", "flavor_text", "card_back_id"],
        cardBackId: standardBack,
      },
      {
        printing: "usg 321",
        presentFields: [
          ...["multiverse_ids", "mtgo_id", ...ids, ...picture, "flavor_text", "card_back_id"],
        ],
        cardBackId: standardBack,
      },
    ]);
  });

  // Art tags are matched by illustration ID (decision 57), and a two-faced printing
  // has its pictures only on its faces (research note scryfall-tags.md §6). Each
  // worked out by hand from the fixture printings' Scryfall data.
  it("list each printing's illustration IDs, its own and each face's, without repeats (decision 52)", async () => {
    const delver = criteriaLines.find((line) => line.includes("Delver of Secrets"))!;
    const delverFront = "9b572479-d64a-4d61-bd09-2c9a95138ddb";
    await loadPrintings(database, [
      // A split card repeats its own picture on its first face.
      searchLine("Fire // Ice"),
      // Some two-faced tokens and art cards show one picture on both faces (Thopter,
      // tust 6): Delver with its front's picture on its back too.
      editedLine(delver, 1, {
        card_faces: (JSON.parse(delver) as { card_faces: object[] }).card_faces.map((face) => ({
          ...face,
          illustration_id: delverFront,
        })),
      }),
    ]);
    const printings = await database.db
      .select({
        printing: sql<string>`${schema.cardPrinting.setCode} || ' ' || ${schema.cardPrinting.collectorNumber}`,
        illustrationIds: schema.cardPrinting.illustrationIds,
      })
      .from(schema.cardPrinting)
      .orderBy(schema.cardPrinting.setCode, schema.cardPrinting.collectorNumber);
    expect(printings).toEqual([
      // An art card: one picture on each face.
      {
        printing: "afra 1",
        illustrationIds: [
          "396f7bb4-74f7-4705-a367-22d198d8707f",
          "8012dcf9-0117-4ec6-9c00-b9431aa3fa37",
        ],
      },
      { printing: "dmr 215", illustrationIds: ["c890cb20-7e04-4ad0-96a6-8854cd409c14"] },
      { printing: "dom 103", illustrationIds: ["cc45c104-0161-4c15-86f3-d38677095d87"] },
      { printing: "emn 15", illustrationIds: ["4c8cee4a-a9a4-42eb-9cbf-fcc6c6344d00"] },
      { printing: "emn 15b", illustrationIds: ["9528e065-5297-4d91-bf75-3c175b54f0d4"] },
      { printing: "iko 387", illustrationIds: ["4548a608-b620-4440-8c93-7de467539ac2"] },
      // Two-faced: each face has its own picture, and the card none.
      {
        printing: "mid 47",
        illustrationIds: [delverFront, "83f0906b-d0e5-4725-ab5b-e33ed3387123"],
      },
      { printing: "mid s1", illustrationIds: [delverFront] },
      { printing: "mir 87†", illustrationIds: ["781fe7af-3540-4c3e-8460-40ccfca21ee6"] },
      { printing: "opca 78", illustrationIds: ["b1188b1e-7a18-47b7-a9b3-1d91445369a9"] },
      { printing: "p07 6", illustrationIds: ["54ed2009-82fe-459e-ba96-40e1e57fa80c"] },
      { printing: "pltr 120s", illustrationIds: ["783f5df7-2f48-424a-b462-aecef92d609f"] },
      {
        printing: "pmei 2020-8",
        illustrationIds: [
          "54ab23c2-34a0-4ab8-9910-75464c93b3fe",
          "9a70a043-88df-4fbb-a320-fa96a17fddab",
        ],
      },
      { printing: "sld 1336b", illustrationIds: ["b2d02ac7-0fab-4302-a08c-9ab46e881c56"] },
      { printing: "tfra 16", illustrationIds: ["2a2b1e3d-60cf-4fcb-8a32-d08aeaca1a4d"] },
      { printing: "tfrc 3", illustrationIds: ["b4e06409-cc4b-4e0e-b6c5-0b03c86c5a21"] },
      { printing: "unf 230a", illustrationIds: ["45495861-aaf8-4e3f-b0a6-a251af6a2ee1"] },
      // The Convincing General has no picture: an empty list, not null.
      { printing: "unk MZ05a", illustrationIds: [] },
      { printing: "usg 321", illustrationIds: ["9f670261-15a3-4f13-a0f2-5a29982585e9"] },
    ]);
  });

  // Gaea's Cradle has three of the flags and a high-resolution image; without all eleven
  // flags, each reads false.
  it("reads a flag Scryfall leaves out as false", async () => {
    const cradle = criteriaLines.find((line) => line.includes('"name": "Gaea\'s Cradle"'));
    const withoutFlags = JSON.parse(cradle!) as Record<string, unknown>;
    const flagFields = [
      ...["game_changer", "reserved", "booster", "promo", "story_spotlight", "reprint"],
      ...["full_art", "highres_image", "textless", "oversized", "variation"],
    ];
    for (const flag of flagFields) {
      delete withoutFlags[flag];
    }
    await resetScryfall(database);
    await loadPrintings(database, [JSON.stringify(withoutFlags)]);
    const flags = await database.db
      .select({
        gameChanger: schema.cardPrinting.gameChanger,
        reserved: schema.cardPrinting.reserved,
        booster: schema.cardPrinting.booster,
        promo: schema.cardPrinting.promo,
        storySpotlight: schema.cardPrinting.storySpotlight,
        reprint: schema.cardPrinting.reprint,
        fullArt: schema.cardPrinting.fullArt,
        highresImage: schema.cardPrinting.highresImage,
        textless: schema.cardPrinting.textless,
        oversized: schema.cardPrinting.oversized,
        variation: schema.cardPrinting.variation,
      })
      .from(schema.cardPrinting);
    const allFalse = {
      gameChanger: false,
      reserved: false,
      booster: false,
      promo: false,
      storySpotlight: false,
      reprint: false,
      fullArt: false,
      highresImage: false,
      textless: false,
      oversized: false,
      variation: false,
    };
    expect(flags).toEqual([allFalse]);
  });

  // For order:penny and order:spoiled (#146): Shock m21 has a Penny Dreadful rank and no
  // preview; a made-up Shock was previewed and has no rank.
  it("hold each printing's Penny Dreadful rank and preview date, null when it has none (decision 52)", async () => {
    await resetScryfall(database);
    const preview = {
      source: "Wizards of the Coast",
      source_uri: "https://magic.wizards.com/",
      previewed_at: "2020-06-19",
    };
    await loadPrintings(database, [
      searchLine("Shock"),
      editedLine(searchLine("Shock"), 1, { set: "zzz", penny_rank: undefined, preview }),
    ]);
    const printings = await database.db
      .select({
        set: schema.cardPrinting.setCode,
        pennyRank: schema.cardPrinting.pennyRank,
        previewedAt: schema.cardPrinting.previewedAt,
      })
      .from(schema.cardPrinting)
      .orderBy(schema.cardPrinting.setCode);
    expect(printings).toEqual([
      { set: "m21", pennyRank: 1249, previewedAt: null },
      { set: "zzz", pennyRank: null, previewedAt: "2020-06-19" },
    ]);
  });
});

describe("the stock table", () => {
  const shock = (changes: Partial<TestStockLine> = {}): TestStockLine => ({
    shop: "test-downtown",
    scryfallId: printingId("Shock"),
    ...changes,
  });

  beforeEach(async () => {
    await resetShops(database);
    await resetScryfall(database);
    await loadShops(database.db, testShops);
    await loadPrintings(database, [searchLine("Shock")]);
  });

  it("keeps one row per shop, printing, finish, condition and language", async () => {
    await loadStock(database, [
      shock(),
      shock({ shop: "test-midtown" }),
      shock({ finish: "foil" }),
      shock({ condition: "lightly_played" }),
      shock({ lang: "ja" }),
    ]);
    await expect(loadStock(database, [shock({ quantity: 3 })])).rejects.toThrow();
  });

  it("takes a quantity, or only an in-stock flag", async () => {
    await loadStock(database, [
      shock({ quantity: 4 }),
      shock({ shop: "test-midtown", quantity: null, inStock: true }),
      shock({ finish: "foil", quantity: 0 }),
    ]);
    const rows = await database.rows<{ quantity: number | null; in_stock: boolean }>(
      sql`SELECT quantity, in_stock FROM stock_line ORDER BY quantity NULLS LAST`,
    );
    expect(rows).toEqual([
      { quantity: 0, in_stock: false },
      { quantity: 4, in_stock: true },
      { quantity: null, in_stock: true },
    ]);
  });

  it.each([
    ["a finish that isn't nonfoil, foil or etched", shock({ finish: "gilded" as "foil" })],
    ["a negative quantity", shock({ quantity: -1, inStock: false })],
    ["a quantity that disagrees with the in-stock flag", shock({ quantity: 0, inStock: true })],
    ["a shop price of zero", shock({ shopPrice: "0.00" })],
    ["a negative shop price", shock({ shopPrice: "-1.00" })],
    ["a condition outside the five", shock({ condition: "mint" })],
    ["a language that isn't a Scryfall code", shock({ lang: "xx" })],
    [
      "a printing that isn't in Scryfall's file",
      shock({ scryfallId: "00000000-0000-4000-8000-000000000000" }),
    ],
  ])("rejects %s", async (_, line) => {
    await expect(loadStock(database, [line])).rejects.toThrow();
  });

  it("takes each of the five conditions", async () => {
    const conditions = [
      "near_mint",
      "lightly_played",
      "moderately_played",
      "heavily_played",
      "damaged",
    ];
    await loadStock(
      database,
      conditions.map((condition) => shock({ condition })),
    );
  });
});
