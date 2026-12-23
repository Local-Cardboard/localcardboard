import type { ComponentMeta } from "./component-meta";

export const logoMeta = {
  component: "Logo",
  whenNotToUse: [],
  aliases: ["wordmark", "brand"],
  replaces: [],
  example: '<Logo className="w-48 md:w-64" />',
} satisfies ComponentMeta;
