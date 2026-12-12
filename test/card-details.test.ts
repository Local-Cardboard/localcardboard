import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readCardDetails } from "@/db/card-details";
import { openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import { FIXTURE_DATE } from "./mtgjson-fixtures";
import { syntheticId } from "./scryfall-fixtures";
import {
  criteriaLines,
  editedLine,
  fixturePrinting,
  idIn,
  layoutLines,
  loadPrices,
  loadPrintings,
  markMissing,
  printingId,
  searchLine,
  searchLines,
  specialFoilLines,
  statsLines,
  TWO_CARD_REVERSIBLE_ID,
  twoCardReversibleLine,
} from "./search-fixtures";

const bolt = printingId("Lightning Bolt", "m11");
const alpha = printingId("Lightning Bolt", "lea");
const delver = "Delver of Secrets // Insectile Aberration";
const adventure = "Bonecrusher Giant // Stomp";
const reversible = "Mechtitan // Mechtitan";
const missing = printingId("Shock");
const variant = editedLine(searchLine("Lightning Bolt", "m11"), 101, {
  artist: "Another artist",
  illustration_id: syntheticId(102),
  frame_effects: ["showcase"],
  border_color: "borderless",
  full_art: true,
  variation: true,
  image_uris: null,
  set_name: undefined,
});

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  await loadPrintings(database, [
    ...searchLines,
    ...statsLines,
    ...specialFoilLines.filter((line) => fixturePrinting(line).name === "Aerialephant"),
    ...criteriaLines.filter((line) =>
      [delver, "Soldier", "Ajani Resolute Emblem"].includes(fixturePrinting(line).name),
    ),
    ...layoutLines.filter((line) => [adventure, reversible].includes(fixturePrinting(line).name)),
    twoCardReversibleLine(),
    variant,
  ]);
  await markMissing(database, [missing]);
  await loadPrices(database, [
    { scryfallId: bolt, finish: "nonfoil", price: "1.25" },
    { scryfallId: bolt, finish: "foil", price: "3.50" },
  ]);
});

afterAll(() => database.close());

describe("card details", () => {
  it("returns only shown printings in the requested order", async () => {
    const ids = [
      bolt.toUpperCase(),
      missing,
      printingId("Invoke Prejudice"),
      alpha,
      syntheticId(999),
    ];
    const details = await readCardDetails(database.db, { ids });
    expect(details.map(({ printing }) => printing.scryfallId)).toEqual([bolt, alpha]);
    expect(JSON.stringify(details)).not.toMatch(
      /"scryfall"|"data"|purchase_uris|rulings_uri|image_uris|\/images\//,
    );
    expect(await readCardDetails(database.db, { ids: [] })).toEqual([]);
    expect(await readCardDetails(database.db, { setCode: "m21", collectorNumber: "159" })).toEqual(
      [],
    );
  });

  it("shares card facts but keeps legalities and dated market prices on each printing", async () => {
    const [m11, lea] = await readCardDetails(database.db, { ids: [bolt, alpha] });
    expect(m11!.card).toMatchObject({
      cardKey: "4457ed35-7c10-48c8-9776-456485fdf070",
      oracleId: "4457ed35-7c10-48c8-9776-456485fdf070",
      name: "Lightning Bolt",
      manaCost: "{R}",
      typeLine: "Instant",
      oracleText: "Lightning Bolt deals 3 damage to any target.",
      colorIdentity: ["R"],
    });
    expect(lea!.card).toEqual(m11!.card);
    expect(m11!.faces).toEqual([]);
    expect(m11!.printing).toMatchObject({
      setCode: "m11",
      setName: "Magic 2011",
      collectorNumber: "149",
      releasedAt: "2010-07-16",
      rarity: "common",
      artist: "Christopher Moeller",
      legalities: { modern: "legal", oldschool: "not_legal" },
      finishes: ["nonfoil", "foil"],
      marketPrices: {
        nonfoil: { price: "1.25", priceDate: FIXTURE_DATE },
        foil: { price: "3.50", priceDate: FIXTURE_DATE },
      },
    });
    expect(lea!.printing.marketPrices).toEqual({});
    expect(lea!.printing.artist).toBe("Christopher Rush");
    expect(lea!.printing.legalities.oldschool).toBe("legal");
  });

  it("keeps the galaxy foil treatment separate from the foil finish", async () => {
    const [galaxy, ordinary] = await readCardDetails(database.db, {
      ids: [idIn(specialFoilLines, "Aerialephant"), bolt],
    });
    expect(galaxy!.printing).toMatchObject({
      setCode: "unf",
      collectorNumber: "288",
      finishes: ["foil"],
      promoTypes: ["boosterfun", "galaxyfoil"],
    });
    expect(ordinary!.printing.promoTypes).toEqual([]);
  });

  it("keeps alternate art and missing values on the selected printing", async () => {
    const [alternate] = await readCardDetails(database.db, {
      setCode: "M11",
      collectorNumber: "S101",
    });
    expect(alternate!.card.cardKey).toBe("4457ed35-7c10-48c8-9776-456485fdf070");
    expect(alternate!.printing).toMatchObject({
      scryfallId: syntheticId(101),
      setName: null,
      artist: "Another artist",
      illustrationId: syntheticId(102),
      variation: true,
      frameEffects: ["showcase"],
      fullArt: true,
      borderColor: "borderless",
      images: [],
      flavorText: null,
    });
    expect(alternate!.printing.marketPrices).toEqual({});
  });

  it("keeps the two sides of a transform card in order with their own text, stats and art", async () => {
    const [delverDetails] = await readCardDetails(database.db, {
      ids: [idIn(criteriaLines, delver)],
    });
    expect(delverDetails!.card).toMatchObject({
      manaCost: "{U}",
      keywords: ["Flying", "Transform"],
    });
    expect(delverDetails!.faces).toMatchObject([
      {
        name: "Delver of Secrets",
        manaCost: "{U}",
        typeLine: "Creature — Human Wizard",
        power: "1",
        toughness: "1",
        flavorText: '"If my hypothesis is correct . . ."',
        illustrationId: "9b572479-d64a-4d61-bd09-2c9a95138ddb",
      },
      {
        name: "Insectile Aberration",
        manaCost: null,
        oracleText: "Flying",
        power: "3",
        toughness: "2",
        illustrationId: "83f0906b-d0e5-4725-ab5b-e33ed3387123",
      },
    ]);
    expect(delverDetails!.printing.images).toMatchObject([
      { face: 0, urls: { thumb: expect.stringContaining("/thumb/front/") } },
      { face: 1, urls: { display: expect.stringContaining("/display/back/") } },
    ]);
  });

  it("preserves both faces of a split card and an Adventure even with one image", async () => {
    const ids = [printingId("Fire // Ice"), idIn(layoutLines, adventure)];
    const [split, giant] = await readCardDetails(database.db, { ids });
    expect(split!.printing.images).toHaveLength(1);
    expect(split!.faces).toMatchObject([
      { name: "Fire", manaCost: "{1}{R}", artist: "David Martin" },
      {
        name: "Ice",
        manaCost: "{1}{U}",
        artist: "Franz Vohwinkel",
        oracleText: "Tap target permanent.\nDraw a card.",
      },
    ]);
    expect(giant!.printing.images).toHaveLength(1);
    expect(giant!.faces).toMatchObject([
      {
        name: "Bonecrusher Giant",
        power: "4",
        toughness: "3",
        manaCost: "{2}{R}",
        flavorText: "Not every tale ends in glory.",
      },
      {
        name: "Stomp",
        power: null,
        toughness: null,
        manaCost: "{1}{R}",
        typeLine: "Instant — Adventure",
        flavorText: null,
      },
    ]);
  });

  it("uses the shared oracle ID of reversible sides or falls back to the printing ID", async () => {
    const ids = [idIn(layoutLines, reversible), TWO_CARD_REVERSIBLE_ID];
    const [same, different] = await readCardDetails(database.db, { ids });
    const shared = "a4fecf0a-a7b3-49e4-bbb2-9690dff5a8f4";
    expect(same!.card).toMatchObject({ cardKey: shared, oracleId: shared });
    expect(same!.faces).toMatchObject([
      { layout: "token", artist: "Ivan Shavrin" },
      { layout: "token", artist: "Rob Pavic" },
    ]);
    expect(different!.card).toMatchObject({ cardKey: TWO_CARD_REVERSIBLE_ID, oracleId: null });
    expect(different!.faces.map((face) => face.oracleId)).toEqual([
      shared,
      "22222222-2222-4222-8222-222222222222",
    ]);
  });

  it("keeps tokens, emblems and nonnumeric stats as printed", async () => {
    const ids = [
      idIn(criteriaLines, "Soldier"),
      idIn(criteriaLines, "Ajani Resolute Emblem"),
      idIn(statsLines, "Tarmogoyf"),
      idIn(statsLines, "Nissa, Steward of Elements"),
      printingId("Invasion of Zendikar // Awakened Skyclave"),
    ];
    const details = await readCardDetails(database.db, { ids });
    expect(details).toMatchObject([
      {
        printing: { layout: "token" },
        card: { power: "1", toughness: "1", manaCost: null, oracleText: null },
      },
      {
        printing: { layout: "emblem" },
        card: { power: null, manaCost: null, oracleText: "Creatures you control get +2/+2." },
      },
      { card: { power: "*", toughness: "1+*" } },
      { card: { loyalty: "X" } },
      { faces: [{ defense: "3" }, { defense: null, power: "4" }] },
    ]);
  });
});
