import type { NamedSuggestions } from "@lcb/contracts";

export const fixture: NamedSuggestions = {
  ok: true,
  mode: "name",
  query: "paper",
  confident: true,
  names: ["Paper Lantern", "Paper Kite", "Paper Harbor", "Paper Sky", "Paper Trail"].map(
    (name, index) => ({
      name,
      face: name,
      cardKey: "00000000-0000-4000-8000-00000000000" + index,
      tier: "prefix",
    }),
  ),
};
