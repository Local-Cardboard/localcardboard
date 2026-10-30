import { sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { cardPrinting, cardSet } from "@/db/schema";
import type { WordGroup } from "./word-group";

// The kinds-of-set words (#90), as Scryfall matches them (research note §2, "Kinds of
// set"). The set type comes from the set table (decision 52), by the printing's set
// code. funnyPrinting and setTypeIs are exported for the words that hide extras.
export const setKindWords: WordGroup = {
  isWords: {
    // Our card file has no digital printing (decision 31), so this finds nothing here.
    alchemy: () => setTypeIs("alchemy"),
    masterpiece: () => setTypeIs("masterpiece"),
    memorabilia: () => setTypeIs("memorabilia"),
    funny: () => funnyPrinting,
  },
};

// The printings whose set has that set type. A printing whose set the set table
// doesn't list has none.
export function setTypeIs(setType: string): SQL {
  return sql`EXISTS (SELECT FROM ${cardSet} WHERE ${cardSet.code} = ${cardPrinting.setCode}
    AND ${cardSet.setType} = ${setType})`;
}

// A printing of a joke card, and the set it's in.
const joke = alias(cardPrinting, "joke");
const jokeSet = alias(cardSet, "joke_set");

// What makes a printing a joke card's, as near as Scryfall's is:funny can be measured
// (research note §2, "Kinds of set"; Oct 30, 2026): it is legal nowhere (no card legal
// or banned in Vintage is funny), and it is in a funny set, unless it is an Attraction
// without an acorn stamp, a sticker sheet or a token that isn't silver-bordered (the
// Happy Holidays Treasure); or it is a playtest card, in any set; or it is
// silver-bordered and not a token (the Secret Lair Ponies; Unstable's tokens aren't).
const jokePrinting = sql`${joke.legalities}->>'vintage' = 'not_legal' AND (
  (${jokeSet.setType} = 'funny'
    AND NOT (${joke.typeLine} ILIKE '%attraction%' AND ${joke.securityStamp} IS DISTINCT FROM 'acorn')
    AND ${joke.typeLine} NOT ILIKE '%stickers%'
    AND (${joke.layout} <> 'token' OR ${joke.borderColor} = 'silver'))
  OR ${joke.promoTypes} ? 'playtest'
  OR (${joke.borderColor} = 'silver' AND ${joke.layout} <> 'token'))`;

// Every printing of a card with a joke printing is funny: Scryfall's is:funny finds
// Blacker Lotus's memorabilia and Secret Lair printings because of its Unglued one.
export const funnyPrinting: SQL = sql`${cardPrinting.oracleId} IN (SELECT ${joke.oracleId}
  FROM ${cardPrinting} AS joke LEFT JOIN ${cardSet} AS joke_set ON ${jokeSet.code} = ${joke.setCode}
  WHERE ${jokePrinting})`;
