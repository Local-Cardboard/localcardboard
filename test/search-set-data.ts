import { find, searchData } from "./search-data";
import { setListLines, setsLines } from "./search-fixtures";

export { database, expectIgnored, find, names } from "./search-data";

// What the test files for the set, block, rarity, format and date words share: the
// fixture sets and their printings, and the ways to search them. A test file calls
// searchSetData() once, at its top.
export function searchSetData(): void {
  searchData({ sets: setListLines, printings: setsLines, control: "Sol Ring" });
}

// The card and the printing that represents it: the newest of its matching printings.
export const printings = async (text: string) =>
  (await find(text)).cards.map(
    (card) => `${card.name} ${card.printing.setCode} ${card.printing.collectorNumber}`,
  );

// Every fixture printing `text` finds: a search shows one printing a card, so this
// searches each fixture set in turn.
export async function everyPrinting(text: string) {
  const sets = [...new Set(setsLines.map((line) => (JSON.parse(line) as { set: string }).set))];
  const found = await Promise.all(sets.map((set) => printings(`(${text}) s:${set}`)));
  return found.flat();
}

export const EMERITUS = "Emeritus of Conflict // Lightning Bolt";
