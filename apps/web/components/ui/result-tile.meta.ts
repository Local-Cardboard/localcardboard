import type { ComponentMeta } from "./component-meta";

export const resultTileMeta = {
  component: "ResultTile",
  whenNotToUse: [
    {
      when: "Showing one card in full, with every listing",
      why: "A tile is one of many to compare. It has no room for conditions, finishes or a large card image.",
      instead: "<CardModal>",
    },
  ],
  restyle:
    "It fills its grid cell, so set the space around it with gap on the grid. To change how every tile looks, edit result-tile.tsx.",
  aliases: ["card tile", "result card", "product card"],
  replaces: [],
  example:
    "<ResultTile name={name} printing={printing} image={image} href={href} prices={prices} />",
} satisfies ComponentMeta;
