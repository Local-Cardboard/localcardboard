import { sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { cardPrinting, cardSet } from "@/db/schema";
import { hasPromoType } from "./promo-types";

// Joke cards' printings: what is:funny (set-kinds.ts) and the extras hidden by default
// (extras.ts) share.

// A printing of a joke card, and the set it's in.
const joke = alias(cardPrinting, "joke");
const jokeSet = alias(cardSet, "joke_set");

// What makes a printing a joke card's, as near as Scryfall's is:funny can be measured
// (research note §2, "Kinds of set"; Oct 30, 2026): it is legal nowhere (no card legal
// or banned in Vintage is funny), and it is in a funny set, unless it is an Attraction
// without an acorn stamp, a sticker sheet or a token that isn't silver-bordered (the
// Happy Holidays Treasure); or it is a playtest card, in any set; or it is
// silver-bordered and not a token (the Secret Lair Ponies; Unstable's tokens aren't).
const playtest = hasPromoType("playtest", joke);
const jokePrinting = sql`${joke.legalities}->>'vintage' = 'not_legal' AND (
  (${jokeSet.setType} = 'funny'
    AND NOT (${joke.typeLine} ILIKE '%attraction%' AND ${joke.securityStamp} IS DISTINCT FROM 'acorn')
    AND ${joke.typeLine} NOT ILIKE '%stickers%'
    AND (${joke.layout} <> 'token' OR ${joke.borderColor} = 'silver'))
  OR ${playtest}
  OR (${joke.borderColor} = 'silver' AND ${joke.layout} <> 'token'))`;

// Every printing of a card with a joke printing is funny: Scryfall's is:funny finds
// Blacker Lotus's memorabilia and Secret Lair printings because of its Unglued one.
export const funnyPrinting: SQL = sql`${cardPrinting.oracleId} IN (SELECT ${joke.oracleId}
  FROM ${cardPrinting} AS joke LEFT JOIN ${cardSet} AS joke_set ON ${jokeSet.code} = ${joke.setCode}
  WHERE ${jokePrinting})`;
