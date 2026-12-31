import type { CardFound, PrintingShop, Ruling, StockLine } from "@localcardboard/contracts";
import type { ShopContact } from "../../components/ui/card-modal/context";
import type { CardReply } from "./load";

// For working offline, so there are no card images. The card facts are real. Every shop, price
// and count is made up, and shops have no link to follow.

type Printing = CardFound["printing"];
type Sample = {
  card: Pick<CardFound["card"], "name" | "typeLine" | "manaCost" | "oracleText"> &
    Partial<CardFound["card"]>;
  rulings?: Ruling[];
  printings: (Pick<
    Printing,
    "setCode" | "setName" | "collectorNumber" | "releasedAt" | "rarity" | "finishes" | "artist"
  > &
    Partial<Printing> & { shops: PrintingShop[] })[];
};

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

function line(details: Partial<StockLine>, hours = 3): StockLine {
  return {
    finish: "nonfoil",
    condition: "near_mint",
    language: "en",
    inStock: true,
    quantity: 1,
    shopPrice: null,
    lastUpdated: hoursAgo(hours),
    madeUp: true,
    ...details,
  };
}

const shop = (
  slug: string,
  name: string,
  openNow: PrintingShop["openNow"],
  lines: StockLine[],
): PrintingShop => ({ slug, name, openNow, goPath: "", lines });

const legalities = { modern: "legal", legacy: "legal", vintage: "legal", commander: "legal" };
const market = (price: string) => ({ price, priceDate: "2026-12-21" });

const samples: Record<string, Sample> = {
  bolt: {
    card: {
      name: "Lightning Bolt",
      typeLine: "Instant",
      manaCost: "{R}",
      oracleText: "Lightning Bolt deals 3 damage to any target.",
    },
    printings: [
      {
        setCode: "clu",
        setName: "Ravnica: Clue Edition",
        collectorNumber: "141",
        releasedAt: "2024-02-23",
        rarity: "uncommon",
        finishes: ["nonfoil", "foil"],
        artist: "Christopher Moeller",
        flavorText:
          "The sparkmage shrieked, calling on the rage of the storms of his youth. To his surprise, the sky responded with a fierce energy he’d never thought to see again.",
        marketPrices: { nonfoil: market("1.20") },
        shops: [
          shop("lantern", "Lantern Games", "open", [
            line({ quantity: 3, shopPrice: "1.50" }),
            line({ condition: "lightly_played", finish: "foil", shopPrice: "111.11" }),
            line({ condition: "damaged", language: "ja", quantity: null }),
          ]),
          shop("spire", "Spire Cards", "unknown", [
            line({ condition: "moderately_played", quantity: null }, 290),
          ]),
        ],
      },
      {
        setCode: "sld",
        setName: "Secret Lair Drop",
        collectorNumber: "IFIYW-7",
        releasedAt: "2026-04-01",
        rarity: "common",
        finishes: ["foil"],
        artist: "Justine Cruz & Adam Paquette",
        marketPrices: { foil: market("9.75") },
        shops: [
          shop("emporium", "The Wandering Emporium of Tulsa", "closed", [
            line({ finish: "foil", quantity: 2, shopPrice: "12.00" }, 30),
          ]),
        ],
      },
      {
        setCode: "tle",
        setName: "Avatar: The Last Airbender Eternal",
        collectorNumber: "32",
        releasedAt: "2025-11-21",
        rarity: "mythic",
        finishes: ["nonfoil", "foil"],
        artist: "Viacom",
        marketPrices: { nonfoil: market("4.10"), foil: market("6.35") },
        shops: [],
      },
    ],
  },
  strike: {
    card: {
      name: "Lightning Strike",
      typeLine: "Instant",
      manaCost: "{1}{R}",
      oracleText: "Lightning Strike deals 3 damage to any target.",
    },
    printings: [
      {
        setCode: "tla",
        setName: "Avatar: The Last Airbender",
        collectorNumber: "146",
        releasedAt: "2025-11-21",
        rarity: "common",
        finishes: ["nonfoil", "foil"],
        artist: "Jo Cordisco",
        flavorText: "Like lightning, Princess Azula is quick, fierce, and deadly.",
        shops: [],
      },
    ],
  },
  asmor: {
    card: {
      name: "Asmoranomardicadaistinaculdacar",
      typeLine: "Legendary Creature — Human Wizard",
      manaCost: "",
      power: "3",
      toughness: "3",
      oracleText:
        "As long as you’ve discarded a card this turn, you may pay {B/R} to cast this spell.\nWhen Asmoranomardicadaistinaculdacar enters, you may search your library for a card named The Underworld Cookbook, reveal it, put it into your hand, then shuffle.\nSacrifice two Foods: Target creature deals 6 damage to itself.",
    },
    rulings: [
      {
        source: "scryfall",
        publishedAt: "2021-06-14",
        text: "Pronunciation guide available here: https://www.youtube.com/watch?v=NrP62rgFAKQ",
      },
      {
        source: "wotc",
        publishedAt: "2021-06-18",
        text: "Asmoranomardicadaistinaculdacar doesn't allow you to discard cards. You'll need to find another way to discard a card to allow you to cast it.",
      },
      {
        source: "wotc",
        publishedAt: "2021-06-18",
        text: "Asmoranomardicadaistinaculdacar is pronounced just like it's spelled.",
      },
    ],
    printings: [
      {
        setCode: "mh2",
        setName: "Modern Horizons 2",
        collectorNumber: "186",
        releasedAt: "2021-06-18",
        rarity: "rare",
        finishes: ["nonfoil", "foil", "etched"],
        artist: "Ryan Pancoast",
        marketPrices: { nonfoil: market("0.35"), foil: market("0.60") },
        shops: (
          [
            ["lantern", "Lantern Games", "0.25"],
            ["spire", "Spire Cards", null],
            ["emporium", "The Wandering Emporium of Tulsa", "0.35"],
            ["harbor", "Harbor Hobbies", "0.49"],
            ["kettle", "Copper Kettle Comics", "0.50"],
            ["northside", "Northside Card Exchange", "1.00"],
          ] as const
        ).map(([slug, name, shopPrice], at) =>
          shop(slug, name, at % 2 ? "closed" : "open", [line({ shopPrice }, at * 20)]),
        ),
      },
    ],
  },
};

const id = (cardKey: string, printing: Sample["printings"][number]) =>
  `${cardKey}-${printing.setCode}-${printing.collectorNumber}`;

export function sampleCard(cardKey: string, wanted?: string): CardReply {
  const sample = Object.hasOwn(samples, cardKey) && samples[cardKey];
  if (!sample) return { status: "missing" };
  const printings = sample.printings.map((one) => ({
    scryfallId: id(cardKey, one),
    setCode: one.setCode,
    setName: one.setName,
    setSymbol: null,
    collectorNumber: one.collectorNumber,
    releasedAt: one.releasedAt,
    language: "en",
    thumbnail: null,
    shopCount: one.shops.length,
  }));
  const selected = sample.printings.find((one) => !wanted || id(cardKey, one) === wanted);
  if (!selected) return { status: "gone", name: sample.card.name, printings, nextCursor: null };
  const { shops, ...printing } = selected;
  return {
    status: "found",
    details: {
      card: {
        cardKey,
        power: null,
        toughness: null,
        loyalty: null,
        defense: null,
        ...sample.card,
      },
      printing: {
        scryfallId: id(cardKey, selected),
        language: "en",
        setSymbol: null,
        setType: null,
        layout: "normal",
        legalities,
        marketPrices: {},
        flavorText: null,
        images: [],
        ...printing,
      },
      faces: [],
      rulings: sample.rulings ?? [],
      shops,
      coverage: { status: "partial", countedShops: 9, shopsWithArrivals: 7 },
      printings,
      nextCursor: null,
    },
  };
}

export const sampleContacts: Record<string, ShopContact> = {
  lantern: { phone: "(918) 555-0101", address: "12 E Sample St, Tulsa, OK 74103" },
  spire: { phone: null, address: "480 S Example Ave, Tulsa, OK 74103" },
  emporium: { phone: "(918) 555-0103", address: "77 W Placeholder Blvd, Tulsa, OK 74103" },
};
