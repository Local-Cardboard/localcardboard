import { sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { cardPrinting, cardSet, digitalPrinting } from "@/db/schema";
import { cardKey, cardKeyOf, isShown, isShownPrinting } from "@/db/shown-printings";
import { isCurrent, ownSetIsOne } from "./set-lookup";
import { hasPromoType } from "./sql-helpers";

export function cardsWhose(test: SQL): SQL {
  return sql`(${cardKey} IN (
    SELECT ${cardKey} FROM ${cardPrinting} WHERE ${isShown} GROUP BY 1 HAVING ${test})) IS TRUE`;
}

// Cards with at least one shown printing satisfying `condition`, without grouping the
// whole table. When `useIndex` is set (e.g. a selective positive `in:<set>`), probe
// card_printing_oracle_id_idx and card_printing_pkey instead of scanning all printings.
export function cardsWithPrinting(
  condition: SQL,
  { useIndex = false }: { useIndex?: boolean } = {},
): SQL {
  if (useIndex) {
    const matchedOracles = sql`SELECT DISTINCT ${cardPrinting.oracleId} FROM ${cardPrinting}
      WHERE ${isShown} AND ${cardPrinting.oracleId} IS NOT NULL AND (${condition})`;
    const matchedSolo = sql`SELECT ${cardPrinting.scryfallId} FROM ${cardPrinting}
      WHERE ${isShown} AND ${cardPrinting.oracleId} IS NULL AND (${condition})`;
    return sql`((${cardPrinting.oracleId} IS NOT NULL AND ${cardPrinting.oracleId} = ANY(ARRAY(${matchedOracles})))
      OR (${cardPrinting.oracleId} IS NULL AND ${cardPrinting.scryfallId} = ANY(ARRAY(${matchedSolo}))))`;
  }
  return sql`(${cardKey} IN (
    SELECT DISTINCT ${cardKey} FROM ${cardPrinting} WHERE ${isShown} AND (${condition}))) IS TRUE`;
}

// A card's printings in every game, for the counts Scryfall takes over all of them (the
// print counts and is:unique; #166): the printings search reads, and the digital-only
// ones the Scryfall import keeps of those it skips, never shown or searched themselves.
// A printing is `paper` for paperprints and papersets when it is
// one of ours or in a paper set, as card_set holds every set Scryfall lists but its
// digital ones, so an Arena-only printing in a paper set counts. A paper set that isn't
// missing, and the printing's own: one that took a dropped set's code leaves the dropped
// set's digital-only printings digital.
const inPaperSet = ownSetIsOne(digitalPrinting, isCurrent(cardSet));
const digitalCard = cardKeyOf(digitalPrinting.oracleId, digitalPrinting.scryfallId);
export const everyGame = sql`(
  SELECT ${cardKey} AS card, ${cardPrinting.setCode} AS set_code,
    ${cardPrinting.variation} AS variation, true AS paper
  FROM ${cardPrinting} WHERE ${isShown}
  UNION ALL
  SELECT ${digitalCard}, ${digitalPrinting.setCode}, ${digitalPrinting.variation}, ${inPaperSet}
  FROM ${digitalPrinting}) AS every_game`;

export function cardsWhoseEveryGame(test: SQL): SQL {
  return sql`(${cardKey} IN (SELECT card FROM ${everyGame} GROUP BY 1 HAVING ${test})) IS TRUE`;
}

export function cardTotals(aggregate: SQL): SQL {
  return sql`(SELECT ${cardKey} AS card, ${aggregate} AS total
    FROM ${cardPrinting} WHERE ${isShown} GROUP BY 1)`;
}

export function everyGameTotals(aggregate: SQL): SQL {
  return sql`(SELECT card, ${aggregate} AS total FROM ${everyGame} GROUP BY 1)`;
}

export function printingsWhoseTotal(totals: SQL, test: (total: SQL) => SQL): SQL {
  const passes = test(sql`card_total.total`);
  return sql`(${cardPrinting.scryfallId} IN (SELECT ${cardPrinting.scryfallId} FROM ${cardPrinting}
    JOIN ${totals} AS card_total ON card_total.card = ${cardKey} WHERE ${passes})) IS TRUE`;
}

const counted = sql`NOT every_game.variation`;
const inPaper = sql`${counted} AND every_game.paper`;
export const printCount = sql`count(*) FILTER (WHERE ${counted})`;
export const paperPrintCount = sql`count(*) FILTER (WHERE ${inPaper})`;
export const setCount = sql`count(DISTINCT every_game.set_code) FILTER (WHERE ${counted})`;
export const paperSetCount = sql`count(DISTINCT every_game.set_code) FILTER (WHERE ${inPaper})`;

export const frontArt = sql`${cardPrinting.illustrationIds}[1]`;

// Scryfall's own flag on the printing (`reprint`), not worked out from dates: mostly
// every printing in the set the card first came out in is new and the rest are
// reprints, though some promos beside that set are new too. is:reprint reads it, and
// the new: words break a same-day tie with it.
export const reprint = sql`${cardPrinting.reprint}`;

const joke = alias(cardPrinting, "joke");

// What makes a printing a joke card's, as near as Scryfall's is:funny can be measured
// (research note §2, "Kinds of set"): it is legal nowhere (no card legal
// or banned in Vintage is funny), and it is in a funny set, unless it is an Attraction
// without an acorn stamp, a sticker sheet or a token that isn't silver-bordered (the
// Happy Holidays Treasure); or it is a playtest card, in any set; or it is
// silver-bordered and not a token (the Secret Lair Ponies; Unstable's tokens aren't).
// The set is the printing's own. A joke printing Scryfall has dropped makes no card a joke.
const playtest = hasPromoType("playtest", joke);
const funnySet = sql`${cardSet.setType} = 'funny'`;
const inFunnySet = ownSetIsOne(joke, funnySet);
const jokePrinting = sql`${isShownPrinting(joke)} AND ${joke.legalities}->>'vintage' = 'not_legal' AND (
  (${inFunnySet}
    AND NOT (${joke.typeLine} ILIKE '%attraction%' AND ${joke.securityStamp} IS DISTINCT FROM 'acorn')
    AND ${joke.typeLine} NOT ILIKE '%stickers%'
    AND (${joke.layout} <> 'token' OR ${joke.borderColor} = 'silver'))
  OR ${playtest}
  OR (${joke.borderColor} = 'silver' AND ${joke.layout} <> 'token'))`;

function jokeCards(which: SQL): SQL {
  return sql`SELECT ${joke.oracleId}
  FROM ${cardPrinting} AS joke WHERE ${which}`;
}

// Every printing of a card with a joke printing is funny: Scryfall's is:funny finds
// Blacker Lotus's memorabilia and Secret Lair printings because of its Unglued one.
const everyJokeCard = jokeCards(jokePrinting);
export const funnyPrinting: SQL = sql`${cardPrinting.oracleId} IN (${everyJokeCard})`;

export function hasJokePrinting(when: SQL): SQL {
  return sql`SELECT true AS funny FROM ${cardPrinting} AS joke
    WHERE ${when} AND ${cardPrinting.oracleId} IS NOT NULL
      AND ${joke.oracleId} = ${cardPrinting.oracleId} AND ${jokePrinting}
    LIMIT 1`;
}

// is:funny's test, never null: false for a printing with no oracle ID,
// and no null in the list, so -is:funny keeps every other printing. The same list twice: the
// array lets the oracle ID index find just these cards' printings, and the hashed IN, first
// and kept a test by IS TRUE, rules out the rest where no index can serve, as in -is:funny.
// As a join, Postgres could go over the whole list again for each printing.
const jokeCardsWithIds = jokeCards(sql`${joke.oracleId} IS NOT NULL AND ${jokePrinting}`);
export const funnyCard: SQL = sql`((${cardPrinting.oracleId} IN (${jokeCardsWithIds})) IS TRUE
  AND ${cardPrinting.oracleId} = ANY(ARRAY(${jokeCardsWithIds})))`;

// Every printing of a card one of whose shown printings lists related cards, as Scryfall's
// is:related finds. IS TRUE keeps the IN a test of one hashed list, as cardsWhose does. No null
// in the list and never null, as funnyCard, so -is:related keeps every other printing.
const related = alias(cardPrinting, "related");
export const relatedCard: SQL = sql`(${cardPrinting.oracleId} IN (
  SELECT ${related.oracleId} FROM ${cardPrinting} AS related
  WHERE ${related.oracleId} IS NOT NULL AND ${isShownPrinting(related)}
    AND ${related.presentFields} @> ARRAY['all_parts']::text[])) IS TRUE`;
