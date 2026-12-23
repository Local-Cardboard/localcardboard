import type { ComponentMeta } from "./component-meta";

export const shopPricesMeta = {
  component: "ShopPrices",
  whenNotToUse: [
    {
      when: "Showing a search result with its shops",
      why: "Result tiles and the card modal already include shop prices.",
      instead: "<ResultTile> or <CardModal>",
    },
  ],
  aliases: ["price list", "shop list", "offers"],
  replaces: [],
  example:
    '<ShopPrices prices={[{ id: "lantern", shop: "Lantern Games", price: "1.50", href }]} />',
} satisfies ComponentMeta;
