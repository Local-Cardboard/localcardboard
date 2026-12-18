import { describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { database, names, searchData } from "./search-data";
import { matchingPrintings, printingId, searchLines } from "./search-fixtures";

// The display options module decides which terms are inside brackets (#135).
// See display-options.test.ts for that rule.

searchData({ printings: searchLines, control: "Lightning Bolt" });

// Scryfall treated the option as a true alternative and returned every printing (#138).
// Here it changes grouping without letting unrelated cards through the name filter.
it("applies unique:prints after OR without widening the matches", async () => {
  const emeritus = printingId("Emeritus of Conflict // Lightning Bolt");
  const bolt = printingId("Lightning Bolt", "m11");
  const text = "include:unstocked !lightningbolt";
  expect(await search(database.db, { text: "include:unstocked !shock" })).toMatchObject(
    matchingPrintings(printingId("Shock")),
  );
  expect(await search(database.db, { text })).toMatchObject(matchingPrintings(emeritus, bolt));
  expect(await search(database.db, { text: `${text} or unique:prints` })).toMatchObject(
    matchingPrintings(emeritus, bolt, printingId("Lightning Bolt", "lea")),
  );
});

describe("display options alone", () => {
  it("leave nothing to search, and the search is refused, as include: alone is", async () => {
    // Scryfall: "All of your terms were ignored.". What's left to search is the display options
    // module's rule, tested in display-options.test.ts.
    for (const text of ["-order:cmc dir:asc", "prefer:oldest include:unstocked", "++"]) {
      const result = await search(database.db, { text });
      expect(result, text).toMatchObject({ ok: false, refusal: "empty" });
    }
  });
});

describe("include with an unsupported comparison", () => {
  it("keeps the warning for equals and for the local in-stock switch", async () => {
    // Scryfall ignores include=extras, "Unknown keyword “include”". These fixtures have no
    // stock, so with include:unstocked off the Wizards are left out.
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
    // inside parentheses." (Ronny: copy Scryfall).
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

  it("refuse a sort inside the brackets and accept it outside", async () => {
    expect(await search(database.db, { text: "(t:goblin order:cmc)" })).toMatchObject({
      ok: false,
      refusal: "option-in-brackets",
    });
    expect(await search(database.db, { text: "(t:goblin) order:usd" })).toMatchObject({ ok: true });

    const found = await names("(t:wizard) order:usd");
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
      const both = ["Abrupt Decay", "Azorius Signet"];
      expect(await names(`(!"Abrupt Decay" or !"Azorius Signet") ${option}`), option).toEqual(both);
    }
  });
});
