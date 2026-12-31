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
  restyle:
    "It fills its parent, so set the space around it on a wrapper. To change how every shop area looks, edit shop-prices.tsx.",
  aliases: ["price list", "shop list", "offers"],
  replaces: [],
  example:
    '<ShopPrices prices={[{ id: "lantern", shop: "Lantern Games", price: "1.50", href }]} />',
} satisfies ComponentMeta;
