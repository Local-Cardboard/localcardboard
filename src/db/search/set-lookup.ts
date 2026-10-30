import { sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { cardPrinting, cardSet } from "@/db/schema";
import type { Term } from "@/lib/search/reader";

// What the set words (sets.ts) and the block and set group words (blocks.ts) share:
// finding the sets tied to the set a term names, by its code or its name, whatever
// its capitals. Set fields come from the set table (decision 52).

// The set the term names, and a set tied to it.
export const named = alias(cardSet, "named");
export const member = alias(cardSet, "member");

// The printings whose set is a `member` that `related` ties to the set `term` names.
export function setsOf(term: Term, related: SQL): SQL {
  return sql`${cardPrinting.setCode} IN (SELECT ${member.code} FROM ${cardSet} AS member JOIN ${cardSet} AS named
    ON ${named.code} = lower(${term.value}) OR lower(${named.name}) = lower(${term.value})
    WHERE ${related})`;
}
