import { describe, expect, it } from "vitest";
import { everyBuiltListedValue } from "@/lib/search/words";

describe("everyBuiltListedValue", () => {
  const searches = everyBuiltListedValue();

  it("gives each built value of a listed word as a search", () => {
    expect(searches).toEqual(
      expect.arrayContaining(["is:default", "is:token", "is:commander", "r:mythic"]),
    );
    expect(new Set(searches).size).toBe(searches.length);
  });

  it("leaves out unbuilt values and values our data can't answer", () => {
    // is:frenchvanilla waits on #44.
    expect(searches).not.toContain("is:frenchvanilla");
    expect(searches).not.toContain("is:resource");
    expect(searches.some((search) => search.endsWith("cheapest:eur"))).toBe(false);
  });

  it("puts each built option value on the broadest search, as options aren't searches alone", () => {
    expect(searches).toEqual(
      expect.arrayContaining([
        "game:paper include:unstocked unique:art",
        "game:paper include:unstocked order:released",
        "game:paper include:unstocked include:extras",
      ]),
    );
    expect(searches.filter((search) => search.startsWith("unique:"))).toEqual([]);
  });
});
