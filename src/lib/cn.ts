import { createCn } from "cn/config";

// The search palette's type roles (--text-palette-* in src/app/globals.css). Each sets a font
// size, line height, weight and letter spacing together, so a role replaces any size, leading,
// weight or tracking class before it: unregistered, cn reads text-palette-<role> as a text
// colour, drops the colour class beside it and keeps the text-sm and font-medium it should
// replace. A later text-xs or text-sm replaces the role. test/cn.test.ts checks this list
// against globals.css.
//
// A role is written on the palette's own elements. A page never passes one to a primitive's
// className, which only places the primitive (design-system/layout-only-classname): a
// primitive that holds palette text takes its role through a variant of its own, as Kbd does
// with size="palette".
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

// The theme's own --shadow-*, --aspect-* and --tracking-* tokens in src/app/globals.css, so
// shadow-card replaces shadow-sm (not read as a shadow colour), aspect-card replaces aspect-square
// and tracking-kbd replaces tracking-tight. test/cn.test.ts checks these against globals.css.
export const SHADOW_TOKENS = [
  "popover",
  "card",
  "card-hover",
  "primary-action",
  "kbd",
  "tab-active",
  "selected-card",
] as const;
export const ASPECT_TOKENS = ["card"] as const;
export const TRACKING_TOKENS = ["kbd"] as const;

export const cn = createCn({
  extend: {
    theme: {
      shadow: [...SHADOW_TOKENS],
      aspect: [...ASPECT_TOKENS],
      tracking: [...TRACKING_TOKENS],
    },
    classGroups: { "palette-type": [{ text: [...PALETTE_TYPE_ROLES] }] },
    conflictingClassGroups: {
      "palette-type": ["font-size", "leading", "font-weight", "tracking"],
      "font-size": ["palette-type"],
    },
  },
});
