import { sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { cardPrinting, cardSet } from "@/db/schema";
import { hasPromoType } from "./promo-types";

// Joke cards' printings: what is:funny (set-kinds.ts) and the extras hidden by default
// (extras.ts) share.

const joke = alias(cardPrinting, "joke");
const jokeSet = alias(cardSet, "joke_set");

// What makes a printing a joke card's, as near as Scryfall's is:funny can be measured
// (research note §2, "Kinds of set"; Oct 30, 2026): it is legal nowhere (no card legal
// or banned in Vintage is funny), and it is in a funny set, unless it is an Attraction
// without an acorn stamp, a sticker sheet or a token that isn't silver-bordered (the
// Happy Holidays Treasure); or it is a playtest card, in any set; or it is
// silver-bordered and not a token (the Secret Lair Ponies; Unstable's tokens aren't).
// The set is the printing's own, by its set ID (decision 145).
const playtest = hasPromoType("playtest", joke);
const jokePrinting = sql`${joke.legalities}->>'vintage' = 'not_legal' AND (
  (${jokeSet.setType} = 'funny'
    AND NOT (${joke.typeLine} ILIKE '%attraction%' AND ${joke.securityStamp} IS DISTINCT FROM 'acorn')
    AND ${joke.typeLine} NOT ILIKE '%stickers%'
    AND (${joke.layout} <> 'token' OR ${joke.borderColor} = 'silver'))
  OR ${playtest}
  OR (${joke.borderColor} = 'silver' AND ${joke.layout} <> 'token'))`;

function jokeCards(which: SQL): SQL {
  return sql`SELECT ${joke.oracleId}
  FROM ${cardPrinting} AS joke LEFT JOIN ${cardSet} AS joke_set ON ${jokeSet.scryfallId} = ${joke.setId}
  WHERE ${which}`;
}

// Every printing of a card with a joke printing is funny: Scryfall's is:funny finds
// Blacker Lotus's memorabilia and Secret Lair printings because of its Unglued one.
const everyJokeCard = jokeCards(jokePrinting);
export const funnyPrinting: SQL = sql`${cardPrinting.oracleId} IN (${everyJokeCard})`;

// is:funny's test, never null: false for a printing with no oracle ID (decision 47),
// and no null in the list, so -is:funny keeps every other printing. The IN can then be
// a join on the oracle ID index, which COALESCE around it rules out: is:funny took 74 ms
// to COALESCE's 132, and -is:funny stayed at 1.2 s, on the full card database (nine
// warm runs of each form, taken in turn with the server fully busy; Nov 24, 2026).
const jokeCardsWithIds = jokeCards(sql`${joke.oracleId} IS NOT NULL AND ${jokePrinting}`);
export const funnyCard: SQL = sql`(${cardPrinting.oracleId} IS NOT NULL
  AND ${cardPrinting.oracleId} IN (${jokeCardsWithIds}))`;
