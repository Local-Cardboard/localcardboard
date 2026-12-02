import { describe, expect, it } from "vitest";
import {
  clearDisplayOption,
  defaultDirection,
  displayOptionsOf,
  setDisplayOption,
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

describe("include: with another comparison than :", () => {
  // Scryfall ignores include=extras, "Unknown keyword “include”" (Oct 30, 2026), and
  // reads no option word typed with another comparison than : as one (Nov 2, 2026).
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

  it("is still a term of the switch for setting and clearing it, which writes it with a colon", () => {
    for (const value of ["unstocked", "extras"]) {
      const shown = (text: string) =>
        value === "unstocked"
          ? readDisplayOptions(text).unstockedShown
          : readDisplayOptions(text).extrasShown;
      const typed = `t:goblin include=${value}`;
      const set = setDisplayOption(typed, "include", value);
      expect(set).toBe(`t:goblin include:${value}`);
      expect(shown(set), set).toBe(true);
      const cleared = clearDisplayOption(`${typed} include:${value}`, "include", value);
      expect(cleared).toBe("t:goblin");
      expect(shown(cleared), cleared).toBe(false);
    }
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

  it("reads its value without underscores and hyphens, but not its name", () => {
    // Scryfall: !"Lightning Bolt" prefer:old_est shows prefer:oldest's lea 161, and
    // prefer:usd_low and prefer:u-s-d-low prefer:usd-low's plst CLB-187, with no
    // warning; pre_fer:oldest is ignored ("Unknown keyword “pre_fer”"; Nov 23, 2026).
    expect(readDisplayOptions("bolt prefer:old_est").prefer).toBe("oldest");
    expect(readDisplayOptions("bolt prefer:usd_low").prefer).toBe("usd-low");
    expect(readDisplayOptions("bolt prefer:U-S-D-Low").prefer).toBe("usd-low");
    expect(readDisplayOptions("bolt pre_fer:oldest").prefer).toBeUndefined();
    expect(readDisplayOptions("bolt order:mana_value").order).toBe("name");
  });

  it("reads its value without a dot, a dash or a quote mark, but keeps a space (#608)", () => {
    // Scryfall: !"Lightning Bolt" prefer:old.est, old–est, old—est, old"est, old'est,
    // old’est, .oldest and OLD.EST show prefer:oldest's lea 161 with no warning;
    // prefer:old,est, old!est and old·est are ignored ("Unknown preference mode"), and
    // prefer:'old est' shows Lightning Bolt fca 40, as prefer:old est does (Nov 24, 2026).
    for (const value of [
      "old.est",
      "old–est",
      "old—est",
      'old"est',
      "old'est",
      "old’est",
      ".oldest",
      "OLD.EST",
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
    // decision 55).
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
  it("is ignored for unique:, order:, direction: and include:, in any quote mark", () => {
    // Scryfall keeps the quote marks in the value, which no value of these has: t:pest
    // unique:"prints" gives t:pest's 8 cards, not unique:prints' 14, with "Unknown unique
    // mode “"prints"” was ignored", and so do unique:'prints', unique:“prints”,
    // unique:‘prints’, UNIQUE:"prints", unique:"PRINTS", -unique:"prints", an unclosed
    // unique:"prints and unique:"art"; order:"cmc", order:'cmc', order:“cmc”, sort:"cmc",
    // direction:"desc", direction:'desc', direction:“desc” and dir:"desc" are ignored
    // ("Unknown order choice", "Unknown direction choice") and keep name order; and
    // include:"extras", include:'extras', include:“extras” and -include:"extras" are
    // ignored and show no extras (Nov 24, 2026). Scryfall has no include:unstocked; ours
    // follows include:extras.
    const plain = readDisplayOptions("t:pest");
    for (const [option, word] of [
      ['unique:"prints"', "unique"],
      ["unique:'prints'", "unique"],
      ["unique:“prints”", "unique"],
      ["unique:‘prints’", "unique"],
      ['UNIQUE:"prints"', "unique"],
      ['unique:"PRINTS"', "unique"],
      ['-unique:"prints"', "unique"],
      ['unique:"prints', "unique"],
      ['unique:"art"', "unique"],
      ['order:"cmc"', "order"],
      ["order:'cmc'", "order"],
      ["order:“cmc”", "order"],
      ['sort:"cmc"', "order"],
      ['direction:"desc"', "direction"],
      ["direction:'desc'", "direction"],
      ["direction:“desc”", "direction"],
      ['dir:"desc"', "direction"],
      ['include:"extras"', "include"],
      ["include:'extras'", "include"],
      ["include:“extras”", "include"],
      ['-include:"extras"', "include"],
      ['include:"unstocked"', "include"],
    ]) {
      const text = `t:pest ${option}`;
      expect(readDisplayOptions(text), text).toEqual(plain);
      expect(readAnyLength(text).terms[1]!.treatment, text).toEqual({
        kind: "unknown",
        reason: `${word}: takes no quoted value`,
      });
    }
  });

  it("counts for nothing: the one before it stays", () => {
    // Scryfall: t:pest unique:prints unique:"prints" gives unique:prints' 14 (Nov 24, 2026).
    expect(readDisplayOptions('t:pest unique:prints unique:"prints"').unique).toBe("prints");
    expect(replaced('t:pest unique:prints unique:"prints"')).toEqual([]);
    expect(readDisplayOptions('t:pest order:cmc order:"usd"').order).toBe("cmc");
  });

  it("is read for prefer:, as Scryfall reads it", () => {
    // Scryfall: !"Lightning Bolt" prefer:"oldest", prefer:'oldest' and prefer:“oldest”
    // show prefer:oldest's lea 161, with no warning (Nov 24, 2026).
    for (const option of ['prefer:"oldest"', "prefer:'oldest'", "prefer:“oldest”"]) {
      expect(readDisplayOptions(`bolt ${option}`).prefer, option).toBe("oldest");
    }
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

describe("turning the switch on", () => {
  const on = (text: string) => setDisplayOption(text, "include", "unstocked");

  it("adds include:unstocked at the end, or leaves a search that has it alone", () => {
    expect(on("bolt")).toBe("bolt include:unstocked");
    expect(on("bolt include:unstocked")).toBe("bolt include:unstocked");
    expect(on("")).toBe("include:unstocked");
  });

  it("takes the minus sign off -include:unstocked", () => {
    expect(on("bolt -include:unstocked")).toBe("bolt include:unstocked");
    expect(on("bolt -include:unstocked include:unstocked")).toBe("bolt include:unstocked");
  });

  it("leaves include:extras alone", () => {
    expect(on("bolt include:extras")).toBe("bolt include:extras include:unstocked");
  });

  it("keeps the text straight after a quoted include:unstocked a term of its own", () => {
    expect(on('include:"unstocked"t:goblin')).toBe("include:unstocked t:goblin");
  });
});

describe("turning the switch off", () => {
  const off = (text: string) => clearDisplayOption(text, "include", "unstocked");

  it("removes every include:unstocked, with a minus sign or without", () => {
    expect(off("bolt include:unstocked -include:unstocked t:goblin")).toBe("bolt t:goblin");
    expect(off("bolt INCLUDE:Unstocked")).toBe("bolt");
  });

  it("removes one typed with a Kelvin sign for its k, which reads as unstocked", () => {
    expect(readDisplayOptions("bolt include:unstoc\u212Aed").unstockedShown).toBe(true);
    expect(off("bolt include:unstoc\u212Aed")).toBe("bolt");
  });

  it("leaves include:extras alone", () => {
    expect(off("bolt include:extras include:unstocked")).toBe("bolt include:extras");
  });

  it("changes only the stretch of text it removes, with what joined it", () => {
    expect(off("bolt include:unstocked t:goblin")).toBe("bolt t:goblin");
    expect(off("bolt   include:unstocked   t:goblin")).toBe("bolt   t:goblin");
    expect(off("include:unstocked bolt")).toBe("bolt");
    expect(off("bolt include:unstocked")).toBe("bolt");
    expect(off("include:unstocked")).toBe("");
    expect(off("(bolt or include:unstocked) t:goblin")).toBe("(bolt) t:goblin");
    expect(off("(include:unstocked or bolt) t:goblin")).toBe("(bolt) t:goblin");
  });
});

describe("setting the sort", () => {
  const sort = (text: string, order = "usd") => setDisplayOption(text, "order", order);

  it("keeps a name search made with an unsupported comparison", () => {
    const names = '(order>"" or dir>e)';
    expect(sort(`${names} order:cmc`)).toBe(`${names} order:usd`);
    expect(clearDisplayOption(`${names} order:cmc`, "order")).toBe(names);
    expect(readDisplayOptions("f>ire order:cmc order>name")).toMatchObject({
      order: "cmc",
      replaced: [],
    });
    expect(readDisplayOptions("f>ire unique>art include>extras")).toMatchObject({
      unique: "cards",
      extrasShown: false,
    });
    expect(clearDisplayOption("f>ire include>extras include:extras", "include", "extras")).toBe(
      "f>ire include>extras",
    );
  });

  it("rewrites the first order: as word:value, with a colon and no minus sign", () => {
    expect(sort("bolt order=cmc")).toBe("bolt order:usd");
    expect(sort("bolt -order:cmc")).toBe("bolt order:usd");
    expect(sort("bolt order:name t:creature")).toBe("bolt order:usd t:creature");
  });

  it("keeps the word as the player typed it", () => {
    expect(sort("sort:cmc")).toBe("sort:usd");
    expect(sort("bolt sort:name")).toBe("bolt sort:usd");
    expect(sort("bolt SORT:name")).toBe("bolt SORT:usd");
  });

  it("writes the value in its canonical spelling", () => {
    expect(sort("bolt order:name", "mv")).toBe("bolt order:cmc");
  });

  it("removes the word's other terms, negated ones too", () => {
    expect(sort("order:name t:goblin order:cmc")).toBe("order:usd t:goblin");
    expect(sort("order:name bolt order:set")).toBe("order:usd bolt");
    expect(sort("order:name bolt -sort:set")).toBe("order:usd bolt");
  });

  it("takes a bracketed order: out, and writes the new one at the end", () => {
    expect(sort("(t:goblin order:cmc)")).toBe("(t:goblin) order:usd");
    expect(sort("bolt (order:cmc)")).toBe("bolt order:usd");
    expect(sort("(order:cmc)")).toBe("order:usd");
    expect(sort("(t:goblin order:cmc) order:name")).toBe("(t:goblin) order:usd");
  });

  it("adds order: at the end without one, closing what the text leaves open", () => {
    expect(sort("bolt t:creature")).toBe("bolt t:creature order:usd");
    expect(sort("bolt   order:name  ", "cmc")).toBe("bolt   order:cmc  ");
    expect(sort("")).toBe("order:usd");
    expect(sort('"lightning bolt')).toBe('"lightning bolt" order:usd');
    expect(sort("'lightning bolt")).toBe("'lightning bolt order:usd");
    expect(sort("(“lightning bolt")).toBe("(“lightning bolt) order:usd");
    expect(sort("(bolt or shock")).toBe("(bolt or shock) order:usd");
    expect(sort("(bolt or shock order:cmc")).toBe("(bolt or shock) order:usd");
  });

  it("sets direction: the same way", () => {
    expect(setDisplayOption("bolt order:name direction:asc", "direction", "desc")).toBe(
      "bolt order:name direction:desc",
    );
    expect(setDisplayOption("bolt dir:asc", "direction", "desc")).toBe("bolt dir:desc");
  });

  it("writes unique: in place of a shorthand", () => {
    expect(setDisplayOption("bolt ++", "unique", "art")).toBe("bolt unique:art");
  });

  it("sets the term apart from a value it follows with no space (#608)", () => {
    // An is: value ends at a `+`, so `not:foil++` is not:foil and ++ (reader.ts, IS_VALUE),
    // and a number word's at its number's end.
    const set = setDisplayOption("bolt not:foil++", "unique", "art");
    expect(set).toBe("bolt not:foil unique:art");
    expect(readDisplayOptions(set).unique).toBe("art");
    expect(setDisplayOption("cn:8@@", "unique", "prints")).toBe("cn:8 unique:prints");
    expect(setDisplayOption('o:"a"++', "unique", "art")).toBe('o:"a"unique:art');
  });

  it("keeps the text straight after a quoted value or a pattern a term of its own", () => {
    expect(sort('t:elf order:"cmc"-t:warrior')).toBe("t:elf order:usd -t:warrior");
    expect(readDisplayOptions(sort('t:elf order:"cmc"-t:warrior')).order).toBe("usd");
    expect(sort('order:"cmc"goblin')).toBe("order:usd goblin");
    expect(sort('order:"cmc""lightning bolt"')).toBe('order:usd "lightning bolt"');
    expect(sort("order:/cmc/t:goblin")).toBe("order:usd t:goblin");
    expect(sort('order:"cmc"t:goblin order:name')).toBe("order:usd t:goblin");
  });

  it("adds no space where a space or a bracket already ends the term", () => {
    expect(sort('order:"cmc" t:goblin')).toBe("order:usd t:goblin");
    expect(sort('order:"cmc"(t:goblin)')).toBe("order:usd(t:goblin)");
    expect(sort('order:"cmc"')).toBe("order:usd");
    expect(sort('"lightning bolt"order:cmc')).toBe('"lightning bolt"order:usd');
  });
});

describe("going back to name order", () => {
  it("removes every term for the word", () => {
    expect(clearDisplayOption("bolt order:usd t:goblin sort:cmc", "order")).toBe("bolt t:goblin");
  });
});

describe("taking out a display option in brackets with nothing on one side", () => {
  const names = (text: string) => readAnyLength(text).terms.map((term) => term.value);

  // A search word's value and an exact name end at the bracket; a name word runs on through
  // it, so a(order:cmc)b holds no order: term (LOC-32).
  it("leaves a space between neighbours it would otherwise join", () => {
    expect(clearDisplayOption("t:a(order:cmc)b", "order")).toBe("t:a b");
    expect(names(clearDisplayOption("t:a(order:cmc)b", "order"))).toEqual(["a", "b"]);
    expect(clearDisplayOption("a (order:cmc)b", "order")).toBe("a b");
    expect(clearDisplayOption("t:a(include:unstocked)b", "include", "unstocked")).toBe("t:a b");
    expect(clearDisplayOption('t:a(order:cmc)"b c"', "order")).toBe('t:a "b c"');
    expect(clearDisplayOption("!a(order:cmc)b", "order")).toBe("!a b");
    expect(clearDisplayOption("a or(order:cmc)b", "order")).toBe("a or b");
    expect(clearDisplayOption("a(order:cmc)b", "order")).toBe("a(order:cmc)b");
  });

  // !( and '( are name words that end in a bracket, which opens nothing (LOC-32): text
  // brought up against one would run on into it.
  it("leaves a space after a name word that ends in a bracket", () => {
    expect(clearDisplayOption("!( (order:cmc)b", "order")).toBe("!( b");
    expect(names(clearDisplayOption("!( (order:cmc)b", "order"))).toEqual(["!(", "b"]);
    expect(clearDisplayOption("!( ++(", "unique")).toBe("!( (");
    expect(clearDisplayOption("'()++(", "unique")).toBe("'( (");
    expect(setDisplayOption("!( (order:cmc)sort=usd", "order", "name")).toBe("!( sort:name");
    expect(setDisplayOption("!( (order:cmc)sort=usd", "order", "name")).toBe(
      setDisplayOption(
        setDisplayOption("!( (order:cmc)sort=usd", "order", "name"),
        "order",
        "name",
      ),
    );
  });

  it("leaves one beside the rewritten term, or before the one written at the end", () => {
    expect(setDisplayOption("t:a(order:cmc)order:cmc", "order", "usd")).toBe("t:a order:usd");
    expect(setDisplayOption("t:a(order:cmc)b", "order", "usd")).toBe("t:a b order:usd");
    expect(names(setDisplayOption("t:a(order:cmc)b", "order", "usd"))).toEqual(["a", "b", "usd"]);
  });

  it("adds no space next to a bracket, or where one is left", () => {
    expect(clearDisplayOption("(t:a(order:cmc))b", "order")).toBe("(t:a)b");
    expect(clearDisplayOption("((order:cmc)b)", "order")).toBe("(b)");
    expect(clearDisplayOption("t:a(order:cmc) b", "order")).toBe("t:a b");
  });
});

// The reader reads a zero-width space (U+200B) as a space, as Scryfall does (LOC-31), so
// setting and clearing a display option take it for one too. U+0085 is part of the word
// it touches (#633, not followed).
describe("a zero-width space (LOC-31)", () => {
  const ZW = "\u200b";

  it("finds the display option after one", () => {
    expect(readDisplayOptions(`bolt${ZW}order:usd`).order).toBe("usd");
    expect(readDisplayOptions(`bolt${ZW}include:unstocked`).unstockedShown).toBe(true);
    expect(setDisplayOption(`bolt${ZW}order:cmc`, "order", "usd")).toBe(`bolt${ZW}order:usd`);
    expect(clearDisplayOption(`bolt${ZW}order:cmc`, "order")).toBe("bolt");
  });

  it("adds no space beside one", () => {
    expect(setDisplayOption(`order:cmc${ZW}bolt`, "order", "usd")).toBe(`order:usd${ZW}bolt`);
    expect(setDisplayOption(`bolt${ZW}`, "order", "usd")).toBe(`bolt${ZW}order:usd`);
    expect(setDisplayOption(ZW, "order", "usd")).toBe("order:usd");
    expect(clearDisplayOption(`t:a(order:cmc)${ZW}b`, "order")).toBe(`t:a${ZW}b`);
  });

  it("reads U+0085 as part of the word", () => {
    expect(readDisplayOptions("bolt\x85order:usd").order).toBe("name");
    expect(setDisplayOption("bolt\x85", "order", "usd")).toBe("bolt\x85 order:usd");
    expect(clearDisplayOption("bolt\x85order:cmc", "order")).toBe("bolt\x85order:cmc");
  });
});

describe("writing a display option", () => {
  it("refuses a word that isn't one, or a value it doesn't list", () => {
    expect(() => setDisplayOption("bolt", "t", "goblin")).toThrow();
    expect(() => setDisplayOption("bolt", "order", "foo")).toThrow();
    expect(() => clearDisplayOption("bolt", "include")).toThrow();
  });
});
