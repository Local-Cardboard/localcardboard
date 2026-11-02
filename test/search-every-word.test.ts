import { describe, expect, it } from "vitest";
import { everyBuiltListedValue } from "@/lib/search/words";

describe("everyBuiltListedValue", () => {
  const searches = everyBuiltListedValue();

  it("gives each built value of a listed word as a search", () => {
    expect(searches).toEqual(expect.arrayContaining(["is:default", "is:token", "r:mythic"]));
    expect(new Set(searches).size).toBe(searches.length);
  });

  it("leaves out unbuilt values, values our data can't answer, and options", () => {
    // is:commander waits on #44.
    expect(searches).not.toContain("is:commander");
    expect(searches).not.toContain("is:resource");
    expect(searches.filter((search) => search.startsWith("include:"))).toEqual([]);
  });
});
