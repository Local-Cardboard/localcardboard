import { sql, type SQL } from "drizzle-orm";
import { rows, type Db } from "@/db/query";
import { cardPrinting } from "@/db/schema";
import { cardKey, isShown } from "@/db/shown-printings";
import { landLists, type LandList } from "@/lib/land-list-file";
import { inList } from "./compare";
import type { WordGroup } from "./word-group";

// The printings of the cards a list names, every one of them: a card is found by its
// full name, then through all its printings, as Scryfall's is:shockland finds the
// reversible Steam Vents // Steam Vents (ecl 348) beside Steam Vents.
function onList(names: readonly string[]): SQL {
  const nameList = inList([...names]);
  return sql`${cardKey} IN (
    SELECT ${cardKey} FROM ${cardPrinting} WHERE ${cardPrinting.name} IN (${nameList}))`;
}

export const landListWords: WordGroup = {
  isWords: Object.fromEntries(
    landLists().map(({ nickname, names }) => [nickname, () => onList(names)]),
  ),
};

export async function landNamesMatchingNoCard(
  db: Db,
  lists: readonly LandList[] = landLists(),
): Promise<{ nickname: string; name: string }[]> {
  const listed = lists.flatMap(({ nickname, names }) => names.map((name) => ({ nickname, name })));
  if (listed.length === 0) return [];
  const nameList = inList(listed.map(({ name }) => name));
  const found = await rows<{ name: string }>(
    db,
    sql`SELECT DISTINCT ${cardPrinting.name} AS name FROM ${cardPrinting}
      WHERE ${isShown} AND ${cardPrinting.name} IN (${nameList})`,
  );
  const foundNames = new Set(found.map(({ name }) => name));
  return listed.filter(({ name }) => !foundNames.has(name));
}
