import type { ComponentMeta } from "./component-meta";

export const cardModalMeta = {
  component: "CardModal",
  whenNotToUse: [
    {
      when: "Showing several cards to compare",
      why: "The modal covers the page and shows one card at a time.",
      instead: "<ResultTile> for each card",
    },
  ],
  aliases: ["dialog", "popup", "card page", "lightbox"],
  replaces: ["dialog"],
  example:
    "<CardModal name={name} printing={printing} images={images} prices={prices} onClose={onClose} />",
} satisfies ComponentMeta;
