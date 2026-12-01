import { describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { setDisplayOption } from "@/lib/search/display-options";
import { database, names, searchData } from "./search-data";
import { searchLines } from "./search-fixtures";

// Scryfall's display options inside brackets (#135), as Scryfall answers them (research
// note §2, "Display options inside brackets"). Which terms count as inside brackets is
// the display options module's rule, tested in display-options.test.ts.

searchData({ printings: searchLines, control: "Lightning Bolt" });

describe("display options alone", () => {
  it("leave nothing to search, and the search is refused, as include: alone is", async () => {
    // Scryfall: "All of your terms were ignored." (Nov 2, 2026). What's left to search is
    // the display options module's rule, tested in display-options.test.ts.
    for (const text of ["-order:cmc dir:asc", "prefer:oldest include:unstocked", "++"]) {
      const result = await search(database.db, { text });
      expect(result, text).toMatchObject({ ok: false, refusal: "empty" });
    }
  });
});

describe("include with an unsupported comparison", () => {
  it("keeps the warning for equals and for the local in-stock switch", async () => {
    // Scryfall ignores include=extras, "Unknown keyword “include”" (Oct 30, 2026). These
    // fixtures have no stock, so with include:unstocked off the Wizards are left out.
    const without = await search(database.db, { text: "t:wizard" });
    expect(without).toMatchObject({ ok: true, total: 0 });
    for (const comparison of ["=", "!=", "<", "<=", ">", ">="]) {
      for (const value of ["unstocked", "extras"]) {
        if (comparison !== "=" && value === "extras") continue;
        const term = `include${comparison}${value}`;
        for (const text of [`t:wizard ${term}`, `(t:wizard ${term})`]) {
          const result = await search(database.db, { text });
          expect(result, text).toMatchObject({
            ok: true,
            total: 0,
            leftOut: without.ok ? without.leftOut : -1,
            warnings: [{ text: term, kind: "unknown" }],
          });
        }
      }
    }
  });

  it("searches for a name with include>extras inside or outside brackets", async () => {
    for (const text of [
      '("Lightning Bolt" or include>extras) include:unstocked',
      '"Lightning Bolt" include>extras include:unstocked',
    ]) {
      const result = await search(database.db, { text });
      expect(result, text).toMatchObject({
        ok: true,
        total: text.startsWith("(") ? 2 : 0,
        warnings: [],
      });
    }
  });
});

describe("display options inside brackets", () => {
  it("refuse the whole search, naming the word as typed, as on Scryfall", async () => {
    // Scryfall answers each with no cards and "Display options may not be specified
    // inside parentheses." (include: Oct 31, the rest Nov 2, 2026; Ronny, Oct 31: copy
    // Scryfall).
    const refused = {
      "(t:goblin include:unstocked)": "include:",
      '!"Lightning Bolt" (SORT:name)': "sort:",
      '!"Lightning Bolt" (++)': "++",
    };
    for (const [text, named] of Object.entries(refused)) {
      expect(await search(database.db, { text }), text).toMatchObject({
        ok: false,
        refusal: "option-in-brackets",
        message: `${named} may not be used inside brackets.`,
      });
    }
  });

  it("are taken out by a sort the selector sets, and the search runs", async () => {
    // The display options module's writing rules are tested in display-options.test.ts.
    // These fixtures have no Goblins, so the Wizards show the search finds cards.
    const typed = "(t:goblin order:cmc)";
    expect(await search(database.db, { text: typed })).toMatchObject({
      ok: false,
      refusal: "option-in-brackets",
    });
    const sorted = setDisplayOption(typed, "order", "usd");
    expect(sorted).toBe("(t:goblin) order:usd");
    expect(await search(database.db, { text: sorted })).toMatchObject({ ok: true });

    const wizards = setDisplayOption("(t:wizard order:cmc)", "order", "usd");
    expect(wizards).toBe("(t:wizard) order:usd");
    const found = await names(wizards);
    expect(found.length).toBeGreaterThan(1);
    expect(found).toEqual(await names("t:wizard order:usd"));
  });

  it("outside brackets change nothing: an option we have no data for is ignored with its warning", async () => {
    // order:eur, which stays ignored as order: values are built (this was order:usd until
    // #145).
    for (const option of ["order:eur", "-order:eur"]) {
      const result = await search(database.db, {
        text: `!"Lightning Bolt" ${option} include:unstocked`,
      });
      expect(result, option).toMatchObject({
        ok: true,
        warnings: [{ text: option, kind: "no-data" }],
      });
      expect(await names(`(!"Abrupt Decay" or !"Azorius Signet") ${option}`), option).toEqual([
        "Abrupt Decay",
        "Azorius Signet",
      ]);
    }
  });
});
