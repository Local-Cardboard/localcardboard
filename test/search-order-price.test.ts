import { describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import { cardNames, database, find, names, printings, searchData } from "./search-data";
import {
  loadPrices,
  loadStock,
  printingId,
  searchLines,
  testShops,
  tulsaArea,
} from "./search-fixtures";

// order:usd and order:shopprice (#145; research note §2, "order:usd and
// order:shopprice"). order:usd sorts by the shown printing's market price as `usd` reads
// it, dearest first, a result with none below every one, as Scryfall's does; without a
// prefer:, each card is shown by its cheapest printing, as Scryfall shows it. Our own
// order:shopprice (decision 68) sorts by the result's lowest fitting shop price,
// cheapest first, a result with none last in either direction. The fixture instants
// (t:instant), each with one printing but Lightning Bolt (lea 161, m11 149):
// A Good Day to Die, Abrupt Decay, Emeritus of Conflict // Lightning Bolt, Ethereal Haze,
// Fire // Ice, Lightning Bolt, Shock.

searchData({ printings: searchLines, control: "Shock" });

const EMERITUS = "Emeritus of Conflict // Lightning Bolt";

const lea = printingId("Lightning Bolt", "lea");
const m11 = printingId("Lightning Bolt", "m11");
const shock = printingId("Shock");
const decay = printingId("Abrupt Decay");
const fireIce = printingId("Fire // Ice");

type Finish = "nonfoil" | "foil" | "etched";
const price = (scryfallId: string, finish: Finish, price: string) => ({
  scryfallId,
  finish,
  price,
});

// Abrupt Decay $3.00, Fire // Ice $1.50 (foil only), Lightning Bolt lea $630 and m11
// $1.04, Shock $0.25; the other three none.
const PRICES = [
  price(decay, "nonfoil", "3.00"),
  price(fireIce, "foil", "1.50"),
  price(lea, "nonfoil", "630.00"),
  price(m11, "nonfoil", "1.04"),
  price(shock, "nonfoil", "0.25"),
  price(shock, "foil", "40.00"),
];

const UNPRICED = ["A Good Day to Die", EMERITUS, "Ethereal Haze"];

describe("order:usd", () => {
  // As Scryfall's.
  it("sorts by the shown printing's market price, dearest first, one with none below every price", async () => {
    await loadPrices(database, PRICES);
    const dearestFirst = ["Abrupt Decay", "Fire // Ice", "Lightning Bolt", "Shock", ...UNPRICED];
    expect(await names("t:instant order:usd")).toEqual(dearestFirst);
    expect(await names("t:instant order:usd direction:desc")).toEqual(dearestFirst);
    expect(await names("t:instant order:usd direction:asc")).toEqual([
      ...[...UNPRICED, "Shock", "Lightning Bolt", "Fire // Ice", "Abrupt Decay"],
    ]);
  });

  it("without prefer:, shows each card by its cheapest printing, as prefer:usd-low does", async () => {
    // As Scryfall's, with direction:asc too. Lightning Bolt's lea 161 the cheaper here; the
    // default pick is m11 149.
    await loadPrices(database, [price(lea, "nonfoil", "1.00"), price(m11, "nonfoil", "5.00")]);
    expect(await printings("t:instant")).toContain("Lightning Bolt m11 149");
    for (const text of ["t:instant order:usd", "t:instant order:usd direction:asc"]) {
      expect(await printings(text), text).toContain("Lightning Bolt lea 161");
    }
    // A later order: counts, and shows the default pick again; so does prefer:best, as on
    // Scryfall.
    for (const text of ["order:usd order:name", "order:usd prefer:best"]) {
      expect(await printings(`t:instant ${text}`), text).toContain("Lightning Bolt m11 149");
    }
  });

  // As Scryfall's.
  it("goes by the printing prefer: shows", async () => {
    await loadPrices(database, PRICES);
    for (const prefer of ["prefer:usd-high", "prefer:oldest"]) {
      expect(await printings(`t:instant order:usd ${prefer}`), prefer).toEqual([
        ...[
          "Lightning Bolt lea 161",
          "Abrupt Decay otp 34",
          "Fire // Ice dmr 215",
          "Shock m21 159",
        ],
        ...["A Good Day to Die trk 111", `${EMERITUS} sos 113`, "Ethereal Haze chk 9"],
      ]);
    }
  });

  // As Scryfall's.
  it("with unique:prints, sorts each printing by its own price", async () => {
    await loadPrices(database, PRICES);
    const found = await find("t:instant unique:prints order:usd");
    expect(found.cards.slice(0, 5).map((card) => `${card.name} ${card.printing.setCode}`)).toEqual([
      ...["Lightning Bolt lea", "Abrupt Decay otp", "Fire // Ice dmr", "Lightning Bolt m11"],
      ...["Shock m21"],
    ]);
  });

  it("takes sort:usd and capitals, as Scryfall does", async () => {
    await loadPrices(database, PRICES);
    const dearestFirst = await names("t:instant order:usd");
    for (const text of ["sort:usd", "order:USD", "-order:usd"]) {
      expect(await names(`t:instant ${text}`), text).toEqual(dearestFirst);
    }
  });
});

describe("order:shopprice", () => {
  // Shock $0.50 nonfoil and $12.00 foil downtown; Lightning Bolt lea $5.00 downtown,
  // m11 $2.00 nonfoil and $9.00 foil midtown, and $0.10 in Oklahoma City; Abrupt Decay
  // downtown with no shop price.
  const STOCK = [
    { shop: "test-downtown", scryfallId: shock, shopPrice: "0.50" },
    { shop: "test-downtown", scryfallId: shock, finish: "foil" as const, shopPrice: "12.00" },
    { shop: "test-downtown", scryfallId: lea, shopPrice: "5.00" },
    { shop: "test-midtown", scryfallId: m11, shopPrice: "2.00" },
    { shop: "test-midtown", scryfallId: m11, finish: "foil" as const, shopPrice: "9.00" },
    { shop: "test-oklahoma-city", scryfallId: m11, shopPrice: "0.10" },
    { shop: "test-downtown", scryfallId: decay, shopPrice: null },
  ];

  const stock = async () => {
    await loadShops(database.db, testShops);
    await loadStock(database, STOCK);
  };

  // In the test search area, ten miles around downtown Tulsa, unless `everywhere`.
  const ordered = async (text: string, everywhere = false) => {
    const result = await search(database.db, { text, area: everywhere ? undefined : tulsaArea });
    if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
    return cardNames(result);
  };
  const SHOCK_FIRST = ["Shock", "Lightning Bolt", "Abrupt Decay"];
  const BOLT_FIRST = ["Lightning Bolt", "Shock", "Abrupt Decay"];

  it("sorts by the card's lowest fitting shop price, cheapest first, one with none last either way", async () => {
    await stock();
    expect(await ordered("t:instant order:shopprice")).toEqual(SHOCK_FIRST);
    expect(await ordered("t:instant order:shopprice direction:asc")).toEqual(SHOCK_FIRST);
    expect(await ordered("t:instant order:shopprice direction:desc")).toEqual(BOLT_FIRST);
  });

  it("puts the cards with no fitting copy last, in name order, either way", async () => {
    await stock();
    const unstocked = ["A Good Day to Die", EMERITUS, "Ethereal Haze", "Fire // Ice"];
    expect(await ordered("t:instant order:shopprice include:unstocked")).toEqual([
      ...SHOCK_FIRST,
      ...unstocked,
    ]);
    expect(await ordered("t:instant order:shopprice direction:desc include:unstocked")).toEqual([
      ...BOLT_FIRST,
      ...unstocked,
    ]);
  });

  it("counts only the copies that fit the search, at shops in the search area", async () => {
    await stock();
    // Everywhere, Lightning Bolt's $0.10 in Oklahoma City counts.
    expect(await ordered("t:instant order:shopprice", true)).toEqual(BOLT_FIRST);
    // Foil copies alone: Lightning Bolt's $9.00 before Shock's $12.00.
    expect(await ordered("t:instant is:foil order:shopprice")).toEqual(["Lightning Bolt", "Shock"]);
  });

  it("with unique:prints, sorts each printing by its own lowest fitting shop price", async () => {
    await stock();
    const result = await search(database.db, {
      text: "t:instant unique:prints order:shopprice",
      area: tulsaArea,
    });
    if (!result.ok) throw new Error(result.message);
    expect(result.cards.map((card) => `${card.name} ${card.printing.setCode}`)).toEqual([
      ...["Shock m21", "Lightning Bolt m11", "Lightning Bolt lea", "Abrupt Decay otp"],
    ]);
  });
});
