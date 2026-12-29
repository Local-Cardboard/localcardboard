import { searchData } from "./search-data";
import { setListLines, setsLines } from "./search-fixtures";

// What the test files for the set, block, rarity, format and date words share: the
// fixture sets and their printings. A test file calls searchSetData() once, at its top.
export function searchSetData(): void {
  searchData({ sets: setListLines, printings: setsLines, control: "Sol Ring" });
}

export const EMERITUS = "Emeritus of Conflict // Lightning Bolt";
