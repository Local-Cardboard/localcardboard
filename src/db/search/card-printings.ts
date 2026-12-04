import { sql, type SQL } from "drizzle-orm";
import { cardPrinting, cardSet, digitalPrinting } from "@/db/schema";
import { cardKey, cardKeyOf, isShown } from "@/db/shown-printings";
import { isCurrent, ownSetIsOne } from "./set-lookup";

export function cardsWhose(test: SQL): SQL {
  return sql`(${cardKey} IN (
    SELECT ${cardKey} FROM ${cardPrinting} WHERE ${isShown} GROUP BY 1 HAVING ${test})) IS TRUE`;
}

// A card's printings in every game, for the counts Scryfall takes over all of them (the
// print counts and is:unique; #166): the printings search reads, and the digital-only
// ones the Scryfall import keeps of those it skips, never shown or searched themselves
// (decision 31). A printing is `paper` for paperprints and papersets when it is
// one of ours or in a paper set, as card_set holds every set Scryfall lists but its
// digital ones: Scryfall's !"Mardu Hateblade" paperprints=2 counts ktk 16y, on Arena
// alone but in Khans of Tarkir (Nov 2, 2026). A paper set that isn't missing, and the
// printing's own: one that took a dropped set's code leaves the dropped set's digital-only
// printings digital (decision 145).
const inPaperSet = ownSetIsOne(digitalPrinting, isCurrent(cardSet));
const digitalCard = cardKeyOf(digitalPrinting.oracleId, digitalPrinting.scryfallId);
const everyGame = sql`(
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
// every printing in the set the card first came out in is new (tle 74 and 171) and the
// rest are reprints, though some promos beside that set are new too (pone 169s).
// is:reprint reads it (reprints.ts), and the new: words break a same-day tie with it
// (new-printings.ts).
export const reprint = sql`${cardPrinting.reprint}`;
