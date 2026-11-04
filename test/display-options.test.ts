import { describe, expect, it } from "vitest";
import { readDisplayOptions } from "@/lib/search/display-options";
import { SHORTHANDS } from "@/lib/search/reader";

// The display options module's rules (spec #174), with no database. That the engine
// follows them is shown through search() in search-stock.test.ts, search-extras.test.ts
// and search-display-options.test.ts.

// The terms the module reports inside brackets: each word as typed, with its value, or
// the shorthand.
function bracketed(text: string): string[] {
  return readDisplayOptions(text).bracketed.map(({ typed, comparison, value }) =>
    SHORTHANDS.has(typed) ? typed : `${typed}${comparison}${value}`,
  );
}

describe("include:unstocked", () => {
  it("is off without it", () => {
    expect(readDisplayOptions("shock or firebolt").unstockedShown).toBe(false);
  });

  it("shows cards no shop has, wherever it sits, after an or too", () => {
    for (const text of [
      "shock include:unstocked",
      "include:unstocked shock or firebolt",
      "shock or firebolt include:unstocked",
      "shock or (firebolt) INCLUDE:Unstocked",
    ]) {
      expect(readDisplayOptions(text).unstockedShown, text).toBe(true);
    }
  });

  it("is off when negated", () => {
    expect(readDisplayOptions("shock or firebolt -include:unstocked").unstockedShown).toBe(false);
  });

  it("isn't include:extras", () => {
    expect(readDisplayOptions("shock include:extras").unstockedShown).toBe(false);
  });
});

describe("include:extras", () => {
  it("is off without it", () => {
    expect(readDisplayOptions("t:pest include:unstocked").extrasShown).toBe(false);
  });

  it("shows extras, by extra too, in any capitals, wherever it sits", () => {
    // Scryfall: t:pest include:extra and t:pest INCLUDE:EXTRAS give the 11 of t:pest
    // include:extras (Oct 30, 2026).
    for (const text of [
      "t:pest include:extras",
      "t:pest include:extra",
      "t:pest INCLUDE:EXTRAS",
      "t:pest include:Extras",
      "include:extras !Lhurgoyf or !Dragon",
      "!Lhurgoyf or !Dragon include:extras",
    ]) {
      expect(readDisplayOptions(text).extrasShown, text).toBe(true);
    }
  });

  it("can't be negated: with a minus sign it still shows extras, as on Scryfall", () => {
    // Scryfall: t:pest -include:extras gives the 11 of t:pest include:extras, with no
    // warning (Oct 30, 2026).
    expect(readDisplayOptions("t:pest -include:extras").extrasShown).toBe(true);
  });
});

describe("display options inside brackets", () => {
  it("are reported at any depth, negated or not, whatever the value", () => {
    // Scryfall answers each of these with no cards and "Display options may not be
    // specified inside parentheses." (include: Oct 31, the rest Nov 2, 2026).
    const reported: Record<string, string> = {
      "!Lhurgoyf (include:extras)": "include:extras",
      "!Lhurgoyf or (include:extras)": "include:extras",
      "!Lhurgoyf -(include:extras)": "include:extras",
      "!Lhurgoyf ((include:extras))": "include:extras",
      "!Lhurgoyf (t:creature include:extras)": "include:extras",
      "!Lhurgoyf (include:unstocked)": "include:unstocked",
      "!Lhurgoyf -(include:unstocked)": "include:unstocked",
      "!Lhurgoyf (include:foo)": "include:foo",
      '!"Lightning Bolt" (order:name)': "order:name",
      '!"Lightning Bolt" or (order:foo)': "order:foo",
      '!"Lightning Bolt" (t:instant -order:name)': "order:name",
      '!"Lightning Bolt" -(direction:asc)': "direction:asc",
      '!"Lightning Bolt" (direction:foo)': "direction:foo",
      '!"Lightning Bolt" ((prefer:oldest))': "prefer:oldest",
      '!"Lightning Bolt" (prefer:foo)': "prefer:foo",
      '!"Lightning Bolt" -(unique:art)': "unique:art",
      '!"Lightning Bolt" ((unique:cards))': "unique:cards",
      '!"Lightning Bolt" (display:grid)': "display:grid",
      '!"Lightning Bolt" -(display:text)': "display:text",
      '!"Lightning Bolt" (display:foo)': "display:foo",
    };
    for (const [text, term] of Object.entries(reported)) {
      expect(bracketed(text), text).toEqual([term]);
    }
  });

  it("are reported by an alias or a shorthand too", () => {
    expect(bracketed('!"Lightning Bolt" (sort:name)')).toEqual(["sort:name"]);
    expect(bracketed('!"Lightning Bolt" (dir:desc)')).toEqual(["dir:desc"]);
    expect(bracketed('!"Lightning Bolt" (++)')).toEqual(["++"]);
    expect(bracketed('!"Lightning Bolt" (@@)')).toEqual(["@@"]);
  });

  it("are each reported, in the order of the text", () => {
    expect(bracketed("(t:goblin order:cmc) (include:unstocked)")).toEqual([
      "order:cmc",
      "include:unstocked",
    ]);
  });

  it("aren't reported outside brackets", () => {
    expect(bracketed("(t:goblin) order:cmc -include:unstocked ++")).toEqual([]);
  });

  it("aren't reported when typed with another comparison than :", () => {
    // Scryfall reads `prefer=oldest` as no display option: inside brackets as outside it
    // ignores it, "Unknown keyword “prefer”", and finds nothing for `prefer>oldest` and
    // `direction!=asc` (Nov 2, 2026).
    for (const text of [
      "(t:goblin order=cmc)",
      "(prefer=oldest)",
      "(prefer>oldest)",
      "(direction!=asc)",
    ]) {
      expect(bracketed(text), text).toEqual([]);
    }
  });

  it("leave cheapest: alone, which Scryfall searches inside brackets", () => {
    // Scryfall finds the 8 Pests for `t:pest (cheapest:usd)` (Nov 2, 2026): a test of
    // the printing (#144), not a display option.
    expect(bracketed("t:pest (cheapest:usd)")).toEqual([]);
  });
});
