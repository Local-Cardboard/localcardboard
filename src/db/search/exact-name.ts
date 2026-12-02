import { sql, type SQL } from "drizzle-orm";
import {
  foldName,
  marksAsRead,
  nameAsMatched,
  nameLettersAsRead,
  nameWordAsMatched,
} from "@/db/fold";
import { cardPrinting, exactNamesOf, flavorNameOf } from "@/db/schema";

const flavorName = flavorNameOf(cardPrinting);

export function exactNameInput(value: string) {
  const read = marksAsRead(value);
  return { matched: nameWordAsMatched(read), letters: nameLettersAsRead(read) };
}

export function exactNameCondition({
  matched,
  letters,
}: {
  matched: string | SQL;
  letters: string | SQL;
}): SQL {
  if (matched === "") return sql`TRUE`;
  const isName = sql`${exactNamesOf(cardPrinting)} @> ARRAY[${matched}::text]`;
  const isFlavorName = sql`${nameAsMatched(flavorName.whole)} = ${matched}`;
  const folded = foldName(sql`${letters}::text`);
  const inFlavorName = sql`(${flavorName.present} AND ${flavorName.folded} = ${folded} AND ${isFlavorName})`;
  const empty = typeof matched === "string" ? sql`` : sql`${matched} = '' OR `;
  return sql`(${empty}${isName} OR ${inFlavorName})`;
}
