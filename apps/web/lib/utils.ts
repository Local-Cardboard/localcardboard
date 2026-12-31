import { createCn } from "cn/config";

// Joins classes and lets a later one replace an earlier one, like shadcn's own `cn`.
// Ours also knows the names in DESIGN.md. Without them, it takes `text-title` for a color.
// test/theme.test.ts fails when a name is missing here.
// @internal Only that test calls it until a component needs to replace classes.
export const cn = createCn({
  extend: {
    theme: {
      text: ["name", "title", "heading", "body", "label"],
      radius: ["inner", "control", "panel", "card-image"],
      shadow: ["menu", "modal"],
      ease: ["feedback", "modal", "flip"],
    },
    classGroups: {
      "font-family": [{ font: ["title"] }],
      duration: [{ duration: ["feedback", "modal", "flip"] }],
    },
  },
});
