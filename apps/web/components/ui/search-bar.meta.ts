import type { ComponentMeta } from "./component-meta";

export const searchBarMeta = {
  component: "SearchBar",
  whenNotToUse: [
    {
      when: "Narrowing a list that is already on screen",
      why: "The search bar loads a results page, and its button would do nothing here.",
      instead: "the field in Choices, in card-modal/printings.tsx",
    },
  ],
  restyle:
    "It fills its parent, so set the width on a wrapper. To change how every search bar looks, edit search-bar.tsx.",
  aliases: ["search field", "search box", "search input"],
  replaces: [],
  example: '<SearchBar action="/" query={query} />',
} satisfies ComponentMeta;
