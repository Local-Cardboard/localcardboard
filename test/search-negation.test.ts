import { describe, expect, it } from "vitest";
import { everyBuiltListedValue } from "@/lib/search/words";
import { everyPrinting, searchData } from "./search-data";
import {
  criteriaLines,
  layoutLines,
  searchLines,
  statsLines,
  twoCardReversibleLine,
} from "./search-fixtures";

// A minus sign finds exactly the printings its term leaves out, as on Scryfall, so a
// term and its negation together find every printing once. A condition that is null
// for a printing finds it neither way (docs/agents/search-words.md, "Otherwise never
// null"), as -is:meldpart found no card outside a meld (#546). The fixtures include a
// printing with no oracle ID (decision 47).

searchData({
  printings: [
    ...searchLines,
    ...statsLines,
    ...criteriaLines,
    ...layoutLines,
    twoCardReversibleLine(),
  ],
  control: "Lightning Bolt",
});

// Each built value of a listed search word, as a term, but not the display options,
// which come on a broader search as they find nothing alone.
const terms = everyBuiltListedValue().filter((text) => !text.includes(" "));

describe("a listed term and its negation", () => {
  it("together find every printing once", async () => {
    const every = await everyPrinting("-is:contentwarning");
    const broken: string[] = [];
    for (const text of terms) {
      const found = [...(await everyPrinting(text)), ...(await everyPrinting(`-${text}`))];
      if (found.sort().join("\n") !== every.join("\n")) broken.push(text);
    }
    expect(broken).toEqual([]);
  }, 60_000);
});
