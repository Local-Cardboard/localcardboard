import type { ComponentMeta } from "./component-meta";

export const logoMeta = {
  component: "Logo",
  whenNotToUse: [],
  restyle:
    "It takes the color of the text around it, so set a text color on its parent. Only its width and margin can change here.",
  aliases: ["wordmark", "brand"],
  replaces: [],
  example: '<Logo className="w-48 md:w-64" />',
} satisfies ComponentMeta;
