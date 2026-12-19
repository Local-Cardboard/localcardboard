import { describe, expect, it } from "vitest";
import {
  defaultDirection,
  displayOptionsOf,
  withoutDisplayOptions,
} from "@/lib/search/display-options";
import { readAnyLength, SHORTHANDS } from "@/lib/search/reader";
import { everyBuiltListedValue } from "@/lib/search/words";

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

  it("is off when negated", () => {
    expect(readDisplayOptions("shock or firebolt -include:unstocked").unstockedShown).toBe(false);
  });

  it("is off inside brackets with a minus sign before them, alone there or not", () => {
    // The reader reads -(x) as -x, so the two must agree: taking order: out of the
    // second leaves the first.
    for (const text of ["shock -(include:unstocked)", "shock -(include:unstocked order:cmc)"]) {
      expect(readDisplayOptions(text).unstockedShown, text).toBe(false);
    }
    expect(readDisplayOptions("shock -(-include:unstocked order:cmc)").unstockedShown).toBe(true);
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
    for (const text of [
      ...["t:pest include:extras", "t:pest include:extra", "t:pest INCLUDE:EXTRAS"],
      ...["t:pest include:Extras", "include:extras !Lhurgoyf or !Dragon"],
      ...["!Lhurgoyf or !Dragon include:extras"],
    ]) {
      expect(readDisplayOptions(text).extrasShown, text).toBe(true);
    }
  });

  it("can't be negated: with a minus sign it still shows extras, as on Scryfall", () => {
    expect(readDisplayOptions("t:pest -include:extras").extrasShown).toBe(true);
  });
});

describe("include: comparisons", () => {
  const typedOtherwise = ["=", "!=", "<", "<=", ">", ">="].flatMap((comparison) =>
    ["unstocked", "extras"].map((value) => `include${comparison}${value}`),
  );

  it("switches nothing on, bare, negated or inside brackets, and isn't reported there", () => {
    for (const term of typedOtherwise) {
      for (const text of [`t:goblin ${term}`, `t:goblin -${term}`, `(t:goblin ${term})`]) {
        const options = readDisplayOptions(text);
        expect(options.unstockedShown, text).toBe(false);
        expect(options.extrasShown, text).toBe(false);
        expect(options.bracketed, text).toEqual([]);
      }
    }
  });

  it("shows the requested cards only with a colon", () => {
    expect(readDisplayOptions("t:goblin include:unstocked").unstockedShown).toBe(true);
    expect(readDisplayOptions("t:goblin include:extras").extrasShown).toBe(true);
    expect(readDisplayOptions("t:goblin")).toMatchObject({
      unstockedShown: false,
      extrasShown: false,
    });
  });
});

it("reads unsupported display option comparisons as names", () => {
  expect(readDisplayOptions("f>ire order:cmc order>name")).toMatchObject({
    order: "cmc",
    replaced: [],
  });
  expect(readDisplayOptions("f>ire unique>art include>extras")).toMatchObject({
    unique: "cards",
    extrasShown: false,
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

  it("counts the last one, and a later one replaces the ones before it", () => {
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

  it("reads its value without underscores and hyphens, but not its name", () => {
    expect(readDisplayOptions("bolt prefer:old_est").prefer).toBe("oldest");
    expect(readDisplayOptions("bolt prefer:usd_low").prefer).toBe("usd-low");
    expect(readDisplayOptions("bolt prefer:U-S-D-Low").prefer).toBe("usd-low");
    expect(readDisplayOptions("bolt pre_fer:oldest").prefer).toBeUndefined();
    expect(readDisplayOptions("bolt order:mana_value").order).toBe("name");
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

  it("art shows extras, even one a later unique: replaces", () => {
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

describe("a value in quotes", () => {
  it("is ignored for unique:, order:, direction: and include:, and read for prefer:", () => {
    const plain = readDisplayOptions("t:pest");
    for (const [option, word] of [
      ['unique:"prints"', "unique"],
      ['order:"cmc"', "order"],
      ["direction:'desc'", "direction"],
      ["include:“extras”", "include"],
    ] as const) {
      const text = `t:pest ${option}`;
      expect(readDisplayOptions(text), text).toEqual(plain);
      expect(readAnyLength(text).terms[1]!.treatment, text).toEqual({
        kind: "unknown",
        reason: `${word}: takes no quoted value`,
      });
    }
    expect(readDisplayOptions('t:pest unique:prints unique:"prints"').unique).toBe("prints");
    expect(readDisplayOptions('bolt prefer:"oldest"').prefer).toBe("oldest");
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
