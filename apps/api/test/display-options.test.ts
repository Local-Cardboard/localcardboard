import { describe, expect, it } from "vitest";
import {
  defaultDirection,
  displayOptionsOf,
  withoutDisplayOptions,
} from "@/lib/search/display-options";
import { readAnyLength, SHORTHANDS } from "@/lib/search/reader";

// The display options module's rules (spec #174), with no database. That the engine
// follows them is shown through search() in search-stock.test.ts, search-extras.test.ts
// and search-display-options.test.ts.

function readDisplayOptions(text: string) {
  return displayOptionsOf(readAnyLength(text));
}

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

  it("shows cards with no matching copies reported, even after an or", () => {
    for (const text of [
      "shock include:unstocked",
      "include:unstocked shock or firebolt",
      "shock or firebolt include:unstocked",
      "shock or (firebolt) INCLUDE:Unstocked",
    ]) {
      expect(readDisplayOptions(text).unstockedShown, text).toBe(true);
    }
  });

  it("reads a Kelvin sign as the k in unstocked", () => {
    expect(readDisplayOptions("bolt include:unstoc\u212Aed").unstockedShown).toBe(true);
  });
});

describe("include:extras", () => {
  it("is off without it", () => {
    expect(readDisplayOptions("t:pest include:unstocked").extrasShown).toBe(false);
  });

  it("shows extras, by extra too, in any capitals, wherever it sits", () => {
    for (const text of [
      ...["t:pest include:extras", "t:pest include:extra", "t:pest INCLUDE:EXTRAS"],
      ...["t:pest include:Extras", "include:extras !Lhurgoyf or !Dragon"],
      ...["!Lhurgoyf or !Dragon include:extras"],
    ]) {
      expect(readDisplayOptions(text).extrasShown, text).toBe(true);
    }
  });
});

describe("display options inside brackets", () => {
  it("are reported at any depth, by alias or shorthand, in order, and not outside brackets or with other comparisons", () => {
    expect(bracketed("!Lhurgoyf ((include:extras))")).toEqual(["include:extras"]);
    expect(bracketed('!"Lightning Bolt" (t:instant -order:name)')).toEqual(["order:name"]);
    expect(bracketed('!"Lightning Bolt" (sort:name)')).toEqual(["sort:name"]);
    expect(bracketed('!"Lightning Bolt" (++)')).toEqual(["++"]);
    expect(bracketed("(t:goblin order:cmc) (include:unstocked)")).toEqual([
      "order:cmc",
      "include:unstocked",
    ]);
    expect(bracketed("(t:goblin) order:cmc -include:unstocked ++")).toEqual([]);
    expect(bracketed("(t:goblin order=cmc)")).toEqual([]);
    expect(bracketed("t:pest (cheapest:usd)")).toEqual([]);
  });
});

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
    for (const text of [
      ...["t:instant order:cmc", "t:instant -order:cmc", "t:instant order:CMC"],
      ...["t:instant sort:cmc", "t:instant order:mv", "t:instant order:cmc or t:goblin"],
    ]) {
      expect(readDisplayOptions(text).order, text).toBe("cmc");
    }
  });

  it("reads the order between a filter and a negated filter", () => {
    expect(readDisplayOptions("t:elf order:usd -t:warrior").order).toBe("usd");
  });
});

describe("direction:", () => {
  it("is each sort's own direction without it, as Scryfall's auto", () => {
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

  it("reads its value without a dot, a dash or a quote mark, but keeps a space (#608)", () => {
    for (const value of [
      ...["old.est", "old–est", "old—est", 'old"est', "old'est", "old’est", ".oldest", "OLD.EST"],
    ]) {
      expect(readDisplayOptions(`bolt prefer:${value}`).prefer, value).toBe("oldest");
    }
    for (const value of ["old,est", "old!est", "old·est", '"old est"', "'old est'"]) {
      expect(readDisplayOptions(`bolt prefer:${value}`).prefer, value).toBeUndefined();
    }
    expect(readDisplayOptions("bolt pre_fer:oldest").prefer).toBeUndefined();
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
    expect(readDisplayOptions("bolt not:foil++").unique).toBe("prints");
    expect(readDisplayOptions("bolt not:foil unique:art").unique).toBe("art");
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
    for (const text of [
      ...["order:cmc", "direction:desc include:unstocked", "-order:cmc dir:asc"],
      ...["prefer:oldest include:unstocked", "unique:prints include:unstocked", "++"],
      ...["unique:cards", "order:cmc or include:extras"],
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
