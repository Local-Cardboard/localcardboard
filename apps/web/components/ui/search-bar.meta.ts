import type { ComponentMeta } from "./component-meta";

export const searchBarMeta = {
  component: "SearchBar",
  whenNotToUse: [],
  aliases: ["search field", "search box", "search input"],
  replaces: [],
  example: '<SearchBar action="/" query={query} />',
} satisfies ComponentMeta;
