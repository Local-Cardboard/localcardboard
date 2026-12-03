import { createCn } from "cn/config";

// The search palette's type roles (--text-palette-* in src/app/globals.css). Each sets a font
// size, so cn must treat text-palette-<role> as a font size: unregistered, it reads as a text
// colour, drops the colour class beside it and keeps the text-xs or text-sm it should replace.
// test/cn.test.ts checks this list against globals.css.
export const PALETTE_TYPE_ROLES = [
  "palette-title",
  "palette-input",
  "palette-row",
  "palette-card-title",
  "palette-label",
  "palette-body",
  "palette-label-sm",
  "palette-caption",
  "palette-stat",
] as const;

export const cn = createCn({
  extend: { classGroups: { "font-size": [{ text: [...PALETTE_TYPE_ROLES] }] } },
});
