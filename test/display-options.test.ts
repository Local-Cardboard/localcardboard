import { describe, expect, it } from "vitest";
import {
  defaultDirection,
  readDisplayOptions,
  withoutDisplayOptions,
} from "@/lib/search/display-options";
import { readAnyLength, SHORTHANDS } from "@/lib/search/reader";
import { everyBuiltListedValue } from "@/lib/search/words";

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

// Each replaced term as typed.
function replaced(text: string): string[] {
  return readDisplayOptions(text).replaced.map(({ typed, comparison, value }) =>
    SHORTHANDS.has(typed) ? typed : `${typed}${comparison}${value}`,
  );
}

describe("order:", () => {
  it("is name order without it", () => {
    expect(readDisplayOptions("t:instant").order).toBe("name");
  });

  it("counts wherever it sits, with a minus sign, capitals or an alias, after an or too", () => {
    // Each sorts by mana value, as on Scryfall (Nov 2, 2026; #140).
    for (const text of [
      "t:instant order:cmc",
      "t:instant -order:cmc",
      "t:instant order:CMC",
      "t:instant sort:cmc",
      "t:instant order:mv",
      "t:instant order:cmc or t:goblin",
    ]) {
      expect(readDisplayOptions(text).order, text).toBe("cmc");
    }
  });

  it("counts the last one, and a later one replaces the ones before it", () => {
    // Scryfall counts the last one, with no warning (Nov 2, 2026).
    expect(readDisplayOptions("t:instant order:name order:cmc").order).toBe("cmc");
    expect(replaced("t:instant order:name order:cmc")).toEqual(["order:name"]);
    expect(readDisplayOptions("t:instant order:cmc sort:name").order).toBe("name");
    expect(replaced("t:instant order:cmc sort:name")).toEqual(["order:cmc"]);
  });

  it("counts an ignored one for nothing: the one before it stays", () => {
    for (const text of ["t:instant order:cmc order:foo", "t:instant order:cmc order=name"]) {
      expect(readDisplayOptions(text).order, text).toBe("cmc");
      expect(replaced(text), text).toEqual([]);
    }
  });
});

describe("direction:", () => {
  it("is each sort's own direction without it, as Scryfall's auto", () => {
    // Measured on Scryfall for each sort (Nov 2, 2026; #140–#146), shopprice our own.
    const directions: Record<string, string> = {
      name: "asc",
      cmc: "asc",
      released: "desc",
      power: "asc",
      toughness: "asc",
      edhrec: "asc",
      rarity: "desc",
      set: "asc",
      artist: "asc",
      penny: "asc",
      spoiled: "desc",
      color: "asc",
      usd: "desc",
      shopprice: "asc",
    };
    for (const [order, direction] of Object.entries(directions)) {
      expect(defaultDirection(order), order).toBe(direction);
      expect(readDisplayOptions(`t:instant order:${order}`).direction, order).toBe(direction);
    }
    expect(readDisplayOptions("t:instant").direction).toBe("asc");
  });

  it("has a direction for every built sort", () => {
    const sorts = everyBuiltListedValue().flatMap(
      (search) => search.match(/order:(\S+)$/)?.[1] ?? [],
    );
    expect(sorts.length).toBeGreaterThan(10);
    for (const order of sorts) expect(() => defaultDirection(order), order).not.toThrow();
  });

  it("says otherwise, by dir: too, with a minus sign or capitals", () => {
    expect(readDisplayOptions("t:instant order:released direction:asc").direction).toBe("asc");
    expect(readDisplayOptions("t:instant direction:desc").direction).toBe("desc");
    expect(readDisplayOptions("t:instant dir:desc").direction).toBe("desc");
    expect(readDisplayOptions("t:instant -direction:DESC").direction).toBe("desc");
  });

  it("counts the last one, and an ignored one for nothing", () => {
    expect(readDisplayOptions("t:instant direction:asc direction:desc").direction).toBe("desc");
    expect(replaced("t:instant direction:asc direction:desc")).toEqual(["direction:asc"]);
    expect(readDisplayOptions("t:instant direction:desc direction:foo").direction).toBe("desc");
  });
});

describe("prefer:", () => {
  it("is none without it", () => {
    expect(readDisplayOptions('!"Lightning Bolt"').prefer).toBeUndefined();
  });

  it("counts wherever it sits, with a minus sign or an alias too", () => {
    expect(readDisplayOptions("bolt -prefer:oldest").prefer).toBe("oldest");
    expect(readDisplayOptions("prefer:oldest or t:goblin").prefer).toBe("oldest");
    expect(readDisplayOptions("bolt prefer:usdlow").prefer).toBe("usd-low");
  });

  it("counts the last one, and an ignored one for nothing", () => {
    expect(readDisplayOptions("bolt prefer:oldest t:instant prefer:newest").prefer).toBe("newest");
    expect(replaced("bolt prefer:oldest t:instant prefer:newest")).toEqual(["prefer:oldest"]);
    expect(readDisplayOptions("bolt prefer:oldest prefer:foo").prefer).toBe("oldest");
  });
});

describe("unique:", () => {
  it("is cards without it", () => {
    expect(readDisplayOptions("bolt").unique).toBe("cards");
  });

  it("counts wherever it sits, with a minus sign, an alias or a shorthand too", () => {
    expect(readDisplayOptions("bolt -unique:prints").unique).toBe("prints");
    expect(readDisplayOptions("bolt unique:printings or t:goblin").unique).toBe("prints");
    expect(readDisplayOptions("bolt ++").unique).toBe("prints");
    expect(readDisplayOptions("bolt @@").unique).toBe("art");
  });

  it("counts the last one, and an ignored one for nothing", () => {
    expect(readDisplayOptions("bolt unique:cards unique:prints").unique).toBe("prints");
    expect(replaced("bolt unique:cards ++")).toEqual(["unique:cards"]);
    expect(replaced("bolt ++ unique:cards")).toEqual(["++"]);
    expect(readDisplayOptions("bolt unique:prints unique:foo").unique).toBe("prints");
  });

  it("art shows extras, even one a later unique: replaces", () => {
    // Scryfall: t:pest unique:art gives the Pest tokens among its 15 artworks, and t:pest
    // unique:art unique:prints 23 printings to t:pest unique:prints' 14 (Nov 2, 2026;
    // decision 59).
    expect(readDisplayOptions("t:pest unique:art").extrasShown).toBe(true);
    expect(readDisplayOptions("t:pest @@").extrasShown).toBe(true);
    expect(readDisplayOptions("t:pest unique:art unique:prints").extrasShown).toBe(true);
    expect(readDisplayOptions("t:pest unique:prints").extrasShown).toBe(false);
    // unique=art is no display option to Scryfall, ignored with "Unknown keyword".
    expect(readDisplayOptions("t:pest unique=art").extrasShown).toBe(false);
  });
});

describe("a later display option", () => {
  it("replaces only the ones of its own word, and no include:", () => {
    const text =
      "include:extras order:cmc prefer:oldest ++ dir:desc include:unstocked include:extras";
    expect(replaced(text)).toEqual([]);
    expect(readDisplayOptions(text)).toMatchObject({
      order: "cmc",
      direction: "desc",
      prefer: "oldest",
      unique: "prints",
      extrasShown: true,
      unstockedShown: true,
    });
  });
});

describe("what's left to search", () => {
  it("is nothing for display options alone", () => {
    // Scryfall: "All of your terms were ignored." (Nov 2, 2026).
    for (const text of [
      "order:cmc",
      "direction:desc include:unstocked",
      "-order:cmc dir:asc",
      "prefer:oldest include:unstocked",
      "unique:prints include:unstocked",
      "++",
      "unique:cards",
      "order:cmc or include:extras",
    ]) {
      expect(withoutDisplayOptions(readAnyLength(text).root), text).toBeNull();
    }
  });

  it("is every other term, in its place", () => {
    const left = withoutDisplayOptions(readAnyLength("t:instant order:cmc (c:r or c:u)").root);
    expect(left).toMatchObject({
      type: "group",
      parts: [{ word: "t" }, { type: "group", join: "or", parts: [{ word: "c" }, { word: "c" }] }],
    });
  });
});
