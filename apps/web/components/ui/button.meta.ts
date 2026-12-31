import type { ComponentMeta } from "./component-meta";

export const buttonMeta = {
  component: "Button",
  whenNotToUse: [
    {
      when: "Opening a card",
      why: "The card modal has its own link, so players need a link they can copy or open in a new tab.",
      instead: "<ResultTile href>",
    },
    {
      when: "Going to a shop's website",
      why: "Players expect a link, and every click on it is counted.",
      instead: "<ShopPrices> with an href for each shop",
    },
    {
      when: "Submitting a card search",
      why: "The search bar already includes its button.",
      instead: "<SearchBar>",
    },
    {
      when: "Using quiet for the only way on, such as Try again",
      why: "Without an outline, it reads as text.",
      instead: '<Button variant="secondary">',
    },
    {
      when: "Using quiet on a shop area",
      why: "Its fill is gray, not cream.",
      instead: '<Button variant="secondary">',
    },
    {
      when: "An action that sits with links or inside text, such as Turn over",
      why: "Its padding and fill would set it apart from the text beside it.",
      instead: "a plain button with textLink, as in card-modal/picture.tsx, in components/ui only",
    },
    {
      when: "Removing a filter that is on",
      why: "The filter's name and × belong in one small chip, and Button has one height.",
      instead: "the chip in ChosenFilters, in card-modal/shops.tsx",
    },
  ],
  limits: {
    maxLabelChars: 24,
    maxPerView: { prop: "variant", value: "primary", max: 1, isDefault: true },
  },
  aliases: ["CTA", "action"],
  replaces: ["button"],
  example: '<Button variant="secondary">Close</Button>',
} satisfies ComponentMeta;
