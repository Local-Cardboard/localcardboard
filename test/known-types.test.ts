import { describe, expect, it } from "vitest";
import { TYPE_CATALOGS } from "@/lib/search/known-types";

// Each of Scryfall's type catalogs as fetched Oct 31, 2026 (research note §2, "t: and
// the types Scryfall knows"), counted from its own answer: 560 types in all.
describe("the types Scryfall knows", () => {
  it("keeps every type of each catalog", () => {
    const counts = Object.fromEntries(
      Object.entries(TYPE_CATALOGS).map(([name, types]) => [name, types.length]),
    );
    expect(counts).toEqual({
      "card-types": 19,
      supertypes: 7,
      "artifact-types": 20,
      "battle-types": 1,
      "creature-types": 377,
      "enchantment-types": 13,
      "land-types": 18,
      "planeswalker-types": 99,
      "spell-types": 6,
    });
  });

  it("keeps each type once in its catalog, as Scryfall writes it", () => {
    for (const types of Object.values(TYPE_CATALOGS)) {
      expect(new Set(types).size).toBe(types.length);
      for (const type of types) expect(type).toBe(type.trim());
    }
  });
});
