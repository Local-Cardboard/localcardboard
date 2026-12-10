import { describe, expect, it } from "vitest";
import {
  MtgjsonTally,
  readIdentifiers,
  readPrices,
  type StagedIdentifier,
  type StagedPrice,
} from "@/lib/mtgjson/csv";
import { unstorableText } from "@/lib/parse";
import {
  cardIdentifierLines,
  FIXTURE_DATE,
  gzFile,
  identifierRow,
  PRICE_ROWS,
  priceLines,
  priceRow,
  TCGPLAYER_ROWS,
  tokenIdentifierLines,
  uuids,
} from "./mtgjson-fixtures";

async function prices(lines: string[], date = FIXTURE_DATE) {
  const file = await gzFile("cardPrices.csv", lines);
  const tally = new MtgjsonTally();
  const staged: StagedPrice[] = [];
  try {
    for await (const price of readPrices(file.path, date, tally)) staged.push(price);
  } finally {
    await file.cleanup();
  }
  return { staged, tally };
}

describe("readPrices", () => {
  it("keeps TCGplayer's retail paper prices, in Scryfall's finish words, and ignores other providers", async () => {
    const { staged, tally } = await prices(priceLines);
    expect(staged).toHaveLength(TCGPLAYER_ROWS);
    expect(staged.filter((p) => p.uuid === uuids.weatherTheStorm)).toEqual([
      { line: 30, uuid: uuids.weatherTheStorm, finish: "foil", price: "2.45" },
      { line: 31, uuid: uuids.weatherTheStorm, finish: "nonfoil", price: "1.42" },
      { line: 38, uuid: uuids.weatherTheStorm, finish: "etched", price: "2.54" },
    ]);
    expect(tally.summary()).toMatchObject({
      priceRows: PRICE_ROWS,
      tcgplayerRows: TCGPLAYER_ROWS,
      tcgplayerByFinish: { nonfoil: 21, foil: 15, etched: 1 },
      oddRecords: [],
    });
  });

  it("stores dollars and cents, rounding anything finer to the cent", async () => {
    const header = priceLines[0]!;
    const { staged } = await prices([
      header,
      priceRow({ uuid: uuids.bolt, price: "60.0" }),
      priceRow({ uuid: uuids.bolt, finish: "foil", price: "2.0300000000000002" }),
      priceRow({ uuid: uuids.weatherTheStorm, price: "0.285" }),
      priceRow({ uuid: uuids.weatherTheStorm, finish: "foil", price: "100000" }),
    ]);
    expect(staged.map((p) => p.price)).toEqual(["60.00", "2.03", "0.29", "100000.00"]);
  });

  it("skips and lists odd TCGplayer rows, and loads the rest", async () => {
    const header = priceLines[0]!;
    const { staged, tally } = await prices([
      header,
      priceRow({ uuid: uuids.bolt, price: "1.02" }),
      priceRow({ uuid: uuids.bolt, finish: "shiny", price: "1.00" }),
      priceRow({ uuid: uuids.bolt, finish: "foil", price: "free" }),
      priceRow({ uuid: uuids.weatherTheStorm, price: "0" }),
      priceRow({ uuid: uuids.weatherTheStorm, finish: "foil", price: "22376779.59" }),
      priceRow({ uuid: uuids.weatherTheStorm, finish: "etched", price: "2.54", currency: "EUR" }),
      priceRow({ uuid: "not-a-uuid", price: "1.00" }),
      priceRow({ uuid: uuids.bolt, price: "-1", provider: "cardmarket", currency: "EUR" }),
    ]);
    expect(staged).toEqual([{ line: 2, uuid: uuids.bolt, finish: "nonfoil", price: "1.02" }]);
    expect(tally.tcgplayerRows).toBe(7);
    expect(tally.oddRecords).toEqual([
      { file: "cardPrices.csv", line: 3, problem: "unknown finish 'shiny'" },
      { file: "cardPrices.csv", line: 4, problem: "price 'free' isn't a number" },
      { file: "cardPrices.csv", line: 5, problem: "price '0' is under a cent" },
      { file: "cardPrices.csv", line: 6, problem: "price '22376779.59' is over $100,000" },
      { file: "cardPrices.csv", line: 7, problem: "currency 'EUR', expected USD" },
      { file: "cardPrices.csv", line: 8, problem: "uuid 'not-a-uuid' isn't an ID" },
    ]);
    // The odd rows that still name a printing and finish.
    expect(tally.skippedPrices).toEqual([
      { uuid: uuids.bolt, finish: "foil" },
      { uuid: uuids.weatherTheStorm, finish: "nonfoil" },
      { uuid: uuids.weatherTheStorm, finish: "foil" },
      { uuid: uuids.weatherTheStorm, finish: "etched" },
    ]);
  });

  // The odd records go into the run's counts, which Postgres stores as jsonb.
  it("quotes a field holding U+0000 with JSON's escapes, so the run's counts can be stored", async () => {
    const { staged, tally } = await prices([
      priceLines[0]!,
      priceRow({ uuid: uuids.bolt, price: "1.\u000023" }),
      priceRow({ uuid: `${uuids.bolt}\u0000`, price: "1.02" }),
      priceRow({ uuid: uuids.bolt, finish: "nor\u0000mal", price: "1.02" }),
      priceRow({ uuid: uuids.bolt, currency: "US\u0000D", price: "1.02" }),
      priceRow({ uuid: uuids.bolt, finish: "foil", price: "6.89" }),
    ]);
    expect(staged).toEqual([{ line: 6, uuid: uuids.bolt, finish: "foil", price: "6.89" }]);
    expect(tally.oddRecords).toEqual([
      { file: "cardPrices.csv", line: 2, problem: `price "1.\\u000023" isn't a number` },
      { file: "cardPrices.csv", line: 3, problem: `uuid "${uuids.bolt}\\u0000" isn't an ID` },
      { file: "cardPrices.csv", line: 4, problem: `unknown finish "nor\\u0000mal"` },
      { file: "cardPrices.csv", line: 5, problem: `currency "US\\u0000D", expected USD` },
    ]);
    expect(unstorableText(tally.summary())).toBeUndefined();
  });

  it("lists a row with the wrong number of fields as odd", async () => {
    const { staged, tally } = await prices([
      priceLines[0]!,
      "foil,USD,2026-10-28,paper,1.00,tcgplayer",
    ]);
    expect(staged).toEqual([]);
    expect(tally.oddRecords).toEqual([
      { file: "cardPrices.csv", line: 2, problem: "6 fields, expected 8" },
    ]);
  });

  it("loads 10 odd rows, but fails on the 11th as a sign MTGJSON changed its format", async () => {
    const odd = (n: number) =>
      Array.from({ length: n }, () => priceRow({ uuid: uuids.bolt, price: "lots" }));
    const ten = await prices([
      priceLines[0]!,
      ...odd(10),
      priceRow({ uuid: uuids.bolt, price: "1.02" }),
    ]);
    expect(ten.tally.oddRecords).toHaveLength(10);
    expect(ten.staged).toHaveLength(1);

    await expect(prices([priceLines[0]!, ...odd(11)])).rejects.toThrow(
      "more than 10 odd records, so the format may have changed; nothing was changed. " +
        "First problems: cardPrices.csv line 2: price 'lots' isn't a number; " +
        "cardPrices.csv line 3: price 'lots' isn't a number; cardPrices.csv line 4: price 'lots' isn't a number",
    );
  });

  it("fails when a column we rely on is missing", async () => {
    const header = priceLines[0]!.replace("priceProvider", "provider");
    await expect(prices([header, ...priceLines.slice(1)])).rejects.toThrow(
      "cardPrices.csv: no 'priceProvider' column, so MTGJSON's format may have changed; nothing was changed",
    );
  });

  it("fails when its prices are dated differently from Meta.json", async () => {
    await expect(prices(priceLines, "2026-10-29")).rejects.toThrow(
      "cardPrices.csv: line 2 is dated 2026-10-28, but Meta.json says 2026-10-29. MTGJSON may be " +
        "partway through publishing, so nothing was changed; the next run tries again",
    );
  });
});

async function identifiers(name: string, lines: string[], tally = new MtgjsonTally()) {
  const file = await gzFile(name, lines);
  const staged: StagedIdentifier[] = [];
  try {
    for await (const identifier of readIdentifiers(file.path, tally)) staged.push(identifier);
  } finally {
    await file.cleanup();
  }
  return { staged, tally };
}

describe("readIdentifiers", () => {
  it("links each MTGJSON ID to its Scryfall ID, from the cardIdentifiers and tokenIdentifiers files", async () => {
    const tally = new MtgjsonTally();
    const cardIdentifiers = await identifiers("cardIdentifiers.csv", cardIdentifierLines, tally);
    const tokenIdentifiers = await identifiers("tokenIdentifiers.csv", tokenIdentifierLines, tally);
    expect(cardIdentifiers.staged).toHaveLength(20);
    expect(tokenIdentifiers.staged).toHaveLength(4);
    expect(cardIdentifiers.staged).toContainEqual({
      uuid: uuids.bolt,
      scryfallId: "e768c957-3a1f-42f5-853a-96942f645df5",
    });
    expect(tally.summary()).toMatchObject({ identifierRows: 24, withoutScryfallId: 0 });
  });

  it("skips and counts an ID with no Scryfall ID, and lists a malformed one as odd", async () => {
    const header = cardIdentifierLines[0]!;
    const blank = header.split(",").map(() => "");
    const row = (uuid: string, scryfallId: string) =>
      Object.assign([...blank], { 0: uuid, 1: scryfallId }).join(",");
    const { staged, tally } = await identifiers("cardIdentifiers.csv", [
      header,
      row(uuids.bolt, "e768c957-3a1f-42f5-853a-96942f645df5"),
      row(uuids.weatherTheStorm, ""),
      row(uuids.unknown, "scryfall"),
    ]);
    expect(staged).toEqual([
      { uuid: uuids.bolt, scryfallId: "e768c957-3a1f-42f5-853a-96942f645df5" },
    ]);
    expect(tally.summary()).toMatchObject({
      identifierRows: 3,
      withoutScryfallId: 1,
      oddRecords: [
        { file: "cardIdentifiers.csv", line: 4, problem: "scryfallId 'scryfall' isn't an ID" },
      ],
    });
  });

  it("quotes an ID holding U+0000 with JSON's escapes, so the run's counts can be stored", async () => {
    const scryfallId = "e768c957-3a1f-42f5-853a-96942f645df5";
    const { staged, tally } = await identifiers("cardIdentifiers.csv", [
      cardIdentifierLines[0]!,
      identifierRow({ uuid: `${uuids.bolt}\u0000`, scryfallId }),
      identifierRow({ uuid: uuids.bolt, scryfallId: "abc\u0000def" }),
      identifierRow({ uuid: uuids.bolt, scryfallId }),
    ]);
    expect(staged).toEqual([{ uuid: uuids.bolt, scryfallId }]);
    expect(tally.oddRecords).toEqual([
      { file: "cardIdentifiers.csv", line: 2, problem: `uuid "${uuids.bolt}\\u0000" isn't an ID` },
      { file: "cardIdentifiers.csv", line: 3, problem: `scryfallId "abc\\u0000def" isn't an ID` },
    ]);
    expect(unstorableText(tally.summary())).toBeUndefined();
  });
});
