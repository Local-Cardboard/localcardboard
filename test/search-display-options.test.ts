import { describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { database, names, searchData } from "./search-data";
import { searchLines } from "./search-fixtures";

// Scryfall's display options inside brackets (#135), as Scryfall answers them (research
// note §2, "Display options inside brackets").

searchData({ printings: searchLines, control: "Lightning Bolt" });

describe("display options inside brackets", () => {
  it("refuse the whole search, whatever the value, as on Scryfall (Nov 2, 2026)", async () => {
    // Scryfall answers each of these with no cards and "Display options may not be
    // specified inside parentheses.", a value it doesn't take, an alias and the
    // unique: shorthands too.
    const refused = {
      order: [
        '!"Lightning Bolt" (order:name)',
        '!"Lightning Bolt" -(order:name)',
        '!"Lightning Bolt" ((order:name))',
        '!"Lightning Bolt" or (order:foo)',
        '!"Lightning Bolt" (t:instant -order:name)',
      ],
      sort: ['!"Lightning Bolt" (sort:name)'],
      direction: [
        '!"Lightning Bolt" (direction:desc)',
        '!"Lightning Bolt" -(direction:asc)',
        '!"Lightning Bolt" ((direction:desc))',
        '!"Lightning Bolt" (direction:foo)',
      ],
      prefer: [
        '!"Lightning Bolt" (prefer:oldest)',
        '!"Lightning Bolt" -(prefer:newest)',
        '!"Lightning Bolt" ((prefer:oldest))',
        '!"Lightning Bolt" (prefer:foo)',
      ],
      unique: [
        '!"Lightning Bolt" (unique:prints)',
        '!"Lightning Bolt" -(unique:art)',
        '!"Lightning Bolt" ((unique:cards))',
        '!"Lightning Bolt" (unique:foo)',
      ],
      "++": ['!"Lightning Bolt" (++)'],
      "@@": ['!"Lightning Bolt" (@@)'],
      display: [
        '!"Lightning Bolt" (display:grid)',
        '!"Lightning Bolt" -(display:text)',
        '!"Lightning Bolt" ((display:full))',
        '!"Lightning Bolt" (display:foo)',
      ],
    };
    for (const [word, texts] of Object.entries(refused)) {
      const named = word.startsWith("+") || word.startsWith("@") ? word : `${word}:`;
      for (const text of texts) {
        expect(await search(database.db, { text }), text).toMatchObject({
          ok: false,
          refusal: "option-in-brackets",
          message: `${named} may not be used inside brackets.`,
        });
      }
    }
  });

  it("aren't refused when typed with another comparison than :", async () => {
    // Scryfall reads `prefer=oldest` as no display option: inside brackets as outside it
    // ignores it, "Unknown keyword “prefer”", and finds nothing for `prefer>oldest` and
    // `direction!=asc` (Nov 2, 2026). Ours ignores each with a warning.
    for (const option of [
      "(prefer=oldest)",
      "(order=name)",
      "(prefer>oldest)",
      "(direction!=asc)",
    ]) {
      const result = await search(database.db, {
        text: `!"Lightning Bolt" ${option} include:unstocked`,
      });
      expect(result, option).toMatchObject({ ok: true, warnings: [{ text: option }] });
    }
  });

  it("leave cheapest: alone, which Scryfall searches inside brackets", async () => {
    // Scryfall finds the 8 Pests for `t:pest (cheapest:usd)` (Nov 2, 2026): a test of
    // the printing (#144, search-cheapest.test.ts), searched inside brackets as outside.
    const result = await search(database.db, {
      text: '!"Lightning Bolt" (cheapest:eur) include:unstocked',
    });
    expect(result).toMatchObject({
      ok: true,
      warnings: [{ text: "(cheapest:eur)", kind: "no-data" }],
    });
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
