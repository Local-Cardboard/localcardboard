import { searchData } from "./search-data";
import { setListLines, setsLines } from "./search-fixtures";

export {
  database,
  everyPrinting,
  expectIgnored,
  expectNameSearch,
  find,
  names,
  printings,
} from "./search-data";

// What the test files for the set, block, rarity, format and date words share: the
// fixture sets and their printings, and the ways to search them. A test file calls
// searchSetData() once, at its top.
export function searchSetData(): void {
  searchData({ sets: setListLines, printings: setsLines, control: "Sol Ring" });
}

export const EMERITUS = "Emeritus of Conflict // Lightning Bolt";
