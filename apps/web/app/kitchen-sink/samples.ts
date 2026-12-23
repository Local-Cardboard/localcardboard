import type { ShopPrice } from "../../components/ui/shop-prices";

// Made-up shops and prices. The links stay on this page.

const href = "#components";

export const listings: ShopPrice[] = [
  {
    id: "lantern-nm",
    shop: "Lantern Games",
    price: "1.50",
    details: "Near Mint · 3 copies",
    href,
  },
  {
    id: "lantern-foil",
    shop: "Lantern Games",
    price: "111.11",
    details: "Lightly Played · foil · 1 copy",
    href,
  },
  {
    id: "spire",
    shop: "Spire Cards",
    price: null,
    details: "Moderately Played · quantity unknown",
    href,
  },
];

export const manyShops: ShopPrice[] = [
  ["Lantern Games", "0.25"],
  ["Spire Cards", null],
  ["The Wandering Emporium of Tulsa", "0.35"],
  ["Harbor Hobbies", "0.49"],
  ["Copper Kettle Comics", "0.50"],
  ["Northside Card Exchange", "1.00"],
].map(([shop, price]) => ({ id: String(shop), shop: String(shop), price: price ?? null }));

export const results = [
  { id: "bolt", name: "Lightning Bolt", printing: "CLU #141", prices: listings },
  {
    id: "asmor",
    name: "Asmoranomardicadaistinaculdacar",
    printing: "MH2 #186",
    prices: listings.slice(0, 1),
  },
  { id: "strike", name: "Lightning Strike", printing: "M19 #152", prices: [] },
  {
    id: "vault",
    name: "Lim-Dûl’s Vault",
    printing: "ALL #107",
    prices: listings.slice(1, 2),
  },
  {
    id: "elves",
    name: "Llanowar Elves",
    printing: "DOM #168",
    prices: listings.slice(0, 2),
  },
  {
    id: "kongming",
    name: "Kongming, “Sleeping Dragon”",
    printing: "PTK #9",
    prices: listings.slice(2),
  },
];
